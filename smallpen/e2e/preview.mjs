import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serveLocalPackage } from "@smallpen/background";
import { servePenpotFrontend } from "@smallpen/web";
import { pageHtml, writePackage } from "../test/helpers/named.mjs";

const require = createRequire(
  new URL("../../frontend/package.json", import.meta.url),
);
const { chromium } = require("playwright");
const root = await mkdtemp(join(tmpdir(), "smallpen-preview-"));
const packagePath = join(root, "design.smallpen");
const frontendRoot = fileURLToPath(
  new URL("../../frontend/resources/public", import.meta.url),
);
let browser, web, background;
try {
  await writePackage(packagePath, {
    "assets/banner.svg":
      '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="blue"/></svg>',
    "pages/Access.html": pageHtml(
      '<body data-name="Access" data-flow="Sign in" class="w-[360px] h-[600px] bg-[#ffffff]"><div data-name="Submit" data-click="Home; result: Accepted; result: Expired=Error; result: Pending=Waiting" class="left-[30px] top-[150px] w-[300px] h-[60px] bg-[#703dfa]"></div><img data-name="Banner" src="../assets/banner.svg" alt="" class="left-[30px] top-[300px] w-[120px] h-[60px]"></body>',
    ),
    "pages/Waiting.html": pageHtml(
      '<body data-name="Waiting" data-after-delay="Access; delay: 800ms; result: Retry; result: Fail=Error" class="w-[360px] h-[600px] bg-white"></body>',
    ),
    "pages/Home.html": pageHtml(
      '<body data-name="Home" data-click="Waiting" class="w-[360px] h-[600px] bg-[#90ffcc]"></body>',
    ),
    "pages/Checks/Obstacle.html": pageHtml(
      '<body data-name="Obstacle" class="w-[1600px] h-[600px] bg-white"></body>',
      { depth: 2 },
    ),
    "pages/Return/Bottom.html": pageHtml(
      '<body data-name="Bottom" data-click="Access" class="w-[360px] h-[600px] bg-white"></body>',
      { depth: 2 },
    ),
    "pages/Error.html": pageHtml(
      '<body data-name="Error" data-canvas="Failures" data-click="back" class="w-[360px] h-[600px] bg-[#ffc090]"></body>',
    ),
  });
  background = await serveLocalPackage({ packagePath, port: 0 });
  web = await servePenpotFrontend({
    backendUrl: background.url,
    frontendRoot,
    port: 0,
  });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { height: 900, width: 1440 },
  });
  const errors = [];
  page.context().on("page", listen);
  function listen(p) {
    p.on("pageerror", (e) => {
      errors.push(e);
      console.log(e);
    });
    p.on("console", (m) => {
      if (m.type() === "error") console.log(m.text().slice(0, 500));
    });
    p.setDefaultTimeout(12000);
  }
  listen(page);
  await page.goto(web.workspaceUrl);
  await page.getByTestId("viewport").waitFor({ timeout: 45000 });
  const access = page
    .getByTestId("layer-row")
    .filter({ hasText: "Access" })
    .first();
  const toggle = access.getByTestId("toggle-content");
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  await page.getByTestId("layer-row").filter({ hasText: "Submit" }).click();
  await page.getByRole("tab", { name: "Prototype" }).click();
  assert.equal(
    await page.locator('g[data-result="Pending"] title').textContent(),
    "Pending → Waiting",
  );
  const pending = page.locator('g[data-result="Pending"]');
  const accepted = page.locator('g[data-result="Accepted"]');
  // The default route and alternatives share a trigger, not a destination.
  // Expired is on another canvas, so Pending's visual index differs from its slot.
  const panel = page.getByTestId("right-sidebar");
  const singleName = panel.getByRole("textbox", { name: "Result name" });
  const singleTarget = panel.getByRole("combobox", { name: "Destination" });
  await accepted.locator("rect").click();
  assert.equal(await singleName.inputValue(), "Accepted");
  await singleTarget.selectOption({ label: "Failures / Error" });
  assert.equal(
    await pending.locator("title").textContent(),
    "Pending → Waiting",
  );
  await singleTarget.selectOption({ label: "Pages / Home" });
  await pending.locator("rect").click();
  assert.equal(await singleName.inputValue(), "Pending");
  await singleTarget.selectOption({ label: "Failures / Error" });
  assert.equal(
    await accepted.locator("title").textContent(),
    "Accepted → Home",
  );
  await singleTarget.selectOption({ label: "Pages / Waiting" });
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await pending.locator("rect").hover();
  await page.locator('g[data-result="Accepted"][opacity="0.32"]').waitFor();
  assert.equal(await pending.getAttribute("opacity"), "1");
  await page.mouse.move(0, 0);
  await page.locator('g[data-result="Accepted"][opacity="1"]').waitFor();
  await page.keyboard.press("Escape");
  await page.locator("g[data-route]:not([data-result])").first().waitFor();
  // A return across three rows must clear the intervening board.
  const obstacle = await page
    .locator("g.frame-title")
    .filter({ hasText: "Obstacle" })
    .boundingBox();
  const returning = page
    .locator('g[data-route="return"]')
    .filter({ hasText: "Bottom → Access" })
    .locator("path")
    .first();
  assert.equal(
    await returning.evaluate((path, b) => {
      const m = path.getScreenCTM();
      const top = b.y + b.height;
      const length = path.getTotalLength();
      for (let i = 0; i < length; i++) {
        const { x, y } = path.getPointAtLength(i).matrixTransform(m);
        if (
          x > b.x &&
          x < b.x + b.width &&
          y > top + 1 &&
          y < top + (b.width * 600) / 1600 - 1
        )
          return true;
      }
      return false;
    }, obstacle),
    false,
  );
  await page.getByTestId("layer-row").filter({ hasText: "Submit" }).click();
  await accepted.locator("rect").waitFor();
  assert.equal(
    await page.locator("g[data-route]:not([data-result])").count(),
    0,
  );
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const nameField = page.getByRole("textbox", { name: "Interaction name" });
  assert.equal(await nameField.getAttribute("placeholder"), "Submit");
  await nameField.fill("Check account");
  await nameField.press("Enter");
  await accepted.locator("rect").waitFor();
  await page.getByText("Add result", { exact: false }).click();
  const label = panel.getByRole("textbox", { name: "New result name" });
  const saveResult = panel.getByRole("button", { name: "Save", exact: true });
  await label.fill("Locked");
  assert(await saveResult.isDisabled());
  await singleTarget.selectOption({ label: "Failures / Error" });
  await saveResult.click();
  await page.getByText("Add result", { exact: false }).click();
  await label.fill("Locked");
  await singleTarget.selectOption({ label: "Pages / Home" });
  assert(await saveResult.isDisabled());
  await panel.getByRole("alert").waitFor();
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(
    await page.getByRole("textbox", { name: "Result name" }).count(),
    4,
  );
  const path = join(packagePath, "pages/Access.html");
  let saved;
  for (let i = 0; i < 100; i++) {
    // The package directory can briefly disappear during a save.
    try {
      saved = await readFile(path, "utf8");
      if (saved.includes("Locked=Error")) break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await page.waitForTimeout(100);
  }
  assert.match(saved, /Locked=Error/);
  assert.match(saved, /name: Check account/);
  await page.reload();
  await page.getByTestId("viewport").waitFor();
  await page.getByRole("tab", { name: "Prototype" }).click();
  // Double-click the board background above Submit, without selecting its
  // layer or its title. The title spans the rendered width of the board.
  const title = page.locator("g.frame-title").filter({ hasText: "Access" });
  const bounds = await title.boundingBox();
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height + bounds.width / 4;
  await page.mouse.move(x, y, { steps: 10 });
  await page.mouse.dblclick(x, y, { delay: 60 });
  await page
    .getByTestId("right-sidebar")
    .getByText(/^Flow$/i)
    .waitFor();
  // Drafts stay outside the document, even past the autosave interval.
  const sidebar = page.getByTestId("right-sidebar");
  const action = (name) => sidebar.getByRole("button", { name, exact: true });
  const original = await readFile(path, "utf8");
  await action("Add interaction").click();
  await page.waitForTimeout(2500);
  assert(await action("Save").isDisabled());
  assert.equal(await readFile(path, "utf8"), original);
  await action("Cancel").click();
  await action("Add interaction").click();
  await sidebar.getByPlaceholder("Destination").click();
  await page.getByText("Pages / Home", { exact: true }).click();
  assert(await action("Save").isEnabled());
  await action("Cancel").click();
  assert.equal(await readFile(path, "utf8"), original);
  const port = (side) => page.locator(`[data-link-port="${side}"]`);
  const drag = async (el, x, y, escape = false) => {
    const box = await el.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 12 });
    if (escape) await page.keyboard.press("Escape");
    await page.mouse.up();
  };
  await page.keyboard.press("Shift+1");
  await page.waitForTimeout(500);
  const home = await page
    .locator("g.frame-title")
    .filter({ hasText: "Home" })
    .boundingBox();
  const hx = home.x + home.width / 2,
    hy = home.y + home.height + home.width / 3;
  for (const side of ["left", "right", "top", "bottom"]) {
    await port(side).click();
    assert(await action("Save").isDisabled());
    await action("Cancel").click();
  }
  await drag(port("right"), hx, hy, true);
  assert.equal(await action("Save").count(), 0);
  assert.equal(await readFile(path, "utf8"), original);
  const [v] = await Promise.all([
    page.context().waitForEvent("page"),
    page.getByRole("button", { name: "Flow start", exact: true }).click(),
  ]);
  await v.getByRole("button", { name: "Split", exact: true }).waitFor();

  await v
    .locator("label")
    .filter({ hasText: "Check account" })
    .first()
    .waitFor();
  const screen = v.locator("#viewer-section");
  const clickSubmit = async () => {
    const box = await screen.boundingBox();
    assert.ok(box.x > 500);
    await v.mouse.click(box.x + box.width / 2, box.y + box.height / 2 - 120);
  };
  await clickSubmit();
  await v.getByRole("dialog").waitFor();
  await v.keyboard.press("Escape");
  await v.getByRole("dialog").waitFor({ state: "hidden" });
  await clickSubmit();
  await v.getByRole("button", { name: /Locked → Error/ }).click();
  const current = v.locator('button[aria-current="true"]');
  await current.filter({ hasText: "Error" }).waitFor();
  await v.getByText("Links followed 1").waitFor();
  await v.getByTitle("Back", { exact: true }).click();
  await current.filter({ hasText: "Access" }).waitFor();
  await v
    .locator("select")
    .filter({ hasText: "Accepted" })
    .selectOption("Accepted");
  await clickSubmit();
  await current.filter({ hasText: "Home" }).waitFor();
  await v.getByText("Links followed 2").waitFor();
  await v.locator("select").filter({ hasText: "Retry" }).selectOption("Fail");
  await clickSubmit();
  await current.filter({ hasText: "Waiting" }).waitFor();
  await current.filter({ hasText: "Error" }).waitFor();
  await v.getByTitle("Back", { exact: true }).click();
  await current.filter({ hasText: "Home" }).waitFor();
  await v.getByText("Links followed 4").waitFor();
  await v.getByRole("button", { name: "Flow", exact: true }).click();
  assert.equal(await screen.isVisible(), false);
  await v.locator('g[data-decision="true"]').first().waitFor();

  await v.locator("[id^=board-]").filter({ hasText: "Access" }).dblclick();
  await screen.waitFor();
  await v.getByText("Links followed 4").waitFor();
  await v.getByText("Restart", { exact: false }).click();
  await v.getByText("Links followed 0").waitFor();
  await v.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await v.getByRole("button", { name: "Split", exact: true }).isVisible(),
    false,
  );
  await v.getByRole("button", { name: "Flow", exact: true }).click();
  await current.filter({ hasText: "Access" }).waitFor();
  await v.getByRole("button", { name: "Play", exact: true }).click();
  await screen.waitFor();
  await page.bringToFront();
  // First drag from + immediately creates a single click navigation without a draft Save step.
  await drag(port("right"), hx, hy);
  for (let i = 0; i < 100; i++) {
    try {
      saved = await readFile(path, "utf8");
      if (/<body[^>]*data-click="Home"/.test(saved)) break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await page.waitForTimeout(100);
  }
  assert.match(saved, /<body[^>]*data-click="Home"/);
  assert.match(saved, /Locked=Error/);
  assert.equal(await page.locator('[data-branch-port="0"]').count(), 0);
  // Single direct lines keep their center pill visible.
  assert.ok((await page.locator('g[data-route="direct"] rect').count()) >= 1);
  // Dragging + a second time splits into branches (keeping slot 0 as Default) and focuses the new label.
  await drag(port("right"), hx, hy);
  assert.equal(await singleName.inputValue(), "Home");
  assert.equal(
    await singleTarget.locator("option:checked").innerText(),
    "Pages / Home",
  );
  await singleName.fill("Alternative");
  await singleName.press("Enter");
  const alternative = page.locator('g[data-result="Alternative"]');
  await alternative.waitFor();
  const waiting = await page
    .locator("g.frame-title")
    .filter({ hasText: "Waiting" })
    .boundingBox();
  await drag(
    alternative.locator("rect"),
    waiting.x + waiting.width / 2,
    waiting.y + waiting.height + waiting.width / 3,
  );
  await alternative
    .locator("title")
    .filter({ hasText: "Alternative → Waiting" })
    .waitFor({ state: "attached" });
  for (let i = 0; i < 100; i++) {
    try {
      saved = await readFile(path, "utf8");
      if (saved.includes("Alternative=Waiting")) break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await page.waitForTimeout(100);
  }
  assert.match(
    saved,
    /<body[^>]*data-click="Home; result: Alternative=Waiting"/,
  );
  // Dragging from the decision diamond adds a branch immediately and focuses its label.
  await drag(page.locator('[data-branch-port="0"]').first(), hx, hy);
  assert.equal(await singleName.inputValue(), "Home");
  await singleName.fill("Revisit");
  await singleName.press("Enter");
  for (let i = 0; i < 100; i++) {
    try {
      saved = await readFile(path, "utf8");
      if (saved.includes("Revisit=Home")) break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await page.waitForTimeout(100);
  }
  assert.match(saved, /Alternative=Waiting; result: Revisit=Home/);
  assert.doesNotMatch(saved, /<body[^>]*data-after-delay/);
  // Multi-selecting branches with Meta+Click and pressing Backspace deletes all selected branches, never the board.
  await drag(page.locator('[data-branch-port="0"]').first(), hx, hy);
  await singleName.fill("Extra");
  await singleName.press("Enter");
  await page.locator('g[data-result="Extra"] rect').waitFor();
  await page.keyboard.press("Escape");
  assert.equal(
    await page.locator('g[data-result="Extra"]').getAttribute("data-selected"),
    null,
  );
  await page.locator('g[data-result="Revisit"] rect').click({ modifiers: ["Meta"] });
  await page.locator('g[data-result="Extra"] rect').click({ modifiers: ["Meta"] });
  assert.equal(
    await page.locator('g[data-result="Revisit"]').getAttribute("data-selected"),
    "true",
  );
  assert.equal(
    await page.locator('g[data-result="Extra"]').getAttribute("data-selected"),
    "true",
  );
  await page.keyboard.press("Backspace");
  await page.locator('g[data-result="Revisit"]').waitFor({ state: "detached" });
  await page.locator('g[data-result="Extra"]').waitFor({ state: "detached" });
  await alternative.waitFor();
  assert.equal(
    await page.locator("g.frame-title").filter({ hasText: "Access" }).count(),
    1,
  );
  // Marquee box-selecting across all branches selects them and Backspace deletes the interaction without deleting the board.
  await drag(page.locator('[data-branch-port="0"]').first(), hx, hy);
  await singleName.fill("Sweep");
  await singleName.press("Enter");
  const sweepPill = page.locator('g[data-result="Sweep"] rect');
  await sweepPill.waitFor();
  await page.keyboard.press("Escape");
  const obstacleTitle = await page
    .locator("g.frame-title")
    .filter({ hasText: "Obstacle" })
    .boundingBox();
  const sweepBox = await sweepPill.boundingBox();
  // Start in empty canvas left of Obstacle and sweep across all three branch lanes without touching boards.
  const startX = obstacleTitle.x - 40;
  const startY = obstacleTitle.y - 12;
  const endX = sweepBox.x + sweepBox.width / 2;
  const endY = obstacleTitle.y - 42;
  await page.mouse.move(startX, startY, { steps: 5 });
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 8 });
  await page.mouse.up();
  await page.locator('g[data-result="Sweep"][data-selected="true"]').waitFor();
  await page.locator('g[data-result="Alternative"][data-selected="true"]').waitFor();
  await page.keyboard.press("Backspace");
  await page.locator('g[data-result="Sweep"]').waitFor({ state: "detached" });
  await alternative.waitFor({ state: "detached" });
  assert.equal(
    await page.locator("g.frame-title").filter({ hasText: "Access" }).count(),
    1,
  );
  // Reconnect Access -> Home + Alternative=Waiting to confirm re-linking works cleanly after deleting all branches.
  await access.click();
  await drag(port("right"), hx, hy);
  await drag(port("right"), waiting.x + waiting.width / 2, waiting.y + waiting.height + waiting.width / 3);
  await singleName.fill("Alternative");
  await singleName.press("Enter");
  await alternative.waitFor();
  // Imported images store their source in metadata, separate from fills.
  await page.getByRole("tab", { name: "Design", exact: true }).click();
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  await page.getByTestId("layer-row").filter({ hasText: "Banner" }).click();
  const replace = action("Replace image");
  await replace.waitFor();
  const width = sidebar.locator('input[value="120"]');
  await width.fill("110");
  await page.keyboard.press("Enter");
  const chooser = page.waitForEvent("filechooser");
  await replace.click();
  await (
    await chooser
  ).setFiles({
    name: "sun.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="40" fill="red"/></svg>',
    ),
  });
  for (let i = 0; i < 100; i++) {
    try {
      saved = await readFile(path, "utf8");
      if (saved.includes("assets/sun.svg")) break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await page.waitForTimeout(100);
  }
  assert.match(saved, /<img[^>]*src="..\/assets\/sun\.svg"[^>]*w-\[110px\]/);
  assert.match(saved, /Alternative=Waiting/);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await web?.close();
  await background?.close();
  await rm(root, { force: true, recursive: true });
}
