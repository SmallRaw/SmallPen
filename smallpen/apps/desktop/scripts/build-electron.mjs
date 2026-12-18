#!/usr/bin/env node
import { spawn } from "node:child_process";
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeAsarIntegrityDigest,
  readInfoPlist,
  readOption,
  resolveBuildTarget,
  writeAsarIntegrityDigest,
} from "./macos-packaging.mjs";
import { retryDownloads } from "./retry-download.mjs";
import { stagePayload } from "./stage-payload.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const smallpen = resolve(root, "../..");
const args = process.argv.slice(2);

function runCommand(command, commandArgs) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, commandArgs, { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0
        ? resolveRun()
        : reject(new Error(`${command} exited ${code}`)),
    );
  });
}

async function main() {
  const { platform, arch, signer, rcodesign } = resolveBuildTarget(args);
  const { packager } =
    await import("../tools/node_modules/@electron/packager/dist/index.js");
  const { flipFuses, FuseVersion, FuseV1Options } =
    await import("../tools/node_modules/@electron/fuses/dist/index.js");
  const { FetchDownloader } =
    await import("../tools/node_modules/@electron/get/dist/FetchDownloader.js");
  const { version: electronVersion } = JSON.parse(
    await readFile(join(root, "electron.json")),
  );
  const metadata = JSON.parse(await readFile(join(root, "package.json")));
  const output = resolve(
    readOption(args, "--output") ??
      join(
        root,
        "dist",
        platform === "darwin" ? "SmallPen.app" : "SmallPen-Windows-x64",
      ),
  );
  try {
    await access(output);
    throw new Error(
      `Output already exists: ${output}. Choose a new --output path.`,
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await mkdir(dirname(output), { recursive: true });
  const staging = await mkdtemp(join(dirname(output), ".smallpen-electron-"));
  const resources = join(staging, "payload");
  await stagePayload(
    smallpen,
    resources,
    resolve(
      readOption(args, "--frontend-root") ??
        join(smallpen, "../frontend/resources/public"),
    ),
  );
  const appRoot = join(resources, "app");
  await cp(join(smallpen, "../LICENSE"), join(appRoot, "LICENSE"));
  await writeFile(
    join(appRoot, "package.json"),
    JSON.stringify(
      {
        name: "smallpen-desktop",
        productName: "SmallPen",
        version: metadata.version,
        type: "module",
        main: "apps/desktop/src/electron-main.mjs",
      },
      null,
      2,
    ),
  );
  const paths = await packager({
    dir: appRoot,
    out: join(staging, "built"),
    name: "SmallPen",
    platform,
    arch,
    electronVersion,
    download: { downloader: retryDownloads(new FetchDownloader()) },
    appVersion: metadata.version,
    appBundleId: "app.smallpen.desktop",
    appCategoryType: "public.app-category.graphics-design",
    asar: true,
    // The staging allowlist already contains only required modules. Its root
    // deliberately has no npm dependency graph for a pruner to re-resolve.
    prune: false,
    extraResource: [join(resources, "frontend")],
    extendInfo: {
      CFBundleDocumentTypes: [
        {
          CFBundleTypeExtensions: ["smallpen"],
          CFBundleTypeName: "SmallPen Package",
          CFBundleTypeRole: "Editor",
          LSTypeIsPackage: true,
        },
      ],
    },
  });
  const built = paths[0];
  const app = platform === "darwin" ? join(built, "SmallPen.app") : built;
  if (platform === "darwin") {
    // Packager places Electron's notices beside the .app. Our archive contains
    // only the .app, so keep the notices inside its Resources before signing.
    for (const name of ["LICENSE", "LICENSES.chromium.html"]) {
      try {
        await cp(join(built, name), join(app, "Contents/Resources", name));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    if (process.platform !== "darwin") {
      // @electron/packager skips embedding the Electron 41+ ASAR integrity
      // digest on non-macOS hosts because Apple's codesign is absent. Embed
      // the digest here and re-sign the full bundle below with rcodesign.
      const info = await readInfoPlist(app);
      const digest = computeAsarIntegrityDigest(info.ElectronAsarIntegrity);
      await writeAsarIntegrityDigest(
        join(
          app,
          "Contents/Frameworks/Electron Framework.framework/Electron Framework",
        ),
        digest,
      );
    }
  }
  await flipFuses(platform === "darwin" ? app : join(app, "SmallPen.exe"), {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: false,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
  if (platform === "darwin") {
    if (signer === "codesign") {
      await runCommand("codesign", [
        "--force",
        "--deep",
        "--preserve-metadata=entitlements",
        "--sign",
        "-",
        app,
      ]);
    } else {
      await runCommand(rcodesign, ["sign", app]);
    }
  }
  await rename(app, output);
  // Keep staging recoverable for inspection; never erase a prior build.
  console.log(
    JSON.stringify({
      status: "built",
      app: output,
      platform,
      arch,
      signer,
      electronVersion,
      staging,
    }),
  );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
