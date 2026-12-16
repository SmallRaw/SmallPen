import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rm, rmdir, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fail } from "@smallpen/core";
import { pathExists, readRegularFile } from "../fs-utils.mjs";
import { draftOverlay, openSnapshot, rememberRevision } from "../html-store.mjs";
import { CLAIM_HEARTBEAT_MS, MAX_CONTROL_FILE_BYTES, UNVERIFIED_CLAIM_STALE_MS, UNWRITABLE_LOCATION_CODES } from "./constants.mjs";
import { currentProcessIdentity, processIdentity } from "./process.mjs";
import { commitJournalPath, recoverInterruptedCommit } from "./journal.mjs";

export async function resolvePackageRoot(locator) {
  let packagePath;
  try {
    packagePath = await realpath(resolve(locator));
  } catch (error) {
    fail("invalid_package_path", `Unable to open Package: ${error.message}`);
  }
  const packageInfo = await stat(packagePath);
  if (!packageInfo.isDirectory() || !packagePath.endsWith(".smallpen")) {
    fail(
      "invalid_package_path",
      "SmallPen Package must be a directory with the .smallpen extension",
      { packagePath },
    );
  }
  return packagePath;
}

export async function openPackageUnlocked(locator, options = {}) {
  const packagePath = await resolvePackageRoot(locator);
  return openSnapshot(packagePath, options);
}

async function claimOlderThan(claimPath, milliseconds) {
  let info;
  try {
    info = await lstat(claimPath);
  } catch (error) {
    if (error?.code === "ENOENT") return true;
    throw error;
  }
  return Date.now() - info.mtimeMs > milliseconds;
}

async function abandonedWriteClaim(claimPath) {
  let owner;
  try {
    owner = JSON.parse(
      await readRegularFile(claimPath, "utf8", {
        maxBytes: MAX_CONTROL_FILE_BYTES,
      }),
    );
  } catch {
    return claimOlderThan(claimPath, 1000);
  }
  if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 0) {
    return claimOlderThan(claimPath, 1000);
  }
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    if (error?.code === "ESRCH") return true;
    // EPERM: the PID is alive but owned by another user; verify it below.
  }
  if (owner.processIdentity) {
    const currentIdentity =
      owner.pid === process.pid
        ? await currentProcessIdentity()
        : await processIdentity(owner.pid);
    if (currentIdentity) return owner.processIdentity !== currentIdentity;
  }
  return claimOlderThan(claimPath, UNVERIFIED_CLAIM_STALE_MS);
}

function orderedWriteClaims(names) {
  return names
    .filter((name) => name === "owner.json" || /^\d{16}-.+\.json$/.test(name))
    .sort((left, right) => {
      if (left === "owner.json") return -1;
      if (right === "owner.json") return 1;
      return left < right ? -1 : left > right ? 1 : 0;
    });
}

async function activeWriteClaim(activePath) {
  try {
    const value = JSON.parse(
      await readRegularFile(activePath, "utf8", {
        maxBytes: MAX_CONTROL_FILE_BYTES,
      }),
    );
    return typeof value?.claimName === "string" ? value.claimName : undefined;
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    return undefined;
  }
}

async function releaseWriteClaim(activePath, claimName, claimPath, lockPath) {
  if (await activeWriteClaim(activePath) === claimName) {
    await rm(activePath, { force: true });
  }
  await rm(claimPath, { force: true });
  // The lock directory goes once it is empty, so nothing is left beside the
  // Package. rmdir refuses while any claim is in it, so a live waiter keeps
  // it; a writer that loses it between mkdir and writing its claim makes it
  // again (acquireWriteLock retries).
  if (lockPath) await rmdir(lockPath).catch(() => {});
}

export async function acquireWriteLock(packagePath) {
  // Library and Foundation paths come from Package manifests: never create a
  // lock directory beside a path that cannot be a Package.
  if (!packagePath.endsWith(".smallpen")) {
    fail(
      "invalid_package_path",
      "SmallPen Package must be a directory with the .smallpen extension",
      { packagePath },
    );
  }
  const lockPath = join(
    dirname(packagePath),
    `.${basename(packagePath)}.write-lock`,
  );
  const ownerProcessIdentity = await currentProcessIdentity();
  const claimName = `${String(Date.now()).padStart(16, "0")}-${randomUUID()}.json`;
  const claimPath = join(lockPath, claimName);
  const activePath = join(lockPath, "active");
  try {
    // A releasing writer removes the empty directory; if that happens between
    // mkdir and the claim, make it again.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await mkdir(lockPath, { recursive: true });
        // Claims are read, written and removed by name inside the lock directory:
        // a symlink there (an archive can carry one) would aim that at any folder.
        if ((await lstat(lockPath)).isSymbolicLink()) {
          fail(
            "invalid_write_lock",
            "Package write lock must be a directory, not a symlink",
            { lockPath, packagePath },
          );
        }
        await writeFile(
          claimPath,
          JSON.stringify({
            createdAt: new Date().toISOString(),
            pid: process.pid,
            processIdentity: ownerProcessIdentity,
          }),
          { flag: "wx" },
        );
        break;
      } catch (error) {
        if (error?.code !== "ENOENT" || attempt >= 20) throw error;
      }
    }
  } catch (error) {
    if (!UNWRITABLE_LOCATION_CODES.has(error?.code)) throw error;
    fail(
      "package_not_writable",
      `Package location is not writable: ${error.message}`,
      { lockPath, packagePath },
    );
  }
  const heartbeat = setInterval(() => {
    const now = new Date();
    utimes(claimPath, now, now).catch(() => {});
  }, CLAIM_HEARTBEAT_MS);
  heartbeat.unref?.();
  const release = () => {
    clearInterval(heartbeat);
    return releaseWriteClaim(activePath, claimName, claimPath, lockPath);
  };
  const deadline = Date.now() + 30000;
  try {
    while (true) {
      const claims = orderedWriteClaims(await readdir(lockPath));
      for (const name of claims) {
        const candidate = join(lockPath, name);
        if (candidate !== claimPath && await abandonedWriteClaim(candidate)) {
          await rm(candidate, { force: true });
        }
      }
      const activeClaims = orderedWriteClaims(await readdir(lockPath));
      if (activeClaims[0] === claimName) {
        try {
          await writeFile(activePath, JSON.stringify({ claimName }), { flag: "wx" });
          return release;
        } catch (error) {
          if (error?.code !== "EEXIST") throw error;
          const activeClaimName = await activeWriteClaim(activePath);
          const activeClaimPath = activeClaimName
            ? join(lockPath, activeClaimName)
            : undefined;
          if (
            !activeClaimPath ||
            !activeClaims.includes(activeClaimName) ||
            await abandonedWriteClaim(activeClaimPath)
          ) {
            await rm(activePath, { force: true });
          }
        }
      }
      if (Date.now() >= deadline) {
        fail(
          "package_write_locked",
          "Timed out waiting for another Package writer",
          { packagePath },
        );
      }
      await delay(10);
    }
  } catch (error) {
    await release();
    throw error;
  }
}

export async function lockTarget(locator) {
  const requested = resolve(locator);
  try {
    return await realpath(requested);
  } catch (error) {
    if (error?.code === "ENOENT") return requested;
    throw error;
  }
}

const rememberedRevisions = new Set();

// Each revision a caller reads is kept, so `changes --since` can compare
// it with a later one, however the files changed in between.
async function rememberSnapshot(snapshot) {
  const key = `${snapshot.locator}\0${snapshot.revision}`;
  if (rememberedRevisions.has(key)) return;
  try {
    await rememberRevision(snapshot.locator, snapshot.manifest.packageId, snapshot.revision, snapshot.files, snapshot.assets);
    if (rememberedRevisions.size > 1024) rememberedRevisions.clear();
    rememberedRevisions.add(key);
  } catch (error) {
    process.emitWarning(`Revision cache unavailable: ${error.message}`, { code: "SMALLPEN_HISTORY_CACHE_UNAVAILABLE" });
  }
}

function writeLockPath(packagePath) {
  return join(dirname(packagePath), `.${basename(packagePath)}.write-lock`);
}

// Only the locked callback may publish a rollback baseline or change the package.
export async function withPackageWriteLock(locator, work, { onReadOnly } = {}) {
  const target = await lockTarget(locator);
  // A missing Package without a commit journal fails without creating a
  // lock directory (or its missing parents) for a mistyped path.
  if (
    !(await pathExists(target)) &&
    !(await pathExists(commitJournalPath(target)))
  ) {
    await resolvePackageRoot(target);
  }
  let release;
  try {
    release = await acquireWriteLock(target);
  } catch (error) {
    // An interrupted commit still needs a writable owner to recover it.
    if (!onReadOnly || error?.code !== "package_not_writable" || await pathExists(commitJournalPath(target))) {
      throw error;
    }
    return onReadOnly(await resolvePackageRoot(target));
  }
  try {
    await recoverInterruptedCommit(target);
    return await work(await resolvePackageRoot(target));
  } finally {
    await release();
  }
}

export async function openPackage(locator) {
  const target = await lockTarget(locator);
  // Fast lock-free read when no writer or crash-recovery journal is present.
  if (
    await pathExists(target) &&
    !(await pathExists(commitJournalPath(target))) &&
    !(await pathExists(writeLockPath(target)))
  ) {
    const root = await resolvePackageRoot(target);
    const snapshot = await openSnapshot(root);
    if (!draftOverlay(root)) await rememberSnapshot(snapshot);
    return snapshot;
  }
  return withPackageWriteLock(locator, async (root) => {
    const snapshot = await openSnapshot(root);
    // A read with a draft laid over it is not a revision of the package.
    if (!draftOverlay(root)) await rememberSnapshot(snapshot);
    return snapshot;
  }, { onReadOnly: openSnapshot });
}
