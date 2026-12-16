#!/usr/bin/env node
import { createHash } from "node:crypto";
import { chmodSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntryPoint } from "./lib/args.mjs";
import { executeCli } from "./smallpen.mjs";

const IDLE_MS = Number(process.env.SMALLPEN_DAEMON_IDLE_MS ?? 180_000);
const ENV_KEYS = [
  "SMALLPEN_CACHE_DIR", "SMALLPEN_HISTORY_CACHE_DIR", "SMALLPEN_FONT_CACHE_DIR",
  "HOME", "TMPDIR", "XDG_CACHE_HOME", "LANG", "LC_ALL", "LC_MESSAGES", "NO_COLOR",
];

export function daemonSocketPath(binDir = dirname(fileURLToPath(import.meta.url))) {
  const uid = process.getuid ? process.getuid() : 0;
  const tag = createHash("sha256").update(binDir).digest("hex").slice(0, 12);
  return join(tmpdir(), `smallpen-cli-d-${uid}-${tag}.sock`);
}

const socketPath = process.argv[2] || daemonSocketPath();
let queue = Promise.resolve();
let idleTimer;
let server;

function touchIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(shutdown, IDLE_MS);
  idleTimer.unref?.();
}

function shutdown() {
  server?.close();
  try { rmSync(socketPath, { force: true }); } catch {}
  process.exit(0);
}

async function handleRequest({ argv = [], cwd, env = {} }) {
  const prevCwd = process.cwd();
  const prevEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const stdoutChunks = [];
  const stderrChunks = [];
  const origOut = process.stdout.write;
  const origErr = process.stderr.write;
  process.stdout.write = (chunk, encoding, cb) => {
    stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === "string" ? encoding : "utf8"));
    if (typeof encoding === "function") encoding();
    else if (typeof cb === "function") cb();
    return true;
  };
  process.stderr.write = (chunk, encoding, cb) => {
    stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === "string" ? encoding : "utf8"));
    if (typeof encoding === "function") encoding();
    else if (typeof cb === "function") cb();
    return true;
  };
  try {
    if (cwd) process.chdir(cwd);
    for (const key of ENV_KEYS) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    const exitCode = await executeCli(argv);
    return {
      exitCode,
      stdout: Buffer.concat(stdoutChunks).toString("utf8"),
      stderr: Buffer.concat(stderrChunks).toString("utf8"),
    };
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    try { process.chdir(prevCwd); } catch {}
  }
}

if (isEntryPoint(import.meta)) {
  try { rmSync(socketPath, { force: true }); } catch {}
  server = createServer((socket) => {
    touchIdle();
    let buf = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      const line = buf.slice(0, nl);
      buf = "";
      let req;
      try { req = JSON.parse(line); } catch { socket.end(); return; }
      queue = queue
        .then(() => handleRequest(req))
        .then((res) => {
          touchIdle();
          socket.end(JSON.stringify(res) + "\n");
        })
        .catch((error) => {
          touchIdle();
          socket.end(JSON.stringify({ exitCode: 1, stdout: "", stderr: String(error?.stack ?? error) }) + "\n");
        });
    });
  });

  server.listen(socketPath, () => {
    try { chmodSync(socketPath, 0o600); } catch {}
    touchIdle();
  });
  server.on("error", () => process.exit(1));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
