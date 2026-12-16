import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { pageHtml, writePackage } from "../test/helpers/named.mjs";

const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { chromium } = require("playwright");
const cli = fileURLToPath(new URL("../apps/cli/bin/smallpen.mjs", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "smallpen-review-hotspots-"));
let browser;
try {
  const path = join(root, "design.smallpen");
  await writePackage(path, {
    "pages/Start.html": pageHtml('<body data-flow="Review" class="w-[300px] h-[200px]"><div data-name="Open details" data-click="Details; result: Continue; result: Retry=Hint" data-hover="overlay:Hint; position: top-right" class="left-[12px] top-[12px] w-[100px] h-[40px]"></div></body>'),
    "pages/Hint.html": pageHtml('<body class="w-[60px] h-[40px]"></body>'),
    "pages/Details.html": pageHtml('<body class="w-[300px] h-[200px]"></body>'),
  });
  const output = join(root, "review");
  await promisify(execFile)(process.execPath, [cli, "export", path, "--format", "html", "--output", output], {
    env: { ...process.env, SMALLPEN_HISTORY_CACHE_DIR: join(root, "history"), SMALLPEN_FONT_CACHE_DIR: join(root, "fonts") },
  });
  const manifest = JSON.parse(await readFile(join(output, "manifest.json"), "utf8"));
  const start = manifest.pages.find(page => page.name === "Start");
  assert.equal(manifest.coverage.resolvedLinks, 2);

  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(pathToFileURL(join(output, "index.html")).href + "#" + start.id);
  const region = await page.locator("#hotspots button").first().boundingBox();
  const x = region.x + region.width / 2;
  const y = region.y + region.height / 2;
  await page.mouse.move(x, y);
  await page.locator("#overlay img[alt='Hint']").waitFor({ timeout: 3000 });
  await page.mouse.click(x, y);
  await page.getByRole("button", {name: "Continue", exact: true}).click();
  assert.equal(await page.locator("#title").textContent(), "Details");
} finally {
  await browser?.close();
  await rm(root, { recursive: true, force: true });
}
