import { randomUUID } from "node:crypto";
import { copyFile, link, lstat, mkdir, mkdtemp, open, readdir, readlink, rename, rm, symlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fail } from "@smallpen/core";
import { isWithinRoot, pathExists, syncDirectory, writeFileDurable } from "../fs-utils.mjs";
import { cleanup, commitJournalPath } from "./journal.mjs";

async function copyFileDurable(source, target, flags = 0) {
  await copyFile(source, target, flags);
  const handle = await open(target, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Builds the candidate Package from hard links to the live files instead of
// copying every byte. A linked file already sits on stable storage, so only
// new directory entries need a sync. This is safe with the commit journal:
// commits never write through a link (changed files are unlinked and written
// as new inodes), recovery only renames whole directories, and removing the
// backup or transaction directory only drops one link to each shared inode.
// File systems without hard links fall back to a synced copy.
async function linkPackageTree(source, target, directories) {
  await mkdir(target);
  directories.add(target);
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) {
      await linkPackageTree(from, to, directories);
    } else if (entry.isSymbolicLink()) {
      await symlink(await readlink(from), to);
    } else if (entry.isFile()) {
      try {
        await link(from, to);
      } catch (error) {
        if (
          !["EPERM", "EXDEV", "ENOTSUP", "EMLINK", "EACCES", "ENOSYS"].includes(
            error?.code,
          )
        ) {
          throw error;
        }
        await copyFileDurable(from, to);
      }
    }
  }
}

// Stray symlinks in a Package are carried into the candidate unchanged, so a
// write must never pass through one: a symlinked directory would make the
// commit delete and write files outside the Package before validation
// rejects the candidate.
async function assertNoSymlinkAncestors(candidatePath, entry) {
  let current = candidatePath;
  for (const segment of entry.split("/").slice(0, -1)) {
    current = join(current, segment);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      fail(
        "invalid_entry_path",
        `Package entry passes through a symlink or file: ${entry}`,
        { entry },
      );
    }
  }
}

export async function writeCandidate(originalPath, writes, deletes) {
  const transactionPath = await mkdtemp(
    join(dirname(originalPath), `.${basename(originalPath)}.transaction-`),
  );
  const candidatePath = join(transactionPath, "candidate.smallpen");
  try {
    const directories = new Set([transactionPath]);
    await linkPackageTree(originalPath, candidatePath, directories);
    // Changed files are always written as new inodes: unlink the shared
    // hard link first so the live Package is never modified in place.
    for (const [entry, data] of writes) {
      const target = resolve(candidatePath, entry);
      if (!isWithinRoot(candidatePath, target)) {
        fail("invalid_entry_path", `Changed file escapes the Package: ${entry}`);
      }
      await assertNoSymlinkAncestors(candidatePath, entry);
      await rm(target, { force: true });
      await mkdir(dirname(target), { recursive: true });
      directories.add(dirname(target));
      await writeFileDurable(target, data, typeof data === "string" ? "utf8" : undefined);
    }
    for (const entry of deletes) {
      const target = resolve(candidatePath, entry);
      if (!isWithinRoot(candidatePath, target)) {
        fail("invalid_entry_path", `Deleted file escapes the Package: ${entry}`);
      }
      await assertNoSymlinkAncestors(candidatePath, entry);
      await rm(target, { force: true });
      directories.add(dirname(target));
    }
    for (const directory of directories) {
      if (await pathExists(directory)) await syncDirectory(directory);
    }
    return { candidatePath, transactionPath };
  } catch (error) {
    await cleanup([transactionPath]);
    throw error;
  }
}

function sameBytes(left, right) {
  if (left === undefined || right === undefined) return left === right;
  const a = typeof left === "string" ? Buffer.from(left) : Buffer.from(left);
  const b = typeof right === "string" ? Buffer.from(right) : Buffer.from(right);
  return Buffer.compare(a, b) === 0;
}

// Only files whose meaning changed are written: a file is rewritten when
// its canonical form before and after the write differ, so untouched files
// keep their author's formatting. Files the format does not own (notes,
// unknown files) are never deleted. Returns the writes, the deletions and
// the resulting files.
export function fileChanges(diskFiles, beforeCanonical, afterCanonical) {
  const writes = new Map();
  for (const [path, content] of afterCanonical) {
    if (sameBytes(beforeCanonical.get(path), content) && diskFiles.has(path)) continue;
    if (sameBytes(diskFiles.get(path), content)) continue;
    writes.set(path, typeof content === "string" ? Buffer.from(content) : content);
  }
  const deletes = [...beforeCanonical.keys()].filter((path) => !afterCanonical.has(path) && diskFiles.has(path));
  const result = new Map(diskFiles);
  for (const path of deletes) result.delete(path);
  for (const [path, bytes] of writes) result.set(path, bytes);
  return { writes, deletes, files: result };
}

export async function commitCandidate(originalPath, candidatePath, transactionPath) {
  const backupPath = join(
    dirname(originalPath),
    `.${basename(originalPath)}.backup-${randomUUID()}`,
  );
  const journalPath = commitJournalPath(originalPath);
  const journalTemporary = `${journalPath}.${randomUUID()}.tmp`;
  const parent = dirname(originalPath);
  try {
    await writeFileDurable(
      journalTemporary,
      JSON.stringify({ backupPath, candidatePath, transactionPath }),
    );
    await rename(journalTemporary, journalPath);
    await syncDirectory(parent);
  } catch (error) {
    await cleanup([journalTemporary]);
    throw error;
  }
  await rename(originalPath, backupPath);
  try {
    await rename(candidatePath, originalPath);
  } catch (error) {
    try {
      await rename(backupPath, originalPath);
      await cleanup([journalPath]);
    } catch {
      // Keep the journal so the next Package open can complete recovery.
    }
    throw error;
  }
  // The swap must be durable before the backup and journal disappear.
  await syncDirectory(parent);
  await cleanup([backupPath, transactionPath, journalPath]);
}
