import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { checkPackageFiles, formatIssues, SmallPenError } from "@smallpen/core";
import {
  changedPaths,
  gateFiles,
  inspectMedia as inspectMediaBytes,
  overlayDraft,
  readAccepted,
  readPackageFiles,
  rememberPackageFiles,
  revertFiles,
  withPackageWriteLock,
  writeAccepted,
} from "@smallpen/local-package";
import { validateCommandArguments } from "../command-contract.mjs";
import { themeSettings } from "../design-output.mjs";
import { flag, option, options, withoutOptions } from "../lib/args.mjs";
import { printJson } from "../lib/output.mjs";
import { renderReport } from "../lib/validate.mjs";
import { tokenWorkspace } from "../lib/workspace.mjs";

const CHECK_HELP = `SmallPen check
Check a package's HTML, tokens.css and rules; accept what passes, reject what fails
Usage: smallpen check <package> [--revert [--file PATH]...] [--render [--page P [--platform X]] [--component C [--variant V]] [--theme G/O]...] [--draft FILE|- [--draft-name NAME]] [--json] [--help]
Prints one line per problem: file:line:column severity code message, with the fix.
Every passing check (and every App save) is the accepted version. When files
have errors, the changed files that keep the package valid are accepted and
the files with errors are rejected (listed as "rejected PATH"). --revert puts
the rejected files back to the accepted version and removes rejected new
files; --file PATH limits that to the files you changed (several agents can
edit at once). --render then lays out and draws the pages and components and
adds text overflow, bounds, overlap and contrast problems, by element name.
A copied package has no accepted version until its first passing check.
--render checks the default theme options (or --theme); --all-themes checks
every combination of options. Errors exit with code 1; warnings and
rendering problems do not.
--draft FILE checks a page kept outside the package (a drafts/ folder beside
it, or - for standard input) with the package's Tokens and components: its
own problems only, never accepted or remembered; view and export draw it.`;

// check is also the gate for an agent's direct edits: a passing check
// accepts the files; with errors, the changed files that keep the package
// valid are accepted and the ones with errors are rejected. --revert puts the
// rejected files (or only those named by --file) back to the accepted version.
// The rendering checks of check --render: under the default theme options,
// --theme ones, or every combination (--all-themes), issues saying which.
async function renderChecks(root, pass, allThemes) {
  if (!allThemes) return renderReport(root, ["validate", root, ...pass]);
  const groups = themeSettings(await tokenWorkspace(root, ["check", root])).groups ?? [];
  let combos = [[]];
  for (const group of groups) combos = combos.flatMap((combo) => group.options.map((option) => [...combo, option]));
  const runs = [];
  for (const combo of combos)
    runs.push({ combo, report: await renderReport(root, ["validate", root, ...withoutOptions(pass, [], ["--theme"]), ...combo.flatMap((theme) => ["--theme", theme])]) });
  const label = (combo) => combo.join(" + ") || "defaults";
  return {
    ...runs[0].report,
    issueCount: runs.reduce((sum, run) => sum + (run.report.issueCount ?? 0), 0),
    issues: runs.flatMap(({ combo, report }) => (report.issues ?? []).map((issue) => ({ ...issue, themes: label(combo) }))),
    page: { hasMore: runs.some(({ report }) => report.page?.hasMore), total: runs.reduce((sum, run) => sum + (run.report.page?.total ?? 0), 0), offset: 0, limit: runs[0].report.page?.limit ?? 20 },
    combinations: combos.map(label),
    coverage: { ...runs[0].report.coverage, targetCount: runs.reduce((sum, run) => sum + (run.report.coverage?.targetCount ?? 0), 0) },
  };
}

// Each line names the page version or variant, then the element.
function renderIssueLines(render, again) {
  return [
    ...(render?.issues ?? []).map((issue) => {
      const place = [issue.themes ? `[${issue.themes}] ${issue.target ?? ""}`.trim() : issue.target, issue.where].filter(Boolean).join(": ");
      const examples = issue.examples?.length ? ` For example ${issue.examples.join("; ")}.` : "";
      // Repeats folded into this line, by name.
      const also = issue.alsoAt?.length ? ` Also at: ${issue.alsoAt.join("; ")}.` : "";
      return `render ${place ? `${place} ` : ""}${issue.code} ${issue.message ?? ""}${examples}${also}`.replace(/\s+/g, " ").trim();
    }),
    ...(render?.page?.hasMore
      ? [`${render.issues.length} of ${render.page.total} rendering problems shown; next: ${again} --offset ${render.page.offset + render.page.limit}${render.page.limit < 100 ? " --limit 100" : ""}`]
      : []),
  ].join("\n");
}

// ", 2 rendering problems under light (defaults; …)" for the summary line.
function renderCountText(render, args) {
  if (!render || render.skipped) return "";
  const problems = render.issueCount ?? 0;
  // Which theme options the render used: the defaults unless --theme or
  // --all-themes says otherwise.
  const checkedUnder = render.combinations
    ? ` under ${render.combinations.length} theme combination${render.combinations.length === 1 ? "" : "s"}`
    : render.selection?.themes?.length ? ` under ${render.selection.themes.join(" + ")}${flag(args, "--theme") ? "" : " (defaults; --all-themes checks every combination)"}` : "";
  return `, ${problems} rendering problem${problems === 1 ? "" : "s"}${checkedUnder}`;
}

// --- Drafts ----------------------------------------------------------------

// A draft is a page kept outside the package for review: a file such as
// drafts/Login.html beside the package, or text on standard input (--draft -).
// view, export and check draw it with the package's Tokens and components as
// one more page; the package never holds it: no revision, no changes, no
// accepted version. A draft that reads well becomes a page by moving its file
// into pages/.
const DRAFT_PLATFORM = /\.(mobile|tablet)$/;

async function readStandardInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function prepareDraft(packagePath, args) {
  const source = option(args, "--draft");
  if (source === undefined) return undefined;
  let text;
  let name;
  if (source === "-") {
    text = await readStandardInput();
    name = option(args, "--draft-name") ?? "Draft";
  } else {
    if (option(args, "--draft-name") !== undefined) {
      throw new SmallPenError("conflicting_draft_name", "--draft-name names a draft read from standard input; a draft file is named by its file name");
    }
    if (!/\.html$/i.test(source)) {
      throw new SmallPenError("invalid_draft", "A draft is a page file: NAME.html, or NAME.mobile.html for its mobile version");
    }
    try {
      text = await readFile(resolve(source), "utf8");
    } catch (error) {
      throw new SmallPenError("missing_draft", `Unable to read the draft: ${error.message}`);
    }
    name = basename(source).replace(/\.html$/i, "");
  }
  if (!name.trim() || /[\\/]/.test(name)) {
    throw new SmallPenError("invalid_draft_name", "A draft is named by one page name, without /");
  }
  let root;
  try {
    root = await realpath(resolve(packagePath));
  } catch (error) {
    throw new SmallPenError("invalid_package_path", `Unable to open Package: ${error.message}`);
  }
  const path = `pages/${name}.html`;
  try {
    await lstat(join(root, path));
    throw new SmallPenError("draft_name_taken", `${path} is a page of the package; give the draft another name`);
  } catch (error) {
    if (error instanceof SmallPenError) throw error;
  }
  return {
    root,
    path,
    file: source === "-" ? "<stdin>" : source,
    page: name.replace(DRAFT_PLATFORM, ""),
    platform: DRAFT_PLATFORM.exec(name)?.[1],
    // Its stylesheet is the package's tokens.css, wherever the draft is kept.
    bytes: Buffer.from(text.replace(/(<link\b[^>]*\bhref\s*=\s*["'])[^"']*tokens\.css(["'])/gi, "$1../tokens.css$2")),
  };
}

// The package's check with the draft as one more page; the draft's problems
// name the draft's own file.
async function checkDraft(draft) {
  const files = await readPackageFiles(draft.root);
  files.set(draft.path, draft.bytes);
  const result = await checkPackageFiles(files, {
    locator: draft.root,
    inspectMedia: (bytes) => {
      try {
        const info = inspectMediaBytes(bytes);
        return { mimeType: info.mimeType, width: info.width, height: info.height };
      } catch {
        return undefined;
      }
    },
  });
  // The draft's own problems; the package's are counted, not listed: a draft
  // review is about the draft.
  const issues = result.issues
    .filter((issue) => issue.file === draft.path)
    .map((issue) => ({ ...issue, file: draft.file }));
  return {
    issues,
    draftErrors: issues.filter((issue) => issue.severity === "error").length,
    packageErrors: result.issues.filter((issue) => issue.file !== draft.path && issue.severity === "error").length,
    warnings: issues.filter((issue) => issue.severity !== "error").length,
  };
}

function draftLabel(draft) {
  return { file: draft.file, page: draft.page, ...(draft.platform ? { platform: draft.platform } : {}) };
}

function printDraftCheck(draft, checked, render, args) {
  const ok = checked.draftErrors === 0 && checked.packageErrors === 0;
  if (flag(args, "--json")) {
    printJson({
      ok,
      draft: draftLabel(draft),
      errors: checked.draftErrors + checked.packageErrors,
      warnings: checked.warnings,
      issues: checked.issues,
      ...(render ? { render: render.skipped ? render : Object.fromEntries(Object.entries(render).filter(([key]) => !["revision", "productRevision", "outputBytes"].includes(key))) } : {}),
    });
  } else {
    const lines = checked.issues.length ? `${formatIssues(checked.issues)}\n` : "";
    const renderLines = renderIssueLines(render, `smallpen check ${draft.root} --draft ${draft.file} --render`);
    const counts = `${checked.draftErrors + checked.packageErrors} error${checked.draftErrors + checked.packageErrors === 1 ? "" : "s"}, ${checked.warnings} warning${checked.warnings === 1 ? "" : "s"}`;
    const packageNote = checked.packageErrors ? `The package itself has ${checked.packageErrors} error${checked.packageErrors === 1 ? "" : "s"}: fix them first (smallpen check ${draft.root}).\n` : "";
    process.stdout.write(`${lines}${renderLines ? `${renderLines}\n` : ""}${render?.skipped ? `render skipped: ${render.skipped}\n` : ""}${packageNote}${ok ? "ok" : "failed"}: draft ${draft.page}${draft.platform ? ` (${draft.platform})` : ""}: ${counts}${renderCountText(render, args)}; nothing was written to the package\n`);
  }
  if (!ok) process.exitCode = 1;
  return ok;
}

// view and export of a draft: check it, lay it over the package, and name
// it as the page to look at.
export async function draftArgs(packagePath, args) {
  const draft = await prepareDraft(packagePath, args);
  if (!draft) return { args };
  const checked = await checkDraft(draft);
  if (checked.draftErrors || checked.packageErrors) {
    printDraftCheck(draft, checked, undefined, args);
    return { stop: true };
  }
  await overlayDraft(draft.root, draft);
  return {
    draft,
    args: [
      ...withoutOptions(args, [], ["--draft", "--draft-name"]),
      "--page",
      draft.page,
      ...(draft.platform ? ["--platform", draft.platform] : []),
    ],
  };
}

// A draft is not a revision of the package: replies say which draft they show.
export function withDraft(value, draft) {
  if (!draft || !value || typeof value !== "object") return value;
  const { revision: _revision, productRevision: _productRevision, ...rest } = value;
  return { draft: draftLabel(draft), ...rest };
}

export async function checkCommand(args) {
  if (flag(args, "--help")) {
    process.stdout.write(`${CHECK_HELP}\n`);
    return;
  }
  const packagePath = args[1];
  if (!packagePath || packagePath.startsWith("--")) throw new SmallPenError("missing_package", "check needs a package path", { usage: "smallpen check <package> [--revert] [--render] [--json]" });
  args = validateCommandArguments("check", args);
  const draft = await prepareDraft(packagePath, args);
  if (draft) {
    // A draft is checked, never accepted: the gate and the history are the
    // package's.
    const checked = await checkDraft(draft);
    let render;
    if (flag(args, "--render")) {
      if (checked.draftErrors || checked.packageErrors) render = { skipped: "The files have errors; fix them before rendering" };
      else {
        await overlayDraft(draft.root, draft);
        const pass = [
          ...withoutOptions(args.slice(2), ["--render", "--json", "--all-themes"], ["--draft", "--draft-name", "--page", "--platform"]),
          "--page", draft.page,
          ...(draft.platform ? ["--platform", draft.platform] : []),
        ];
        render = await renderChecks(draft.root, pass, flag(args, "--all-themes"));
      }
    }
    printDraftCheck(draft, checked, render, args);
    return;
  }
  let root;
  try {
    root = await realpath(resolve(packagePath));
  } catch (error) {
    throw new SmallPenError("invalid_package_path", `Unable to open Package: ${error.message}`);
  }
  const checkOptions = {
    locator: root,
    inspectMedia: (bytes) => {
      try {
        const info = inspectMediaBytes(bytes);
        return { mimeType: info.mimeType, width: info.width, height: info.height };
      } catch {
        return undefined;
      }
    },
  };
  const checkFiles = (files) => checkPackageFiles(files, checkOptions);
  let files = await readPackageFiles(root);
  let result = await checkFiles(files);
  const accepted = await readAccepted(root);
  const only = options(args, "--file").map((path) => path.replace(/^\.\//, ""));
  let gate;
  let reverted;
  if (!result.ok && accepted) {
    gate = await gateFiles(root, accepted, files, checkFiles);
    if (flag(args, "--revert")) {
      // Under the write lock, against the files as they are now.
      reverted = await withPackageWriteLock(root, async () => {
        const current = await readPackageFiles(root);
        const now = await gateFiles(root, accepted, current, checkFiles);
        const paths = now.rejected.map(({ path }) => path).filter((path) => !only.length || only.includes(path));
        return revertFiles(root, accepted, paths);
      });
      files = await readPackageFiles(root);
      result = await checkFiles(files);
      gate = await gateFiles(root, accepted, files, checkFiles);
    }
  }
  // The revision of these files, as every other command reports it, and
  // remembered so `changes --since` can start from what was checked.
  const revision = result.ok ? await rememberPackageFiles(root, files) : undefined;
  // What passes is accepted: the whole package, or the changes that keep it
  // valid when other files have errors.
  let acceptedChanges = [];
  try {
    if (result.ok) {
      acceptedChanges = accepted ? changedPaths(accepted, files) : [];
      await writeAccepted(root, files);
    } else if (gate?.accepted.length) {
      acceptedChanges = gate.accepted;
      await writeAccepted(root, gate.candidate);
    }
  } catch (error) {
    process.emitWarning(`The accepted version was not updated: ${error.message}`, { code: "SMALLPEN_ACCEPTED_VERSION_WRITE_FAILED" });
  }
  const rejected = result.ok ? [] : (gate?.rejected ?? []);
  // With rejected files, the accepted version (the good changes kept) has a
  // revision of its own: changes --since can start from it.
  const acceptedRevision = !result.ok && gate?.candidate ? await rememberPackageFiles(root, gate.candidate) : undefined;
  // --render draws what the files describe; it needs files that read.
  let render;
  if (flag(args, "--render")) {
    const pass = withoutOptions(args.slice(2), ["--render", "--json", "--revert", "--all-themes"], ["--file"]);
    if (!result.ok) render = { skipped: "The files have errors; fix them before rendering" };
    else render = await renderChecks(root, pass, flag(args, "--all-themes"));
  }
  // Rendering problems are reported for the agent to look at; only file
  // and rule errors fail the check.
  const ok = result.ok;
  const revertArgv = ["check", root, "--revert"];
  const gateReply = {
    ...(acceptedChanges.length ? { accepted: acceptedChanges } : {}),
    ...(rejected.length
      ? {
          rejected: rejected.map(({ path, change, issues }) => ({
            path,
            change,
            errors: issues.length,
            issues: issues.map(({ causedBy: _causedBy, details: _details, ...issue }) => issue),
            ...(issues.some((issue) => issue.causedBy) ? { breaks: [...new Set(issues.map((issue) => issue.file).filter(Boolean))] } : {}),
          })),
          revert: {
            argv: revertArgv,
            note: "Puts the rejected files back to the last accepted version; add --file PATH to revert only the files you changed.",
          },
        }
      : {}),
    ...(reverted?.length ? { reverted } : {}),
    ...(!result.ok && !accepted ? { note: "No accepted version yet: nothing to revert to. Fix the errors; the first passing check is accepted." } : {}),
  };
  if (flag(args, "--json")) {
    printJson({
      ok,
      errors: result.errors,
      warnings: result.warnings,
      // With rejected files, the counts are of the accepted version, as the
      // text says.
      summary: rejected.length && gate?.summary ? gate.summary : result.summary,
      ...(revision ? { revision } : {}),
      ...(acceptedRevision ? { acceptedRevision } : {}),
      issues: result.issues,
      ...(Object.keys(gateReply).length ? { gate: { ...gateReply, ...(rejected.length && gate?.summary ? { acceptedSummary: gate.summary } : {}) } } : {}),
      ...(render
        ? {
            render: render.skipped
              ? render
              : Object.fromEntries(Object.entries(render).filter(([key]) => !["revision", "productRevision", "outputBytes"].includes(key))),
          }
        : {}),
    });
  } else {
    const issueKey = (issue) => `${issue.file}\0${issue.line}\0${issue.column}\0${issue.code}\0${issue.message}`;
    // An error that another file's change causes says so on its own line,
    // without a "did you mean" that would send the fix to the wrong file.
    const causes = new Map();
    for (const entry of rejected)
      for (const issue of entry.issues)
        if (issue.causedBy && issue.file !== issue.causedBy) causes.set(issueKey(issue), entry);
    const shown = result.issues.map((issue) => {
      const cause = causes.get(issueKey(issue));
      if (!cause) return issue;
      const message = issue.message.replace(/; (did you mean|Tokens like it|parts:).*$/, "");
      return { ...issue, message: `${message} ← caused by the change to ${cause.path} (${cause.change}), which this check rejected; check --revert puts it back` };
    });
    const lines = shown.length ? `${formatIssues(shown)}\n` : "";
    const shownIssues = new Set(result.issues.map(issueKey));
    const gateLines = [
      ...(reverted ?? []).map(({ path, action }) => `reverted ${path} (${action === "removed" ? "removed: it was new" : "restored the accepted version"})`),
      ...rejected.flatMap(({ path, change, issues }) => {
        const elsewhere = issues.some((issue) => issue.causedBy)
          ? ` in ${[...new Set(issues.map((issue) => issue.file).filter(Boolean))].join(", ")}`
          : "";
        // Errors that show only once the other rejected files go back
        // (a page using a Token from a rejected tokens.css) are listed here.
        const unseen = issues.filter((issue) => !shownIssues.has(issueKey(issue)));
        // A component file whose component got another name: say so, since
        // the copies still use the old one.
        const names = (text) => [...String(text ?? "").matchAll(/<sp-component\s[^>]*name="([^"]+)"/g)].map((match) => match[1]);
        const before = path.startsWith("components/") && accepted ? names(accepted.text.get(path)) : [];
        const after = path.startsWith("components/") ? names(files.get(path)) : [];
        const gone = before.filter((name) => !after.includes(name));
        const came = after.filter((name) => !before.includes(name));
        const elsewhereNamed = (name) => [...files.keys()].find((other) => other !== path && other.startsWith("components/") && names(files.get(other)).includes(name));
        const taken = came.length === 1 ? elsewhereNamed(came[0]) : undefined;
        const renamed = gone.length === 1 && came.length === 1
          ? taken
            ? `; it renames ${gone[0]} to ${came[0]}, which ${taken} already defines: pick another name`
            : `; it renames ${gone[0]} to ${came[0]}: write component="${came[0]}" in the copies, or keep the name`
          : gone.length && change !== "deleted" ? `; it no longer defines ${gone.join(", ")}, which copies still use` : "";
        return [
          `rejected ${path} (${change}): causes ${issues.length} error${issues.length === 1 ? "" : "s"}${elsewhere}${renamed}${unseen.length ? ", with the other rejected files put back:" : ""}`,
          ...(unseen.length ? formatIssues(unseen).split("\n").map((line) => `  ${line}`) : []),
        ];
      }),
      ...acceptedChanges.map((path) => `accepted ${path}${files.has(path) ? accepted?.text.has(path) || accepted?.assets.has(path) ? "" : " (added)" : " (deleted)"}`),
      ...(rejected.length ? [`Run smallpen check ${root} --revert to put the rejected files back to the last accepted version (--file PATH reverts only that file).`] : []),
      ...(gateReply.note ? [gateReply.note] : []),
    ].join("\n");
    const renderLines = renderIssueLines(render, `smallpen check ${root} --render`);
    const counts = `${result.errors} error${result.errors === 1 ? "" : "s"}, ${result.warnings} warning${result.warnings === 1 ? "" : "s"}`;
    const renderCount = renderCountText(render, args);
    // With rejected files, the counts are of what was accepted.
    const counted = rejected.length && gate?.summary ? gate.summary : result.summary;
    const scope = `${rejected.length && gate?.summary ? "accepted version: " : ""}${counted.pages} pages (${counted.pageVersions} versions), ${counted.components} components (${counted.variants} variants), ${counted.tokens} Tokens${counted.unusedTokens ? ` (${counted.unusedTokens} not used by any page or component; token list --unused names them)` : ""}`;
    // The revision changes --since starts from.
    const revisionLine = revision ? `revision ${revision}\n` : acceptedRevision ? `accepted revision ${acceptedRevision}\n` : "";
    process.stdout.write(`${lines}${gateLines ? `${gateLines}\n` : ""}${renderLines ? `${renderLines}\n` : ""}${render?.skipped ? `render skipped: ${render.skipped}\n` : ""}${ok ? "ok" : "failed"}: ${counts}${renderCount}; ${scope}\n${revisionLine}`);
  }
  if (!ok) process.exitCode = 1;
}
