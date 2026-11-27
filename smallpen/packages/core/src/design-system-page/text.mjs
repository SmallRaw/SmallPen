import { DESIGN_SYSTEM_LABELS, designSystemLabelLocale } from "../design-system-labels.mjs";
import { format, pageUuid } from "./util.mjs";
import { AXIS_LABEL_KEYS, FONT, INK } from "./constants.mjs";

// Text width model shared by every label: 0.62 em per Latin character and
// one em per CJK character, 1.4 lines. Labels get boxes at least this big.
export function designSystemTextMetrics(text, size) {
  const lines = String(text).split("\n");
  const em = Math.max(
    0,
    ...lines.map((line) =>
      [...line].reduce(
        (sum, character) => sum + (character.charCodeAt(0) > 255 ? 1 : 0.62),
        0,
      ),
    ),
  );
  return {
    height: Math.max(18, 1.4 * size * Math.max(1, lines.length)),
    width: Math.max(80, size * em),
  };
}

export function lineWidth(line, size) {
  return size * [...line].reduce(
    (sum, character) => sum + (character.charCodeAt(0) > 255 ? 1 : 0.62),
    0,
  );
}

export function compactTextWidth(line, size) {
  return size * [...line].reduce((sum, character) => {
    const em = character.charCodeAt(0) > 255 || /[MWmw@#%&]/.test(character)
      ? 1 : /[A-Z]/.test(character) ? 0.8 : 0.62;
    return sum + em;
  }, 0);
}

// Wrap inside `width`, breaking after a dot, dash, slash or space when one
// is in the line, so token names break between their segments.
export function wrapText(text, size, width, measure = lineWidth) {
  const lines = [];
  for (const paragraph of String(text).split("\n")) {
    let line = "";
    for (const character of [...paragraph]) {
      const next = line + character;
      if (line && measure(next, size) > width) {
        const cut = Math.max(
          line.lastIndexOf("."),
          line.lastIndexOf("-"),
          line.lastIndexOf("/"),
          line.lastIndexOf(" "),
        );
        if (cut > 0 && cut < line.length - 1) {
          lines.push(line.slice(0, cut + 1));
          line = line.slice(cut + 1) + character;
        } else {
          lines.push(line);
          line = character;
        }
      } else {
        line = next;
      }
    }
    lines.push(line);
  }
  return lines.join("\n");
}

export function hexColor(value) {
  if (typeof value === "string" && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value)) {
    return value.toLowerCase();
  }
  if (
    value &&
    typeof value === "object" &&
    String(value.colorSpace ?? "").toLowerCase() === "srgb" &&
    Array.isArray(value.components) &&
    value.components.length === 3
  ) {
    const byte = (channel) =>
      Math.round(Math.min(255, Math.max(0, channel * 255)))
        .toString(16)
        .padStart(2, "0");
    const alpha = value.alpha ?? 1;
    return `#${value.components.map(byte).join("")}${
      alpha < 1 ? byte(alpha) : ""
    }`;
  }
  return null;
}

// Canonical fills hold #rrggbb plus an opacity, never an 8-digit color.
function solidFill(hex) {
  return hex.length === 9
    ? { color: hex.slice(0, 7), opacity: colorAlpha(hex), type: "solid" }
    : { color: hex, type: "solid" };
}

export function colorAlpha(hex) {
  return hex && hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1;
}

export function isWhite(value) {
  return hexColor(value)?.slice(0, 7) === "#ffffff";
}

export function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function clamp(value, low, high) {
  return Math.max(low, Math.min(high, Number(value)));
}

export function displayValue(ref) {
  return ref.alias && !ref.unresolvedAlias && !ref.aliasCycle
    ? ref.resolved
    : ref.raw;
}

export function humanValue(type, value) {
  if (value === undefined || value === null) return "—";
  if (type === "shadow" && typeof value === "object") {
    return (Array.isArray(value) ? value : [value])
      .map((shadow) => `${shadow.inset ? "inset " : ""}${shadow.offsetX ?? 0} ${shadow.offsetY ?? 0} · blur ${shadow.blur ?? 0} · spread ${shadow.spread ?? 0}`)
      .join(" / ");
  }
  if (typeof value === "object" && !Array.isArray(value) && type === "typography") {
    return `${value.fontFamily ?? "?"} · ${value.fontSize ?? "?"}/${value.lineHeight ?? "?"} · ${value.fontWeight ?? "?"}`;
  }
  if (typeof value === "object") return JSON.stringify(value);
  if (type === "opacity") return `${Math.round(100 * Number(value))}%`;
  if (type === "rotation") return `${value}°`;
  if (type === "color") return String(hexColor(value) ?? value).toUpperCase();
  return String(value);
}

// --- the builder ------------------------------------------------------------

export class PageBuilder {
  constructor(options) {
    this.labels = DESIGN_SYSTEM_LABELS[designSystemLabelLocale(options.locale)];
    this.translatesAxes = designSystemLabelLocale(options.locale) !== "en";
    this.nodes = {};
    this.runtimeIds = {};
    this.seed = options.seed ?? "design-system";
    this.transparentComponents = options.transparentComponents === true;
    this.compactComponents = options.compactComponents === true;
    this.count = 0;
  }

  label(key, ...args) {
    return format(this.labels[key] ?? key, ...args);
  }

  axisLabel(value) {
    // Property names and values read as the file writes them; another
    // language translates the common ones.
    const key = AXIS_LABEL_KEYS[value];
    return key && this.translatesAxes ? this.label(key) : String(value);
  }

  add(node, { role = "decoration", runtimeId, ...meta } = {}) {
    this.count += 1;
    const id = node.id ?? `node_ds_${this.count}`;
    this.nodes[id] = {
      children: [],
      ...node,
      id,
      designSystem: { role, ...meta },
    };
    this.runtimeIds[id] = runtimeId ?? pageUuid(`${this.seed}\0${id}`);
    return id;
  }

  rect(x, y, width, height, fill, extra = {}, meta) {
    return this.add(
      {
        fills: fill ? [solidFill(fill)] : [],
        height,
        name: extra.name ?? "Board decoration",
        type: "RECTANGLE",
        width,
        x,
        y,
        ...extra,
      },
      meta,
    );
  }

  text(x, y, value, style = {}, meta, extra = {}) {
    const size = style.fontSize ?? 14;
    const metrics = designSystemTextMetrics(value, size);
    return this.add(
      {
        fills: [{ color: style.color ?? INK, type: "solid" }],
        growType: "fixed",
        height: extra.height ?? metrics.height,
        name: extra.name ?? value,
        opacity: style.opacity ?? 1,
        text: String(value),
        textStyle: {
          fontFamily: FONT,
          fontSize: size,
          fontWeight: style.fontWeight ?? 400,
          lineHeight: 1.4,
          textAlign: style.textAlign ?? "left",
          ...(style.textStyle ?? {}),
        },
        type: "TEXT",
        width: extra.width ?? metrics.width,
        x,
        y,
      },
      meta,
    );
  }
}
