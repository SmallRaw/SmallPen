import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { link, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

const repository = "SmallRaw/SmallPen";
const archive = "SmallPen-macOS-arm64-unsigned.zip";
const manifest = "macos-arm64.json";
const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function newer(version, current) {
  const a = version.split(".").map(Number);
  const b = current.split("-")[0].split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return current.includes("-");
}

async function get(url, timeout, request) {
  const response = await request(url, { signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error("GitHub returned HTTP " + response.status);
  return response;
}

export async function checkMacUpdate(current, request = fetch) {
  // A newer release may still be waiting for its Mac runner.
  const releases = await (
    await get(
      "https://api.github.com/repos/" + repository + "/releases?per_page=100",
      10000,
      request,
    )
  ).json();
  let candidate;
  for (const { tag_name: tag, assets, draft, prerelease } of releases) {
    if (draft || prerelease || !stable.test(tag)) continue;
    const version = tag.slice(1);
    if (!newer(version, candidate?.version ?? current)) continue;
    const uploaded = (name) =>
      assets.find((a) => a.name === name && a.state === "uploaded");
    const zip = uploaded(archive);
    if (zip && uploaded(manifest)) candidate = { version, zip };
  }
  if (!candidate) return null;
  const { version, zip } = candidate;
  const base =
    "https://github.com/" + repository + "/releases/download/v" + version + "/";
  const data = await (await get(base + manifest, 10000, request)).json();
  if (
    data.version !== version ||
    data.file !== archive ||
    data.size !== zip.size ||
    !Number.isSafeInteger(data.size) ||
    data.size <= 0 ||
    !/^[a-f0-9]{64}$/.test(data.sha256) ||
    zip.digest !== "sha256:" + data.sha256
  )
    throw new Error("Invalid Mac release metadata");
  return { version, url: base + archive, sha256: data.sha256, size: data.size };
}

export async function downloadMacUpdate(update, destination, request = fetch) {
  const temp = await mkdtemp(join(dirname(destination), ".smallpen-"));
  try {
    const path = join(temp, "download");
    const hash = createHash("sha256");
    const response = await get(update.url, 600000, request);
    let bytes = 0;
    await pipeline(
      response.body,
      async function* (chunks) {
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > update.size) throw new Error("Unexpected download size");
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(path, { flags: "wx" }),
    );
    if (bytes !== update.size || hash.digest("hex") !== update.sha256)
      throw new Error("Download verification failed");
    if (process.platform === "darwin") {
      const timestamp = Math.floor(Date.now() / 1000).toString(16);
      execFileSync("/usr/bin/xattr", [
        "-w",
        "com.apple.quarantine",
        "0083;" + timestamp + ";SmallPen;",
        path,
      ]);
    }
    // Publish only complete files, never overwrite a user's existing download.
    await link(path, destination);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

let checking = false;
export async function runMacUpdate(
  { app, dialog, shell },
  manual,
  request = fetch,
) {
  if (checking) {
    if (manual)
      await dialog.showMessageBox({
        message: "An update check or download is already in progress.",
      });
    return;
  }
  checking = true;
  let interactive = manual;
  try {
    const stamp = join(app.getPath("userData"), "last-update-check");
    if (!manual) {
      const elapsed =
        Date.now() - Number(await readFile(stamp, "utf8").catch(() => 0));
      if (elapsed >= 0 && elapsed < 86400000) return;
    }
    const current = app.getVersion();
    const update = await checkMacUpdate(current, request);
    await writeFile(stamp, String(Date.now())).catch(() => {});
    if (!update) {
      if (manual)
        await dialog.showMessageBox({
          message: "No newer stable Mac release is available.",
          detail: "Installed: " + current,
        });
      return;
    }
    const answer = await dialog.showMessageBox({
      message: "SmallPen " + update.version + " is available",
      detail:
        "Installed: " +
        current +
        ". Download the ZIP and replace SmallPen manually. This build is not notarized.",
      buttons: ["Download ZIP", "Later"],
      cancelId: 1,
    });
    if (answer.response !== 0) return;
    interactive = true;
    const { filePath, canceled } = await dialog.showSaveDialog({
      defaultPath: join(
        app.getPath("downloads"),
        "SmallPen-" + update.version + "-macOS-arm64.zip",
      ),
    });
    if (canceled || !filePath) return;
    await downloadMacUpdate(update, filePath, request);
    shell.showItemInFolder(filePath);
    await dialog.showMessageBox({
      message: "Download verified",
      detail:
        "Quit SmallPen, unzip the download and drag SmallPen into Applications.",
    });
  } catch (error) {
    if (interactive)
      dialog.showErrorBox(
        "SmallPen update",
        error.code === "EEXIST"
          ? "Choose a new file name. The existing file was not replaced."
          : error.message,
      );
  } finally {
    checking = false;
  }
}
