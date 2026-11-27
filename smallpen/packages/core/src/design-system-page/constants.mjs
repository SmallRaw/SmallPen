import { SMALLPEN_FORMAT_CAPABILITIES } from "../capabilities.mjs";

export const DESIGN_SYSTEM_PAGE_VERSION = 7;

export const FONT = "Source Sans Pro";
export const INK = "#111827";
// Unbacked notes stay readable on both light and dark preview mattes.
export const NOTE_COLOR = "#757575";
export const NOTE_GAP = 24;
export const PAGE_FILL = "#f8fafc";
export const BRAND = "#4f46e5";
export const CARD_STROKE = "#e5e7eb";
export const PAD = 40;
export const CARD_GAP = 32;
export const CARD_PAD = 24;
export const COLOR_CELL = 84;
export const SWATCH_W = 72;
export const SWATCH_H = 40;
export const VISUAL_WIDTH = 200;
export const COMPONENT_INNER_MIN = 560;

export const TOKEN_TYPES = [
  "color", "border-radius", "spacing", "sizing", "dimensions", "typography",
  "font-family", "font-size", "font-weight", "letter-spacing", "text-case",
  "text-decoration", "stroke-width", "shadow", "opacity", "rotation",
  "number", "boolean", "string", "other",
];

export const AXIS_LABEL_KEYS = {
  Style: "axis.style", Content: "axis.content", State: "axis.state",
  Theme: "axis.theme", Tone: "axis.tone", Level: "axis.level",
  Kind: "axis.kind", primary: "axis.primary", secondary: "axis.secondary",
  ghost: "axis.ghost", text: "axis.text", leading: "axis.leading",
  trailing: "axis.trailing", icon: "axis.icon", default: "axis.default",
  idle: "axis.default", hover: "axis.hover", pressed: "axis.pressed",
  disabled: "axis.disabled", Light: "axis.light", light: "axis.light",
  Dark: "axis.dark", dark: "axis.dark", neutral: "axis.neutral",
  success: "axis.success", danger: "axis.danger", focus: "axis.focus",
  error: "axis.error", page: "axis.page", section: "axis.section",
  dialog: "axis.dialog", confirm: "axis.confirm", form: "axis.form",
};

export const PREVIEW_FIELDS = new Set(
  SMALLPEN_FORMAT_CAPABILITIES.webProjection.nodeFields.filter(
    (field) =>
      ![
        "id", "name", "text", "children", "tokenBindings", "appliedTokens",
        "instance", "componentId", "componentVariantId", "sourceNodeId",
        "content", "touched", "locked", "interactions", "exports", "grids",
        "hide-fill-on-export", "hide-in-viewer", "fixed-scroll",
      ].includes(field),
  ),
);

// --- small helpers ---------------------------------------------------------
