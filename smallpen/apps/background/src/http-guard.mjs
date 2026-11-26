import { negotiateEncoding } from "./compression.mjs";
import { setResponseEncoding, writeJson } from "./http-io.mjs";

const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"];

export function loopbackHost(host) {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

// DNS rebinding guard: a foreign site that resolves its own name to 127.0.0.1
// still sends that name as Host, so only loopback names for this port pass.
function allowedHost(value, port) {
  const host = String(value ?? "").toLowerCase();
  return LOOPBACK_NAMES.some(
    (name) => host === `${name}:${port}` || (port === 80 && host === name),
  );
}

// The Background does not know which port the Web host picked, so CORS is
// granted to any plain-http loopback origin and refused to everything else.
function allowedOrigin(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" &&
      url.origin === value &&
      LOOPBACK_NAMES.includes(url.hostname)
    );
  } catch {
    return false;
  }
}

export function originFor(host, port) {
  const hostname = host.includes(":") ? `[${host}]` : host;
  return `http://${hostname}:${port}`;
}

// Answers a request the Background refuses (foreign Host or Origin) or a
// CORS preflight, and sets the CORS and encoding headers on every other one.
export function guardRequest(request, response, port) {
  if (!allowedHost(request.headers.host, port)) {
    writeJson(response, 403, {
      error: { code: "forbidden_host", message: "Host is not allowed" },
    });
    return true;
  }
  const requestOrigin = request.headers.origin;
  if (requestOrigin !== undefined) {
    if (!allowedOrigin(requestOrigin)) {
      writeJson(response, 403, {
        error: {
          code: "forbidden_origin",
          message: "Origin is not allowed",
        },
      });
      return true;
    }
    response.setHeader(
      "access-control-allow-headers",
      "content-type,x-smallpen-draft-kind,x-smallpen-draft-output,x-smallpen-draft-package-id,x-smallpen-file,x-smallpen-media-name,x-smallpen-package",
    );
    response.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
    response.setHeader("access-control-allow-origin", requestOrigin);
  }
  response.setHeader("vary", "origin");
  setResponseEncoding(
    response,
    negotiateEncoding(request.headers["accept-encoding"]),
  );
  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return true;
  }
  return false;
}
