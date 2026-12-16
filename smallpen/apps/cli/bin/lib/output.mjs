import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { SmallPenError } from "@smallpen/core";
import { publicGuidance } from "../command-tree.mjs";
import { artifactDirectory, OUTPUT_LIMIT_BYTES, saveResult } from "../result-files.mjs";

let writeState = "not-applied";
export const currentWriteState = () => writeState;
export const resetWriteState = () => { writeState = "not-applied"; };
// Refusals that come before anything is written.
const REFUSED_BEFORE_WRITING = new Set(["workspace_already_exists", "invalid_workspace_path", "invalid_package_path", "package_already_exists", "invalid_init_layout"]);
export async function trackedWrite(action) {
  writeState = "unknown";
  try {
    const result = await action();
    writeState = "committed";
    return result;
  } catch (error) {
    if (REFUSED_BEFORE_WRITING.has(error?.code)) writeState = "not-applied";
    throw error;
  }
}

// Locale-independent order for JSON output: localeCompare follows the host
// LANG (Danish sorts "aa" after "ab"), which would reorder lists and pages.
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function pageItems(items, { limit = 20, offset = 0 } = {}) {
  return {
    items: items.slice(offset, offset + limit),
    page: {
      hasMore: offset + limit < items.length,
      limit,
      offset,
      total: items.length,
    },
  };
}

export function previewNote(count) {
  return `The local preview cannot compute some automatic sizes in ${count} place${count === 1 ? "" : "s"}; geometry there may differ in the App.`;
}

// IDs are the package's and the App's, not the agent's: every command names
// things, so replies leave IDs out unless --full asks for the stored data.
// schema documents stored fields by their names.
const ID_KEY = /^(id|[a-z][A-Za-z]*Ids?)$/;
const emptied = (before, after) =>
  after && typeof after === "object" && !Array.isArray(after) && Object.keys(after).length === 0 &&
  before && typeof before === "object" && Object.keys(before).length > 0;
function withoutIds(value) {
  // An entry that held only IDs says nothing once they go: leave it out.
  if (Array.isArray(value))
    return value.map((child) => [child, withoutIds(child)]).filter(([before, after]) => !emptied(before, after)).map(([, after]) => after);
  if (!value || typeof value !== "object" || value instanceof Map || value instanceof Uint8Array) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key === "batchId" || !ID_KEY.test(key))
      .map(([key, child]) => [key, child, key === "argv" ? child : withoutIds(child)])
      .filter(([, before, after]) => !emptied(before, after))
      .map(([key, , after]) => [key, after]),
  );
}
function keepsIds(args) {
  return (
    args.includes("--full") ||
    ["schema", "help", "version", "--help", "-h", "--version"].includes(args[0]) ||
    args.includes("--help")
  );
}

const pick = (source, keys) =>
  Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));

// What a reply too large for stdout keeps: confirmations and recovery.
const BRIEF_KEYS = [
  "packageId", "revision", "productRevision", "foundationRevision", "libraryRevisions", "historyWindow", "summary",
  "target", "selection", "page", "renderHash", "width", "height", "mimeType", "output", "imagePath", "specPath",
  "wireframePath", "layout", "evidencePath", "status", "dataStatus", "visualStatus", "interactionStatus",
  "interactionIssueCount", "issueCount", "coverage", "reportPath", "textLayout", "packagePath", "packages",
];
// Dropped in this order until the brief fits.
const DROPPABLE_KEYS = [
  "nextOperations", "libraryRevisions", "selection", "target", "page", "summary", "output", "imagePath", "specPath",
  "wireframePath", "layout", "evidencePath",
];
const FALLBACK_KEYS = new Set([
  "resultFile", "outputDetail", "error", "revision", "status", "dataStatus", "visualStatus", "interactionStatus",
  "issueCount", "diagnosticCount", "partialRender", "interactionIssueCount", "warningCount",
]);
const ERROR_DETAIL_KEYS = [
  "batchId", "baseRevision", "actualRevision", "currentRevision", "committedRevision", "correction", "recovery",
  "field", "path", "expected", "received", "suggestion", "operationIndex", "operationType", "schemaCommand",
];
const REVISION_DETAIL_KEYS = ["batchId", "baseRevision", "actualRevision", "currentRevision", "committedRevision"];

const diagnosticSummary = (diagnostics = []) => ({
  diagnosticCount: diagnostics.length,
  ...(diagnostics.some(({ code }) => /partial|unsupported|fallback|unresolved|missing|placeholder/.test(code))
    ? { partialRender: true }
    : {}),
});

function brief(value, resultFile, json, limitBytes, encode) {
  const reply = pick(value, BRIEF_KEYS);
  if (value.diagnostics) Object.assign(reply, diagnosticSummary(value.diagnostics));
  if (value.image) {
    reply.image = {
      ...diagnosticSummary(value.image.diagnostics),
      ...pick(value.image, ["output", "renderHash", "width", "height", "mimeType"]),
    };
    Object.assign(reply, diagnosticSummary(value.image.diagnostics));
  }
  if (value.nextOperations) reply.nextOperations = value.nextOperations;
  if (value.start) {
    const { presentationId, rootNode, screenId } = value.start;
    reply.start = { presentationId, rootNode, screenId };
  }
  if (value.error) {
    const details = value.error.details ?? {};
    reply.error = {
      code: value.error.code,
      writeState: value.error.writeState,
      message: value.error.message.slice(0, 1024),
      details: {
        ...pick(details, ERROR_DETAIL_KEYS),
        ...(details.commands && JSON.stringify(details.commands).length < 4096
          ? { commands: details.commands }
          : {}),
        nextOperations: (details.nextOperations ?? [])
          .slice(0, 3)
          .map(({ args: operationArgs, ...operation }) => ({
            ...operation,
            ...(operationArgs
              ? {
                  args: Object.fromEntries(
                    Object.entries(operationArgs).filter(
                      ([key, value]) =>
                        key !== "operations" &&
                        (JSON.stringify(value) ?? "").length < 1024,
                    ),
                  ),
                }
              : {}),
          })),
      },
    };
  }
  if (Array.isArray(value.warnings)) reply.warningCount = value.warnings.length;
  reply.resultFile = resultFile;
  reply.outputDetail = {
    omitted: true,
    bytes: Buffer.byteLength(json) + 1,
    limitBytes,
    // Callers that always want one path can ask for the whole reply.
    inline: "--stdout prints the whole result instead",
  };
  let encoded = encode(reply);
  const fits = () => Buffer.byteLength(encoded) + 1 <= limitBytes;
  for (const key of DROPPABLE_KEYS) {
    if (fits()) break;
    delete reply[key];
    encoded = encode(reply);
  }
  if (!fits() && reply.error) {
    const { code, message, details } = reply.error;
    reply.error = {
      code,
      writeState: value.error.writeState,
      message,
      details: Object.fromEntries(
        REVISION_DETAIL_KEYS.filter((key) => details[key] !== undefined).map((key) => [
          key,
          typeof details[key] === "string" ? details[key].slice(0, 256) : details[key],
        ]),
      ),
    };
    encoded = encode(reply);
  }
  if (!fits()) {
    const fallback = Object.fromEntries(Object.entries(reply).filter(([key]) => FALLBACK_KEYS.has(key)));
    if (reply.coverage)
      fallback.coverage = {
        complete: reply.coverage.complete,
        skippedCount: reply.coverage.skippedCount ?? reply.coverage.skipped?.length,
        ...Object.fromEntries(
          Object.entries(reply.coverage).filter(
            ([key, value]) =>
              key !== "complete" &&
              key !== "skippedCount" &&
              (typeof value === "number" || typeof value === "boolean"),
          ),
        ),
      };
    encoded = encode(fallback);
  }
  return encoded;
}

export function printJson(value, args) {
  // Every command that runs is public now: guidance names grouped paths.
  value = publicGuidance(value);
  if (!keepsIds(args)) value = withoutIds(value);
  const measuredOutput = ["help", "view", "export", "check"].includes(args[0]);
  const inline = args.includes("--stdout") || args.includes("--base64");
  const encode = (reply) =>
    JSON.stringify(reply, (_key, child) =>
      child instanceof Map
        ? Object.fromEntries(
            [...child.entries()].sort(([left], [right]) =>
              compareText(String(left), String(right)),
            ),
          )
        : child,
    );
  let json = encode(value);
  // Reserve room for the self-reported byte count on the primary AI surface.
  const limitBytes = OUTPUT_LIMIT_BYTES - (measuredOutput ? 64 : 0);
  if (!inline && Buffer.byteLength(json) + 1 > limitBytes) {
    // A large individual node, warning, or diagnostic must not defeat the
    // default budget. Preserve confirmations and recovery, never cut JSON text.
    const resultFile = saveResult(`${JSON.stringify(JSON.parse(json), null, 2)}\n`);
    // The readable part (outline, spec or wireframe) also as plain text,
    // so it can be searched without parsing the JSON.
    const text = value.text ?? value.outline ?? value.wireframe;
    if (typeof text === "string") resultFile.text = saveResult(text, "txt");
    json = brief(value, resultFile, json, limitBytes, encode);
  }
  if (measuredOutput) {
    const measured = JSON.parse(json);
    measured.outputBytes = 0;
    for (let index = 0; index < 3; index++) {
      json = encode(measured);
      measured.outputBytes = Buffer.byteLength(json) + 1;
    }
    json = encode(measured);
  }
  process.stdout.write(`${json}\n`);
}

export async function writeAtomic(path, value, { preserveMode = false } = {}) {
  const output = resolve(path);
  await mkdir(dirname(output), {
    recursive: true,
    ...(dirname(output) === artifactDirectory() ? { mode: 0o700 } : {}),
  });
  if (dirname(output) === artifactDirectory()) {
    const directory = await lstat(dirname(output));
    if (
      !directory.isDirectory() ||
      (process.getuid &&
        (directory.uid !== process.getuid() || (directory.mode & 0o077) !== 0))
    ) {
      throw new SmallPenError(
        "invalid_artifact_directory",
        "Temporary artifact directory must be an owned private directory",
      );
    }
  }
  let previousMode;
  if (preserveMode) {
    try {
      const existing = await lstat(output);
      if (existing.isFile()) previousMode = existing.mode & 0o777;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const temporary = `${output}.smallpen-${process.pid}-${randomUUID()}.tmp`;
  try {
    const mode = preserveMode && previousMode === undefined ? 0o666 : 0o600;
    await writeFile(temporary, value, { flag: "wx", mode });
    if (previousMode !== undefined) await chmod(temporary, previousMode);
    await rename(temporary, output);
    return output;
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

// Progress for a person at a terminal: one line rewritten in place. An
// agent reading the output gets the result only.
export function terminalProgress(verb) {
  if (!process.stderr.isTTY) return () => {};
  return (event) => {
    if ((event.event === "target" || event.event === "page") && event.target)
      process.stderr.write(`\r\x1b[2K${verb} ${event.completed + 1}/${event.total} ${event.target}`);
    else if (event.event === "finished") process.stderr.write("\r\x1b[2K");
  };
}
