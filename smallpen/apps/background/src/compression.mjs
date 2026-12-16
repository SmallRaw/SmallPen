import { promisify } from "node:util";
import { brotliCompress, constants, createBrotliCompress, createGzip, gzip } from "node:zlib";

export const MIN_COMPRESSED_BYTES = 1024;
const BROTLI_OPTIONS = { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } };
const GZIP_OPTIONS = { level: 6 };
const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

export function negotiateEncoding(header) {
  const accepted = new Map();
  for (const part of String(header ?? "").split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    const quality = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    accepted.set(name, quality ? Number(quality.slice(2)) : 1);
  }
  for (const encoding of ["br", "gzip"]) {
    const quality = accepted.get(encoding) ?? accepted.get("*");
    if (quality > 0) return encoding;
  }
  return null;
}

export function createCompressor(encoding) {
  return encoding === "br" ? createBrotliCompress(BROTLI_OPTIONS) : createGzip(GZIP_OPTIONS);
}

export function compressBuffer(body, encoding) {
  return encoding === "br" ? brotliAsync(body, BROTLI_OPTIONS) : gzipAsync(body, GZIP_OPTIONS);
}
