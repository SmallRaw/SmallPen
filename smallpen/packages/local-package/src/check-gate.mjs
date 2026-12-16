// INPUT:  a package's files on disk and its last accepted version
// OUTPUT: which changed files check accepts, which it rejects, and the
//         rollback of the rejected ones
// POS:    the gate between an agent's direct file edits and the package.
//
// Agents edit the HTML files directly, possibly many at once. Every version
// that passes check (or that the App saved) is the "accepted" version. When a
// later check finds errors, the changed files that keep the package valid are
// accepted and the files with errors are rejected; `check --revert` puts the
// rejected files back to their accepted content. The accepted version lives
// in the system cache beside the history, never in the project.
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { isTextPath, packageCacheDirectory, packageRevision, readPackageFiles } from "./html-store.mjs";

// The files that make a package: its text and its assets. A README or notes
// beside them are not checked, accepted or reverted.
export function isPackagePath(path) {
  return isTextPath(path) || path.startsWith("assets/");
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function gateDirectory(packagePath) {
  return join(await packageCacheDirectory(packagePath, "accepted"), "gate");
}

async function writeAtomic(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temporary, bytes);
  await rename(temporary, path);
}

// The accepted version: text files whole, assets by content hash with their
// bytes kept once per hash so a rejected asset can be restored.
export async function readAccepted(packagePath) {
  try {
    const bytes = await readFile(join(await gateDirectory(packagePath), "accepted.gz"));
    const record = JSON.parse(gunzipSync(bytes).toString("utf8"));
    return {
      revision: record.revision,
      acceptedAt: record.acceptedAt,
      text: new Map(record.text),
      assets: new Map(record.assets),
    };
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    return undefined;
  }
}

async function readAcceptedBlob(packagePath, hash) {
  try {
    return await readFile(join(await gateDirectory(packagePath), "blobs", hash));
  } catch {
    return undefined;
  }
}

// Records `files` (path -> bytes, package paths only) as the accepted version.
export async function writeAccepted(packagePath, files) {
  const directory = await gateDirectory(packagePath);
  const text = [];
  const assets = [];
  const keep = new Set();
  for (const [path, bytes] of [...files].sort(([left], [right]) => (left < right ? -1 : 1))) {
    if (!isPackagePath(path)) continue;
    if (isTextPath(path)) {
      text.push([path, Buffer.from(bytes).toString("utf8")]);
      continue;
    }
    const hash = sha256(bytes);
    assets.push([path, { sha256: hash, byteLength: bytes.byteLength }]);
    keep.add(hash);
    const blob = join(directory, "blobs", hash);
    try {
      await stat(blob);
    } catch {
      await writeAtomic(blob, bytes);
    }
  }
  const revision = packageRevision(new Map(text), new Map(assets));
  await writeAtomic(
    join(directory, "accepted.gz"),
    gzipSync(Buffer.from(JSON.stringify({ revision, acceptedAt: new Date().toISOString(), text, assets }))),
  );
  // Blobs no accepted asset uses any more are dropped.
  try {
    const { readdir } = await import("node:fs/promises");
    for (const name of await readdir(join(directory, "blobs"))) {
      if (!keep.has(name)) await rm(join(directory, "blobs", name), { force: true });
    }
  } catch {
    // No blobs yet.
  }
  return revision;
}

// Package files that differ between the accepted version and `files`.
export function changedPaths(accepted, files) {
  const paths = new Set();
  const current = new Map([...files].filter(([path]) => isPackagePath(path)));
  for (const [path, bytes] of current) {
    if (isTextPath(path)) {
      if (accepted.text.get(path) !== Buffer.from(bytes).toString("utf8")) paths.add(path);
    } else if (accepted.assets.get(path)?.sha256 !== sha256(bytes)) {
      paths.add(path);
    }
  }
  for (const path of [...accepted.text.keys(), ...accepted.assets.keys()]) {
    if (!current.has(path)) paths.add(path);
  }
  return [...paths].sort();
}

// The accepted content of one path, or undefined when the path is new.
async function acceptedBytes(packagePath, accepted, path) {
  if (accepted.text.has(path)) return Buffer.from(accepted.text.get(path));
  const facts = accepted.assets.get(path);
  if (!facts) return undefined;
  const bytes = await readAcceptedBlob(packagePath, facts.sha256);
  if (!bytes) {
    throw Object.assign(new Error(`The accepted bytes of ${path} are no longer in the cache`), {
      code: "accepted_asset_missing",
      path,
    });
  }
  return bytes;
}

// Files other files depend on come first when an error cannot be pinned on
// the file it is reported in.
const said = (issue) => `${issue.file}\0${issue.code}\0${issue.message}`;

// The errors of `before` that `after` no longer has (by what they say; lines
// move between versions), as a multiset.
function minus(before, after) {
  const left = new Map();
  for (const issue of after) left.set(said(issue), (left.get(said(issue)) ?? 0) + 1);
  return before.filter((issue) => {
    const count = left.get(said(issue)) ?? 0;
    if (count === 0) return true;
    left.set(said(issue), count - 1);
    return false;
  });
}

function sharedFirst(path) {
  if (path === "tokens.css") return 0;
  if (path === "index.html") return 1;
  if (path.startsWith("components/")) return 2;
  if (path.startsWith("assets/")) return 3;
  return 4;
}

// Finds which changed files can stay. Starting from every change, files the
// check reports errors in go back to their accepted content until the
// package passes. An error in a file that did not change (or in no file)
// comes from another change: shared files (tokens.css, index.html,
// components, assets) go back one at a time until it is gone.
// `check(files)` returns { issues } like checkPackageFiles.
export async function gateFiles(packagePath, accepted, files, check) {
  const changed = changedPaths(accepted, files);
  const candidate = new Map([...files].filter(([path]) => isPackagePath(path)));
  const rejected = new Map();
  const restore = async (map, path) => {
    const bytes = await acceptedBytes(packagePath, accepted, path);
    if (bytes === undefined) map.delete(path);
    else map.set(path, bytes);
  };
  const errorsOf = async (map) => (await check(map)).issues.filter((issue) => issue.severity === "error");
  let last = await check(candidate);
  let errors = last.issues.filter((issue) => issue.severity === "error");
  for (let round = 0; errors.length && round <= changed.length; round += 1) {
    // Probe the remaining edits against the same candidate. A diagnostic
    // can disappear from a page when the page goes back, or when a shared
    // Token/component it uses goes back. Prefer the upstream edit. If two
    // peers explain the same error, it cannot establish blame for either.
    const open = changed.filter((path) => !rejected.has(path));
    // For a large edit, test the named files and their likely dependencies
    // first. All other changes form one trial: if restoring that group
    // also clears an error, attribution of that error stays unresolved.
    const named = new Set(errors.map((issue) => issue.file));
    const probes = open.length <= 24 ? open : open
      .filter((path) => named.has(path) || sharedFirst(path) < 4 || !candidate.has(path))
      .sort((left, right) => Number(named.has(right)) - Number(named.has(left)) || sharedFirst(left) - sharedFirst(right))
      .slice(0, 24);
    const trials = new Map();
    const causes = new Map();
    for (const path of probes) {
      const reverted = new Map(candidate);
      await restore(reverted, path);
      const trial = await errorsOf(reverted);
      const gone = minus(errors, trial);
      if (!gone.length) continue;
      trials.set(path, { gone, remaining: trial.length });
      const rank = sharedFirst(path);
      for (const issue of gone) {
        const key = said(issue);
        const cause = causes.get(key);
        if (!cause || rank < cause.rank) causes.set(key, { rank, path });
        else if (rank === cause.rank && cause.path !== path) cause.path = undefined;
      }
    }
    if (probes.length < open.length && trials.size) {
      const reverted = new Map(candidate);
      for (const path of open) {
        if (!probes.includes(path)) await restore(reverted, path);
      }
      for (const issue of minus(errors, await errorsOf(reverted))) causes.delete(said(issue));
    }

    const blamed = [];
    let indirect;
    let fewest = errors.length;
    for (const [path, { gone, remaining }] of trials) {
      const attributable = gone.filter((issue) => causes.get(said(issue))?.path === path);
      if (attributable.some((issue) => issue.file === path)) blamed.push(path);
      else if (attributable.length && remaining < fewest) {
        indirect = path;
        fewest = remaining;
      }
    }
    if (!blamed.length && indirect) blamed.push(indirect);
    if (!blamed.length) break;
    for (const path of blamed) {
      const issues = trials.get(path).gone.map((issue) => issue.file === path ? issue : { ...issue, causedBy: path });
      rejected.set(path, issues);
      await restore(candidate, path);
    }
    last = await check(candidate);
    errors = last.issues.filter((issue) => issue.severity === "error");
  }
  const kind = (path) =>
    !accepted.text.has(path) && !accepted.assets.has(path)
      ? "added"
      : !files.has(path)
        ? "deleted"
        : "modified";
  const remaining = changed.filter((path) => !rejected.has(path));
  return {
    changed,
    rejected: [...rejected].map(([path, issues]) => ({ path, change: kind(path), issues })),
    ...(errors.length
      ? { accepted: [], unresolved: remaining }
      : { accepted: remaining, candidate, summary: last.summary }),
  };
}

// Puts the rejected files back: their accepted content, or no file when the
// agent added them. Caller holds the package write lock.
export async function revertFiles(packagePath, accepted, paths) {
  const reverted = [];
  for (const path of paths) {
    const target = join(packagePath, path);
    const bytes = await acceptedBytes(packagePath, accepted, path);
    if (bytes === undefined) {
      try {
        if ((await lstat(target)).isFile()) await unlink(target);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      reverted.push({ path, action: "removed" });
    } else {
      await writeAtomic(target, bytes);
      reverted.push({ path, action: "restored" });
    }
  }
  return reverted;
}

// Accepts the package as it is on disk (after an App save or init).
export async function acceptPackageFiles(packagePath) {
  return writeAccepted(packagePath, await readPackageFiles(packagePath));
}
