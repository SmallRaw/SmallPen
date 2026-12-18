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
const root = await mkdtemp(join(tmpdir(), "smallpen-design-"));
const packagePath = join(root, "design.smallpen");
const frontendRoot = fileURLToPath(
  new URL("../../frontend/resources/public", import.meta.url),
);
let browser, web, background;
try {
  await writePackage(packagePath, {
    "tokens.css": ":root {\n  --radius-control: 12px;\n}\n",
    "assets/test.svg":
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="blue"/></svg>',
    "components/Badge.html":
      '<sp-component name="Badge"><div class="w-[84px] h-[42px] bg-[#331177]"><p data-name="Caption">Test</p></div></sp-component>',
    "pages/Board.html":
      pageHtml(`<body data-name="Board" class="w-[720px] h-[570px] bg-white">
    <div data-name="Box" data-shape="rectangle" class="left-[40px] top-[80px] w-[120px] h-[60px] bg-[#11ab88]"></div>
    <div data-name="Oval" data-shape="ellipse" class="left-[100px] top-[80px] w-[120px] h-[60px] bg-[#1166ab]"></div>
    <div data-name="Frame" class="left-[440px] top-[80px] w-[120px] h-[60px] bg-[#770088]"></div>
    <p data-name="Words" class="left-[40px] top-[170px] w-[100px] h-[40px]">Hello</p>
    <img data-name="Photo" src="../assets/test.svg" alt="" class="left-[240px] top-[170px] w-[120px] h-[60px]">
    <svg data-name="Triangle" viewBox="0 0 80 80" class="left-[440px] top-[170px] w-[80px] h-[80px] fill-[#665522]"><path d="M0 0 L80 80 L0 80 Z"/></svg>
    <div data-name="Bundle" data-shape="group" class="left-[40px] top-[300px] w-[90px] h-[60px]"><div data-name="Inner" class="w-[90px] h-[60px] bg-[#ab0055]"></div></div>
    <div data-name="Clip" data-shape="mask" class="left-[240px] top-[300px]"><div data-name="Mask" class="w-[90px] h-[60px] bg-[#000000]"></div><div data-name="InMask" class="w-[100px] h-[80px] bg-[#abcdef]"></div></div>
    <sp-use data-name="Copy" component="Badge" class="left-[440px] top-[300px]"></sp-use>
    </body>`),
  });
  background = await serveLocalPackage({ packagePath, port: 0 });
  web = await servePenpotFrontend({
    backendUrl: background.url,
    frontendRoot,
    port: 0,
  });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { height: 1000, width: 1280 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  page.on("response", (r) => {
    if (r.url().endsWith("/v1/penpot/commit") && !r.ok())
      errors.push(r.status());
  });
  page.setDefaultTimeout(10000);
  await page.goto(web.workspaceUrl);
  await page.getByTestId("viewport").waitFor({ timeout: 45000 });
  const collapse = page.locator('button[aria-controls="left-sidebar-aside"], button[class*="collapsed-button"]:not([aria-controls])');
  for (const expanded of ["true", "false"]) {
    const button = collapse.and(page.locator(`[aria-expanded="${expanded}"]`));
    await button.waitFor();
    const bounds = await button.boundingBox();
    const icon = await button.locator("svg").boundingBox();
    assert.ok(bounds.x >= 0 && icon.x >= bounds.x && icon.y >= bounds.y);
    assert.ok(icon.x + icon.width <= bounds.x + bounds.width && icon.y + icon.height <= bounds.y + bounds.height);
    await button.click();
  }
  const manager = page.getByTestId("smallpen-token-matrix");
  const tokensTab = page.getByRole("tab", { name: "Tokens" });
  const expandMatrix = manager.getByTestId("smallpen-token-matrix-expand");
  await tokensTab.click();
  await manager.waitFor();
  await manager.getByText("radius-control", { exact: true }).waitFor();
  const compact = await manager.boundingBox();
  assert.equal(await manager.getAttribute("data-expanded"), "false");
  await expandMatrix.click();
  assert.equal(await manager.getAttribute("data-expanded"), "true");
  assert.ok((await manager.boundingBox()).width > compact.width * 2);
  await expandMatrix.click();
  assert.equal(await manager.getAttribute("data-expanded"), "false");
  assert.equal((await manager.boundingBox()).width, compact.width);
  await manager.getByRole("button", { name: "关闭", exact: true }).click();
  await manager.waitFor({ state: "hidden" });

  const row = (name) =>
    page
      .getByTestId("layer-row")
      .filter({ hasText: new RegExp("^" + name + "$") })
      .first();
  const side = page.getByTestId("right-sidebar");
  const toggle = row("Board").getByTestId("toggle-content");
  const openBoard = async () => {
    await page.getByTestId("viewport").waitFor({ timeout: 45000 });
    if ((await toggle.getAttribute("aria-expanded")) !== "true")
      await toggle.click();
  };
  const types = [
    "Board",
    "Box",
    "Oval",
    "Frame",
    "Words",
    "Photo",
    "Triangle",
    "Bundle",
    "Clip",
    "Copy",
  ];
  const opacity = side.locator("input:visible").first();
  const select = async (name) => {
    await row(name).click();
    // The options panel throttles selection changes by 200ms.
    await page.waitForTimeout(350);
    await opacity.waitFor();
  };
  const saved = async (check) => {
    const file = join(packagePath, "pages/Board.html");
    for (let i = 0; i < 120; i++) {
      try {
        if (check(await readFile(file, "utf8"))) return;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await page.waitForTimeout(100);
    }
    assert.fail("Expected design change was not saved");
  };
  await openBoard();
  for (const [i, name] of types.entries()) {
    await select(name);
    assert.equal(await opacity.inputValue(), "100", name);
    await opacity.fill(String(91 - i));
    await opacity.press("Enter");
  }
  await select("Photo");
  const radius = side.locator("input:visible").nth(6);
  await radius.fill("12");
  await radius.press("Enter");
  const fixed = side.locator("label[for=fixed-on-scroll]");
  await fixed.click();
  await saved(
    (html) =>
      /<img[^>]*rounded-\[12px\][^>]*fixed-scroll/.test(html) &&
      types.every((_, i) => html.includes(`opacity-[${(91 - i) / 100}]`)),
  );
  await page.reload();
  await openBoard();
  for (const [i, name] of types.entries()) {
    await select(name);
    // Mounting a freshly reopened board can display the initial opacity
    // until the editor has finished projecting the saved selection.
    const expected = String(91 - i);
    for (
      let attempt = 0;
      attempt < 40 && (await opacity.inputValue()) !== expected;
      attempt++
    )
      await page.waitForTimeout(100);
    assert.equal(await opacity.inputValue(), expected, name);
  }
  for (const name of ["Words", "Bundle", "Clip", "Photo"]) {
    await select(name);
    await page.getByRole("tab", { name: "检查" }).click();
    await side.getByText("Opacity", { exact: true }).first().waitFor();
    if (name === "Photo")
      await side.getByText("120px", { exact: true }).first().waitFor();
    await page.getByRole("tab", { name: "设计" }).click();
  }
  await select("Photo");
  assert.equal(await radius.inputValue(), "12");
  assert(await side.locator("#fixed-on-scroll").isChecked());
  await fixed.click();
  await saved((html) => !html.includes("fixed-scroll"));
  await row("Box").click();
  await row("Oval").click({ modifiers: ["Shift"] });
  await page.waitForTimeout(400);
  assert.equal(await side.locator('input[value="union"]').count(), 1);
  assert.equal(
    await side.locator('use[href="#icon-boolean-flatten"]').count(),
    1,
  );
  assert.equal(await opacity.inputValue(), "");
  await opacity.fill("75");
  await opacity.press("Enter");
  await saved((html) => (html.match(/opacity-\[0\.75\]/g) ?? []).length === 2);
  await page.getByRole("button", { name: /搜索/ }).first().click();
  await page
    .getByRole("button", { name: /筛选|过滤/ })
    .first()
    .click();
  await page.locator('li[data-filter="image"]').click();
  await row("Photo").waitFor();
  await page.waitForTimeout(400);
  assert.deepEqual(
    await page
      .getByTestId("layer-row")
      .filter({ visible: true })
      .allTextContents(),
    ["Photo"],
  );
  await page.reload();
  await openBoard();
  await select("Box");
  await row("Oval").click({ modifiers: ["Shift"] });
  await page.waitForTimeout(400);
  const chooseBoolean = async (kind) => {
    await side
      .locator("label")
      .filter({ has: page.locator(`input[value="${kind}"]`) })
      .first()
      .click();
    await saved((html) => html.includes(`data-boolean="${kind}"`));
  };
  await chooseBoolean("union");
  await page.reload();
  await openBoard();
  await select("Union");
  assert(await side.locator('input[value="union"]').isChecked());
  for (const kind of ["difference", "intersection", "exclude"])
    await chooseBoolean(kind);
  const undo = () => page.keyboard.press("ControlOrMeta+z");
  await undo();
  await saved((html) => /data-boolean="intersection".*w-\[60px\]/.test(html));
  const flatten = () =>
    side
      .locator("button")
      .filter({ has: page.locator('use[href="#icon-boolean-flatten"]') })
      .click();
  await flatten();
  await saved(
    (html) =>
      /<svg data-name="Union"[^>]*>\s*<path d="M/.test(html) &&
      !html.includes('data-name="Oval"'),
  );
  await undo();
  await saved(
    (html) =>
      html.includes('data-boolean="intersection"') &&
      html.includes('data-name="Box"') &&
      html.includes('data-name="Oval"'),
  );
  await page.reload();
  await openBoard();
  await select("Union");
  assert(await side.locator('input[value="intersection"]').isChecked());
  await row("Union").getByTestId("toggle-content").click();
  await select("Box");
  await flatten();
  await saved((html) => html.includes('<svg data-name="Box"'));
  await undo();
  await saved((html) =>
    html.includes('data-shape="rectangle" data-name="Box"'),
  );
  await select("Copy");
  await side
    .locator("button")
    .filter({ has: page.locator('use[href="#icon-menu"]') })
    .first()
    .click();
  await page.getByText("解绑实例", { exact: true }).first().click();
  await saved(
    (html) =>
      html.includes('<div data-name="Copy"') &&
      html.includes('data-name="Caption"'),
  );
  await undo();
  await saved((html) =>
    html.includes('<sp-use component="Badge" data-name="Copy"'),
  );
  await select("Photo");
  await flatten();
  await saved((html) =>
    /<svg[^>]*data-name="Photo"[^>]*bg-\[url\(\.\.\/assets\/test\.svg\)\]/.test(
      html,
    ),
  );
  await undo();
  await saved((html) =>
    /<img[^>]*data-name="Photo"[^>]*src="\.\.\/assets\/test\.svg"/.test(html),
  );
  // Creating a main from a shape wraps it in a new frame in the same commit.
  await select("Oval");
  await page.keyboard.press("ControlOrMeta+k");
  await saved((html) => html.includes("data-main-component="));
  await undo();
  await saved((html) => !html.includes("data-main-component="));

  await select("Frame");
  await page.keyboard.press("ControlOrMeta+k");
  await saved((html) => html.includes("data-main-component="));
  await page.reload();
  await openBoard();
  await select("Frame");
  await page.keyboard.press("ControlOrMeta+d");
  await saved((html) => html.includes("data-copy-of="));
  await page.reload();
  await openBoard();
  await select("Frame 2");
  await page.keyboard.press("ControlOrMeta+Shift+k");
  await saved((html) => !html.includes("data-copy-of="));
  await undo();
  await saved((html) => html.includes("data-copy-of="));
  // Under zh-CN the duplicate suffix is localized. Two CSS selectors must
  // still identify distinct columns, including before either has a value.
  await tokensTab.click();
  await expandMatrix.click();
  const matrixAction = (name) => manager.getByRole("button", { name, exact: true });
  const changedTokens = () => page.waitForResponse((response) =>
    response.url().endsWith("/v1/penpot/commit") && response.ok());
  await Promise.all([changedTokens(), matrixAction("添加模式").click()]);
  await manager.getByText("default", { exact: true }).first().waitFor();
  await Promise.all([changedTokens(), matrixAction("添加细分项").click()]);
  await page.reload();
  await page.getByTestId("viewport").waitFor();
  if (!(await manager.isVisible())) await tokensTab.click();
  const radiusRow = manager.locator('[data-variable="radius-control"]');
  await radiusRow.waitFor();
  assert.doesNotMatch(await manager.innerText(), /全部变量|Token 管理器|可继承变量|全局/);
  if (await manager.getAttribute("data-expanded") === "true") await expandMatrix.click();
  assert.equal(await radiusRow.locator("[data-column]").count(), 1);
  await radiusRow.getByRole("button", { name: /› radius-control/ }).click();
  assert.equal(await radiusRow.locator("[data-column]").count(), 2);
  await expandMatrix.click();
  await manager.getByText("default-2", { exact: true }).first().waitFor();
  const filter = manager.getByRole("checkbox");
  await filter.check();
  await radiusRow.waitFor({ state: "hidden" });
  await filter.uncheck();
  await manager.getByRole("searchbox").fill("radius-control");
  const inherited = manager.locator('[data-state="inherited"]');
  await inherited.first().getByRole("button").first().click();
  const overrideInput = manager.getByRole("combobox").first();
  await overrideInput.fill("16");
  await Promise.all([changedTokens(), overrideInput.press("Enter")]);
  const overridden = await readFile(join(packagePath, "tokens.css"), "utf8");
  assert.match(overridden, /--radius-control: 16px;/);
  assert.match(overridden, /:root\s*\{[^}]*--radius-control: 12px;/);
  await Promise.all([changedTokens(), radiusRow.locator('[data-column]:not([data-column="base"]) button[aria-label^="清除此项"]').click()]);
  const cleared = await readFile(join(packagePath, "tokens.css"), "utf8");
  assert.equal(cleared.match(/--radius-control:/g)?.length, 1);
  await inherited.nth(1).waitFor();
  await manager.getByTestId("shared-view").click();
  const organizer = manager.getByRole("dialog");
  await manager.getByTestId("shared-organize").click();
  const destination = organizer.getByRole("combobox", { name: "radius-control" });
  await destination.selectOption({ label: "仅移到 theme/default" });
  await organizer.getByText(/这些选项将失去共享值：default-2/).waitFor();
  await organizer.getByRole("button", { name: "取消" }).click();
  assert.equal(await readFile(join(packagePath, "tokens.css"), "utf8"), cleared);
  const defaultCell = radiusRow.locator('[data-column="base"]');
  await defaultCell.getByRole("button", { name: "12", exact: true }).click();
  const valueInput = defaultCell.getByRole("combobox");
  await valueInput.fill("18");
  await Promise.all([changedTokens(), valueInput.press("Enter")]);
  const css = await readFile(join(packagePath, "tokens.css"), "utf8");
  assert.match(css, /:root\s*\{[^}]*--radius-control: 18px;/);
  assert.equal(css.match(/--radius-control:/g)?.length, 1);
  await manager.getByTestId("shared-view").click();
  await inherited.nth(1).getByText("18", { exact: true }).waitFor();
  await manager.getByText("radius-control", { exact: true }).click({ button: "right" });
  await Promise.all([changedTokens(), page.getByText("删除令牌", { exact: true }).click()]);
  await radiusRow.waitFor({ state: "hidden" });
  assert.doesNotMatch(await readFile(join(packagePath, "tokens.css"), "utf8"), /--radius-control:/);
  await manager.locator('[data-column="base"]').waitFor({ state: "hidden" });
  const secondOption = manager.locator("button[aria-pressed]").and(
    manager.getByRole("button", { name: /default-2/ }),
  );
  if (await secondOption.getAttribute("aria-pressed") === "false") {
    await Promise.all([changedTokens(), secondOption.click()]);
  }
  await matrixAction("添加变量").click();
  await page.getByText("Border Radius", { exact: true }).click();
  await page.getByPlaceholder(/令牌名称/).fill("radius-control");
  await page.getByPlaceholder(/输入值或/).fill("18");
  await Promise.all([changedTokens(), page.getByRole("button", { name: "保存", exact: true }).click()]);
  await radiusRow.waitFor();
  const restored = await readFile(join(packagePath, "tokens.css"), "utf8");
  assert.doesNotMatch(restored, /:root\s*\{[^}]*--radius-control:/);
  assert.match(restored, /data-theme="default-2"\]\s*\{[^}]*--radius-control: 18px;/);
  assert.equal(await radiusRow.locator("[data-column]").count(), 2);
  assert.equal(restored.match(/--radius-control:/g)?.length, 1);
  await matrixAction("关闭").click();
  await openBoard();
  await select("Frame");
  await side.locator('button:has(use[href="#icon-add"])').last().click();
  const signatures = {
    PNG: "89504e470d0a1a0a",
    JPG: "ffd8ff",
    WEBP: "52494646",
    SVG: "3c3f786d6c",
    PDF: "25504446",
  };
  let format = "PNG";
  let png;
  for (const [next, signature] of Object.entries(signatures)) {
    if (next !== format) {
      await side.getByText(format, { exact: true }).click();
      await page.getByText(next, { exact: true }).last().click();
      format = next;
    }
    // Download immediately. The sidebar can still hold the previous format.
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 22000 }),
      side.getByText("导出 1 个元素", { exact: true }).click(),
    ]);
    const bytes = await readFile(await download.path());
    assert.ok(bytes.subarray(0, 8).toString("hex").startsWith(signature), next);
    if (next === "PNG") {
      png = bytes;
      assert.equal(bytes.readUInt32BE(16), 120);
      assert.equal(bytes.readUInt32BE(20), 60);
    }
    if (next === "WEBP") assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
    if (next === "SVG") assert.match(bytes.toString(), /<svg/);
  }
  await page.locator("#image-upload").setInputFiles({
    name: "Reimport.png", mimeType: "image/png", buffer: png,
  });
  await saved((html) => html.includes("assets/Reimport.png"));
  await page.reload();
  await openBoard();
  await row("Reimport").waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await web?.close();
  await background?.close();
  await rm(root, { force: true, recursive: true });
}
