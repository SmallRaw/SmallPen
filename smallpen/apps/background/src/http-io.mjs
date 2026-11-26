import { pipeline } from "node:stream";
import { SmallPenError } from "@smallpen/core";
import { compressBuffer, createCompressor, MIN_COMPRESSED_BYTES } from "./compression.mjs";

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_MEDIA_BYTES = 50 * 1024 * 1024;
export const MAX_FONT_BYTES = 50 * 1024 * 1024;

export function writeJson(response, status, value) {
  writeJsonText(response, status, JSON.stringify(value));
}

// The Content-Encoding each response may use, from its request's
// Accept-Encoding (set when the request arrives).
const responseEncodings = new WeakMap();

export function setResponseEncoding(response, encoding) {
  responseEncodings.set(response, encoding);
}

const JSON_HEADERS = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
};

function writeJsonText(response, status, body) {
  const encoding = responseEncodings.get(response);
  const length = Buffer.byteLength(body);
  if (!encoding || length < MIN_COMPRESSED_BYTES) {
    response.writeHead(status, { ...JSON_HEADERS, "content-length": length });
    response.end(body);
    return;
  }
  response.writeHead(status, {
    ...JSON_HEADERS,
    "content-encoding": encoding,
    vary: "accept-encoding, origin",
  });
  const compressor = createCompressor(encoding);
  pipeline(compressor, response, (error) => {
    if (error) response.destroy(error);
  });
  compressor.end(body);
}

// A body that is served many times unchanged keeps its compressed forms.
export async function writeCachedJson(response, status, cached) {
  const encoding = responseEncodings.get(response);
  if (!encoding || Buffer.byteLength(cached.body) < MIN_COMPRESSED_BYTES) {
    writeJsonText(response, status, cached.body);
    return;
  }
  cached.encoded ??= {};
  cached.encoded[encoding] ??= compressBuffer(
    Buffer.from(cached.body),
    encoding,
  );
  const body = await cached.encoded[encoding];
  response.writeHead(status, {
    ...JSON_HEADERS,
    "content-encoding": encoding,
    "content-length": body.byteLength,
    vary: "accept-encoding, origin",
  });
  response.end(body);
}

const ERROR_STATUS = {
  file_not_found: 404,
  unknown_design_system_combination: 404,
  stale_revision: 409,
  package_upload_too_large: 413,
  unsupported_media_type: 415,
};

export function writeError(response, error) {
  const status =
    (error instanceof SmallPenError && ERROR_STATUS[error.code]) || 422;
  writeJson(response, status, {
    error: {
      code: error instanceof SmallPenError ? error.code : "internal_error",
      details: error instanceof SmallPenError ? error.details : {},
      message: error instanceof Error ? error.message : String(error),
    },
  });
}

export function writeBinary(response, snapshot, descriptor, kind) {
  const body = snapshot.blobs.get(descriptor.blob);
  if (!body) {
    throw new SmallPenError(
      `missing_${kind.toLowerCase()}_blob`,
      `${kind} blob is unavailable: ${descriptor.blob}`,
    );
  }
  response.writeHead(200, {
    "cache-control": "private, max-age=31536000, immutable",
    "content-length": body.byteLength,
    "content-type": descriptor.mimeType,
    "cross-origin-resource-policy": "cross-origin",
    etag: `"sha256-${descriptor.sha256}"`,
    ...(kind === "Media"
      ? {
          "content-security-policy":
            "sandbox; default-src 'none'; img-src data:",
        }
      : {}),
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

// The HTML a Figma copy puts on the clipboard: it can hold megabytes of
// layers, more than a JSON request may.
export async function readClipboardHtml(request) {
  const type = String(request.headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase();
  if (type !== "text/html") {
    throw new SmallPenError("unsupported_media_type", "Send the clipboard as text/html");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_MEDIA_BYTES) throw new SmallPenError("request_too_large", "The clipboard is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readJson(request) {
  // A text/plain body is a CORS simple request; requiring JSON forces a
  // preflight for any cross-origin caller.
  const type = String(request.headers["content-type"] ?? "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json") {
    throw new SmallPenError(
      "unsupported_media_type",
      "Request body must use application/json",
    );
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES)
      throw new SmallPenError("request_too_large", "Request body is too large");
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new SmallPenError(
      "invalid_json",
      "Request body must contain valid JSON",
    );
  }
  // Every JSON route reads named fields; null or an array would surface as
  // an internal TypeError instead of an explicit refusal.
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new SmallPenError(
      "invalid_json",
      "Request body must be a JSON object",
    );
  }
  return value;
}

export async function readBytes(
  request,
  maximum = MAX_MEDIA_BYTES,
  {
    emptyCode = "invalid_media_blob",
    label = "Media",
    tooLargeCode = "media_too_large",
  } = {},
) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximum) {
      throw new SmallPenError(tooLargeCode, `Uploaded ${label} is too large`);
    }
    chunks.push(chunk);
  }
  if (size === 0) {
    throw new SmallPenError(emptyCode, `Uploaded ${label} is empty`);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export function designSelector(url) {
  const selector = {};
  const fields = {
    "context-profile": "contextProfileId",
    presentation: "presentationId",
    screen: "screenId",
  };
  for (const [query, field] of Object.entries(fields)) {
    const value = url.searchParams.get(query);
    if (value) selector[field] = value;
  }
  const context = {};
  for (const value of url.searchParams.getAll("context")) {
    const separator = value.indexOf("=");
    if (separator <= 0 || separator === value.length - 1) {
      throw new SmallPenError(
        "invalid_context_selector",
        `Context selector must use axis=value: ${value}`,
      );
    }
    context[value.slice(0, separator)] = value.slice(separator + 1);
  }
  if (Object.keys(context).length > 0) selector.context = context;
  return selector;
}
