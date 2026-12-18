import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("../scripts/attach-desktop.sh", import.meta.url),
);
const mock = `
gh(){
  case "$1 $2" in
    "api repos/test/commits/"*) echo "$TAG_SHA" ;;
    "api repos/test/releases/tags/"*) cat release.json ;;
    "release upload")
      test "$3" = v1.2.3
      test -f "$4"
      echo "$4"
      jq --arg name "$4" --arg digest "sha256:$HASH" '.assets += [{name:$name, state:"uploaded", size:3, digest:$digest}]' release.json > next
      mv next release.json ;;
    *) exit 2 ;;
  esac
}
source "$1"
`;

async function fixture(t, platform) {
  const cwd = await mkdtemp(join(tmpdir(), "smallpen-release-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const file =
    platform === "macOS"
      ? "SmallPen-macOS-arm64-unsigned.zip"
      : "SmallPen-Windows-x64.zip";
  const hash = createHash("sha256").update("zip").digest("hex");
  await writeFile(join(cwd, file), "zip");
  await writeFile(join(cwd, "SHA256SUMS"), hash + "  " + file + "\r\n");
  await writeFile(join(cwd, "SOURCE_COMMIT"), "abc\r\n");
  await writeFile(
    join(cwd, "release.json"),
    JSON.stringify({ draft: false, assets: [] }),
  );
  const run = (tag = "abc") =>
    spawnSync("bash", ["-c", mock, "bash", script], {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        PLATFORM: platform,
        GH_REPO: "test",
        GITHUB_SHA: "abc",
        TAG_SHA: tag,
        VERSION: "1.2.3",
        HASH: hash,
      },
    });
  return { cwd, file, hash, run };
}

test("Mac metadata follows the archive and checksum and retries never replace assets", async (t) => {
  const { cwd, file, hash, run } = await fixture(t, "macOS");
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(first.stdout.trim().split("\n"), [
    file,
    file + ".sha256",
    "macos-arm64.json",
  ]);
  assert.deepEqual(JSON.parse(await readFile(join(cwd, "macos-arm64.json"))), {
    version: "1.2.3",
    commit: "abc",
    file,
    size: 3,
    sha256: hash,
  });
  const again = run();
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, "");
  const release = JSON.parse(await readFile(join(cwd, "release.json")));
  release.assets.pop();
  await writeFile(join(cwd, "release.json"), JSON.stringify(release));
  assert.equal(run().stdout, "macos-arm64.json\n");
});
test("Windows publishes independently without creating a Mac feed", async (t) => {
  const { file, run } = await fixture(t, "Windows");
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [file, file + ".sha256"]);
});
test("desktop rejects mismatched tags and corrupt artifacts before upload", async (t) => {
  const { file, cwd, run } = await fixture(t, "macOS");
  assert.notEqual(run("other").status, 0);
  await writeFile(join(cwd, file), "bad");
  assert.notEqual(run().status, 0);
  assert.deepEqual(
    JSON.parse(await readFile(join(cwd, "release.json"))).assets,
    [],
  );
});
