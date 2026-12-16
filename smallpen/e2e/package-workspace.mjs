import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { serveLocalPackage } from "@smallpen/background";
import { openPackage } from "@smallpen/local-package";
import { servePenpotFrontend } from "@smallpen/web";

import {
  pageHtml,
  screenOf,
  presentationOf,
  nodeOf,
} from "../test/helpers/named.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const repositoryRoot = join(root, "..");
const require = createRequire(join(repositoryRoot, "frontend", "package.json"));
const { chromium } = require("playwright");
const fixture = join(root, "test", "fixtures", "roundtrip.smallpen");
const frontendRoot = join(repositoryRoot, "frontend", "resources", "public");
const cli = join(root, "apps", "cli", "bin", "smallpen.mjs");
const execFileAsync = promisify(execFile);

async function runCli(args) {
  const { stdout } = await execFileAsync(process.execPath, [cli, ...args], {
    cwd: repositoryRoot,
  });
  return JSON.parse(stdout);
}

async function waitForPage(screenPath, expected) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      if (expected.test(await readFile(screenPath, "utf8"))) return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Expected ${expected} in ${screenPath}`);
}

async function waitForRenderer(backgroundUrl, expected) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const application = await fetch(`${backgroundUrl}/v1/application`).then(
      (response) => response.json(),
    );
    if (application.preferences.renderer === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Renderer preference was not updated to ${expected}`);
}

async function expandCanvas(page) {
  const canvasLayer = page
    .getByTestId("layer-row")
    .filter({ hasText: "Canvas" });
  await canvasLayer.waitFor();
  const toggle = canvasLayer.getByTestId("toggle-content");
  await toggle.waitFor();
  const rectangleLayer = page
    .getByTestId("layer-row")
    .filter({ hasText: "Editable Rectangle" });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  try {
    await rectangleLayer.waitFor();
  } catch (error) {
    throw new Error(
      `Canvas did not expose Editable Rectangle; aria-expanded=${await toggle.getAttribute("aria-expanded")}; ` +
        `layers=${JSON.stringify(await page.getByTestId("layer-row").allInnerTexts())}`,
      { cause: error },
    );
  }
}

async function main() {
  const parent = await mkdtemp(join(tmpdir(), "smallpen-penpot-e2e-"));
  const packagePath = join(parent, "roundtrip.smallpen");
  const screenPath = join(packagePath, "pages", "Round Trip.html");
  await cp(fixture, packagePath, { recursive: true });
  const initial = await readFile(screenPath, "utf8");
  await writeFile(
    screenPath,
    initial.replace(
      "</body>",
      '<p data-name="Viewer Text" class="left-[80px] top-[248px] w-[360px] h-[32px] text-[20px] text-[#111827]">Viewer text without cached layout</p></body>',
    ),
  );
  await writeFile(
    join(packagePath, "pages", "Destination.html"),
    pageHtml(
      '<body data-name="Destination" class="w-[800px] h-[600px] bg-[#0f766e]"><p data-name="Destination label" class="left-[80px] top-[80px] w-[360px] h-[40px] text-white text-[28px]">Destination screen</p></body>',
      { title: "Destination" },
    ),
  );

  const background = await serveLocalPackage({ packagePath, port: 0 });
  const web = await servePenpotFrontend({
    backendUrl: background.url,
    frontendRoot,
    port: 0,
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { height: 900, width: 1440 },
    });
    page.setDefaultTimeout(12000);
    const pageErrors = [];
    const pageConsoleErrors = [];
    const failedResponses = [];
    page.on("pageerror", (error) => pageErrors.push(error));
    page.on("console", (message) => {
      if (message.type() === "error") pageConsoleErrors.push(message.text());
    });
    page.on("response", async (response) => {
      if (response.status() < 400) return;
      failedResponses.push({
        body: await response.text().catch(() => ""),
        status: response.status(),
        url: response.url(),
      });
    });

    // The host supplies a query-based workspace URL. Runtime credentials
    // stay in the host configuration, as the web-server contract requires.
    const workspaceUrl = new URL(web.workspaceUrl);
    assert.equal(workspaceUrl.hash, "");
    assert.doesNotMatch(web.workspaceUrl, /smallpen-backend|smallpen-package/);
    const workspaceQuery = workspaceUrl.searchParams;
    assert.equal(workspaceQuery.get("screen"), "workspace");
    assert.match(workspaceQuery.get("file-id"), /^[a-f0-9-]{36}$/);
    assert.match(workspaceQuery.get("page-id"), /^[a-f0-9-]{36}$/);
    assert.equal(workspaceQuery.get("layout"), "layers");
    assert.equal(workspaceQuery.get("team-id"), null);
    await page.goto(web.workspaceUrl, { waitUntil: "domcontentloaded" });
    assert.equal(
      new URL(page.url()).searchParams.get("smallpen-backend"),
      null,
    );
    await page.getByTestId("viewport").waitFor({ timeout: 30_000 });
    await page.getByTestId("left-sidebar").waitFor();
    await page.getByTestId("right-sidebar").waitFor();
    await page.getByTestId("toolbar-options").waitFor();
    await page
      .getByText("SmallPen Round Trip", { exact: true })
      .first()
      .waitFor();

    assert.match(await page.title(), /Penpot/);
    assert.equal(await page.getByText("SmallPen Package Workspace").count(), 0);
    assert.equal(await page.getByTestId("mcp-btn").count(), 0);
    assert.deepEqual(pageErrors, []);

    const homePage = await browser.newPage();
    await homePage.goto(web.url, { waitUntil: "domcontentloaded" });
    await homePage.waitForURL(
      (url) => url.searchParams.get("screen") === "smallpen-home",
      { timeout: 30_000 },
    );
    await homePage
      .getByRole("heading", { exact: true, name: "SmallPen" })
      .waitFor();
    await homePage.close();

    const missingPage = await browser.newPage();
    const missingUrl = new URL("/", web.origin);
    missingUrl.search =
      "?screen=workspace&file-id=11111111-1111-4111-8111-111111111111&page-id=22222222-2222-4222-8222-222222222222&layout=layers";
    await missingPage.goto(missingUrl.href, { waitUntil: "domcontentloaded" });
    await missingPage.waitForURL(
      (url) => url.searchParams.get("screen") === "smallpen-home",
      { timeout: 30_000 },
    );
    await missingPage.close();

    await expandCanvas(page);
    await page
      .getByTestId("layer-row")
      .filter({ hasText: "Editable Rectangle" })
      .click();
    await page.getByRole("tab", { name: "Prototype" }).click();
    await page.getByRole("button", { name: "Add interaction" }).click();
    const panel = page.getByTestId("right-sidebar");
    await panel.getByPlaceholder("Destination").click();
    await page.getByText("Pages / Destination", { exact: true }).click();
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await waitForPage(screenPath, /data-click="Destination"/);
    await waitForPage(screenPath, /data-flow="Flow 1"/);

    // Exercise Penpot's unchanged page-level Prototype UI: with no selected
    // shape it lists every Flow start and previews from the Flow's play button.
    const viewport = page.getByTestId("viewport");
    const viewportBounds = await viewport.boundingBox();
    assert.ok(viewportBounds, "Workspace viewport must have layout bounds");
    await viewport.click({
      position: {
        x: viewportBounds.width / 2,
        y: Math.max(5, viewportBounds.height - 5),
      },
    });
    try {
      await page
        .getByText("Flow starts", { exact: true })
        .waitFor({ timeout: 10_000 });
    } catch (error) {
      throw new Error(
        `Official page-level Flow list did not appear. Right sidebar:\n${await page
          .getByTestId("right-sidebar")
          .innerText()}`,
        { cause: error },
      );
    }
    await page.getByText("Flow 1", { exact: true }).waitFor();

    const [viewer] = await Promise.all([
      page.context().waitForEvent("page"),
      page.getByRole("button", { exact: true, name: "Flow start" }).click(),
    ]);
    const viewerErrors = [];
    const viewerConsoleErrors = [];
    viewer.on("pageerror", (error) => viewerErrors.push(error));
    viewer.on("console", (message) => {
      if (message.type() === "error") viewerConsoleErrors.push(message.text());
    });
    await viewer.waitForLoadState("domcontentloaded");
    try {
      await viewer.locator('[class*="viewport-container"]').first().waitFor({
        timeout: 30_000,
      });
    } catch (error) {
      throw new Error(
        `Prototype viewer did not render at ${viewer.url()}\n` +
          `page errors: ${viewerErrors.map(String).join("\n")}\n` +
          `console errors: ${viewerConsoleErrors.join("\n")}\n` +
          `body: ${(await viewer.locator("body").innerText()).slice(0, 2000)}`,
        { cause: error },
      );
    }
    assert.deepEqual(viewerErrors, []);
    const workspaceSnapshot = await fetch(
      `${background.url}/v1/workspace`,
    ).then((response) => response.json());
    const model = await openPackage(packagePath);
    const source = screenOf(model, "Round Trip");
    const presentation = presentationOf(source);
    const ids = workspaceSnapshot.runtime.nodes[source.id][presentation.id];
    const rectangle = nodeOf(presentation, "Editable Rectangle");
    const rectangleId = ids[rectangle.id];
    const viewerTextId = ids[nodeOf(presentation, "Viewer Text").id];
    const destination = screenOf(model, "Destination");
    const target = presentationOf(destination);
    const destinationId =
      workspaceSnapshot.runtime.nodes[destination.id][target.id][target.rootId];
    assert.equal(rectangle.interactions[0].destination, destinationId);
    const player = viewer.locator("#viewer-section");
    const viewerText = player.locator(`#shape-${viewerTextId}:visible`).first();
    await viewerText.getByText("Viewer text without cached layout").waitFor();
    assert.equal(await viewerText.locator("foreignObject").count(), 1);
    await viewer.screenshot({
      path: "/tmp/smallpen-penpot-viewer-dashboard.png",
    });
    await player.locator(`#shape-${rectangleId}:visible`).first().click();
    await player.locator(`#shape-${destinationId}:visible`).first().waitFor({
      timeout: 10_000,
    });
    await player.getByText("Destination screen", { exact: true }).waitFor();
    await viewer.screenshot({
      path: "/tmp/smallpen-penpot-viewer-destination.png",
    });
    await viewer.close();

    await page.getByRole("tab", { name: "Tokens" }).click();
    await page.getByTestId("smallpen-token-matrix").waitFor();
    await page.getByRole("tab", { name: "Layers" }).click();

    await expandCanvas(page);
    const beforeAdd = await readFile(screenPath, "utf8");
    const added =
      '<div data-shape="ellipse" data-name="CLI Live Node" class="left-[420px] top-[180px] w-[160px] h-[64px]"></div>';
    await writeFile(
      screenPath,
      beforeAdd.replace("</body>", added + "\n</body>"),
    );
    assert.equal((await runCli(["check", packagePath, "--json"])).ok, true);
    await page.waitForTimeout(2000);
    await page.getByTestId("viewport").waitFor({ timeout: 30_000 });
    await expandCanvas(page);
    await page
      .getByTestId("layer-row")
      .filter({ hasText: "CLI Live Node" })
      .waitFor({ timeout: 30_000 });

    const moved =
      '<div data-shape="ellipse" data-name="CLI Synced Node" class="left-[560px] top-[260px] w-[160px] h-[64px] opacity-[0.42]"></div>';
    await writeFile(
      screenPath,
      (await readFile(screenPath, "utf8")).replace(added, moved),
    );
    assert.equal((await runCli(["check", packagePath, "--json"])).ok, true);
    const modified = await openPackage(packagePath);
    await page.waitForTimeout(2000);
    await page.getByTestId("viewport").waitFor({ timeout: 30_000 });
    await expandCanvas(page);
    const syncedLayer = page
      .getByTestId("layer-row")
      .filter({ hasText: "CLI Synced Node" });
    await syncedLayer.waitFor({ timeout: 30_000 });
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    await syncedLayer.click();
    const opacity = page
      .locator('section[aria-label="Layer menu section"] input[type="text"]')
      .first();
    assert.equal(await opacity.inputValue(), "42");
    await opacity.fill("77");
    await opacity.press("Enter");
    await waitForPage(
      screenPath,
      /data-name="CLI Synced Node"[^>]*opacity-\[0\.77\]/,
    );
    await page.waitForTimeout(500);
    const readBack = await openPackage(packagePath);
    const cliNode = nodeOf(
      presentationOf(readBack, "Round Trip"),
      "CLI Synced Node",
    );
    assert.match(readBack.revision, /^[a-f0-9]{64}$/);
    assert.notEqual(readBack.revision, modified.revision);
    assert.deepEqual(
      {
        height: cliNode.height,
        name: cliNode.name,
        opacity: cliNode.opacity,
        type: cliNode.type,
        width: cliNode.width,
        x: cliNode.x,
        y: cliNode.y,
      },
      {
        height: 64,
        name: "CLI Synced Node",
        opacity: 0.77,
        type: "ELLIPSE",
        width: 160,
        x: 560,
        y: 260,
      },
    );
    assert.deepEqual(pageErrors, []);
    if ((await page.getByTestId("viewport").count()) === 0) {
      const report = await page.evaluate(() => {
        const value = globalThis.app?.main?.errors?.last_report;
        return value == null
          ? "No error report"
          : globalThis.cljs.core.pr_str(value);
      });
      throw new Error(`Penpot workspace crashed after persistence:\n${report}`);
    }

    const settingsUrl = new URL(web.url);
    settingsUrl.hash = "#/settings/options";
    await page.goto(settingsUrl.href, { waitUntil: "domcontentloaded" });
    const rendererSwitch = page.getByRole("switch");
    await rendererSwitch.waitFor({ timeout: 30_000 });
    assert.equal(await rendererSwitch.isChecked(), false);
    await rendererSwitch.click();
    await waitForRenderer(background.url, "wasm");

    await page.goto(web.workspaceUrl, { waitUntil: "domcontentloaded" });
    await page.getByTestId("canvas-wasm-shapes").waitFor({ timeout: 30_000 });
    assert.deepEqual(pageErrors, []);

    await page.screenshot({
      path: "/tmp/smallpen-penpot-workspace.png",
    });
    process.stdout.write(
      `${JSON.stringify({
        screenshot: "/tmp/smallpen-penpot-workspace.png",
        status: "passed",
        syncedNode: cliNode,
        ui: "penpot",
        url: web.url,
      })}\n`,
    );
  } finally {
    await browser.close();
    await web.close();
    await background.close();
    await rm(parent, { force: true, recursive: true });
  }
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
