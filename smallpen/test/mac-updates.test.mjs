import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  runMacUpdate,
  checkMacUpdate,
  downloadMacUpdate,
} from "../apps/desktop/src/mac-updates.mjs";

const file = "SmallPen-macOS-arm64-unsigned.zip";
const sha256 = createHash("sha256").update("abc").digest("hex");
const data = { version: "1.10.0", file, size: 3, sha256 };
const release = {
  tag_name: "v1.10.0",
  assets: [
    { name: file, state: "uploaded", size: 3, digest: "sha256:" + sha256 },
    { name: "macos-arm64.json", state: "uploaded" },
  ],
};
const feed =
  (versions, manifest = data) =>
  async (url) =>
    Response.json(url.endsWith("/macos-arm64.json") ? manifest : versions);

test("Mac checks find the newest ready stable archive even during partial publication", async () => {
  const update = await checkMacUpdate(
    "1.9.0",
    feed([
      { ...release, tag_name: "v3.0.0", draft: true },
      { ...release, tag_name: "v2.1.0", prerelease: true },
      { ...release, tag_name: "v2.0.0", assets: release.assets.slice(0, 1) },
      { ...release, tag_name: "v1.11.0-beta.2" },
      release,
      { ...release, tag_name: "v1.9.2" },
    ]),
  );
  assert.equal(
    update.url,
    "https://github.com/SmallRaw/SmallPen/releases/download/v1.10.0/" + file,
  );
});
test("stable releases never downgrade or reinstall the current Mac app", async () => {
  assert.equal(await checkMacUpdate("1.10.0", feed([release])), null);
  assert.equal(await checkMacUpdate("1.11.0-alpha.1", feed([release])), null);
  assert.equal(
    (await checkMacUpdate("1.10.0-rc.1", feed([release]))).version,
    "1.10.0",
  );
});
test("Mac checks reject manifest drift from the release digest", async () => {
  await assert.rejects(
    checkMacUpdate(
      "1.0.0",
      feed([release], { ...data, sha256: "a".repeat(64) }),
    ),
    /metadata/,
  );
});
test("Mac downloads publish only verified content without overwriting files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "smallpen-update-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const path = join(dir, "app.zip");
  const download = (bytes) =>
    downloadMacUpdate(data, path, async () => new Response(bytes));
  await assert.rejects(download("bad"), /verification/);
  await assert.rejects(download("abcd"), /size/);
  assert.deepEqual(await readdir(dir), []);
  await download("abc");
  assert.equal(await readFile(path, "utf8"), "abc");
  await writeFile(path, "prior");
  await assert.rejects(download("abc"), { code: "EEXIST" });
  assert.equal(await readFile(path, "utf8"), "prior");
});

test("startup respects Later and the daily interval while manual checks run immediately", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "smallpen-interval-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let prompts = 0;
  const requests = [];
  const host = {
    app: { getPath: () => dir, getVersion: () => "1.0.0" },
    dialog: {
      showMessageBox: async () => {
        prompts++;
        return { response: 1 };
      },
      showErrorBox: assert.fail,
    },
  };
  const check = (manual) =>
    runMacUpdate(host, manual, (url) => {
      requests.push(url);
      return feed([release])(url);
    });
  await check(false);
  await check(false);
  assert.equal(prompts, 1);
  await check(true);
  assert.equal(prompts, 2);
  assert.equal(requests.length, 4);
  assert.ok(requests.every((url) => !url.endsWith(".zip")));
});

test("offline startup stays quiet and manual check reports the failure", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "smallpen-offline-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const errors = [];
  const host = {
    app: { getPath: () => dir, getVersion: () => "1.0.0" },
    dialog: { showErrorBox: (_, message) => errors.push(message) },
  };
  const offline = async () => new Response(null, { status: 503 });
  await runMacUpdate(host, false, offline);
  assert.deepEqual(errors, []);
  await runMacUpdate(host, true, offline);
  assert.deepEqual(errors, ["GitHub returned HTTP 503"]);
});
