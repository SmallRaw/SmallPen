import { SMALLPEN_FORMAT_CAPABILITIES } from "../capabilities.mjs";
import { fail } from "../errors.mjs";
import { isRecord, isReservedKey, ownValue } from "../internal.mjs";
import { suggestField } from "../operation-check.mjs";

export const ENTRY_KINDS = SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.entryKinds;
export const NODE_TYPES = new Set(
  SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.nodeTypes,
);
export const NODE_CHANGE_FIELDS = new Set(
  SMALLPEN_FORMAT_CAPABILITIES.canonicalWrite.nodeFields,
);
export const OPTIONAL_NODE_FIELDS = new Set([
  "appliedTokens",
  "backgroundBlur",
  "blend-mode",
  "blur",
  "layout",
  "layout-flex-dir",
  "layout-gap-type",
  "layout-gap",
  "layout-align-items",
  "layout-justify-content",
  "layout-align-content",
  "layout-wrap-type",
  "layout-padding-type",
  "layout-padding",
  "layout-item-margin",
  "layout-item-margin-type",
  "layout-item-h-sizing",
  "layout-item-v-sizing",
  "layout-item-max-h",
  "layout-item-min-h",
  "layout-item-max-w",
  "layout-item-min-w",
  "layout-item-align-self",
  "layout-item-absolute",
  "layout-item-z-index",
  "layout-grid-dir",
  "layout-grid-rows",
  "layout-grid-columns",
  "layout-grid-cells",
  "layout-justify-items",
  "constraints-h",
  "constraints-v",
  "fixed-scroll",
  "exports",
  "content",
  "pathData",
  "points",
  "cornerRadius",
  "fills",
  "flipX",
  "flipY",
  "growType",
  "grids",
  "hide-fill-on-export",
  "hide-in-viewer",
  "interactions",
  "lint-ignore",
  "locked",
  "token-values", "typography-overrides",
  "fillRule",
  "bool-type",
  "masked-group",
  "mediaRef",
  "opacity",
  "proportionLock",
  "rotation",
  "strokes",
  "shadow",
  "show-content",
  "textBlocks",
  "textStyle",
  "tokenBindings",
  "touched",
  "visible",
]);
export const TOKEN_TYPES = new Set(
  SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.tokenTypes,
);
export const APPLIED_TOKEN_ATTRIBUTES = new Set(
  SMALLPEN_FORMAT_CAPABILITIES.webProjection.appliedTokenAttributes,
);
export const TOKEN_BINDING_FIELDS = new Set([
  "backgroundBlur",
  "blur",
  "columnGap",
  "cornerRadius",
  "fill",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "height",
  "itemSpacing",
  "opacity",
  "paddingBottom",
  "paddingLeft",
  "paddingRight",
  "paddingTop",
  "rowGap",
  "shadow",
  "stroke",
  "strokeWidth",
  "text",
  "typography",
  "visible",
  "width",
  "strokeWidthTop",
  "strokeWidthRight",
  "strokeWidthBottom",
  "strokeWidthLeft",
  "radiusTopLeft",
  "radiusTopRight",
  "radiusBottomRight",
  "radiusBottomLeft",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "letterSpacing",
  "lineHeight",
  "textTransform",
  "textDecoration",
  "rotation",
  "x",
  "y",
]);
// Per-paint bindings: fills.N and strokes.N bind the color of one paint.
export const INDEXED_TOKEN_BINDING_FIELD = /^(?:fills|strokes)\.\d+$/;
export const BINDABLE_FIELDS =
  SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.tokenBindingFields.join(", ");
export const COMPONENT_TOUCHED_GROUPS = new Set([
  "blur-group",
  "constraints-group",
  "content-group",
  "fill-group",
  "geometry-group",
  "layer-effects-group",
  "mask-group",
  "modifiable-group",
  "name-group",
  "radius-group",
  "shadow-group",
  "stroke-group",
  "text-display-group",
  "text-font-group",
  "visibility-group",
]);
export const TEXT_GROW_TYPES = new Set(["auto-height", "auto-width", "fixed"]);
export const STROKE_ALIGNMENTS = Object.freeze(["center", "inner", "outer"]);
export const STROKE_CAPS = Object.freeze([
  "circle-marker",
  "diamond-marker",
  "line-arrow",
  "round",
  "square",
  "square-marker",
  "triangle-arrow",
]);
export const STROKE_STYLES = Object.freeze(["dashed", "dotted", "mixed", "solid"]);
// Penpot's horizontal-constraint-types and vertical-constraint-types.
export const NODE_CONSTRAINTS = Object.freeze({
  "constraints-h": Object.freeze(["left", "right", "leftright", "center", "scale"]),
  "constraints-v": Object.freeze(["top", "bottom", "topbottom", "center", "scale"]),
});
export const TEXT_STYLE_ENUMS = {
  fontStyle: new Set(["italic", "normal", "oblique"]),
  textAlign: new Set(["center", "justify", "left", "right"]),
  textDecoration: new Set(["line-through", "none", "underline"]),
  textDirection: new Set(["ltr", "rtl"]),
  textTransform: new Set(["capitalize", "lowercase", "none", "uppercase"]),
  verticalAlign: new Set(["bottom", "center", "top"]),
};
export const TEXT_STYLE_FIELDS = new Set([
  "fontFamily",
  "fontId",
  "fontSize",
  "fontStyle",
  "fontVariantId",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "textAlign",
  "textDecoration",
  "textDirection",
  "textTransform",
  "verticalAlign",
  "typographyRef",
]);
export const TYPOGRAPHY_STYLE_FIELDS = new Set([
  "fontFamily",
  "fontId",
  "fontSize",
  "fontStyle",
  "fontVariantId",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "textTransform",
]);
export const MEDIA_TYPES = new Set(
  SMALLPEN_FORMAT_CAPABILITIES.webProjection.supportedMediaTypes,
);
export const FONT_TYPES = new Set(
  SMALLPEN_FORMAT_CAPABILITIES.webProjection.supportedFontTypes,
);
export const FONT_WEIGHTS = new Set([
  100, 200, 300, 400, 500, 600, 700, 800, 900, 950,
]);
export const SHA256_PATTERN = /^[a-f0-9]{64}$/;
// Common wrong names for node fields, mapped to the field that holds them.
const NODE_FIELD_ALIASES = {
  background: "fills",
  borderRadius: "cornerRadius",
  color: "fills",
  fill: "fills",
  hidden: "visible",
  radius: "cornerRadius",
  stroke: "strokes",
};

export function failUnknownNodeField(operation, field, allowed) {
  const operationType = operation.type;
  if (field === "children") {
    const component = operationType === "update-component-node";
    const recoveryOperation = component
      ? "put-component-set"
      : "reorder-presentation-children";
    fail(
      "unsupported_node_change",
      `${operationType} cannot change children. Use ${recoveryOperation}.`,
      {
        field,
        allowedFields: [...allowed],
        recoveryOperation,
        schemaCommand: `smallpen schema operation ${recoveryOperation}`,
        nodeId: operation.nodeId,
        ...(component
          ? {
              componentId: operation.componentId,
              variantId: operation.variantId,
            }
          : {
              screenId: operation.screenId,
              presentationId: operation.presentationId,
            }),
        recovery: component
          ? "Read the complete Component Set, edit the variant's child IDs, then put-component-set with the same set and variant IDs and all their nodes. Preserve the other fields and nodes."
          : "Read the parent node, then reorder-presentation-children with every current child ID exactly once. Use add/move/remove-presentation-node to change membership.",
      },
    );
  }
  const suggestion = TEXT_STYLE_FIELDS.has(field)
    ? `textStyle.${field}`
    : suggestField(field, allowed, NODE_FIELD_ALIASES);
  fail(
    "unsupported_node_change",
    `${operationType} cannot change node field ${String(field)}.` +
      `${suggestion ? ` Did you mean ${suggestion}?` : ""} See: smallpen schema node`,
    {
      allowedFields: [...allowed],
      field,
      schemaCommand: "smallpen schema node",
      ...(suggestion ? { suggestion } : {}),
    },
  );
}

export function failMissingNode(presentation, nodeId) {
  const nodeIds = Object.keys(presentation.nodes);
  fail(
    "missing_node",
    `Node does not exist in Presentation ${presentation.id}: ${nodeId}. ` +
      `Nodes: ${knownIds(nodeIds)}`,
    { nodeId, nodeIds },
  );
}

export function knownIds(values) {
  const ids = values.slice(0, 20);
  return `${ids.join(", ") || "(none)"}${values.length > ids.length ? ", ..." : ""}`;
}

export function requireRecord(value, code, message, details) {
  if (!isRecord(value)) fail(code, message, details);
  return value;
}

const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

export function safeEntry(entry) {
  if (
    typeof entry !== "string" ||
    entry.length === 0 ||
    entry.startsWith("/") ||
    entry.startsWith("\\") ||
    entry.includes("\\") ||
    /^[a-zA-Z]:[\\/]/.test(entry)
  ) {
    fail(
      "invalid_entry_path",
      `Invalid Canonical Package entry: ${
        entry === undefined ? "(missing)" : JSON.stringify(entry)
      }; expected a relative path such as tokens/foundation.json`,
      { entry },
    );
  }
  const segments = entry.split("/");
  if (
    segments.some(
      (segment) => segment.length === 0 || segment === "." || segment === "..",
    )
  ) {
    fail(
      "invalid_entry_path",
      `Canonical Package entry escapes the package: ${entry}`,
      { entry },
    );
  }
  // Entries become property keys and file names on every platform. Reject
  // prototype keys, Windows drive/stream separators, characters Windows
  // forbids, names it strips or reserves for devices.
  if (
    segments.some(
      (segment) =>
        isReservedKey(segment) ||
        /[\x00-\x1f:<>"|?*]/.test(segment) ||
        /[. ]$/.test(segment) ||
        WINDOWS_DEVICE_NAME.test(segment),
    )
  ) {
    fail(
      "invalid_entry_path",
      `Canonical Package entry is not portable: ${entry}`,
      { entry },
    );
  }
  return entry;
}

// Entries that differ only by case or Unicode normalization name one file on
// macOS and Windows file systems.
export function portableEntryKey(entry) {
  return entry.normalize("NFC").toLowerCase();
}

function findScreenEntry(snapshot, screenId) {
  const entry = snapshot.manifest.entries.screens.find(
    (candidate) => snapshot.entries[candidate].id === screenId,
  );
  if (!entry) {
    const screenIds = snapshot.manifest.entries.screens.map(
      (candidate) => snapshot.entries[candidate].id,
    );
    fail(
      "missing_screen",
      `Screen is not owned by this package: ${screenId}. Screens: ${knownIds(screenIds)}`,
      { screenId, screenIds },
    );
  }
  return entry;
}

export function findScreenContext(snapshot, screenId) {
  const entry = findScreenEntry(snapshot, screenId);
  return { entry, screen: snapshot.entries[entry] };
}

export function findPresentationContext(snapshot, operation) {
  const { entry, screen } = findScreenContext(snapshot, operation.screenId);
  const presentation = screen.presentations.find(
    (candidate) => candidate.id === operation.presentationId,
  );
  if (!presentation) {
    const presentationIds = screen.presentations.map(({ id }) => id);
    fail(
      "missing_presentation",
      `Presentation is not owned by Screen ${operation.screenId}: ` +
        `${operation.presentationId}. Presentations: ${knownIds(presentationIds)}`,
      { presentationId: operation.presentationId, presentationIds },
    );
  }
  return { entry, presentation };
}

export function findComponentContext(snapshot, componentId) {
  const index = snapshot.manifest.entries.components.findIndex(
    (entry) => snapshot.entries[entry].id === componentId,
  );
  if (index < 0) {
    fail(
      "missing_component",
      `Component is not owned by this package: ${componentId}`,
    );
  }
  const entry = snapshot.manifest.entries.components[index];
  return { component: snapshot.entries[entry], entry, index };
}

export function componentEntry(componentId) {
  return safeEntry(`components/${componentId}.json`);
}

export function presentationNode(presentation, nodeId) {
  const node = ownValue(presentation.nodes, nodeId);
  return isRecord(node) ? node : undefined;
}

export function insertionIndex(index, length) {
  if (index === undefined || index === null) return length;
  if (!Number.isInteger(index) || index < 0 || index > length) {
    fail("invalid_child_index", "Child index is outside the parent", {
      index,
      length,
    });
  }
  return index;
}

export function restoreEntryInverse(snapshot, kind, entry, inverseOperations) {
  const index = snapshot.manifest.entries[kind].indexOf(entry);
  inverseOperations.unshift({
    entry,
    index: index < 0 ? snapshot.manifest.entries[kind].length : index,
    kind,
    type: "restore-canonical-entry",
    value:
      index < 0 || !Object.hasOwn(snapshot.entries, entry)
        ? null
        : structuredClone(snapshot.entries[entry]),
  });
}

// The Component Set a reference names, when this Package or an attached
// Library holds it. Other owners are checked when the Instance projects.
// The Foundation and linked Libraries a batch reads but never writes, keyed
// by the batch's working snapshot (prepareOperationBatch options).
export const BATCH_DEPENDENCIES = new WeakMap();
