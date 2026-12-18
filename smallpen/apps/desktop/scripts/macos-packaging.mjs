import { createHash } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";

// Sentinel embedded in Electron >= 41 Electron Framework binaries for the v1
// ASAR integrity digest slot ({ used: u8, version: u8, sha256: [u8; 32] }).
export const INTEGRITY_DIGEST_SENTINEL = "AGbevlPCksUGKNL8TSn7wGmJEuJsXb2A";

const PAYLOAD_LEN = 34;
const SCAN_CHUNK_SIZE = 4 * 1024 * 1024;

export function readOption(args, name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--"))
    throw new Error(`Missing value for ${name}`);
  return value;
}

export function resolveBuildTarget(
  args,
  hostPlatform = process.platform,
  hostArch = process.arch,
  env = process.env,
) {
  const platform = readOption(args, "--platform") ?? hostPlatform;
  const arch = readOption(args, "--arch") ?? hostArch;
  const darwinTarget = platform === "darwin" && arch === "arm64";
  const windowsTarget = platform === "win32" && arch === "x64";
  if (!darwinTarget && !windowsTarget)
    throw new Error(
      `Unsupported Desktop target ${platform}/${arch}; expected darwin/arm64 or win32/x64`,
    );
  if (darwinTarget && hostPlatform !== "darwin" && hostPlatform !== "linux")
    throw new Error(
      `Build darwin/arm64 Desktop on macOS or Linux (host: ${hostPlatform}/${hostArch})`,
    );
  if (windowsTarget && !(hostPlatform === "win32" && hostArch === "x64"))
    throw new Error(
      `Build win32/x64 Desktop on Windows x64 (host: ${hostPlatform}/${hostArch})`,
    );

  const defaultSigner =
    darwinTarget && hostPlatform === "darwin"
      ? "codesign"
      : darwinTarget
        ? "rcodesign"
        : undefined;
  const signer = readOption(args, "--signer") ?? defaultSigner;
  if (darwinTarget) {
    if (signer !== "codesign" && signer !== "rcodesign")
      throw new Error(
        `Unsupported macOS signer "${signer}"; expected codesign or rcodesign`,
      );
    if (signer === "codesign" && hostPlatform !== "darwin")
      throw new Error("Apple codesign is only available on macOS");
  }
  const rcodesign = readOption(args, "--rcodesign") ?? env.RCODESIGN ?? "rcodesign";
  return { platform, arch, signer, rcodesign };
}

export function computeAsarIntegrityDigest(integrity) {
  if (!integrity || typeof integrity !== "object" || Array.isArray(integrity))
    throw new Error("Info.plist is missing ElectronAsarIntegrity");
  const keys = Object.keys(integrity).sort();
  if (keys.length === 0)
    throw new Error("ElectronAsarIntegrity has no entries");
  const digest = createHash("sha256");
  for (const key of keys) {
    const entry = integrity[key];
    if (
      !entry ||
      typeof entry.algorithm !== "string" ||
      !entry.algorithm ||
      typeof entry.hash !== "string" ||
      !entry.hash
    )
      throw new Error(`Invalid ElectronAsarIntegrity entry for ${key}`);
    digest.update(key);
    digest.update(entry.algorithm);
    digest.update(entry.hash);
  }
  return digest.digest();
}

async function findSentinelOffsets(handle, sentinel) {
  const { size } = await handle.stat();
  const overlap = sentinel.length - 1;
  const buf = Buffer.allocUnsafe(SCAN_CHUNK_SIZE + overlap);
  const offsets = [];
  for (let start = 0; start < size; start += SCAN_CHUNK_SIZE) {
    const len = Math.min(SCAN_CHUNK_SIZE + overlap, size - start);
    const { bytesRead } = await handle.read(buf, 0, len, start);
    const chunk = buf.subarray(0, bytesRead);
    let idx = chunk.indexOf(sentinel);
    while (idx !== -1) {
      const pos = start + idx;
      if (offsets[offsets.length - 1] !== pos) offsets.push(pos);
      idx = chunk.indexOf(sentinel, idx + 1);
    }
  }
  return { size, offsets };
}

export async function writeAsarIntegrityDigest(frameworkPath, digest) {
  if (!Buffer.isBuffer(digest) || digest.length !== 32)
    throw new Error("ASAR integrity digest must be a 32-byte Buffer");
  const sentinel = Buffer.from(INTEGRITY_DIGEST_SENTINEL);
  const handle = await open(frameworkPath, "r+");
  try {
    const { size, offsets } = await findSentinelOffsets(handle, sentinel);
    if (offsets.length === 0)
      throw new Error(
        `No integrity digest sentinel found in ${frameworkPath}`,
      );
    for (const offset of offsets) {
      if (offset + sentinel.length + PAYLOAD_LEN > size)
        throw new Error(
          `Insufficient space after integrity digest sentinel at ${offset}`,
        );
    }
    const payload = Buffer.allocUnsafe(PAYLOAD_LEN);
    payload.writeUInt8(1, 0);
    payload.writeUInt8(1, 1);
    digest.copy(payload, 2);
    for (const offset of offsets) {
      await handle.write(payload, 0, payload.length, offset + sentinel.length);
    }
    return { count: offsets.length, digestHex: digest.toString("hex") };
  } finally {
    await handle.close();
  }
}

export async function readAsarIntegrityDigest(frameworkPath) {
  const sentinel = Buffer.from(INTEGRITY_DIGEST_SENTINEL);
  const handle = await open(frameworkPath, "r");
  try {
    const { size, offsets } = await findSentinelOffsets(handle, sentinel);
    const slots = [];
    for (const offset of offsets) {
      if (offset + sentinel.length + PAYLOAD_LEN > size)
        throw new Error(
          `Truncated integrity digest slot after sentinel at ${offset}`,
        );
      const slot = Buffer.allocUnsafe(PAYLOAD_LEN);
      await handle.read(slot, 0, PAYLOAD_LEN, offset + sentinel.length);
      slots.push({
        offset,
        used: slot[0],
        version: slot[1],
        digestHex: slot.subarray(2).toString("hex"),
      });
    }
    return slots;
  } finally {
    await handle.close();
  }
}

export async function readInfoPlist(appPath) {
  const { default: plist } = await import(
    "../tools/node_modules/plist/index.js"
  );
  const xml = await readFile(join(appPath, "Contents", "Info.plist"), "utf8");
  return plist.parse(xml);
}
