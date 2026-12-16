import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pageHtml } from "./helpers/named.mjs";

const cli = new URL("../apps/cli/bin/smallpen.mjs", import.meta.url);

async function run(args, expected = 0, cwd) {
  const child = spawn(process.execPath, [cli.pathname, ...args], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  assert.equal(code, expected, stdout || stderr);
  return JSON.parse(stdout);
}

// The design an agent writes as files: Tokens, a Button with two
// properties, and a Tasks / Board page that places it.
const FILES = {
  "tokens.css": ":root {\n  --color-brand: #4f46e5;\n  --spacing-2: 8px;\n  --spacing-4: 16px;\n}\n",
  "components/Button.html": `<sp-component name="Button" props="Style: primary | secondary; Size: md | sm">
  <div class="flex flex-row py-2 px-4 bg-brand rounded-[8px]">
    <p data-name="Label" class="text-[#ffffff] text-[14px]">Go</p>
  </div>
  <sp-variant when="Style: secondary" class="bg-[#ffffff]">
    <p data-name="Label" class="text-brand"></p>
  </sp-variant>
  <sp-variant when="Size: sm">
    <p data-name="Label" class="text-[12px]"></p>
  </sp-variant>
</sp-component>
`,
  "pages/Tasks/Board.html": pageHtml(`<body class="flex flex-row">
  <div data-name="Sidebar" class="w-[240px] h-full"></div>
  <div data-name="Content" class="flex flex-col w-full h-full">
    <div data-name="Top bar" class="flex flex-row w-full">
      <p data-name="Title">Sprint</p>
      <sp-use component="Button" data-name="New task">
        <p data-name="Label">New task</p>
      </sp-use>
    </div>
  </div>
</body>`, { title: "Board", depth: 2 }),
};

let shared;
async function designed() {
  if (shared) return shared;
  shared = (async () => {
    const root = await mkdtemp(join(tmpdir(), "smallpen-look-"));
    const path = (await run(["init", join(root, "demo"), "--json"])).packagePath;
    for (const [name, content] of Object.entries(FILES)) {
      await mkdir(dirname(join(path, name)), { recursive: true });
      await writeFile(join(path, name), content);
    }
    const checked = await run(["check", path, "--json"]);
    assert.equal(checked.ok, true, JSON.stringify(checked.issues));
    return { root, path };
  })();
  return shared;
}

test("view by name reads the package, every kind and one thing as text, without IDs", async () => {
  const { path } = await designed();
  const overview = await run(["view", path, "--as", "text", "--json"]);
  assert.match(overview.text, /Button · Style: primary\|secondary · Size: md\|sm · 4 variants/);
  assert.match(overview.text, /Tasks \/ Board — desktop 1440×900\n\s+Sidebar, Content/);

  const tokens = await run(["view", path, "--token", "spacing", "--json"]);
  assert.match(tokens.text, /spacing-2\s+8\n\s+spacing-4\s+16/, "Tokens read in natural order");
  assert.equal(tokens.tokenCount, 2);

  const page = await run(["view", path, "--page", "Board", "--json"]);
  assert.deepEqual(page.target, { page: "Tasks / Board", platform: "desktop" });
  assert.doesNotMatch(page.text, /#node_/);
  const part = await run(["view", path, "--page", "Board", "--element", "Top bar", "--json"]);
  assert.match(part.text, /^Top bar ·/);
  assert.doesNotMatch(part.text, /Sidebar/, "a part shows only that part");

  const variant = await run(["view", path, "--component", "Button", "--variant", "secondary", "--json"]);
  assert.equal(variant.target.variant, "Style: secondary; Size: md");
  assert.match(variant.text, /Structure of Style: secondary; Size: md:/);
  const element = await run(["view", path, "--component", "Button", "--variant", "Size=sm", "--element", "Label", "--json"]);
  assert.match(element.text, /Element in Style: primary; Size: sm:\nLabel · TEXT/);
});

test("view by name draws sheets and pages as wireframes and PNGs", async () => {
  const { path } = await designed();
  const sheet = await run(["view", path, "--component", "Button", "--as", "png", "--json"]);
  assert.equal(sheet.target.variants, 4);
  assert.ok((await stat(sheet.output)).size > 0);
  assert.ok(sheet.width < 2000, "a part draws on a narrow sheet");
  const wire = await run(["view", path, "--page", "Board", "--as", "wireframe", "--json"]);
  assert.match(wire.text, /ASCII WIREFRAME/);
  const pages = await run(["view", path, "--pages", "--as", "png", "--json"]);
  assert.equal(pages.items.length, 1);
  assert.ok(pages.items.every(({ output }) => output.endsWith(".png")));
});

test("view by name lists issues by name and names what it cannot find", async () => {
  const { path } = await designed();
  const issues = await run(["view", path, "--as", "issues", "--json"]);
  assert.equal(issues.checked, 2);
  assert.equal(issues.issueCount, 0, "variants are measured one by one, so no label overflows");
  assert.ok(!JSON.stringify(issues).includes("nodeId"));
  const page = await run(["view", path, "--page", "Nope", "--json"], 1);
  assert.equal(page.error.code, "unknown_page");
  assert.ok(page.error.details.pages.includes("Tasks / Board"));
  const variant = await run(["view", path, "--component", "Button", "--variant", "huge", "--json"], 1);
  assert.equal(variant.error.code, "unknown_variant");
  assert.ok(variant.error.details.variants.includes("Style: secondary; Size: sm"));
  const element = await run(["view", path, "--page", "Board", "--element", "Nope", "--json"], 1);
  assert.ok(element.error.details.elements.includes("Content / Top bar / New task"));
  const two = await run(["view", path, "--page", "Board", "--tokens", "--json"], 1);
  assert.equal(two.error.code, "too_many_view_targets");
  const tokenIssues = await run(["view", path, "--tokens", "--as", "issues", "--json"], 1);
  assert.equal(tokenIssues.error.code, "issues_not_for_tokens");
});

test("page PNGs retain the image for every page in a batch", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-page-images-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "demo.smallpen");
  await cp((await designed()).path, path, { recursive: true });
  await writeFile(join(path, "pages/Small.html"), pageHtml('<body class="w-[240px] h-[140px]"></body>'));

  const args = ["view", path, "--pages", "--as", "png"];
  const { items } = await run(args);
  assert.equal(items.length, 2);
  assert.equal(new Set(items.map(item => item.output)).size, 2);
  for (const item of items) {
    const png = await readFile(item.output);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [item.width, item.height]);
  }

  const directory = join(await realpath(root), "review files", "pages");
  const retained = [...args, "--output", "review files/pages"];
  const first = await run(retained, 0, root);
  assert.deepEqual(first.items.map(item => item.page), items.map(item => item.page));
  assert.deepEqual(first.items.map(item => item.output), [
    join(directory, "page-0001.png"), join(directory, "page-0002.png"),
  ]);
  for (const [index, item] of first.items.entries()) {
    assert.deepEqual(await readFile(item.output), await readFile(items[index].output));
  }

  await writeFile(first.items[0].output, "old preview");
  await writeFile(join(directory, "notes.txt"), "keep");
  const again = await run(retained, 0, root);
  assert.deepEqual(again.items, first.items);
  assert.deepEqual(await readFile(again.items[0].output), await readFile(items[0].output));
  assert.deepEqual((await readdir(directory)).sort(), ["notes.txt", "page-0001.png", "page-0002.png"]);
  assert.equal(await readFile(join(directory, "notes.txt"), "utf8"), "keep");
});

test("batch PNG output rejects a file as its directory", async (t) => {
  const { path } = await designed();
  const root = await mkdtemp(join(tmpdir(), "smallpen-page-output-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "preview.png");
  await writeFile(file, "keep");
  const result = await run(["view", path, "--pages", "--as", "png", "--output", file], 1);
  assert.equal(result.error.code, "invalid_output_directory");
  assert.equal(await readFile(file, "utf8"), "keep");
});

test("page text lists only the selected platform and uses its own outline", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-page-platform-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "demo.smallpen");
  await cp((await designed()).path, path, { recursive: true });
  await writeFile(join(path, "pages/Home.html"), pageHtml("<body></body>"));
  await writeFile(join(path, "pages/Tasks/Board.mobile.html"), pageHtml(
    '<body class="w-[360px] h-[800px]"><div data-name="Mobile toolbar" class="w-[300px] h-[40px]"></div></body>', { depth: 2 }));

  const mobile = await run(["view", path, "--pages", "--platform", "mobile"]);
  assert.equal(mobile.target.pages, 1);
  assert.match(mobile.text, /Board — mobile 360×800\n\s+Mobile toolbar/);
  assert.doesNotMatch(mobile.text, /desktop|Home|Sidebar/);
  const absent = await run(["view", path, "--pages", "--platform", "tablet"]);
  assert.equal(absent.target.pages, 0);
  assert.equal(absent.text, "(no pages)");
});
