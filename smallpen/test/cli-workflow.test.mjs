import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { pageHtml, writePackage } from "./helpers/named.mjs";

const cli = fileURLToPath(new URL("../apps/cli/bin/smallpen-check.cjs", import.meta.url));

async function run(...args) {
  const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args, "--json"]);
  return JSON.parse(stdout);
}

test("create, check, inspect and export a page, then read changes since the accepted revision", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "smallpen-cli-workflow-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { packagePath } = await run("init", join(directory, "demo.smallpen"));
  const page = pageHtml('<body class="w-[240px] h-[140px]"><p data-name="Message">Ready</p></body>');
  await writePackage(packagePath, { "pages/Status.html": page }, { keepIndex: true });

  const checked = await run("check", packagePath);
  assert.equal(checked.ok, true);
  const view = await run("view", packagePath, "--page", "Status", "--as", "text");
  assert.match(view.text, /Ready/);
  const exported = await run("export", packagePath, "--page", "Status", "--format", "png", "--output", join(directory, "preview.png"));
  const image = PNG.sync.read(await readFile(exported.output));
  assert.deepEqual([image.width, image.height], [240, 140]);

  await writePackage(packagePath, { "pages/Status.html": page.replace("Ready", "Complete") }, { keepIndex: true });
  assert.equal((await run("check", packagePath)).ok, true);
  const changes = await run("changes", packagePath, "--since", checked.revision);
  assert.match(changes.text, /Status/);
  assert.match(changes.text, /Complete/);
});
