import { formatShadow } from "../vocabulary.mjs";

// A raw value that recurs is probably a design decision without a name.
export const RAW_REPEAT = 3;
const SPACING_SLOTS = new Set([
  "padding", "paddingX", "paddingY", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "margin", "marginX", "marginY", "marginTop", "marginRight", "marginBottom", "marginLeft",
  "gap", "rowGap", "columnGap",
]);

// [what it is, the Token types that could name it, the value] for the raw
// values worth counting; positions and sizes are this place's own.
export function rawKind(slot, payload) {
  const number = typeof payload.value === "number" ? payload.value : undefined;
  if (SPACING_SLOTS.has(slot)) return number ? ["spacing", ["spacing"], number, `${number}px`] : undefined;
  if (slot.startsWith("radius")) return number ? ["radius", ["border-radius"], number, `${number}px`] : undefined;
  if (slot.startsWith("strokeWidth")) return number ? ["border width", ["stroke-width"], number, `${number}px`] : undefined;
  if (slot === "opacity") return number !== undefined && number !== 1 ? ["opacity", ["opacity"], number, String(number)] : undefined;
  if (slot === "shadow" && Array.isArray(payload.value)) return ["shadow", ["shadow"], payload.value, formatShadow(payload.value)];
  if (["fill", "text", "border", "svgFill", "svgStroke"].includes(slot)) {
    if (typeof payload.color === "string") {
      const color = payload.color.toLowerCase();
      // A fully transparent colour is the absence of one.
      return /^#[0-9a-f]{6}00$/.test(color) ? undefined : ["color", ["color"], color, color];
    }
    if (slot === "text" && number) return ["font size", ["font-size"], number, `${number}px`];
    if (slot === "border" && number) return ["border width", ["stroke-width"], number, `${number}px`];
  }
  return undefined;
}

export const PLATFORM_SIZES = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
  tablet: { width: 834, height: 1194 },
};
export const PLATFORM_ORDER = ["desktop", "tablet", "mobile"];
export const PAGE_PATH = /^pages\/(?:([^/]+)\/)?([^/.]+)(?:\.(desktop|mobile|tablet))?\.html$/;
export const FONT_EXTENSIONS = { ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2" };
export const OVERRIDABLE = new Set([
  "cornerRadius", "fills", "height", "interactions", "opacity", "shadow", "strokes",
  "text", "textStyle", "tokenBindings", "visible", "width",
]);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

export const TOKENS_ENTRY = "tokens.css";
export const ASSETS_ENTRY = "assets";

export function asText(value) {
  return typeof value === "string" ? value : decoder.decode(value);
}

export function asBytes(value) {
  return typeof value === "string" ? encoder.encode(value) : value;
}


export function parseProps(text, report) {
  const axes = [];
  if (!text?.trim()) return axes;
  for (const part of text.split(";")) {
    if (!part.trim()) continue;
    const colon = part.indexOf(":");
    if (colon === -1) {
      report(`props needs Name: value | value, got ${part.trim()}`);
      continue;
    }
    const name = part.slice(0, colon).trim();
    const values = part.slice(colon + 1).split("|").map((value) => value.trim()).filter(Boolean);
    if (!name || values.length === 0) {
      report(`props needs Name: value | value, got ${part.trim()}`);
      continue;
    }
    if (new Set(values).size !== values.length) report(`${name} lists a value twice`);
    axes.push({ name, values });
  }
  return axes;
}

export function parseSelection(text, report) {
  const selection = new Map();
  if (!text?.trim()) return selection;
  for (const part of text.split(";")) {
    if (!part.trim()) continue;
    const colon = part.indexOf(":");
    if (colon === -1) {
      report(`expected Name: value, got ${part.trim()}`);
      continue;
    }
    selection.set(part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim());
  }
  return selection;
}

export function combinations(axes) {
  let result = [[]];
  for (const axis of axes) {
    const next = [];
    for (const combo of result) for (const value of axis.values) next.push([...combo, value]);
    result = next;
  }
  return result;
}

export const OVERRIDE_SLOTS = new Set([
  "fill", "textColor", "text", "border", "strokeWidth", "stroke", "strokeStyle", "strokeAlignment",
  "radius", "radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft",
  "shadow", "opacity", "visible", "width", "height", "font", "typography", "lineHeight",
  "letterSpacing", "textAlign", "fontStyle", "textTransform", "textDecoration",
  "verticalAlign", "textDirection",
]);
