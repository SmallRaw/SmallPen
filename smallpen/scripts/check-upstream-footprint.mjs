#!/usr/bin/env node

// Upstream rebase footprint guardrail.
//
// Measures files added or modified outside SmallPen-owned directories relative
// to `upstream/develop`, so SmallPen stays cheap to rebase onto Penpot.
//
// Owned (0-conflict) zones:
//   - smallpen/
//   - frontend/src/app/main/smallpen.cljs
//   - frontend/src/app/main/smallpen/
//   - frontend/test/frontend_tests/smallpen/
//   - CONTEXT.md
//
// Forbidden upstream zones (must stay 0 diff):
//   - frontend/translations/ (use smallpen/translations/*.po overlay instead)
//   - exporter/
//   - backend/
//   - docs/adr/
//
// Usage: node smallpen/scripts/check-upstream-footprint.mjs [--base upstream/develop]

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const baseArgIndex = process.argv.indexOf("--base");
const base = baseArgIndex !== -1 ? process.argv[baseArgIndex + 1] : "upstream/develop";
const allowMissingBase = process.argv.includes("--allow-missing-base");

const OWNED_PREFIXES = [
  "smallpen/",
  "frontend/src/app/main/smallpen/",
  "frontend/test/frontend_tests/smallpen/",
];
const OWNED_EXACT = new Set([
  "frontend/src/app/main/smallpen.cljs",
  "CONTEXT.md",
]);

const FORBIDDEN_PREFIXES = [
  "frontend/translations/",
  "exporter/",
  "backend/",
  "docs/adr/",
];

function isOwned(file) {
  return (
    OWNED_EXACT.has(file) ||
    OWNED_PREFIXES.some((prefix) => file.startsWith(prefix))
  );
}

function git(args) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf-8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function hasRef(ref) {
  try {
    git(["rev-parse", "--verify", "--quiet", ref]);
    return true;
  } catch {
    return false;
  }
}

if (!hasRef(base)) {
  if (allowMissingBase) {
    console.log(`Upstream base ref '${base}' is not present in this checkout; skipping diff footprint check.`);
    process.exit(0);
  }
  console.error(`Upstream base ref '${base}' not found.`);
  process.exit(1);
}

const statusLines = git(["diff", "--name-status", base])
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [status, ...rest] = line.split("\t");
    return { status: status[0], file: rest[rest.length - 1] };
  });

const numstatMap = new Map();
for (const line of git(["diff", "--numstat", base]).split("\n").filter(Boolean)) {
  const [add, del, file] = line.split("\t");
  numstatMap.set(file, {
    add: add === "-" ? 0 : Number(add),
    del: del === "-" ? 0 : Number(del),
  });
}

const external = statusLines.filter(({ file }) => !isOwned(file));
const added = external.filter(({ status }) => status === "A");
const modified = external.filter(({ status }) => status !== "A");

let totalAdd = 0;
let totalDel = 0;
for (const { file } of external) {
  const stat = numstatMap.get(file);
  if (stat) {
    totalAdd += stat.add;
    totalDel += stat.del;
  }
}

const violations = [];
for (const { status, file } of external) {
  if (FORBIDDEN_PREFIXES.some((prefix) => file.startsWith(prefix))) {
    violations.push(`Forbidden upstream zone touched (${status}): ${file}`);
  }
}

console.log(`Upstream footprint vs ${base} (excluding SmallPen-owned zones):`);
console.log(`  Added files outside SmallPen:    ${added.length}`);
console.log(`  Modified upstream files:         ${modified.length}`);
console.log(`  Total external files touched:    ${external.length}`);
console.log(`  Total external line delta:       +${totalAdd} / -${totalDel}`);

if (added.length > 0) {
  console.log("\nAdded files outside SmallPen zones:");
  for (const { file } of added) console.log(`  A  ${file}`);
}

if (violations.length > 0) {
  console.error("\nFootprint guardrail violations:");
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log("\nFootprint guardrail passed (0 forbidden upstream zones touched).");
