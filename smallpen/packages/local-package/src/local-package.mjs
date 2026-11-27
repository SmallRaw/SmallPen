import { randomUUID } from "node:crypto";
import { fail, sha256Hex } from "@smallpen/core";
import { batchHistoryPath } from "./history-cache.mjs";
import { prepareFontFiles } from "./font-convert.mjs";
import { acquireWriteLock, lockTarget, openPackage, openPackageUnlocked, resolvePackageRoot } from "./local-package/lock.mjs";
import { recoverInterruptedCommit, removeAbandonedCommitFiles } from "./local-package/journal.mjs";
import { batchIdentityHash, batchOperationsHash, cachedBatchResult, currentRevisionReader, hashCanonical, readBatchLedger, recordedBatchReplay, serializeBatchLedger, writeBatchLedger } from "./local-package/ledger.mjs";
import { BATCH_HISTORY_LIMITS, UNREADABLE_BATCH_LEDGER } from "./local-package/constants.mjs";
import { applyOperationBatchLocked } from "./local-package/batch-apply.mjs";
export { BATCH_HISTORY_LIMITS } from "./local-package/constants.mjs";
export { openPackage } from "./local-package/lock.mjs";

// The committed batches, oldest first: what each changed, when, from which
// revision, and the inverse that restores the revision before it, when cached.
// The design stays unchanged; caches can migrate or expire on access.
// `smallpen changes` rebuilds an earlier revision from the retained records.
export async function readBatchHistory(locator) {
  const resolvedPackagePath = await resolvePackageRoot(await lockTarget(locator));
  let release;
  try { release = await acquireWriteLock(resolvedPackagePath); }
  catch (error) { if (error.code !== "package_not_writable") throw error; }
  try {
    if (release) await recoverInterruptedCommit(resolvedPackagePath);
    const ledger = await readBatchLedger(resolvedPackagePath, { migrate: Boolean(release) });
    if (ledger[UNREADABLE_BATCH_LEDGER])
      fail("batch_history_unavailable", "The history cannot be read; its original file is preserved", {
        ledgerPath: ledger[UNREADABLE_BATCH_LEDGER].path, ...BATCH_HISTORY_LIMITS,
      });
    return Object.entries(ledger)
    .map(([batchId, entry]) => ({
      affectedIds: entry?.result?.affectedIds ?? [],
      baseRevision: entry?.baseRevision,
      batchId,
      committedAt: entry?.committedAt,
      inverseBatch: entry?.result?.inverseBatch,
      ...(entry?.result?.history ? { history: entry.result.history } : {}),
      revision: entry?.revision ?? entry?.result?.revision,
      // CLI writes carry the intent that produced them; App edits do not.
      source: entry?.cliIntentHash ? "cli" : "app",
    }))
      .sort((left, right) => String(left.committedAt ?? "").localeCompare(String(right.committedAt ?? "")));
  } finally {
    await release?.();
  }
}

// Public replay check used by the CLI before stale-revision validation and
// before high-level commands rebuild a batch: a committed batch identity
// replays its recorded confirmation instead of failing or writing again.
export async function replayRecordedBatch(locator, batch, options = {}) {
  const packagePath = await lockTarget(locator);
  let release;
  try {
    release = await acquireWriteLock(packagePath);
  } catch (error) {
    // Nothing commits where this process cannot lock; read the ledger as is.
    if (error?.code !== "package_not_writable") throw error;
    const resolvedPackagePath = await resolvePackageRoot(packagePath);
    return recordedBatchReplay(
      await readBatchLedger(resolvedPackagePath, { migrate: false }),
      batch,
      currentRevisionReader(resolvedPackagePath),
      options,
    );
  }
  try {
    await recoverInterruptedCommit(packagePath);
    const resolvedPackagePath = await resolvePackageRoot(packagePath);
    return await recordedBatchReplay(
      await readBatchLedger(resolvedPackagePath),
      batch,
      currentRevisionReader(resolvedPackagePath),
      options,
    );
  } finally {
    await release();
  }
}

// `options.onCommitted(snapshot)` receives the Package as it stands right
// after this batch, read while the write lock is still held, so callers never
// mistake a later external write for their own commit.
// Runs `work` while holding the package write lock, so a rollback of an
// agent's files never interleaves with an App save.
export async function withPackageWriteLock(locator, work) {
  const packagePath = await lockTarget(locator);
  const release = await acquireWriteLock(packagePath);
  try {
    await recoverInterruptedCommit(packagePath);
    return await work(await resolvePackageRoot(packagePath));
  } finally {
    await release();
  }
}

export async function applyOperationBatch(locator, batch, options = {}) {
  const packagePath = await lockTarget(locator);
  const release = await acquireWriteLock(packagePath);
  try {
    await recoverInterruptedCommit(packagePath);
    const resolvedPackagePath = await resolvePackageRoot(packagePath);
    await removeAbandonedCommitFiles(resolvedPackagePath);
    const ledger = await readBatchLedger(resolvedPackagePath);
    let result = await recordedBatchReplay(
      ledger,
      batch,
      currentRevisionReader(resolvedPackagePath),
    );
    if (!result) {
      result = await applyOperationBatchLocked(
        resolvedPackagePath,
        batch,
        options.dependencies,
      );
      if (Array.isArray(batch?.operations)) {
        try {
          ledger[batch.batchId] = {
            baseRevision: batch.baseRevision,
            committedAt: new Date().toISOString(),
            identityHash: await batchIdentityHash(batch),
            operationsHash: await batchOperationsHash(batch),
            ...(batch.cliIntent ? { cliIntentHash: await hashCanonical(batch.cliIntent) } : {}),
            result,
            revision: result.revision,
          };
          let serialized;
          try {
            serialized = serializeBatchLedger(ledger, batch.batchId);
          } catch (error) {
            if (error.code !== "batch_history_entry_too_large") throw error;
            // Saving the design does not depend on auxiliary cache capacity.
            // Keep the small confirmation so a timeout retry cannot write twice.
            result = { ...result, history: {
              status: "partial", reason: "inverse_exceeds_capacity", replayRetained: true,
              ...error.details,
              message: "Design saved and retry receipt retained; the inverse exceeds the history cache capacity. Read the current design when an older revision cannot be reconstructed.",
            } };
            ledger[batch.batchId].result = cachedBatchResult(result, false);
            serialized = serializeBatchLedger(ledger, batch.batchId);
          }
          await writeBatchLedger(resolvedPackagePath, serialized, ledger[UNREADABLE_BATCH_LEDGER]);
        } catch (error) {
          // The canonical commit stands, but callers must know replay and
          // changes tracking were not recorded instead of assuming success.
          result = { ...result, history: { status: "unavailable", message: error.message,
            ledgerPath: await batchHistoryPath(resolvedPackagePath) } };
          process.emitWarning(`Design saved but batch history was not recorded: ${error.message}`, {
            code: "SMALLPEN_BATCH_LEDGER_WRITE_FAILED",
          });
        }
      }
    }
    if (options.onCommitted) {
      options.onCommitted(await openPackageUnlocked(resolvedPackagePath));
    }
    return result;
  } finally {
    await release();
  }
}

// Helper writes (media, fonts) get a fresh identity per call: the same
// intent can legitimately repeat (import, remove, import again).
function helperBatchId(kind, id) {
  return `${kind}_${String(id).slice(0, 120)}_${randomUUID()}`;
}

export async function importMedia(
  locator,
  { bytes, height, id, mimeType, name, path = "", width },
  options = {},
) {
  if (!(bytes instanceof Uint8Array)) {
    fail("invalid_media_blob", "Imported Media bytes must be a Uint8Array");
  }
  const before = await openPackage(locator);
  const entry = before.manifest.entries.assets[0] ?? "assets";
  const library = before.manifest.entries.assets[0]
    ? structuredClone(before.entries[entry])
    : { colors: [], fonts: [], id: "alib_design", media: [], typographies: [] };
  const existing = library.media.find((media) => media.id === id);
  if (existing) {
    fail("duplicate_media_id", `Media already exists: ${id}`, {
      descriptor: existing,
    });
  }
  const sha256 = await sha256Hex(bytes);
  const blob = `blobs/${sha256}`;
  const descriptor = {
    blob,
    byteLength: bytes.byteLength,
    height,
    id,
    mimeType,
    name,
    path,
    sha256,
    width,
  };
  library.media.push(descriptor);
  const result = await replaceAssetLibrary(
    locator,
    before,
    entry,
    library,
    helperBatchId("import", id),
    new Map([[blob, bytes]]),
    options,
  );
  return { descriptor, result };
}

export async function removeMedia(locator, mediaId, options = {}) {
  const before = await openPackage(locator);
  if (!before.manifest.entries.assets[0]) {
    fail("missing_media", `Media does not exist: ${mediaId}`);
  }
  const { entry, library } = assetLibraryForWrite(before);
  if (!library.media.some((media) => media.id === mediaId)) {
    fail("missing_media", `Media does not exist: ${mediaId}`);
  }
  library.media = library.media.filter((media) => media.id !== mediaId);
  return replaceAssetLibrary(
    locator,
    before,
    entry,
    library,
    helperBatchId("remove", mediaId),
    undefined,
    options,
  );
}

function assetLibraryForWrite(snapshot) {
  const entry = snapshot.manifest.entries.assets[0] ?? "assets";
  const library = snapshot.manifest.entries.assets[0]
    ? structuredClone(snapshot.entries[entry])
    : { colors: [], fonts: [], id: "alib_design", media: [], typographies: [] };
  return { entry, library };
}

async function replaceAssetLibrary(
  locator,
  before,
  entry,
  library,
  batchId,
  blobs,
  options,
) {
  return applyOperationBatch(
    locator,
    {
      baseRevision: before.revision,
      batchId,
      ...(blobs ? { blobs } : {}),
      operations: [
        {
          ...(before.manifest.entries.assets[0] ? {} : { entry }),
          library,
          type: "replace-asset-library",
        },
      ],
    },
    options,
  );
}

export async function importFontVariant(
  locator,
  { family, files, fontId, id, name, style, weight },
  options = {},
) {
  files = prepareFontFiles(Object.fromEntries(Object.values(files).map(file => [file.mimeType, file.bytes])));
  const before = await openPackage(locator);
  const { entry, library } = assetLibraryForWrite(before);
  let font = library.fonts.find((candidate) => candidate.id === fontId);
  if (font && font.family !== family) {
    fail("font_family_mismatch", `Font family does not match ${fontId}`);
  }
  if (!font) {
    font = { family, id: fontId, variants: [] };
    library.fonts.push(font);
  }
  if (
    font.variants.some(
      (variant) =>
        variant.id === id ||
        (variant.style === style && variant.weight === weight),
    )
  ) {
    fail(
      "duplicate_font_variant",
      `Font Variant already exists: ${fontId}/${style}-${weight}`,
    );
  }
  const blobs = new Map();
  const descriptors = {};
  for (const [format, { bytes, mimeType }] of Object.entries(files)) {
    if (!(bytes instanceof Uint8Array)) {
      fail("invalid_font_blob", `Imported Font ${format} must be a Uint8Array`);
    }
    const sha256 = await sha256Hex(bytes);
    const blob = `blobs/${sha256}`;
    blobs.set(blob, bytes);
    descriptors[format] = {
      blob,
      byteLength: bytes.byteLength,
      mimeType,
      sha256,
    };
  }
  if (!["ttf", "otf", "woff"].some((format) => descriptors[format])) {
    fail("unsupported_font_conversion", "Imported Font Variant must include TTF, OTF or WOFF");
  }
  const variant = { files: descriptors, id, name, style, weight };
  font.variants.push(variant);
  const result = await replaceAssetLibrary(
    locator,
    before,
    entry,
    library,
    helperBatchId("import", id),
    blobs,
    options,
  );
  return { result, variant };
}

export async function updateFontFamily(locator, fontId, family, options = {}) {
  const before = await openPackage(locator);
  const { entry, library } = assetLibraryForWrite(before);
  const font = library.fonts.find(({ id }) => id === fontId);
  if (!font) fail("missing_font", `Font does not exist: ${fontId}`);
  font.family = family;
  return replaceAssetLibrary(
    locator,
    before,
    entry,
    library,
    helperBatchId("update", fontId),
    undefined,
    options,
  );
}

export async function deleteFontFamily(locator, fontId, options = {}) {
  const before = await openPackage(locator);
  const { entry, library } = assetLibraryForWrite(before);
  const index = library.fonts.findIndex(({ id }) => id === fontId);
  if (index < 0) fail("missing_font", `Font does not exist: ${fontId}`);
  library.fonts.splice(index, 1);
  return replaceAssetLibrary(
    locator,
    before,
    entry,
    library,
    helperBatchId("delete", fontId),
    undefined,
    options,
  );
}

export async function deleteFontVariant(locator, fontVariantId, options = {}) {
  const before = await openPackage(locator);
  const { entry, library } = assetLibraryForWrite(before);
  const font = library.fonts.find((candidate) =>
    candidate.variants.some(({ id }) => id === fontVariantId),
  );
  if (!font) {
    fail("missing_font_variant", `Font Variant does not exist: ${fontVariantId}`);
  }
  font.variants = font.variants.filter(({ id }) => id !== fontVariantId);
  if (font.variants.length === 0) {
    library.fonts = library.fonts.filter(({ id }) => id !== font.id);
  }
  return replaceAssetLibrary(
    locator,
    before,
    entry,
    library,
    helperBatchId("delete", fontVariantId),
    undefined,
    options,
  );
}
