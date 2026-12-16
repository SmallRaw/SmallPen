import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openPackage } from "@smallpen/local-package";
import { onlyScreen, renameInPage, seedLegacyIds } from "./helpers/named.mjs";

const cli = fileURLToPath(
  new URL("../apps/cli/bin/smallpen.mjs", import.meta.url),
);
const fixture = new URL("./fixtures/roundtrip.smallpen", import.meta.url);
const page = ["--page", "Round Trip"];
// The PNG export that every scratch-file test drives.
const png = (path) => ["export", path, ...page, "--format", "png", "--json"];
async function run(argv, cwd, env) {
  const reply = await promisify(execFile)(process.execPath, [cli, ...argv], {
    cwd,
    env: env && { ...process.env, ...env },
  });
  return { ...reply, value: JSON.parse(reply.stdout) };
}

test("large full results use unique searchable files in one folder; stdout is explicit", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-result-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packagePath = join(root, "app.smallpen");
  await cp(fixture, packagePath, { recursive: true });
  await seedLegacyIds(packagePath, "roundtrip");
  const argv = ["view", packagePath, ...page, "--full", "--json"];
  let previous;
  let current = "Editable Rectangle";
  for (const marker of ["First\n", "Second\n"]) {
    await renameInPage(packagePath, "Round Trip.html", current, marker.repeat(8000));
    current = marker.repeat(8000);
    const reply = await run(argv, root);
    assert.ok(Buffer.byteLength(reply.stdout) <= 8192);
    assert.equal(reply.stdout, JSON.stringify(reply.value) + "\n");
    const file = reply.value.resultFile;
    assert.equal(file.format, "json");
    const bytes = await readFile(file.path);
    assert.equal(file.sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.equal(file.bytes, bytes.length);
    assert.ok(JSON.parse(bytes).text.includes(marker.repeat(8000)));
    if (previous) {
      assert.notEqual(file.path, previous.path);
      assert.equal(join(file.path, ".."), join(previous.path, ".."));
      assert.ok(await readFile(previous.path));
      assert.notEqual(file.sha256, previous.sha256);
    }
    previous = file;
    const inline = await run([...argv, "--stdout"], root);
    assert.ok(inline.value.text.includes(marker.repeat(8000)));
    assert.equal(inline.value.resultFile, undefined);
  }
});

test("cleanup stays inside managed scratch files and honors the native temporary folder", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-tmp-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nativeTemp = join(root, "system-tmp");
  await mkdir(nativeTemp);
  const env = { TMPDIR: nativeTemp, TEMP: nativeTemp, TMP: nativeTemp };
  const argv = png(fileURLToPath(fixture));
  const first = (await run(argv, root, env)).value;
  assert.ok(first.output.startsWith(nativeTemp));
  const folder = join(first.output, "..");
  const unrelated = join(folder, "user-notes.txt");
  const retained = join(root, "deliverable.png");
  await writeFile(unrelated, "keep me");
  await run([...argv, "--output", retained], root, env);
  const retainedBytes = await readFile(retained);
  await run(argv, root, env);
  assert.equal(await readFile(unrelated, "utf8"), "keep me");
  assert.deepEqual(await readFile(retained), retainedBytes);
  assert.ok((await readdir(folder)).includes("user-notes.txt"));
});

test(
  "temporary output rejects a symlinked CLI directory without touching its target",
  { skip: process.platform === "win32" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "smallpen-tmp-symlink-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const outside = join(root, "outside");
    const nativeTemp = join(root, "system-tmp");
    await mkdir(outside);
    await mkdir(nativeTemp);
    await writeFile(join(outside, "render.png"), "keep target");
    await symlink(
      outside,
      join(nativeTemp, `smallpen-cli-${process.getuid()}`),
    );
    const env = {
      ...process.env,
      TMPDIR: nativeTemp,
      TEMP: nativeTemp,
      TMP: nativeTemp,
    };
    await assert.rejects(
      promisify(execFile)(
        process.execPath,
        [cli, ...png(fileURLToPath(fixture))],
        { cwd: root, env },
      ),
      (error) =>
        JSON.parse(error.stdout).error.code === "invalid_artifact_directory",
    );
    assert.equal(
      await readFile(join(outside, "render.png"), "utf8"),
      "keep target",
    );
  },
);

test("large layout text is searchable as exact LF text", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-text-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packagePath = join(root, "app.smallpen");
  await cp(fixture, packagePath, { recursive: true });
  await seedLegacyIds(packagePath, "roundtrip");
  await renameInPage(packagePath, "Round Trip.html", "Editable Rectangle", "Large layout name ".repeat(8000));
  const reply = (
    await run(
      ["view", packagePath, ...page, "--as", "wireframe", "--full", "--json"],
      root,
    )
  ).value;
  const complete = JSON.parse(await readFile(reply.resultFile.path, "utf8"));
  const text = await readFile(reply.resultFile.text.path, "utf8");
  assert.equal(text, complete.text);
  assert.ok(text.includes("Large layout name ".repeat(8000)));
  assert.ok(text.includes("\n"));
  assert.equal(text.includes("\r"), false);
});

test("PNG exports use random names in one folder and survive subsequent calls", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-png-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const images = [];
  for (const scale of ["1", "0.5", "1"]) {
    const image = (
      await run([...png(fileURLToPath(fixture)), "--scale", scale], root)
    ).value;
    assert.match(image.output, /smallpen-\d{13}-[a-f0-9-]{36}-render\.png$/);
    assert.equal(image.imageBase64, undefined);
    images.push(image);
  }
  assert.equal(new Set(images.map(({ output }) => output)).size, 3);
  assert.equal(new Set(images.map(({ output }) => join(output, ".."))).size, 1);
  assert.equal(images[0].renderHash, images[2].renderHash);
  assert.notEqual(images[0].width, images[1].width);
  for (const image of images) {
    const bytes = await readFile(image.output);
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      image.renderHash,
    );
  }
});

test("ordinary CLI exposes no Code Mode command", async () => {
  const reply = await run(["help", "--json"]);
  assert.ok(reply.value.commands.some(({ command }) => command === "check"));
  assert.equal(
    reply.value.commands.some(({ command }) => command === "code"),
    false,
  );
  await assert.rejects(
    promisify(execFile)(process.execPath, [cli, "code", "--json"]),
    (error) => JSON.parse(error.stdout).error.code === "unknown_command",
  );
});

test("caller-owned exports cannot use the CLI scratch tree, including path aliases", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-reserved-export-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const argv = png(fileURLToPath(fixture));
  const first = (await run(argv, root)).value;
  const before = await readFile(first.output);
  for (const path of [first.output, await realpath(first.output)]) {
    await assert.rejects(
      promisify(execFile)(process.execPath, [cli, ...argv, "--output", path], {
        cwd: root,
      }),
      (error) => JSON.parse(error.stdout).error.code === "reserved_output_path",
    );
    assert.deepEqual(await readFile(first.output), before);
  }
});

test("old CLI files are removed after 30 minutes; fresh, active and unrelated files remain", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-ttl-artifacts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nativeTemp = join(root, "system-tmp");
  await mkdir(nativeTemp);
  const env = { TMPDIR: nativeTemp, TEMP: nativeTemp, TMP: nativeTemp };
  const argv = png(fileURLToPath(fixture));
  const first = (await run(argv, root, env)).value;
  const directory = join(first.output, "..");
  const prefix = first.output.slice(0, -"-render.png".length);
  const marker = `${prefix}-owner-${process.pid}.json`;
  const oldTime = new Date(Date.now() - 31 * 60 * 1000);
  await utimes(first.output, oldTime, oldTime);
  await writeFile(marker, "");
  await utimes(marker, oldTime, oldTime);
  const unrelated = join(directory, "notes.txt");
  await writeFile(unrelated, "keep me");
  await utimes(unrelated, oldTime, oldTime);
  const retained = join(root, "retained.png");
  await run([...argv, "--output", retained], root, env);
  await utimes(retained, oldTime, oldTime);
  const second = (await run(argv, root, env)).value;
  assert.ok(await readFile(first.output));
  await rm(marker);
  await run(["help", "--json"], root, env);
  await assert.rejects(readFile(first.output), { code: "ENOENT" });
  assert.ok(await readFile(second.output));
  assert.ok(await readFile(retained));
  assert.equal(await readFile(unrelated, "utf8"), "keep me");
});

test("expired temporary Token exports are removed while active and retained exports survive", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-token-retention-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { TMPDIR: root, TEMP: root, TMP: root };
  const args = ["token", "export", fileURLToPath(fixture), "--json"];
  const exported = (await run(args, root, env)).value;
  if (process.platform !== "win32")
    assert.equal((await stat(exported.files[0].file)).mode & 0o777, 0o600 & ~process.umask());
  const retained = (await run([...args, "--output", join(root, "retained")], root, env)).value;
  const results = join(exported.directory, "..");
  const id = randomUUID();
  const legacy = join(results, `tokens-${id}`);
  const unrelated = join(results, `tokens-${randomUUID()}`);
  await mkdir(legacy);
  await mkdir(unrelated);
  await writeFile(join(legacy, "light.css"), ":root {}");
  await writeFile(join(unrelated, "notes.txt"), "keep");
  const old = new Date(Date.now() - 31 * 60 * 1000);
  for (const path of [exported.files[0].file, exported.directory, retained.files[0].file, retained.directory,
    join(legacy, "light.css"), legacy, join(unrelated, "notes.txt"), unrelated]) {
    await utimes(path, old, old);
  }
  const prefix = basename(exported.directory).replace(/-tokens$/, "");
  const marker = join(results, `${prefix}-owner-${process.pid}.json`);
  await writeFile(marker, "");
  await run(["version", "--json"], root, env);
  await assert.rejects(readdir(legacy), { code: "ENOENT" });
  assert.ok(await readFile(exported.files[0].file));
  await rm(marker);
  await run(["version", "--json"], root, env);
  await assert.rejects(readdir(exported.directory), { code: "ENOENT" });
  assert.ok(await readFile(retained.files[0].file));
  assert.equal(await readFile(join(unrelated, "notes.txt"), "utf8"), "keep");
});

test("concurrent exports all succeed with separate matching PNGs in the same folder", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-concurrent-artifacts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nativeTemp = join(root, "system-tmp");
  await mkdir(nativeTemp);
  const env = { TMPDIR: nativeTemp, TEMP: nativeTemp, TMP: nativeTemp };
  const scales = [1, 0.5, 1, 0.5, 1, 0.5];
  const images = (
    await Promise.all(
      scales.map((scale) =>
        run(
          [...png(fileURLToPath(fixture)), "--scale", String(scale)],
          root,
          env,
        ),
      ),
    )
  ).map(({ value }) => value);
  assert.equal(new Set(images.map(({ output }) => output)).size, 6);
  assert.equal(new Set(images.map(({ output }) => join(output, ".."))).size, 1);
  assert.notEqual(images[0].width, images[1].width);
  for (const image of images)
    assert.equal(
      createHash("sha256")
        .update(await readFile(image.output))
        .digest("hex"),
      image.renderHash,
    );
  assert.equal(
    (await readdir(join(images[0].output, ".."))).some((name) =>
      /-owner-\d+\.json$/.test(name),
    ),
    false,
  );
});
