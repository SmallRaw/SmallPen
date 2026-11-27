import { readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fail } from "@smallpen/core";
import { pathExists, readRegularFile } from "../fs-utils.mjs";
import { MAX_CONTROL_FILE_BYTES } from "./constants.mjs";

export function commitJournalPath(packagePath) {
  return join(dirname(packagePath), `.${basename(packagePath)}.commit.json`);
}

function validatedCommitJournal(packagePath, journal) {
  const parent = dirname(packagePath);
  const packageName = basename(packagePath);
  const backupPath = resolve(String(journal?.backupPath ?? ""));
  const candidatePath = resolve(String(journal?.candidatePath ?? ""));
  const transactionPath = resolve(String(journal?.transactionPath ?? ""));
  if (
    dirname(backupPath) !== parent ||
    !basename(backupPath).startsWith(`.${packageName}.backup-`) ||
    dirname(transactionPath) !== parent ||
    !(
      basename(transactionPath).startsWith(`.${packageName}.transaction-`) ||
      // Journals written before transactions carried the Package name.
      basename(transactionPath).startsWith(".smallpen-transaction-")
    ) ||
    candidatePath !== join(transactionPath, "candidate.smallpen")
  ) {
    fail("invalid_commit_journal", "Package commit journal is invalid", {
      packagePath,
    });
  }
  return { backupPath, candidatePath, transactionPath };
}

export async function recoverInterruptedCommit(packagePath) {
  const journalPath = commitJournalPath(packagePath);
  let journal;
  try {
    journal = JSON.parse(
      await readRegularFile(journalPath, "utf8", {
        maxBytes: MAX_CONTROL_FILE_BYTES,
      }),
    );
  } catch (error) {
    if (error?.code === "ENOENT") return;
    if (await pathExists(packagePath)) {
      await cleanup([journalPath]);
      return;
    }
    fail(
      "invalid_commit_journal",
      `Unable to recover Package commit: ${error.message}`,
      { packagePath },
    );
  }
  const { backupPath, candidatePath, transactionPath } = validatedCommitJournal(
    packagePath,
    journal,
  );
  if (!(await pathExists(packagePath))) {
    const recoverySource = (await pathExists(candidatePath))
      ? candidatePath
      : backupPath;
    if (!(await pathExists(recoverySource))) {
      fail(
        "incomplete_commit_recovery",
        "Package commit cannot be recovered because its candidate and backup are missing",
        { packagePath },
      );
    }
    try {
      await rename(recoverySource, packagePath);
    } catch (error) {
      if (!(await pathExists(packagePath))) throw error;
    }
  }
  await cleanup([backupPath, transactionPath, journalPath]);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A writer killed mid-commit leaves its transaction, backup, and temporary
// journal or ledger files next to the Package. Only the holder of the write
// lock creates them, so while it is held and no commit journal remains, any
// that exist are abandoned.
export async function removeAbandonedCommitFiles(packagePath) {
  const parent = dirname(packagePath);
  const name = escapeRegExp(basename(packagePath));
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  const abandoned = new RegExp(
    `^(?:\\.${name}\\.transaction-[A-Za-z0-9]{6}|\\.${name}\\.backup-${uuid}|\\.${name}\\.commit\\.json\\.${uuid}\\.tmp|${name}\\.batches\\.json\\.${uuid}\\.tmp)$`,
  );
  let names;
  try {
    names = await readdir(parent);
  } catch {
    return;
  }
  await cleanup(
    names.filter((entry) => abandoned.test(entry)).map((entry) => join(parent, entry)),
  );
}

export async function cleanup(paths) {
  await Promise.allSettled(
    paths.map((path) => rm(path, { force: true, recursive: true })),
  );
}
