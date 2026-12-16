import { access, cp, readFile } from "node:fs/promises";
import { join } from "node:path";

// Release bundles keep config.js in js/ but move application modules and
// WASM under js/<build-id>/. Follow the entry actually used by the page.
export function frontendJsPath(html) {
  const entry = html.match(/\bfrom\s*["']\.\/(js(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?)\/main\.js["']/);
  return entry?.[1] ?? "js";
}

export async function frontendJsDirectory(root) {
  const html = await readFile(join(root, "index.html"), "utf8");
  return join(root, frontendJsPath(html));
}

export async function checkFrontend(root) {
  const js = await frontendJsDirectory(root);
  await access(join(js, "main.js"));
  await access(join(js, "main-workspace.js"));
}

// Both distributables ship the built frontend without its source maps: they
// are half of its text and only a debugger reads them. A local build keeps
// them in frontend/resources/public.
export async function copyFrontend(frontendRoot, targetRoot) {
  await cp(frontendRoot, join(targetRoot, "frontend", "resources", "public"), {
    recursive: true,
    dereference: true,
    filter: (source) => !source.endsWith(".map"),
  });
}
