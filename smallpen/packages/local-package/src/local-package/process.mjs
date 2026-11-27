import { execFileAsync } from "./constants.mjs";

export async function processIdentity(pid) {
  if (process.platform === "win32") return undefined;
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "lstart=", "-p", String(pid)]);
    const value = stdout.trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

let ownProcessIdentity;

// The identity of this process never changes. Resolve it once instead of
// spawning `ps` on every lock acquisition (every Package read takes the lock).
export function currentProcessIdentity() {
  ownProcessIdentity ??= processIdentity(process.pid);
  return ownProcessIdentity;
}
