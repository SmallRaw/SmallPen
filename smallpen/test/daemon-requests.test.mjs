// The launcher normally starts a new process in tests. Exercise the same CLI
// entry point repeatedly, as the daemon does, without relying on socket timing.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { selectTokenThemes } from "@smallpen/core";
import { openPackage } from "@smallpen/local-package";
import { executeCli } from "../apps/cli/bin/smallpen.mjs";
import { runValidationJobs } from "../apps/cli/bin/validation-runner.mjs";
import { pageHtml, writePackage } from "./helpers/named.mjs";

async function request(t, args, expected = 0) {
  let output = "";
  const previous = process.exitCode;
  const write = process.stdout.write.bind(process.stdout);
  const stdout = t.mock.method(process.stdout, "write", (chunk, ...rest) => {
    // node:test can report binary events to the parent between awaits.
    if (typeof chunk !== "string") return write(chunk, ...rest);
    output += chunk;
    return true;
  });
  try {
    const code = await executeCli(args);
    assert.equal(code, expected, output.slice(0, 1000));
  } finally {
    stdout.mock.restore();
    process.exitCode = previous;
  }
  return args.includes("--json") ? JSON.parse(output) : output;
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "smallpen-requests-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const page = pageHtml(
    '<body class="w-[240px] h-[140px] bg-surface"><p data-name="Notice" class="w-[200px] h-[60px] text-ink">Sample</p></body>',
  );
  const path = await writePackage(join(directory, "demo.smallpen"), {
    "tokens.css": `:root { }
:root[data-color="light"] {
  --color-surface: #ffffff;
  --color-ink: #25232c;
}
:root[data-color="dark"] {
  --color-surface: #1b1b1f;
  --color-ink: #222222;
}
`,
    "pages/Review.html": page,
  });
  const draft = join(directory, "Trial.html");
  await writeFile(draft, page.replace("Sample", "Draft only"));
  return { path, draft };
}

test("a warm check follows theme changes without a file revision change", async (t) => {
  const { path } = await fixture(t);
  const check = (...selection) => request(t, [
    "check", path, "--render", "--page", "Review", ...selection, "--json", "--stdout",
  ]);
  const light = await check("--theme", "color/light");
  const dark = await check("--theme", "color/dark");
  const again = await check("--theme", "color/light");
  assert.equal(light.ok, true);
  assert.equal(light.packageId, undefined);
  assert.equal(light.revision, dark.revision);
  assert.equal(again.revision, light.revision);
  assert.deepEqual([light, dark, again].map((r) => r.render.issueCount), [0, 1, 0]);
  assert.equal(dark.render.issues[0].where, "Notice");
  const all = await check("--all-themes", "--full");
  assert.deepEqual(all.render.coverage.targets.map((target) => target.themes), [
    ["color/light"], ["color/dark"],
  ]);
  assert.deepEqual(all.render.issues.map((issue) => issue.themes), ["color/dark"]);
  const reverse = await check("--theme", "color/dark", "--full");
  const back = await check("--theme", "color/light", "--full");
  assert.deepEqual([reverse, back].map((r) => r.render.issueCount), [1, 0]);
  assert.deepEqual(back.render.coverage.targets[0].themes, ["color/light"]);
});

test("all-theme coverage follows the selected options of two independent groups", async (t) => {
  const { path } = await fixture(t);
  await writeFile(join(path, "tokens.css"), `:root { }
:root[data-color="light"] { --color-surface: #ffffff; }
:root[data-color="dark"] { --color-surface: #1b1b1f; }
:root[data-ink="pale"] { --color-ink: #eeeeee; }
:root[data-ink="strong"] { --color-ink: #222222; }
`);
  const { render } = await request(t, [
    "check", path, "--render", "--all-themes", "--page", "Review", "--json", "--full", "--stdout",
  ]);
  assert.equal(render.coverage.failedTargetCount, 0);
  assert.ok(render.coverage.skipped.every(({ check }) => check === "visual-intent"));
  assert.equal(render.coverage.completedTargetCount, 4);
  assert.deepEqual(render.coverage.targets.map(({ themes }) => themes.join(" + ")), render.combinations);
  assert.deepEqual(render.issues.map(({ themes }) => themes), ["color/light + ink/pale", "color/dark + ink/strong"]);
});

test("a pooled worker follows the product's selection of Foundation themes", async (t) => {
  const { path } = await fixture(t);
  const product = await openPackage(path);
  const foundation = await openPackage(await writePackage(join(dirname(path), "Foundation.smallpen"), {
    "tokens.css": `:root { }
:root[data-brand="base"] { --color-logo: #335599; }
:root[data-brand="accent"] { --color-logo: #ee5511; }
`,
  }, { packageId: "pkg_foundation" }));
  const linked = {
    ...product,
    manifest: { ...product.manifest, dependencies: [{ packageId: foundation.manifest.packageId }] },
  };
  const screen = product.entries[product.manifest.entries.screens[0]];
  const selector = { screenId: screen.id, presentationId: screen.presentations[0].id };
  for (const brand of ["brand/base", "brand/accent", "brand/base"]) {
    const workspace = selectTokenThemes({ product: linked, foundation }, ["color/light", brand]);
    const { results: [result] } = await runValidationJobs(workspace, [{ selector }]);
    assert.equal(result.error, undefined);
    assert.deepEqual(result.report.selection.themes, ["color/light", brand]);
  }
});

for (const [command, options, expected] of [
  ["view", [], 0],
  ["export", ["--format", "spec"], 0],
  ["check", ["--render"], 0],
  ["view", ["--theme", "color/missing"], 1],
]) {
  test(`a draft ends with its ${command} request (exit ${expected})`, async (t) => {
    const { path, draft } = await fixture(t);
    const before = await request(t, ["view", path, "--json"]);
    const result = await request(t, [command, path, "--draft", draft, ...options, "--json"], expected);
    if (!expected) assert.equal(result.draft.page, "Trial");
    const after = await request(t, ["view", path, "--json"]);
    assert.equal(after.revision, before.revision);
    assert.equal(after.text, before.text);
    const absent = await request(t, ["view", path, "--page", "Trial", "--json"], 1);
    assert.equal(absent.error.code, "unknown_page");
  });
}

test("JSON and text honor --stdout for just the current daemon request", async (t) => {
  const help = ["help", "rules", "--full"];
  const inline = await request(t, [...help, "--json", "--stdout"]);
  assert.equal(inline.resultFile, undefined);
  assert.ok(inline.outputBytes > 8192);
  const compact = await request(t, [...help, "--json"]);
  assert.ok(compact.resultFile.path);
  assert.ok(compact.outputBytes <= 8192);
  const text = await request(t, [...help, "--stdout"]);
  assert.deepEqual(JSON.parse(text), JSON.parse(await readFile(compact.resultFile.path, "utf8")));
  assert.match(await request(t, help), /^Complete text:/);
});

test("a full reply keeps IDs for one request only", async (t) => {
  const { path } = await fixture(t);
  const args = ["export", path, "--page", "Review", "--format", "spec", "--json", "--stdout"];
  const full = await request(t, [...args, "--full"]);
  assert.ok(full.packageId);
  const brief = await request(t, args);
  assert.equal(brief.packageId, undefined);
  assert.equal(brief.revision, full.revision);
});

test("an explicit base64 request keeps large image evidence inline", async (t) => {
  const { path } = await fixture(t);
  const reply = await request(t, [
    "export", path, "--page", "Review", "--format", "png", "--evidence", "--base64", "--full", "--json",
  ]);
  assert.ok(reply.outputBytes > 8192);
  assert.match(reply.image.imageBase64, /^iVBOR/);
  assert.equal(reply.resultFile, undefined);
});

test("package overview gives copyable theme paths and a runnable follow-up", async (t) => {
  const { path } = await fixture(t);
  const view = await request(t, ["view", path, "--json"]);
  assert.match(view.text, /color\/light \(default\).*color\/dark/);
  const follow = view.nextOperations.find(({ argv }) => argv.includes("color/dark"));
  assert.ok(follow);
  const checked = await request(t, follow.argv);
  assert.equal(checked.issues[0].where, "Notice");
});

test("evidence accepts a prefix or an explicit PNG name without doubling the suffix", async (t) => {
  const { path } = await fixture(t);
  for (const [name, stem] of [["Review", "Review"], ["dark.png", "dark"], ["sample.v2.PNG", "sample.v2"]]) {
    const prefix = join(dirname(path), stem);
    const output = join(dirname(path), name);
    const reply = await request(t, [
      "export", path, "--page", "Review", "--format", "png", "--evidence",
      "--theme", "color/dark", "--output", output, "--json",
    ]);
    assert.equal(reply.imagePath, name === stem ? `${prefix}.png` : output);
    assert.equal(reply.specPath, `${prefix}.spec.txt`);
    assert.equal(reply.wireframePath, `${prefix}.wireframe.txt`);
    assert.equal(reply.evidencePath, `${prefix}.json`);
    assert.equal((await readFile(reply.imagePath)).toString("ascii", 1, 4), "PNG");
    assert.equal(JSON.parse(await readFile(reply.evidencePath, "utf8")).issues[0].where, "Notice");
  }
});

test("brief help shows actionable syntax and the difference between reads and accepted edits", async (t) => {
  const help = async (command) => JSON.stringify(await request(t, ["help", command, "--json"]));
  const view = await help("view");
  assert.match(view, /--as spec/);
  assert.match(view, /--theme color\/dark/);
  assert.match(view, /--as issues/);
  assert.match(view, /--draft-name/);
  const check = await help("check");
  assert.match(check, /render\.issues/);
  assert.match(check, /accept/i);
  const save = await help("export");
  assert.match(save, /--format png --evidence --output/);
  assert.match(save, /evidencePath/);
});

test("view and export suggest each other's corresponding option without executing the wrong command", async (t) => {
  const { path } = await fixture(t);
  for (const [command, wrong, right] of [["view", "--format", "--as"], ["export", "--as", "--format"]]) {
    const { error } = await request(t, [command, path, wrong, "spec", "--json"], 1);
    assert.equal(error.code, "unknown_option");
    assert.equal(error.details.suggestion, right);
    assert.ok(error.message.includes(right));
    assert.equal(error.writeState, "not-applied");
  }
});
