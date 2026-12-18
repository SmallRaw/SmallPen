#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeAsarIntegrityDigest,
  readAsarIntegrityDigest,
  readInfoPlist,
  readOption,
} from "./macos-packaging.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

const HELPERS = [
  "SmallPen Helper",
  "SmallPen Helper (GPU)",
  "SmallPen Helper (Plugin)",
  "SmallPen Helper (Renderer)",
];

const FRAMEWORKS = [
  "Electron Framework",
  "Mantle",
  "ReactiveObjC",
  "Squirrel",
];

function execChecked(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}):\n${result.stderr || result.stdout}`,
    );
  return result.stdout;
}

async function assertExecutable(filePath) {
  const info = await stat(filePath);
  assert.ok(info.isFile(), `Expected executable file: ${filePath}`);
  assert.ok(
    (info.mode & 0o111) !== 0,
    `Expected executable mode bits on ${filePath}`,
  );
}

async function assertSymlinkTo(linkPath, expectedType) {
  const linkInfo = await lstat(linkPath);
  assert.ok(linkInfo.isSymbolicLink(), `Expected symlink: ${linkPath}`);
  const targetInfo = await stat(linkPath);
  if (expectedType === "dir")
    assert.ok(targetInfo.isDirectory(), `Expected symlink to directory: ${linkPath}`);
  else
    assert.ok(targetInfo.isFile(), `Expected symlink to file: ${linkPath}`);
}

export async function verifyMacosBundle(
  appPath,
  {
    expectedVersion,
    rcodesign,
    useNativeCodesign = process.platform === "darwin" && !rcodesign,
  } = {},
) {
  const { getCurrentFuseWire, FuseState, FuseV1Options } = await import(
    "../tools/node_modules/@electron/fuses/dist/index.js"
  );

  // 1. Required files and executable permissions.
  for (const relative of [
    "Contents/Info.plist",
    "Contents/Resources/app.asar",
    "Contents/Resources/frontend/resources/public/index.html",
    "Contents/Resources/LICENSE",
    "Contents/Resources/LICENSES.chromium.html",
    "Contents/_CodeSignature/CodeResources",
  ]) {
    const full = join(appPath, relative);
    assert.ok((await stat(full)).isFile(), `Missing bundle file: ${relative}`);
  }
  await assertExecutable(join(appPath, "Contents/MacOS/SmallPen"));

  for (const helper of HELPERS) {
    const helperApp = join(appPath, "Contents/Frameworks", `${helper}.app`);
    await assertExecutable(join(helperApp, "Contents/MacOS", helper));
    await access(join(helperApp, "Contents/_CodeSignature/CodeResources"));
  }

  // 2. Framework symlinks must stay symlinks (critical across Linux ZIP).
  for (const framework of FRAMEWORKS) {
    const base = join(appPath, "Contents/Frameworks", `${framework}.framework`);
    await assertSymlinkTo(join(base, "Versions/Current"), "dir");
    await assertSymlinkTo(join(base, framework), "file");
    await access(join(base, "Versions/Current/_CodeSignature/CodeResources"));
  }

  // 3. Info.plist metadata & ASAR integrity header.
  const info = await readInfoPlist(appPath);
  assert.equal(info.CFBundleIdentifier, "app.smallpen.desktop");
  assert.equal(info.CFBundleExecutable, "SmallPen");
  if (expectedVersion)
    assert.equal(info.CFBundleShortVersionString, expectedVersion);
  const docTypes = Array.isArray(info.CFBundleDocumentTypes)
    ? info.CFBundleDocumentTypes
    : [];
  assert.ok(
    docTypes.some(
      (entry) =>
        Array.isArray(entry.CFBundleTypeExtensions) &&
        entry.CFBundleTypeExtensions.includes("smallpen") &&
        entry.LSTypeIsPackage === true,
    ),
    "Info.plist must register .smallpen as a document package",
  );
  const asarEntry = info.ElectronAsarIntegrity?.["Resources/app.asar"];
  assert.equal(asarEntry?.algorithm, "SHA256");
  assert.match(asarEntry?.hash ?? "", /^[a-f0-9]{64}$/i);

  // 4. Embedded Electron 41+ ASAR integrity digest inside Electron Framework.
  const frameworkBinary = join(
    appPath,
    "Contents/Frameworks/Electron Framework.framework/Electron Framework",
  );
  const expectedDigest = computeAsarIntegrityDigest(
    info.ElectronAsarIntegrity,
  ).toString("hex");
  const slots = await readAsarIntegrityDigest(frameworkBinary);
  assert.ok(slots.length >= 1, "Missing ASAR integrity digest sentinel");
  for (const slot of slots) {
    assert.equal(slot.used, 1, "ASAR integrity digest slot is not enabled");
    assert.equal(slot.version, 1, "Unexpected ASAR integrity digest version");
    assert.equal(slot.digestHex, expectedDigest);
  }

  // 5. Electron fuses.
  const fuses = await getCurrentFuseWire(appPath);
  assert.equal(fuses[FuseV1Options.RunAsNode], FuseState.DISABLE);
  assert.equal(
    fuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable],
    FuseState.DISABLE,
  );
  assert.equal(
    fuses[FuseV1Options.EnableNodeCliInspectArguments],
    FuseState.DISABLE,
  );
  assert.equal(
    fuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation],
    FuseState.ENABLE,
  );
  assert.equal(fuses[FuseV1Options.OnlyLoadAppFromAsar], FuseState.ENABLE);

  // 6. Code signatures.
  const signedBinaries = [
    "Contents/MacOS/SmallPen",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Helpers/chrome_crashpad_handler",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libvk_swiftshader.dylib",
    ...HELPERS.map(
      (helper) => `Contents/Frameworks/${helper}.app/Contents/MacOS/${helper}`,
    ),
  ];

  let signatureMode;
  if (useNativeCodesign) {
    signatureMode = "codesign";
    execChecked("codesign", ["--verify", "--deep", "--strict", appPath]);
  } else {
    signatureMode = "rcodesign";
    const tool = rcodesign ?? process.env.RCODESIGN ?? "rcodesign";
    for (const relative of signedBinaries) {
      const output = execChecked(tool, [
        "print-signature-info",
        join(appPath, relative),
      ]);
      assert.match(
        output,
        /slot:\s*CodeDirectory \(0\)/,
        `Missing CodeDirectory on ${relative}`,
      );
      assert.match(
        output,
        /flags:\s*CodeSignatureFlags\(ADHOC\)/,
        `Missing ADHOC signature flag on ${relative}`,
      );
    }
  }

  return {
    status: "verified",
    app: appPath,
    version: info.CFBundleShortVersionString,
    asarDigest: expectedDigest,
    signatureMode,
    checkedBinaries: signedBinaries.length,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const zipPath = readOption(args, "--zip");
  const rcodesign = readOption(args, "--rcodesign");
  const positional = args.find((arg, index) => {
    if (arg.startsWith("--")) return false;
    const prev = args[index - 1];
    return prev !== "--zip" && prev !== "--rcodesign";
  });
  const metadata = JSON.parse(await readFile(join(root, "package.json")));
  const evidence = process.env.SMALLPEN_SMOKE_EVIDENCE;

  let tempDir;
  try {
    let appPath;
    if (zipPath) {
      tempDir = await mkdtemp(join(tmpdir(), "smallpen-macos-verify-"));
      if (process.platform === "darwin")
        execChecked("ditto", ["-x", "-k", resolve(zipPath), tempDir]);
      else execChecked("unzip", ["-q", resolve(zipPath), "-d", tempDir]);
      appPath = join(tempDir, "SmallPen.app");
    } else {
      appPath = resolve(positional ?? join(root, "dist", "SmallPen.app"));
    }

    const report = await verifyMacosBundle(appPath, {
      expectedVersion: metadata.version,
      rcodesign,
    });
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await writeFile(
        join(evidence, "macos-verify.json"),
        JSON.stringify(report, null, 2),
      );
    }
    console.log(JSON.stringify(report));
  } catch (error) {
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await writeFile(
        join(evidence, "result.json"),
        JSON.stringify({ status: "failed", error: error.stack }, null, 2),
      );
    }
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
