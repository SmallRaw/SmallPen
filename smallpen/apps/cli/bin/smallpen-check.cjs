#!/usr/bin/env node
// Launch gate (SP-050): fail clearly on Node < 24 before ESM loads, and route
// repeat commands through the warm local daemon so cold boot + WASM init are
// paid once instead of on every invocation.
const [major] = process.versions.node.split(".").map(Number);
if (!Number.isFinite(major) || major < 24) {
  process.stdout.write(
    `${JSON.stringify({
      error: {
        code: "unsupported_node_runtime",
        details: {
          found: process.versions.node,
          required: "Node.js 24 or newer on PATH",
        },
        message: `SmallPen CLI requires Node.js 24 or newer on PATH (found ${process.versions.node}). Upgrade Node and retry the same command.`,
      },
    }, null, 2)}\n`,
  );
  process.exit(1);
}

const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const args = process.argv.slice(2);
const ENV_KEYS = [
  "SMALLPEN_CACHE_DIR", "SMALLPEN_HISTORY_CACHE_DIR", "SMALLPEN_FONT_CACHE_DIR",
  "HOME", "TMPDIR", "XDG_CACHE_HOME", "LANG", "LC_ALL", "LC_MESSAGES", "NO_COLOR",
];
const readsStdin = args.includes("-");
const useDaemon =
  process.platform !== "win32" &&
  process.env.SMALLPEN_NO_DAEMON !== "1" &&
  !readsStdin;

function runInProcess(startDaemon) {
  if (startDaemon && useDaemon) {
    try {
      const child = spawn(process.execPath, [path.join(__dirname, "daemon.mjs"), socketPath()], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
    } catch {}
  }
  import("./smallpen.mjs")
    .then((mod) => mod.executeCli?.(args))
    .catch((error) => {
      process.stdout.write(
        `${JSON.stringify({
          error: {
            code: error instanceof Error && error.name === "SmallPenError" ? "smallpen_error" : "internal_error",
            message: error instanceof Error ? error.message : String(error),
          },
        }, null, 2)}\n`,
      );
      process.exit(1);
    });
}

function socketPath() {
  const uid = process.getuid ? process.getuid() : 0;
  const tag = createHash("sha256").update(__dirname).digest("hex").slice(0, 12);
  return path.join(os.tmpdir(), `smallpen-cli-d-${uid}-${tag}.sock`);
}

if (!useDaemon) {
  runInProcess(false);
} else {
  const client = net.connect(socketPath());
  let responded = false;
  let data = "";
  client.setEncoding("utf8");
  client.on("connect", () => {
    const env = {};
    for (const key of ENV_KEYS) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    client.write(JSON.stringify({ argv: args, cwd: process.cwd(), env }) + "\n");
  });
  client.on("data", (chunk) => { data += chunk; });
  client.on("end", () => {
    if (!data) { runInProcess(true); return; }
    responded = true;
    const res = JSON.parse(data);
    if (res.stderr) process.stderr.write(res.stderr);
    if (res.stdout) process.stdout.write(res.stdout);
    process.exitCode = res.exitCode ?? 0;
  });
  client.on("error", () => {
    if (!responded) runInProcess(true);
  });
}
