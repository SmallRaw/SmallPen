import { dirname, join } from "node:path";
import { encodePackage, fail, prepareOperationBatch, SmallPenError } from "@smallpen/core";
import { decodeSnapshot, forgetPackage, rememberCommittedState, rememberRevision, writeIdentity } from "../html-store.mjs";
import { acceptPackageFiles } from "../check-gate.mjs";
import { openPackageUnlocked } from "./lock.mjs";
import { commitCandidate, fileChanges, writeCandidate } from "./commit.mjs";
import { cleanup } from "./journal.mjs";

// A Product's set-active-token-themes may name its Foundation's themes; a
// caller that did not load the Foundation (the Web backend) gets it here.
async function themeSelectionDependencies(locator, before, batch, dependencies) {
  if (
    dependencies.foundation ||
    before.manifest.role !== "product" ||
    !batch?.operations?.some?.((operation) => operation?.type === "set-active-token-themes")
  ) {
    return dependencies;
  }
  const dependency = before.manifest.dependencies[0];
  try {
    const foundation = await openPackageUnlocked(join(dirname(locator), dependency.path));
    return foundation.manifest.packageId === dependency.packageId
      ? { ...dependencies, foundation }
      : dependencies;
  } catch (error) {
    if (error instanceof SmallPenError) return dependencies;
    throw error;
  }
}

// Asset facts for the files a snapshot's media and fonts write, by blob key.
function assetFactsByBlob(snapshot) {
  const facts = new Map();
  for (const entry of snapshot.manifest.entries.assets) {
    for (const media of snapshot.entries[entry].media) {
      facts.set(media.blob, { sha256: media.sha256, byteLength: media.byteLength, mimeType: media.mimeType, width: media.width, height: media.height });
    }
    for (const font of snapshot.entries[entry].fonts) {
      for (const variant of font.variants) {
        for (const file of Object.values(variant.files)) facts.set(file.blob, { sha256: file.sha256, byteLength: file.byteLength });
      }
    }
  }
  return facts;
}

// A write is computed and checked in memory first: the new state is
// encoded, decoded again and compared before any file changes. Only then is
// it committed to disk, and the process cache takes the new state as is.
export async function applyOperationBatchLocked(locator, batch, dependencies = {}) {
  const before = await openPackageUnlocked(locator);
  const blobWrites = batch.blobs ?? new Map();
  if (!(blobWrites instanceof Map)) {
    fail("invalid_blob_writes", "Operation Batch blobs must be a Map");
  }
  const blobs = before.blobs.clone ? before.blobs.clone() : new Map(before.blobs);
  for (const [entry, bytes] of blobWrites) blobs.set(entry, bytes);
  const prepared = await prepareOperationBatch(
    { ...before, blobs },
    batch,
    await themeSelectionDependencies(locator, before, batch, dependencies),
  );
  const assetFacts = assetFactsByBlob(prepared.snapshot);
  for (const entry of blobWrites.keys()) {
    if (!assetFacts.has(entry)) {
      fail(
        "unreferenced_blob_write",
        `Operation Batch binary blob is not referenced: ${entry}`,
      );
    }
  }
  if (
    prepared.result.changedFiles.length === 0 &&
    prepared.result.deletedFiles.length === 0
  ) {
    return { ...prepared.result, changedFiles: [], deletedFiles: [] };
  }
  // The snapshot is written as canonical HTML files. Content the format
  // cannot hold fails here, before anything is written.
  let encoded;
  try {
    encoded = encodePackage({
      ...prepared.snapshot,
      blobs,
      runtime: prepared.snapshot.runtime ?? before.runtime,
    });
  } catch (error) {
    if (error instanceof SmallPenError) throw error;
    fail(error.code ?? "unsupported_in_html_format", error.message, error.details);
  }
  const beforeCanonical = encodePackage(before);
  const { writes, deletes, files: afterText } = fileChanges(before.files, beforeCanonical.files, encoded.files);
  // Assets: copy bytes only for new or changed files; delete only assets
  // the package referenced before and no longer does.
  const afterAssets = new Map();
  const loadedBlobs = [];
  for (const [path, blob] of encoded.assets) {
    const facts = assetFacts.get(blob);
    afterAssets.set(path, facts);
    if (before.assets?.get(path)?.sha256 === facts.sha256) continue;
    const bytes = blobs.get(blob);
    if (!bytes) fail("missing_media_blob", `The bytes for ${path} are missing`, { path });
    writes.set(path, bytes);
    loadedBlobs.push([blob, bytes]);
  }
  for (const [path, facts] of before.assets ?? []) {
    if (afterAssets.has(path)) continue;
    if (beforeCanonical.assets.has(path)) deletes.push(path);
    else afterAssets.set(path, facts);
  }
  const { state, snapshot: checked } = await decodeSnapshot(locator, afterText, afterAssets, {
    identity: encoded.identity,
    loadedBlobs,
  });
  const revision = checked.revision;
  // The undo batch starts from the files just written, whose revision is
  // the hash of those files, not of the in-memory model.
  const result = {
    ...prepared.result,
    revision,
    changedFiles: [...writes.keys()].sort(),
    deletedFiles: deletes.sort(),
    ...(prepared.result.inverseBatch && {
      inverseBatch: {
        ...prepared.result.inverseBatch,
        baseRevision: revision,
        operations: withFileEntryKeys(prepared.result.inverseBatch.operations, prepared.snapshot, checked),
      },
    }),
  };
  if (writes.size === 0 && deletes.length === 0) return { ...result, revision: before.revision };

  const transaction = await writeCandidate(before.locator, writes, deletes);
  try {
    await commitCandidate(
      before.locator,
      transaction.candidatePath,
      transaction.transactionPath,
    );
  } catch (error) {
    await cleanup([transaction.transactionPath]);
    forgetPackage(before.locator);
    throw error;
  }
  const packageId = before.manifest.packageId;
  // What the App saved is valid by construction: it becomes the accepted
  // version the check gate rolls rejected agent edits back to.
  try {
    await acceptPackageFiles(before.locator);
  } catch (error) {
    process.emitWarning(`Design saved but the accepted version was not updated: ${error.message}`, {
      code: "SMALLPEN_ACCEPTED_VERSION_WRITE_FAILED",
    });
  }
  try {
    await rememberCommittedState(before.locator, state, afterText, afterAssets);
    await writeIdentity(before.locator, packageId, encoded.identity);
    await rememberRevision(before.locator, packageId, revision, afterText, afterAssets);
  } catch (error) {
    forgetPackage(before.locator);
    process.emitWarning(`Design saved but its caches were not updated: ${error.message}`, {
      code: "SMALLPEN_IDENTITY_CACHE_WRITE_FAILED",
    });
  }
  return result;
}

// An Operation that creates an entry names it the way the in-memory model
// does (components/x.json); read back from the files the same entry has the
// file's key (components/x.html). Undo Operations must name the entries the
// next read will have, so this maps each new key to its file key: screens by
// id, component files by the components they hold, a Package's only Token or
// asset library by being the only one.
function withFileEntryKeys(operations, memory, files) {
  const renames = new Map();
  for (const kind of Object.keys(memory.manifest.entries)) {
    const fileKeys = files.manifest.entries[kind] ?? [];
    const added = memory.manifest.entries[kind].filter((key) => !fileKeys.includes(key));
    if (!added.length) continue;
    const spare = fileKeys.filter((key) => !memory.manifest.entries[kind].includes(key));
    const idsOf = (value) => new Set(
      kind === "components" ? (value?.componentSets ?? [value]).map((item) => item?.id) : [value?.id],
    );
    for (const key of added) {
      if (fileKeys.length === 1 && memory.manifest.entries[kind].length === 1) {
        renames.set(key, fileKeys[0]);
        continue;
      }
      const ids = idsOf(memory.entries[key]);
      const match = spare.find((candidate) => [...idsOf(files.entries[candidate])].some((id) => id !== undefined && ids.has(id)));
      if (match) renames.set(key, match);
    }
  }
  if (!renames.size) return operations;
  return operations.map((operation) => (renames.has(operation.entry) ? { ...operation, entry: renames.get(operation.entry) } : operation));
}
