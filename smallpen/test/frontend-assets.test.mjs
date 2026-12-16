import assert from "node:assert/strict";
import test from "node:test";
import { assetManifest } from "../../frontend/scripts/asset-paths.js";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFrontend, frontendJsPath } from "../scripts/copy-frontend.mjs";

test("SmallPen follows the app entry in both development and release HTML", () => {
  for (const versioned of [false, true]) {
    const { app_main } = assetManifest("0.2.1-build_42", versioned);
    const html = `<script src="./js/config.js"></script>
      <script type="module">import { init } from "${app_main}";</script>`;
    assert.equal(frontendJsPath(html), versioned ? "js/0.2.1-build_42" : "js");
  }
});

test("packaging checks the selected release even when stale development files exist", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "js/build-42"), { recursive: true });
  await writeFile(join(root, "index.html"), 'import { init } from "./js/build-42/main.js";');
  await writeFile(join(root, "js/main.js"), "");
  await writeFile(join(root, "js/main-workspace.js"), "");
  await writeFile(join(root, "js/build-42/main.js"), "");
  await assert.rejects(checkFrontend(root), { code: "ENOENT" });
  await writeFile(join(root, "js/build-42/main-workspace.js"), "");
  await checkFrontend(root);
});
