import { readFile, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { compressBuffer, MIN_COMPRESSED_BYTES, negotiateEncoding } from "@smallpen/background";
import { listDirectories } from "./directories.mjs";
import { chooseWithSystemDialog } from "./system-dialog.mjs";

const MAX_CONTROL_BODY_BYTES = 16 * 1024;
const MAX_PACKAGE_UPLOAD_BODY_BYTES = 51 * 1024 * 1024;
const CLOSE_GRACE_MS = 1000;
const MAX_GOOGLE_FONT_CSS_BYTES = 4 * 1024 * 1024;
const MAX_GOOGLE_FONT_FILE_BYTES = 16 * 1024 * 1024;
const GOOGLE_FONT_CSS_URL = "https://fonts.googleapis.com/css";
const GOOGLE_FONT_FILE_PREFIX = "https://fonts.gstatic.com/s/";
const GOOGLE_FONT_FILE_ORIGIN = "https://fonts.gstatic.com";
const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"];
const SHADOW_MODULE_LOADED_CALL = "shadow.cljs.devtools.client.env.module_loaded(";
const SAFE_SHADOW_MODULE_LOADED_CALL = "globalThis.shadow?.cljs?.devtools?.client?.env?.module_loaded?.(";
const defaultFrontendRoot = fileURLToPath(new URL("../../../../frontend/resources/public/", import.meta.url));
const browserFilesPath = fileURLToPath(new URL("./browser-files.mjs", import.meta.url));
const localFilesPath = fileURLToPath(new URL("./local-files.mjs", import.meta.url));

const CONTENT_TYPES = new Map([
  [".css", "text/css; charset=utf-8"], [".gif", "image/gif"], [".html", "text/html; charset=utf-8"],
  [".jpeg", "image/jpeg"], [".jpg", "image/jpeg"], [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"], [".map", "application/json; charset=utf-8"],
  [".png", "image/png"], [".svg", "image/svg+xml"], [".ttf", "font/ttf"],
  [".wasm", "application/wasm"], [".woff", "font/woff"], [".woff2", "font/woff2"],
]);
const COMPRESSIBLE_EXTENSIONS = new Set([".css", ".html", ".js", ".json", ".map", ".svg", ".ttf", ".wasm"]);
const STATIC_CACHE_LIMIT = 64;
const compressedStatic = new Map();

const loopbackHost = (host) => host === "127.0.0.1" || host === "::1" || host === "localhost";
const originFor = (host, port) => `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
const mediaType = (value) => String(value ?? "").split(";", 1)[0].trim().toLowerCase();
const extension = (path) => { const i = path.lastIndexOf("."); return i === -1 ? "" : path.slice(i).toLowerCase(); };

class RequestError extends Error {
  constructor(status, code, message) { super(message); this.code = code; this.status = status; }
}

function allowedHost(value, port) {
  const host = String(value ?? "").toLowerCase();
  return LOOPBACK_NAMES.some((name) => host === `${name}:${port}` || (port === 80 && host === name));
}

function allowedOrigin(value, port) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && url.origin === value && allowedHost(url.host, port);
  } catch { return false; }
}

function normalizeBackendUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Background URL must use http or https");
  if (!loopbackHost(url.hostname)) throw new Error("Background URL must use a loopback host");
  url.hash = ""; url.search = ""; url.pathname = url.pathname.replace(/\/+$/, "");
  return url;
}

function backendEndpoint(backendUrl, path) {
  const target = new URL(backendUrl.href);
  target.pathname = `${backendUrl.pathname}${path}`;
  return target;
}

function writeResponse(response, status, contentType, body, extraHeaders = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-length": buf.length,
    "content-type": contentType,
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  response.end(buf);
}

const writeJson = (res, status, value) => writeResponse(res, status, "application/json; charset=utf-8", JSON.stringify(value));
const writeError = (res, status, code, message) => writeJson(res, status, { error: { code, message } });

async function readCapped(stream, maxBytes) {
  if (!stream) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); return undefined; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

async function proxyGoogleFont(request, response, target, maxBytes, remoteFetch, allowedType) {
  const upstream = await remoteFetch(target, {
    headers: { accept: String(request.headers.accept ?? "*/*"), "user-agent": String(request.headers["user-agent"] ?? "SmallPen") },
  });
  if (!upstream.ok) return writeError(response, 502, "google_font_unavailable", `Google Fonts request failed (${upstream.status})`);
  const contentType = upstream.headers.get("content-type") ?? "";
  if (!allowedType(mediaType(contentType))) return writeError(response, 502, "google_font_invalid_type", "Google Fonts returned an unexpected content type");
  const declaredLength = Number(upstream.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return writeError(response, 502, "google_font_too_large", "Google Fonts response is too large");
  const body = await readCapped(upstream.body, maxBytes);
  if (!body) return writeError(response, 502, "google_font_too_large", "Google Fonts response is too large");
  response.writeHead(200, {
    "cache-control": upstream.headers.get("cache-control") ?? "public, max-age=3600",
    "content-length": body.length,
    "content-security-policy": "sandbox",
    "content-type": contentType,
    "x-content-type-options": "nosniff",
  });
  response.end(request.method === "HEAD" ? undefined : body);
}

async function serveGoogleFont(request, response, url, remoteFetch) {
  if (url.pathname === "/internal/gfonts/css") {
    const target = new URL(GOOGLE_FONT_CSS_URL);
    target.search = url.search;
    await proxyGoogleFont(request, response, target, MAX_GOOGLE_FONT_CSS_BYTES, remoteFetch, (t) => t === "text/css");
    return true;
  }
  const prefix = "/internal/gfonts/font/";
  if (!url.pathname.startsWith(prefix)) return false;
  const suffix = url.pathname.slice(prefix.length);
  if (!suffix || suffix.includes("\\") || suffix.split("/").some((p) => p === "..")) {
    writeError(response, 404, "not_found", "Google Font path is invalid");
    return true;
  }
  const target = new URL(suffix, GOOGLE_FONT_FILE_PREFIX);
  if (target.origin !== GOOGLE_FONT_FILE_ORIGIN || !target.href.startsWith(GOOGLE_FONT_FILE_PREFIX)) {
    writeError(response, 404, "not_found", "Google Font path is invalid");
    return true;
  }
  target.search = url.search;
  await proxyGoogleFont(request, response, target, MAX_GOOGLE_FONT_FILE_BYTES, remoteFetch, (t) => t.startsWith("font/"));
  return true;
}

async function readJson(request) {
  if (mediaType(request.headers["content-type"]) !== "application/json") {
    throw new RequestError(415, "unsupported_media_type", "Request body must use application/json");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_CONTROL_BODY_BYTES) throw new RequestError(413, "request_too_large", "Request body is too large");
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new RequestError(400, "invalid_json", "Request body must contain valid JSON"); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestError(400, "invalid_json", "Request body must be a JSON object");
  }
  return value;
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const value = await response.json();
  if (!response.ok) {
    const message = value?.error?.message ?? `Background request failed (${response.status})`;
    if (response.status >= 400 && response.status < 500 && typeof value?.error?.code === "string") {
      throw new RequestError(response.status, value.error.code, message);
    }
    throw new Error(message);
  }
  return value;
}

function workspaceUrl(origin, snapshot) {
  const screen = snapshot.manifest.entries.screens.map((e) => snapshot.entries[e]).find((e) => e.id === snapshot.manifest.defaultScreenId);
  const pageId = screen ? snapshot.runtime.pages[screen.id]?.[screen.basePresentationId] : undefined;
  const route = new URLSearchParams({ screen: "workspace", "file-id": snapshot.runtime.file });
  if (pageId) route.set("page-id", pageId);
  route.set("layout", "layers");
  const url = new URL("/", origin);
  url.search = `?${route}`;
  return url.href;
}

function selectedWorkspace(backendUrl, { fileId, packageSessionId } = {}) {
  const headers = packageSessionId ? { "x-smallpen-package": packageSessionId } : fileId ? { "x-smallpen-file": fileId } : undefined;
  return fetchJson(backendEndpoint(backendUrl, "/v1/workspace"), { headers });
}

async function openOrCreatePackage(backendUrl, action, locator) {
  const endpoint = action === "open" ? "/v1/packages/open" : "/v1/packages/create";
  const res = await fetchJson(backendEndpoint(backendUrl, endpoint), {
    body: JSON.stringify({ locator }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  return selectedWorkspace(backendUrl, { packageSessionId: res.activeSessionId });
}

function isWithinRoot(rootPath, candidatePath) {
  const rel = relative(rootPath, candidatePath);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function staticPath(frontendRoot, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return undefined; }
  if (decoded.includes("\0")) return undefined;
  const target = resolve(frontendRoot, decoded === "/" ? "index.html" : decoded.replace(/^\/+/, ""));
  const rel = relative(frontendRoot, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return target;
}

function compressedStaticBody(target, descriptor, body, encoding) {
  const key = [target, descriptor.mtimeMs, descriptor.size, encoding].join("\0");
  let pending = compressedStatic.get(key);
  if (pending) compressedStatic.delete(key);
  else {
    pending = compressBuffer(body, encoding);
    pending.catch(() => compressedStatic.delete(key));
  }
  compressedStatic.set(key, pending);
  while (compressedStatic.size > STATIC_CACHE_LIMIT) compressedStatic.delete(compressedStatic.keys().next().value);
  return pending;
}

function prepareStaticBody(target, body) {
  if (extension(target) !== ".js") return body;
  const source = body.toString("utf8");
  return source.includes(SHADOW_MODULE_LOADED_CALL)
    ? Buffer.from(source.replaceAll(SHADOW_MODULE_LOADED_CALL, SAFE_SHADOW_MODULE_LOADED_CALL))
    : body;
}

async function serveStatic(request, response, frontendRoot, pathname) {
  const requestedTarget = staticPath(frontendRoot, pathname);
  if (!requestedTarget) return false;
  let target, descriptor;
  try {
    target = await realpath(requestedTarget);
    if (!isWithinRoot(frontendRoot, target)) return false;
    descriptor = await stat(target);
  } catch { return false; }
  if (!descriptor.isFile()) return false;
  let body = prepareStaticBody(target, await readFile(target));
  const encoding = COMPRESSIBLE_EXTENSIONS.has(extension(target)) && body.length >= MIN_COMPRESSED_BYTES
    ? negotiateEncoding(request.headers["accept-encoding"]) : null;
  if (encoding) body = await compressedStaticBody(target, descriptor, body, encoding);
  response.writeHead(200, {
    "cache-control": "no-store",
    "content-length": body.length,
    "content-type": CONTENT_TYPES.get(extension(target)) ?? "application/octet-stream",
    ...(encoding ? { "content-encoding": encoding } : {}),
    vary: "accept-encoding",
    "x-content-type-options": "nosniff",
  });
  response.end(request.method === "HEAD" ? undefined : body);
  return true;
}

function writeRuntimeIndex(request, response, indexBody, backendUrl, desktop, localFiles) {
  const runtime = JSON.stringify({ backendUrl: backendUrl.href, desktop, ...(localFiles ? { localFiles: true } : {}) }).replaceAll("<", "\\u003c");
  const files = localFiles
    ? 'globalThis.smallpenLocalFilesReady=import("/smallpen/local-files.mjs");'
    : desktop ? "" : 'globalThis.smallpenNativeFilesReady=import("/smallpen/browser-files.mjs");';
  const script = `<script>globalThis.smallpenRuntime=${runtime};${files}</script>`;
  const source = indexBody.toString("utf8");
  const doctype = /^\s*<!doctype\s+html[^>]*>/i.exec(source);
  const at = doctype ? doctype.index + doctype[0].length : 0;
  const body = Buffer.from(`${source.slice(0, at)}${script}${source.slice(at)}`);
  response.writeHead(200, {
    "cache-control": "no-store",
    "content-length": body.length,
    "content-type": "text/html; charset=utf-8",
    "x-content-type-options": "nosniff",
  });
  response.end(request.method === "HEAD" ? undefined : body);
}

function workspaceFileId(value, origin) {
  let workspace;
  try { workspace = new URL(value); } catch { return undefined; }
  if (workspace.origin !== origin) return undefined;
  let query;
  if (workspace.searchParams.get("screen") === "workspace") query = workspace.searchParams;
  else {
    const match = /^#\/workspace\?(.*)$/.exec(workspace.hash);
    if (!match) return undefined;
    query = new URLSearchParams(match[1]);
  }
  const fileId = query.get("file-id");
  return /^[a-f0-9-]{36}$/.test(fileId ?? "") ? fileId : undefined;
}

export async function servePenpotFrontend({
  backendUrl: backendValue,
  chooseSystemPath = chooseWithSystemDialog,
  desktop = false,
  directoryRoot = process.cwd(),
  localFiles = false,
  frontendRoot: frontendValue = defaultFrontendRoot,
  host = "127.0.0.1",
  port = 43128,
  remoteFetch = fetch,
}) {
  if (!loopbackHost(host)) throw new Error("Penpot frontend must bind to a loopback host");
  const backendUrl = normalizeBackendUrl(backendValue);
  const frontendRoot = await realpath(resolve(frontendValue));
  const indexPath = await realpath(resolve(frontendRoot, "index.html")).catch(() => undefined);
  const index = indexPath && isWithinRoot(frontendRoot, indexPath) ? await stat(indexPath).catch(() => undefined) : undefined;
  if (!index?.isFile()) throw new Error(`Penpot frontend build is missing index.html: ${frontendRoot}`);

  const initialSessions = await fetchJson(backendEndpoint(backendUrl, "/v1/packages"));
  let initialWorkspace;
  if (initialSessions.activeSessionId) {
    try { initialWorkspace = await selectedWorkspace(backendUrl, { packageSessionId: initialSessions.activeSessionId }); }
    catch { /* Browser requests /v1/workspace and displays the structured error. */ }
  }

  let origin, selectedPort, systemDialogOpen = false;
  const server = createServer(async (request, response) => {
    try {
      if (!allowedHost(request.headers.host, selectedPort)) return writeError(response, 403, "forbidden_host", "Host is not allowed");
      if (request.method !== "GET" && request.method !== "HEAD" && request.headers.origin !== undefined && !allowedOrigin(request.headers.origin, selectedPort)) {
        return writeError(response, 403, "forbidden_origin", "Origin is not allowed");
      }
      const url = new URL(request.url ?? "/", origin);

      if (localFiles && request.method === "POST" && url.pathname === "/local/directories") {
        const params = await readJson(request);
        try { writeJson(response, 200, await listDirectories(params.path, directoryRoot)); }
        catch (error) { writeError(response, error.status ?? 500, error.code ?? "directory_unavailable", error.message); }
        return;
      }
      if (localFiles && request.method === "POST" && url.pathname === "/local/choose-package") {
        const params = await readJson(request);
        const action = params.action;
        if (action !== "open" && action !== "create") return writeError(response, 422, "invalid_action", "Unknown file action.");
        const chinese = String(params.locale ?? "").startsWith("zh");
        if (systemDialogOpen) return writeError(response, 409, "system_dialog_open", chinese ? "文件窗口已经打开。" : "A file dialog is already open.");
        const abort = new AbortController();
        response.once("close", () => { if (!response.writableFinished) abort.abort(); });
        let chosen;
        systemDialogOpen = true;
        try { chosen = await chooseSystemPath(action, { chinese, directory: directoryRoot, signal: abort.signal }); }
        catch (error) { if (abort.signal.aborted) return; throw error; }
        finally { systemDialogOpen = false; }
        if (abort.signal.aborted) return;
        if (chosen === undefined) return writeError(response, 501, "system_dialog_unavailable", "This system has no file dialog for the local service.");
        if (chosen === null) return writeJson(response, 200, { cancelled: true });
        let locator = chosen;
        if (action === "open" && !/\.smallpen$/i.test(locator)) {
          return writeError(response, 422, "not_a_package", chinese ? "请选择 .smallpen 文件夹。" : "Select a .smallpen folder.");
        }
        if (action === "create" && !/\.smallpen$/i.test(locator)) locator += ".smallpen";
        const snapshot = await openOrCreatePackage(backendUrl, action, locator);
        return writeJson(response, 201, { url: workspaceUrl(origin, snapshot) });
      }
      if (request.method === "GET" && url.pathname === "/health") return writeJson(response, 200, { status: "ok", ui: "penpot" });
      if (request.method === "GET" && ((localFiles && url.pathname === "/smallpen/local-files.mjs") || url.pathname === "/smallpen/browser-files.mjs")) {
        const filePath = url.pathname === "/smallpen/local-files.mjs" ? localFilesPath : browserFilesPath;
        return writeResponse(response, 200, "text/javascript; charset=utf-8", await readFile(filePath));
      }
      if (request.method === "POST" && url.pathname === "/packages/import") {
        const contentType = request.headers["content-type"] ?? "";
        if (mediaType(contentType) !== "multipart/form-data") throw new RequestError(415, "unsupported_media_type", "Select a Package directory to upload.");
        let size = 0;
        const chunks = [];
        for await (const chunk of request) {
          size += chunk.length;
          if (size > MAX_PACKAGE_UPLOAD_BODY_BYTES) throw new RequestError(413, "package_upload_too_large", "The Package exceeds the 50 MB upload limit.");
          chunks.push(chunk);
        }
        const opened = await fetchJson(backendEndpoint(backendUrl, "/v1/packages/import"), {
          method: "POST", headers: { "content-type": contentType }, body: Buffer.concat(chunks),
        });
        const snapshot = await selectedWorkspace(backendUrl, { packageSessionId: opened.activeSessionId });
        return writeJson(response, 201, { url: workspaceUrl(origin, snapshot), packagePath: opened.packagePath });
      }
      if (request.method === "POST" && (url.pathname === "/desktop/open-package" || url.pathname === "/desktop/create-package")) {
        const params = await readJson(request);
        const locator = String(params.locator ?? "").trim();
        if (!locator.length || locator.length > 4096) return writeError(response, 422, "invalid_package_locator", "Package locator is invalid");
        const action = url.pathname === "/desktop/open-package" ? "open" : "create";
        const snapshot = await openOrCreatePackage(backendUrl, action, locator);
        return writeJson(response, 201, { url: workspaceUrl(origin, snapshot) });
      }
      if (request.method === "POST" && url.pathname === "/desktop/close-package") {
        const params = await readJson(request);
        const explicitFileId = String(params.fileId ?? "");
        const fileId = /^[a-f0-9-]{36}$/.test(explicitFileId) ? explicitFileId : workspaceFileId(String(params.url ?? ""), origin);
        if (!fileId) return writeError(response, 422, "invalid_workspace_url", "Workspace URL is not open");
        const snapshot = await selectedWorkspace(backendUrl, { fileId });
        await fetchJson(backendEndpoint(backendUrl, `/v1/packages/${encodeURIComponent(snapshot.packageSessionId)}/close`), { method: "POST" });
        return writeJson(response, 200, { status: "closed" });
      }
      if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/js/config.js") {
        const body = `var penpotFlags = "";\nvar penpotPublicURI = ${JSON.stringify(`${origin}/`)};\n`;
        response.writeHead(200, {
          "cache-control": "no-store", "content-length": Buffer.byteLength(body),
          "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff",
        });
        response.end(request.method === "HEAD" ? undefined : body);
        return;
      }
      if (request.method === "GET" || request.method === "HEAD") {
        if (await serveGoogleFont(request, response, url, remoteFetch)) return;
        if (url.pathname === "/") return writeRuntimeIndex(request, response, await readFile(indexPath), backendUrl, desktop, localFiles);
        if (await serveStatic(request, response, frontendRoot, url.pathname)) return;
      }
      writeError(response, 404, "not_found", "Route not found");
    } catch (error) {
      if (response.headersSent) { response.destroy(); return; }
      if (error instanceof RequestError) return writeError(response, error.status, error.code, error.message);
      writeError(response, 502, "local_workspace_unavailable", error instanceof Error ? error.message : String(error));
    }
  });
  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    else socket.destroy();
  });

  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolveListen);
  });
  const address = server.address();
  selectedPort = typeof address === "object" && address ? address.port : port;
  origin = originFor(host, selectedPort);

  return {
    backendUrl: backendUrl.href, frontendRoot, host, origin, port: selectedPort,
    url: new URL("/", origin).href,
    workspaceUrl: initialWorkspace ? workspaceUrl(origin, initialWorkspace) : undefined,
    async close() {
      const force = setTimeout(() => server.closeAllConnections(), CLOSE_GRACE_MS);
      try { await new Promise((res, rej) => server.close((err) => (err ? rej(err) : res()))); }
      finally { clearTimeout(force); }
    },
  };
}
