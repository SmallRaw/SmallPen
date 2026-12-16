import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const execute = promisify(execFile);
const cli = new URL("../apps/cli/bin/smallpen.mjs", import.meta.url).pathname;

async function run(args, expected = 0) {
  let result;
  try {
    result = {
      code: 0,
      ...(await execute(process.execPath, [cli, ...args, "--json"])),
    };
  } catch (error) {
    result = error;
  }
  assert.equal(result.code, expected, result.stdout || result.stderr);
  return JSON.parse(result.stdout);
}

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), "smallpen-token-export-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const created = await run(["init", join(root, "app")]);
  return { root, path: created.packages.package.path };
}

test("token export advertises JSON and CSS custom properties", async () => {
  const schema = await run(["schema", "command", "token", "export"]);
  assert.deepEqual(schema.parameters.tokenFormat.values, ["json", "flat", "css"]);
});

for (const format of ["ts"]) {
  test(`token export refuses ${format} before writing any files`, async (t) => {
    const { root, path } = await project(t);
    const revision = (await run(["check", path])).revision;
    const output = join(root, "output");
    const result = await run(
      ["token", "export", path, "--format", format, "--output", output],
      1,
    );
    assert.equal(result.error.code, "unknown_token_format");
    await assert.rejects(access(output), { code: "ENOENT" });
    assert.equal((await run(["check", path])).revision, revision);
  });
}

for (const format of [undefined, "flat"]) {
  test(`token export retains ${format ?? "default nested JSON"} values and selection`, async (t) => {
    const { root, path } = await project(t);
    await writeFile(
      join(path, "tokens.css"),
      ':root {\n  --color-surface: #ffffff;\n  --spacing-md: 16px;\n  --string-title: "Tasks";\n  --flag-sidebar: false;\n}\n',
    );
    const result = await run([
      "token",
      "export",
      path,
      "--output",
      join(root, "output"),
      ...(format ? ["--format", format] : []),
    ]);
    assert.equal(result.format, format ?? "json");
    assert.equal(basename(result.files[0].file), "tokens.json");
    assert.deepEqual(result.themes, []);
    const actual = JSON.parse(await readFile(result.files[0].file, "utf8"));
    const expected =
      format === "flat"
        ? {
            "color-surface": "#ffffff",
            "spacing-md": 16,
            "string-title": "Tasks",
            "flag-sidebar": false,
          }
        : {
            color: { surface: "#ffffff" },
            spacing: { md: 16 },
            string: { title: "Tasks" },
            flag: { sidebar: false },
          };
    assert.deepEqual(actual, expected);
  });
}

test("CSS export preserves its source package, including every theme block", async (t) => {
  const { root, path } = await project(t);
  const css = ':root { --color-page: #ffffff; }\n:root[data-appearance="dark"] { --color-page: #000000; }\n';
  const source = join(path, "tokens.css");
  await writeFile(source, css);
  const outputs = [path];
  if (process.platform !== "win32") {
    const alias = join(root, "package-link");
    await symlink(path, alias);
    const retained = join(root, "retained");
    await mkdir(retained);
    await symlink(source, join(retained, "tokens.css"));
    outputs.push(alias, retained);
  }
  for (const directory of outputs) {
    const result = await run(["token", "export", path, "--format", "css", "--output", directory], 1);
    assert.equal(result.error.code, "token_output_inside_package");
    assert.equal(await readFile(source, "utf8"), css);
  }
  const revision = (await run(["check", path])).revision;
  const review = await run(["token", "export", path, "--output", join(path, "review")]);
  assert.deepEqual(JSON.parse(await readFile(review.files[0].file)), { color: { page: "#000000" } });
  assert.equal((await run(["check", path])).revision, revision);
});

test("Token export protects package assets before writing any theme file", async (t) => {
  const { root, path } = await project(t);
  const css = ':root[data-mode="light"] { --color-page: #ffffff; }\n:root[data-mode="dark"] { --color-page: #000000; }\n';
  await writeFile(join(path, "tokens.css"), css);
  const args = ["token", "export", path, "--by", "mode", "--output"];
  const assets = join(path, "assets");
  const rejected = await run([...args, assets], 1);
  assert.equal(rejected.error.code, "token_output_inside_package");
  await assert.rejects(access(join(assets, "light.json")), { code: "ENOENT" });

  const retained = join(root, "theme-files");
  await mkdir(retained);
  if (process.platform !== "win32") {
    const alias = join(retained, "dark.json");
    await symlink(join(path, "tokens.css"), alias);
    assert.equal((await run([...args, retained], 1)).error.code, "token_output_inside_package");
    await assert.rejects(access(join(retained, "light.json")), { code: "ENOENT" });
    await rm(alias);
  }
  const result = await run([...args, retained]);
  assert.equal(result.files.length, 2);
  assert.deepEqual(JSON.parse(await readFile(join(retained, "dark.json"))), { color: { page: "#000000" } });
});

test("retained Token exports honor umask and keep an existing file's permissions", { skip: process.platform === "win32" }, async (t) => {
  const { root, path } = await project(t);
  const args = ["token", "export", path, "--output", join(root, "output")];
  const { files } = await run(args);
  assert.equal((await stat(files[0].file)).mode & 0o777, 0o666 & ~process.umask());
  await chmod(files[0].file, 0o660);
  await run(args);
  assert.equal((await stat(files[0].file)).mode & 0o777, 0o660);
});
