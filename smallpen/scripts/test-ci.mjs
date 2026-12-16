import { readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareRenderer } from "./prepare-renderer.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = join(root, "test");
// Data and rendering regressions run in CI with one complete CLI workflow.
// Repeated CLI command matrices remain in npm run test:full; product
// release jobs verify the actual installable packages.
const files = (await readdir(directory, { recursive: true }))
  .filter((file) => {
    const name = basename(file);
    return (
      name.endsWith(".test.mjs") &&
      !name.startsWith("cli-") &&
      name !== "release.test.mjs"
    );
  })
  .sort()
  .map((file) => join(directory, file));
// Pass this path explicitly so a missing workflow fails the run.
files.push(join(directory, "cli-workflow.test.mjs"));
await prepareRenderer();
console.log(
  `${files.length} test files; npm run test:full runs the full CLI command matrix`,
);
const result = spawnSync(
  process.execPath,
  ["--import", join(root, "scripts/test-environment.mjs"), "--test", "--test-concurrency=4", "--test-timeout=120000", ...files],
  { cwd: root, stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
