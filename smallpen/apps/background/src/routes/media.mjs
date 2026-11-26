import { randomUUID } from "node:crypto";
import { SmallPenError } from "@smallpen/core";
import { resolveFontResource } from "@smallpen/local-package";
import { inspectImage } from "../media.mjs";
import { fontVariantName, prepareFontFiles } from "../font.mjs";
import { MAX_FONT_BYTES, readBytes, readJson, writeBinary, writeJson } from "../http-io.mjs";

const MAX_UPLOAD_SESSIONS = 32;
const UPLOAD_SESSION_MAX_AGE = 15 * 60 * 1000;
const LOCAL_TEAM_ID = "00000000-0000-4000-8000-000000000001";

function mediaDescriptor(snapshot, runtimeId) {
  const mediaId = snapshot.runtime.reverseMedia?.[runtimeId]?.mediaId;
  if (!mediaId) return undefined;
  const entry = snapshot.manifest.entries.assets[0];
  return entry
    ? snapshot.entries[entry].media.find((media) => media.id === mediaId)
    : undefined;
}

function fontDescriptor(snapshot, runtimeId) {
  const reference = snapshot.runtime.reverseFontFiles?.[runtimeId];
  if (!reference) return undefined;
  const entry = snapshot.manifest.entries.assets[0];
  const font = entry
    ? snapshot.entries[entry].fonts.find(({ id }) => id === reference.fontId)
    : undefined;
  const variant = font?.variants.find(
    ({ id }) => id === reference.fontVariantId,
  );
  return variant ? { variant, format: reference.format } : undefined;
}

function workspaceAssetDescriptor(description, runtimeId, descriptorFor) {
  const candidates = [
    description.workspace?.product ?? description.snapshot,
    description.workspace?.foundation,
    ...(description.workspace?.libraries ?? []),
  ];
  const seen = new Set();
  for (const snapshot of candidates) {
    if (!snapshot || seen.has(snapshot.manifest.packageId)) continue;
    seen.add(snapshot.manifest.packageId);
    const descriptor = descriptorFor(snapshot, runtimeId);
    if (descriptor) return { descriptor, snapshot };
  }
  return undefined;
}

export async function handleMediaRoute(ctx, request, response, url, route, description) {
  const { workspace, uploadSessions } = ctx;
  const { backend, locator } = description;
  if (request.method === "GET" && route.startsWith("/v1/media/")) {
    const [runtimeId, suffix, extra] = route
      .slice("/v1/media/".length)
      .split("/");
    if (
      extra !== undefined ||
      (suffix !== undefined && suffix !== "thumbnail")
    ) {
      writeJson(response, 404, {
        error: { code: "not_found", message: "Media route not found" },
      });
      return true;
    }
    const resolved = workspaceAssetDescriptor(
      description,
      runtimeId,
      mediaDescriptor,
    );
    if (!resolved) {
      writeJson(response, 404, {
        error: { code: "missing_media", message: "Media not found" },
      });
      return true;
    }
    writeBinary(response, resolved.snapshot, resolved.descriptor, "Media");
    return true;
  }
  if (request.method === "GET" && route.startsWith("/v1/font/")) {
    const [runtimeId, extra] = route.slice("/v1/font/".length).split("/");
    if (extra !== undefined) {
      writeJson(response, 404, {
        error: { code: "not_found", message: "Font route not found" },
      });
      return true;
    }
    const resolved = workspaceAssetDescriptor(
      description,
      runtimeId,
      fontDescriptor,
    );
    if (!resolved) {
      writeJson(response, 404, {
        error: { code: "missing_font", message: "Font not found" },
      });
      return true;
    }
    const font = await resolveFontResource(resolved.snapshot, resolved.descriptor.variant, resolved.descriptor.format);
    response.writeHead(200, {
      "cache-control": "private, max-age=0, must-revalidate",
      "content-length": font.bytes.byteLength,
      "content-type": font.mimeType,
      "cross-origin-resource-policy": "cross-origin",
      etag: `"sha256-${font.sha256}"`,
      "x-content-type-options": "nosniff",
    });
    response.end(font.bytes);
    return true;
  }
  if (request.method === "POST" && route === "/v1/upload/session") {
    const now = Date.now();
    for (const [id, session] of uploadSessions) {
      if (now - session.createdAt > UPLOAD_SESSION_MAX_AGE) {
        uploadSessions.delete(id);
      }
    }
    if (uploadSessions.size >= MAX_UPLOAD_SESSIONS) {
      throw new SmallPenError(
        "too_many_upload_sessions",
        "Too many Font upload sessions are active",
      );
    }
    const params = await readJson(request);
    const totalChunks = params.totalChunks ?? params["total-chunks"];
    if (
      !Number.isSafeInteger(totalChunks) ||
      totalChunks < 1 ||
      totalChunks > 1024
    ) {
      throw new SmallPenError(
        "invalid_upload_session",
        "Font upload totalChunks must be between 1 and 1024",
      );
    }
    const id = randomUUID();
    uploadSessions.set(id, {
      chunks: new Map(),
      createdAt: now,
      locator,
      size: 0,
      totalChunks,
    });
    writeJson(response, 201, { "session-id": id });
    return true;
  }
  const chunkRoute =
    request.method === "POST"
      ? /^\/v1\/upload\/session\/([a-f0-9-]{36})\/chunk\/(\d+)$/.exec(route)
      : null;
  if (chunkRoute) {
    const [, sessionId, rawIndex] = chunkRoute;
    const session = uploadSessions.get(sessionId);
    const index = Number(rawIndex);
    if (
      !session ||
      session.locator !== locator ||
      !Number.isSafeInteger(index) ||
      index >= session.totalChunks
    ) {
      throw new SmallPenError(
        "invalid_upload_session",
        "Font upload session or chunk index is invalid",
      );
    }
    if (session.chunks.has(index)) {
      throw new SmallPenError(
        "duplicate_upload_chunk",
        `Font upload chunk already exists: ${index}`,
      );
    }
    const bytes = await readBytes(request, MAX_FONT_BYTES, {
      emptyCode: "invalid_font_blob",
      label: "Font chunk",
      tooLargeCode: "font_too_large",
    });
    if (session.size + bytes.byteLength > MAX_FONT_BYTES) {
      throw new SmallPenError(
        "font_too_large",
        "Uploaded Font is too large",
      );
    }
    session.chunks.set(index, bytes);
    session.size += bytes.byteLength;
    writeJson(response, 200, { index, "session-id": sessionId });
    return true;
  }
  if (request.method === "POST" && route === "/v1/media/assemble") {
    const params = await readJson(request);
    const sessionId = String(
      params.sessionId ?? params["session-id"] ?? "",
    );
    const session = uploadSessions.get(sessionId);
    if (
      !session ||
      session.locator !== locator ||
      session.chunks.size !== session.totalChunks
    ) {
      throw new SmallPenError(
        "incomplete_upload_session",
        `Media upload session is incomplete: ${sessionId}`,
      );
    }
    const ordered = Array.from(
      { length: session.totalChunks },
      (_, index) => session.chunks.get(index),
    );
    if (ordered.some((chunk) => !chunk)) {
      throw new SmallPenError(
        "incomplete_upload_session",
        `Media upload session is incomplete: ${sessionId}`,
      );
    }
    const bytes = new Uint8Array(Buffer.concat(ordered));
    const mimeType = String(params.mtype ?? "").toLowerCase();
    const name = String(params.name ?? "").trim();
    const { height, width } = inspectImage(bytes, mimeType);
    const runtimeId = randomUUID();
    const id = `media_${runtimeId.replaceAll("-", "")}`;
    const { descriptor, result } = await workspace.importMedia(locator, {
      bytes,
      height,
      id,
      mimeType,
      name,
      width,
    });
    uploadSessions.delete(sessionId);
    writeJson(response, 201, {
      "file-id": backend.snapshot.runtime.file,
      height: descriptor.height,
      id: backend.snapshot.runtime.media[id],
      "is-local": true,
      "media-id": backend.snapshot.runtime.mediaStorage[id],
      mtype: descriptor.mimeType,
      name: descriptor.name,
      revision: result.revision,
      width: descriptor.width,
    });
    return true;
  }
  if (request.method === "POST" && route === "/v1/font/variant") {
    const params = await readJson(request);
    const rawFontId = String(params.fontId ?? params["font-id"] ?? "");
    const family = String(params.fontFamily ?? params["font-family"] ?? "");
    const style = String(params.fontStyle ?? params["font-style"] ?? "");
    const weight = params.fontWeight ?? params["font-weight"];
    const uploads = params.uploads;
    const runtimeFontId = rawFontId.replace(/^custom-/, "");
    const fontId =
      backend.snapshot.runtime.reverseFonts?.[runtimeFontId]?.fontId ??
      (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
        runtimeFontId,
      )
        ? `font_${runtimeFontId.replaceAll("-", "").toLowerCase()}`
        : null);
    if (!fontId || !uploads || typeof uploads !== "object") {
      throw new SmallPenError(
        "invalid_font_variant",
        "Font Variant identity or uploads are invalid",
      );
    }
    // Keys come from the request, so "__proto__" must stay a plain key.
    const input = Object.create(null);
    const consumed = [];
    let totalSize = 0;
    for (const [mimeType, rawSessionId] of Object.entries(uploads)) {
      const sessionId = String(rawSessionId);
      const session = uploadSessions.get(sessionId);
      if (
        !session ||
        session.locator !== locator ||
        session.chunks.size !== session.totalChunks
      ) {
        throw new SmallPenError(
          "incomplete_upload_session",
          `Font upload session is incomplete: ${sessionId}`,
        );
      }
      const ordered = Array.from(
        { length: session.totalChunks },
        (_, index) => session.chunks.get(index),
      );
      if (ordered.some((chunk) => !chunk)) {
        throw new SmallPenError(
          "incomplete_upload_session",
          `Font upload session is incomplete: ${sessionId}`,
        );
      }
      const bytes = new Uint8Array(Buffer.concat(ordered));
      totalSize += bytes.byteLength;
      if (totalSize > MAX_FONT_BYTES) {
        throw new SmallPenError(
          "font_too_large",
          "Uploaded Font is too large",
        );
      }
      input[mimeType] = bytes;
      consumed.push(sessionId);
    }
    const files = prepareFontFiles(input);
    const id = `fvar_${randomUUID().replaceAll("-", "")}`;
    const name = fontVariantName(weight, style);
    const imported = await workspace.importFontVariant(locator, {
      family,
      files,
      fontId,
      id,
      name,
      style,
      weight,
    });
    for (const sessionId of consumed) uploadSessions.delete(sessionId);
    const fontRuntimeId = backend.snapshot.runtime.fonts[fontId];
    const variantRuntimeId = backend.snapshot.runtime.fontVariants[id];
    const fileIds = backend.snapshot.runtime.fontFiles[id];
    writeJson(response, 201, {
      id: variantRuntimeId,
      "team-id": LOCAL_TEAM_ID,
      "font-id": fontRuntimeId,
      "font-family": family,
      "font-weight": weight,
      "font-style": style,
      "variant-name": name,
      "woff1-file-id": fileIds.woff,
      ...(fileIds.woff2 ? { "woff2-file-id": fileIds.woff2 } : {}),
      // The App's legacy TTF slot carries its native SFNT resource (TTF/OTF).
      "ttf-file-id": fileIds.sfnt,
      ...(fileIds.otf ? { "otf-file-id": fileIds.otf } : {}),
      revision: imported.result.revision,
    });
    return true;
  }
  if (request.method === "POST" && route === "/v1/font/update") {
    const params = await readJson(request);
    const runtimeId = String(params.id ?? "").replace(/^custom-/, "");
    const fontId =
      backend.snapshot.runtime.reverseFonts?.[runtimeId]?.fontId;
    if (!fontId) throw new SmallPenError("missing_font", "Font not found");
    const result = await workspace.updateFontFamily(
      locator,
      fontId,
      params.name,
    );
    writeJson(response, 200, { revision: result.revision });
    return true;
  }
  if (request.method === "POST" && route === "/v1/font/delete") {
    const params = await readJson(request);
    const runtimeId = String(params.id ?? "").replace(/^custom-/, "");
    const fontId =
      backend.snapshot.runtime.reverseFonts?.[runtimeId]?.fontId;
    if (!fontId) throw new SmallPenError("missing_font", "Font not found");
    const result = await workspace.deleteFontFamily(locator, fontId);
    writeJson(response, 200, { revision: result.revision });
    return true;
  }
  if (request.method === "POST" && route === "/v1/font/variant/delete") {
    const params = await readJson(request);
    const fontVariantId =
      backend.snapshot.runtime.reverseFontVariants?.[String(params.id)]
        ?.fontVariantId;
    if (!fontVariantId) {
      throw new SmallPenError(
        "missing_font_variant",
        "Font Variant not found",
      );
    }
    const result = await workspace.deleteFontVariant(
      locator,
      fontVariantId,
    );
    writeJson(response, 200, { revision: result.revision });
    return true;
  }
  if (request.method === "POST" && route === "/v1/media/import") {
    const mimeType = String(request.headers["content-type"] ?? "")
      .split(";", 1)[0]
      .trim()
      .toLowerCase();
    // Header values are Latin-1, so clients URI-encode the file name.
    // Older clients sent it raw; keep those working when decoding fails.
    const headerName = String(
      request.headers["x-smallpen-media-name"] ?? "",
    );
    let rawName;
    try {
      rawName = decodeURIComponent(headerName).trim();
    } catch {
      rawName = headerName.trim();
    }
    if (rawName.length === 0 || rawName.length > 255) {
      throw new SmallPenError(
        "invalid_library_media",
        "Uploaded Media name must contain 1 to 255 characters",
      );
    }
    const bytes = await readBytes(request);
    const { height, width } = inspectImage(bytes, mimeType);
    const runtimeId = randomUUID();
    const id = `media_${runtimeId.replaceAll("-", "")}`;
    const { descriptor, result } = await workspace.importMedia(locator, {
      bytes,
      height,
      id,
      mimeType,
      name: rawName,
      width,
    });
    const mediaRuntimeId = backend.snapshot.runtime.media[id];
    writeJson(response, 201, {
      "file-id": backend.snapshot.runtime.file,
      height: descriptor.height,
      id: mediaRuntimeId,
      "is-local": true,
      "media-id": backend.snapshot.runtime.mediaStorage[id],
      mtype: descriptor.mimeType,
      name: descriptor.name,
      revision: result.revision,
      width: descriptor.width,
    });
    return true;
  }
  return false;
}
