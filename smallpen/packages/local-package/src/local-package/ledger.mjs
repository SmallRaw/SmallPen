import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { canonicalJSON, checkOperationShape, fail, sha256Hex } from "@smallpen/core";
import { readRegularFile, syncDirectory, writeFileDurable } from "../fs-utils.mjs";
import { batchHistoryPath, HISTORY_CACHE_IDLE_MS } from "../history-cache.mjs";
import { MAX_BATCH_LEDGER_BYTES, MAX_BATCH_LEDGER_ENTRIES, UNREADABLE_BATCH_LEDGER } from "./constants.mjs";
import { cleanup } from "./journal.mjs";
import { openPackageUnlocked } from "./lock.mjs";

// The ledger is a null-prototype map so batch IDs such as "__proto__" stay
// plain keys.
function emptyBatchLedger() {
  return Object.create(null);
}

async function readLedgerFile(path, { expire = true } = {}) {
  let parsed;
  try {
    const info = await lstat(path);
    if (expire && Date.now() - info.mtimeMs > HISTORY_CACHE_IDLE_MS) return emptyBatchLedger();
    parsed = JSON.parse(
      await readRegularFile(path, "utf8", {
        maxBytes: MAX_BATCH_LEDGER_BYTES,
      }),
    );
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    // Reads never erase evidence. A writer archives this exact file before
    // installing a fresh ledger; history reads report the unavailable window.
    process.emitWarning(
      `Unreadable SmallPen batch ledger retained at ${path}: ${error?.message ?? error}`,
      { code: "SMALLPEN_BATCH_LEDGER_UNREADABLE" },
    );
    return Object.assign(emptyBatchLedger(), { [UNREADABLE_BATCH_LEDGER]: { error, path } });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    process.emitWarning(`Malformed SmallPen batch ledger retained at ${path}`, {
      code: "SMALLPEN_BATCH_LEDGER_UNREADABLE",
    });
    return Object.assign(emptyBatchLedger(), { [UNREADABLE_BATCH_LEDGER]: { error: new Error("Invalid batch ledger object"), path } });
  }
  return Object.assign(emptyBatchLedger(), parsed);
}

// Called while the Package write lock is held.
export async function readBatchLedger(packagePath, { migrate = true } = {}) {
  const path = await batchHistoryPath(packagePath);
  if (migrate) {
    try { await pruneHistoryCache(path); }
    catch (error) {
      process.emitWarning(`History cache cleanup failed: ${error.message}`, { code: "SMALLPEN_HISTORY_CACHE_UNAVAILABLE" });
    }
  }
  return (await readLedgerFile(path)) ?? emptyBatchLedger();
}

async function moveHistoryFile(source, target) {
  const info = await lstat(source);
  if (!info.isFile() || info.isSymbolicLink())
    fail("invalid_batch_history", "History file must be a regular file", { path: source });
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await rename(source, target);
  await syncDirectory(dirname(target));
}

async function pruneHistoryCache(path) {
  let names;
  try { names = await readdir(dirname(path)); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  for (const name of names) {
    if (!/^batches\.json(?:\.unreadable-[0-9a-f-]+\.bak)?(?:\.[0-9a-f-]+\.tmp)?$/.test(name)) continue;
    const candidate = join(dirname(path), name);
    const info = await lstat(candidate).catch(error => { if (error.code === "ENOENT") return; throw error; });
    if (info?.isFile() && Date.now() - info.mtimeMs > HISTORY_CACHE_IDLE_MS) await rm(candidate);
  }
}

// Guidance carries the same inverse as inverseBatch. Store it once and
// restore the public reply when replaying, including records from older Apps.
export function cachedBatchResult(result, includeInverse = true) {
  const cached = { ...result };
  if (cached.inverseBatch && cached.guidance?.undo) {
    const { batch: _batch, ...args } = cached.guidance.undo.args ?? {};
    cached.guidance = { ...cached.guidance, undo: { ...cached.guidance.undo, args } };
  }
  if (!includeInverse) {
    delete cached.inverseBatch;
    if (cached.guidance) {
      const { undo: _undo, ...guidance } = cached.guidance;
      cached.guidance = guidance;
    }
  }
  return cached;
}

function replayBatchResult(result) {
  if (!result?.inverseBatch || !result.guidance?.undo) return result;
  return { ...result, guidance: { ...result.guidance, undo: {
    ...result.guidance.undo,
    args: { ...result.guidance.undo.args, batch: result.inverseBatch },
  } } };
}

export function serializeBatchLedger(ledger, newestBatchId) {
  const entries = Object.entries(ledger).filter(([id]) => id !== newestBatchId).sort(([, left], [, right]) =>
    String(left?.committedAt ?? "").localeCompare(
      String(right?.committedAt ?? ""),
    ),
  );
  // Even a clock adjustment or a future-dated imported record must not evict
  // the write being committed now.
  entries.push([newestBatchId, ledger[newestBatchId]]);
  // Keep a contiguous suffix of complete records. Count UTF-8 bytes of the
  // exact compact JSON that the bounded reader will open, including framing.
  const parts = [];
  let bytes = 3; // braces and final newline
  for (const [id, entry] of entries.reverse()) {
    const record = entry?.result ? { ...entry, result: cachedBatchResult(entry.result) } : entry;
    const part = `${JSON.stringify(id)}:${JSON.stringify(record)}`;
    const size = Buffer.byteLength(part, "utf8");
    if (id === newestBatchId && size + 3 > MAX_BATCH_LEDGER_BYTES)
      fail("batch_history_entry_too_large", "This batch's inverse exceeds the history cache capacity", {
        maxBytes: MAX_BATCH_LEDGER_BYTES, requiredBytes: size + 3,
      });
    if (parts.length >= MAX_BATCH_LEDGER_ENTRIES || bytes + size + (parts.length ? 1 : 0) > MAX_BATCH_LEDGER_BYTES) break;
    bytes += size + (parts.length ? 1 : 0);
    parts.unshift(part);
  }
  return `{${parts.join(",")}}\n`;
}

export async function writeBatchLedger(packagePath, serialized, unreadable) {
  const path = await batchHistoryPath(packagePath);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFileDurable(temporary, serialized, "utf8");
    if (unreadable) {
      const recoveryPath = `${path}.unreadable-${randomUUID()}.bak`;
      await moveHistoryFile(unreadable.path, recoveryPath);
      process.emitWarning(`Previous SmallPen batch ledger preserved at ${recoveryPath}`, {
        code: "SMALLPEN_BATCH_LEDGER_RECOVERED", detail: recoveryPath,
      });
    }
    await rename(temporary, path);
    await syncDirectory(dirname(path));
  } finally {
    await cleanup([temporary]);
  }
}

export function hashCanonical(value) {
  return sha256Hex(new TextEncoder().encode(canonicalJSON(value)));
}

// A batch identity is its ID plus everything it was prepared against: the
// same operations at another base revision are a different intent.
export function batchIdentityHash(batch) {
  return hashCanonical({
    baseRevision: batch.baseRevision ?? null,
    operations: batch.operations,
    ...(batch.cliIntent ? { cliIntent: batch.cliIntent } : {}),
  });
}

export function batchOperationsHash(batch) {
  return hashCanonical({ operations: batch.operations });
}

// SP-039/040: a machine-local cached ledger gives the public CLI stable
// idempotency. A recorded batch ID replays only while its effect is the
// current state, so a replay never writes twice and never reports a
// revision other than the current one as success:
// - current revision is the recorded result: return the recorded
//   confirmation with alreadyApplied:true and write nothing;
// - current revision is the batch's base again (the effect was undone):
//   apply it as a new write;
// - otherwise later writes moved the Package on: fail batch_superseded.
// `options.rebuilt` marks a batch a high-level command rebuilt from the
// current revision with the caller's --batch-id: a retry of the same command
// after success carries the same operations on top of the recorded result.
export async function recordedBatchReplay(ledger, batch, readRevision, options = {}) {
  const batchId = batch?.batchId;
  if (typeof batchId !== "string" || !Object.hasOwn(ledger, batchId)) {
    return undefined;
  }
  const recorded = ledger[batchId];
  if (!recorded || typeof recorded !== "object") return undefined;
  const operationsHash = await batchOperationsHash(batch);
  const sameBatch = recorded.identityHash === (await batchIdentityHash(batch));
  const sameCommandRetry =
    typeof recorded.identityHash === "string" &&
    options.rebuilt === true &&
    (recorded.operationsHash === operationsHash ||
      (batch.cliIntent && recorded.cliIntentHash === await hashCanonical(batch.cliIntent))) &&
    typeof batch.baseRevision === "string";
  if (!sameBatch && !sameCommandRetry) {
    fail(
      "batch_id_conflict",
      "Batch ID was already committed with a different base revision or operations",
      {
        batchId,
        committedRevision: recorded.revision,
        correction:
          "A batchId names one committed intent. Retrying it replays only the identical batch (same baseRevision and operations, or the same high-level command input); for any other change pick a new unique batchId.",
      },
    );
  }
  const currentRevision = await readRevision();
  if (currentRevision === recorded.revision) {
    batch.operations.forEach(checkOperationShape);
    return { ...replayBatchResult(recorded.result), alreadyApplied: true };
  }
  if (
    (sameBatch && currentRevision === batch.baseRevision) ||
    (sameCommandRetry && recorded.baseRevision === currentRevision && batch.baseRevision === currentRevision)
  ) return undefined;
  fail(
    "batch_superseded",
    "Batch ID was already committed, and later writes changed the Package",
    {
      batchId,
      committedRevision: recorded.revision,
      currentRevision,
      correction:
        "Do not resend this batch. Read the Package at currentRevision, check whether the intent still holds, and build any further change against currentRevision with a new unique batchId.",
    },
  );
}

export function currentRevisionReader(packagePath) {
  return async () => (await openPackageUnlocked(packagePath)).revision;
}
