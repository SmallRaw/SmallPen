import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const buildScript = join(root, "scripts", "build-cli.mjs");
const fixture = join(root, "test", "fixtures", "roundtrip.smallpen");

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    let stdout = "";
    child.stderr.setEncoding("utf8");
    child.stdout.setEncoding("utf8");
    child.stderr.on("data", (value) => (stderr += value));
    child.stdout.on("data", (value) => (stdout += value));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stderr, stdout }));
  });
}

test("the CLI release is self-contained apart from its documented Node runtime", async (context) => {
  const parent = await mkdtemp(join(tmpdir(), "smallpen-cli-release-"));
  const output = join(parent, "SmallPen-CLI");
  context.after(() => rm(parent, { force: true, recursive: true }));

  const built = await run(process.execPath, [buildScript, "--output", output]);
  assert.equal(built.code, 0, built.stderr || built.stdout);
  await access(join(output, "smallpen"));
  await access(join(output, "smallpen.cmd"));
  await access(join(output, "app", "node_modules", "@smallpen", "core", "src", "index.mjs"));
  await access(
    join(output, "app", "node_modules", "@smallpen", "local-package", "src", "index.mjs"),
  );
  assert.match(await readFile(join(output, "README.txt"), "utf8"), /Node\.js 24/);

  const renderer = join(output, "app/node_modules/@smallpen/local-package/runtime");
  await access(join(renderer, "renderer.mjs"));
  await access(join(renderer, "render-wasm.wasm"));
  const standalone = join(output, "app/node_modules/@smallpen/local-package/src/index.mjs");
  const imported = await run(process.execPath, ["--input-type=module", "-e",
    'const m = await import(' + JSON.stringify(standalone) + '); const p = await m.openPackage(' + JSON.stringify(fixture) + '); const e = await m.createEvidence(p); console.log(e.render.renderer)']);
  assert.equal(imported.code, 0, imported.stderr || imported.stdout);
  assert.equal(imported.stdout.trim(), "app-wasm");

  const cli = join(output, "app", "apps", "cli", "bin", "smallpen.mjs");
  const validated = await run(process.execPath, [cli, "check", fixture, "--json"]);
  assert.equal(validated.code, 0, validated.stderr || validated.stdout);
  assert.equal(JSON.parse(validated.stdout).ok, true);

  const linked = join(parent, "linked-app");
  await symlink(join(output, "app"), linked, process.platform === "win32" ? "junction" : "dir");
  const viaLink = await run(process.execPath, [join(linked, "apps/cli/bin/smallpen.mjs"), "version", "--json"]);
  assert.equal(viaLink.code, 0, viaLink.stderr || viaLink.stdout);
  assert.equal(JSON.parse(viaLink.stdout).name, "@smallpen/cli");

  const launcher = join(output, "app/apps/cli/bin/smallpen-check.cjs");
  const schema = await run(process.execPath, [launcher, "schema", "commands", "--json"]);
  assert.equal(schema.code, 0, schema.stderr || schema.stdout);
  const { contractRevision } = JSON.parse(schema.stdout);
  const skill = await readFile(join(output, "skills/smallpen-ui-design/SKILL.md"), "utf8");
  assert.ok(skill.includes(`cli-contract-revision: "${contractRevision}"`));
});
