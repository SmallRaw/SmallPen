import { fail } from "../errors.mjs";
import { isRecord, isReservedKey, stableId } from "../internal.mjs";
import {
  BINDABLE_FIELDS,
  INDEXED_TOKEN_BINDING_FIELD,
  NODE_CONSTRAINTS,
  OPTIONAL_NODE_FIELDS,
  requireRecord,
  STROKE_ALIGNMENTS,
  STROKE_CAPS,
  STROKE_STYLES,
  TEXT_GROW_TYPES,
  TEXT_STYLE_ENUMS,
  TEXT_STYLE_FIELDS,
  TOKEN_BINDING_FIELDS,
} from "./common.mjs";
import {
  failEnum,
  finiteNumber,
  received,
  validateAppliedTokens,
  validateAssetReference,
  validateNodeName,
  validateNodeVisibility,
  validateTokenBindings,
  validateTouched,
} from "./validate-fields.mjs";

export function validateDomainInstance(value, path) {
  const instance = requireRecord(
    value,
    "invalid_component_instance",
    `${path} must contain an object`,
  );
  const fields = new Set(["component", "overrides", "variant"]);
  if (
    !Object.hasOwn(instance, "component") ||
    !Object.hasOwn(instance, "variant") ||
    Object.keys(instance).some((field) => !fields.has(field))
  ) {
    fail("invalid_component_instance", `${path} fields are invalid`);
  }
  validateAssetReference(instance.component, `${path}.component`, "cmp_");
  const variant = requireRecord(
    instance.variant,
    "invalid_component_variant_selection",
    `${path}.variant must contain an object`,
  );
  for (const [axisId, valueId] of Object.entries(variant)) {
    if (
      typeof axisId !== "string" ||
      !axisId.startsWith("axis_") ||
      typeof valueId !== "string" ||
      valueId.length === 0
    ) {
      fail(
        "invalid_component_variant_selection",
        `${path}.variant must map Axis ids to value ids`,
      );
    }
  }
  if (instance.overrides !== undefined) {
    const overrides = requireRecord(
      instance.overrides,
      "invalid_component_overrides",
      `${path}.overrides must contain an object`,
    );
    for (const [overridePath, override] of Object.entries(overrides)) {
      if (overridePath.length === 0) {
        fail(
          "invalid_component_override",
          `${path}.overrides has an empty path`,
        );
      }
      if (overridePath.split(":").some(isReservedKey)) {
        fail(
          "invalid_component_override",
          `${path}.overrides.${overridePath} uses a reserved key`,
        );
      }
      const field = overridePath.slice(overridePath.lastIndexOf(":") + 1);
      if (["tokenBindings", "variant", "strokes", "textStyle", "width", "height", "cornerRadius", "shadow", "interactions"].includes(field)) {
        validateOverrideValue(field, override, `${path}.overrides.${overridePath}`);
      } else if (Array.isArray(override)) {
        validateFills(override, `${path}.overrides.${overridePath}`);
      } else if (
        typeof override !== "boolean" &&
        typeof override !== "number" &&
        typeof override !== "string"
      ) {
        fail(
          "invalid_component_override",
          `${path}.overrides.${overridePath} is unsupported`,
        );
      }
    }
  }
}

// Values of the override fields a copy shares with Penpot's touched groups.
export function validateOverrideValue(field, value, path) {
  if (field === "tokenBindings") {
    const bindings = requireRecord(value, "invalid_component_override", `${path} must contain an object`);
    for (const [binding, reference] of Object.entries(bindings)) {
      if (!TOKEN_BINDING_FIELDS.has(binding) && !INDEXED_TOKEN_BINDING_FIELD.test(binding))
        fail("unsupported_token_binding", `${path}.${binding} is unsupported. Bindable fields: ${BINDABLE_FIELDS}`, { field: binding });
      if (reference !== null) validateAssetReference(reference, `${path}.${binding}`, "tok_");
    }
    return;
  }
  if (field === "variant") {
    const selection = requireRecord(value, "invalid_component_override", `${path} must contain an object`);
    for (const [axis, choice] of Object.entries(selection))
      if (typeof choice !== "string") fail("invalid_component_override", `${path}.${axis} must be a string`);
    return;
  }
  validateNodeChange(field, value, path);
}

export function validateTextStyle(value, path) {
  const style = requireRecord(
    value,
    "invalid_text_style",
    `${path} must contain an object`,
  );
  for (const [field, fieldValue] of Object.entries(style)) {
    if (!TEXT_STYLE_FIELDS.has(field)) {
      fail(
        "unsupported_text_style",
        `${path}.${field} is unsupported. textStyle fields: ${[...TEXT_STYLE_FIELDS].join(", ")}`,
        { allowedFields: [...TEXT_STYLE_FIELDS], field },
      );
    }
    if (
      ["fontSize", "fontWeight", "letterSpacing", "lineHeight"].includes(field)
    ) {
      finiteNumber(fieldValue, `${path}.${field}`);
      if (
        ["fontSize", "fontWeight", "lineHeight"].includes(field) &&
        fieldValue <= 0
      ) {
        fail("invalid_text_style", `${path}.${field} must be positive; ${received(fieldValue)}`);
      }
    } else if (field === "typographyRef") {
      if (isRecord(fieldValue)) {
        validateAssetReference(fieldValue, `${path}.${field}`, "typo_");
      } else {
        stableId(
          fieldValue,
          "typo_",
          "invalid_typography_id",
          `${path}.${field}`,
        );
      }
    } else if (["fontFamily", "fontId", "fontVariantId"].includes(field)) {
      if (typeof fieldValue !== "string" || fieldValue.length === 0) {
        fail("invalid_text_style", `${path}.${field} must be a non-empty string; ${received(fieldValue)}`);
      }
    } else if (!TEXT_STYLE_ENUMS[field]?.has(fieldValue)) {
      fail(
        "invalid_text_style",
        `${path}.${field} ${JSON.stringify(fieldValue) ?? "undefined"} is not supported. ` +
          `Values: ${[...TEXT_STYLE_ENUMS[field]].join(", ")}`,
        { allowedValues: [...TEXT_STYLE_ENUMS[field]], field },
      );
    }
  }
}

export function validateTextBlocks(value, text, path) {
  if (!Array.isArray(value) || value.length === 0) {
    fail("invalid_text_blocks", `${path} must be a non-empty array`);
  }
  const paragraphs = value.map((blockValue, blockIndex) => {
    const blockPath = `${path}[${blockIndex}]`;
    const block = requireRecord(
      blockValue,
      "invalid_text_block",
      `${blockPath} must contain an object`,
    );
    for (const field of Object.keys(block)) {
      if (field !== "runs" && field !== "textStyle") {
        fail("unsupported_text_block", `${blockPath}.${field} is unsupported`);
      }
    }
    if (block.textStyle !== undefined) {
      validateTextStyle(block.textStyle, `${blockPath}.textStyle`);
    }
    if (!Array.isArray(block.runs) || block.runs.length === 0) {
      fail("invalid_text_runs", `${blockPath}.runs must be non-empty`);
    }
    return block.runs
      .map((runValue, runIndex) => {
        const runPath = `${blockPath}.runs[${runIndex}]`;
        const run = requireRecord(
          runValue,
          "invalid_text_run",
          `${runPath} must contain an object`,
        );
        for (const field of Object.keys(run)) {
          if (field !== "fills" && field !== "text" && field !== "textStyle") {
            fail("unsupported_text_run", `${runPath}.${field} is unsupported`);
          }
        }
        if (typeof run.text !== "string") {
          fail("invalid_text_run", `${runPath}.text must be a string`);
        }
        if (run.textStyle !== undefined) {
          validateTextStyle(run.textStyle, `${runPath}.textStyle`);
        }
        if (run.fills !== undefined) {
          validateFills(run.fills, `${runPath}.fills`);
        }
        return run.text;
      })
      .join("");
  });
  if (paragraphs.join("\n") !== text) {
    fail(
      "text_blocks_mismatch",
      `${path} does not reproduce the TEXT node's plain text`,
    );
  }
}

export function validateCornerRadius(value, path) {
  const radii = typeof value === "number" ? [value] : value;
  if (!Array.isArray(radii) || (radii.length !== 1 && radii.length !== 4)) {
    fail(
      "invalid_corner_radius",
      `${path} must be a number or four-item array`,
      { path, value },
    );
  }
  for (const radius of radii) {
    if (typeof radius !== "number" || !Number.isFinite(radius) || radius < 0) {
      fail(
        "invalid_corner_radius",
        `${path} values must be finite non-negative numbers`,
        { path, value },
      );
    }
  }
}

export function validateFills(value, path) {
  if (!Array.isArray(value)) {
    fail("invalid_node_fills", `${path} must be an array; ${received(value)}`, { path, value });
  }
  for (const [index, fillValue] of value.entries()) {
    const fillPath = `${path}[${index}]`;
    const fill = requireRecord(
      fillValue,
      "invalid_node_fill",
      `${fillPath} must contain an object`,
    );
    validatePaint(fill, fillPath);
  }
}

function validatePaintOpacity(value, path) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    fail("invalid_fill_opacity", `${path} must be a number from 0 to 1; ${received(value)}`, {
      path,
      value,
    });
  }
}

export function validatePaint(paint, path, additionalFields = new Set()) {
  const gradient =
    paint.type === "linear-gradient" || paint.type === "radial-gradient";
  const image = paint.type === "image";
  const supportedFields = new Set(
    image
      ? ["mediaRef", "opacity", "type"]
      : gradient
        ? [
            "colorRef",
            "endX",
            "endY",
            "gradientWidth",
            "opacity",
            "startX",
            "startY",
            "stops",
            "type",
          ]
        : ["color", "colorRef", "opacity", "type"],
  );
  for (const field of additionalFields) supportedFields.add(field);
  if (!image && !gradient && paint.type !== "solid") {
    fail(
      "unsupported_fill_type",
      `${path}.type ${JSON.stringify(paint.type ?? null)} is unsupported. ` +
        "Types: solid, linear-gradient, radial-gradient, image",
      {
        allowedValues: ["image", "linear-gradient", "radial-gradient", "solid"],
        path,
        type: paint.type,
      },
    );
  }
  for (const field of Object.keys(paint)) {
    if (!supportedFields.has(field)) {
      fail(
        "unsupported_fill_field",
        `${path}.${field} is unsupported. ${paint.type} paint fields: ` +
          `${[...supportedFields].join(", ")}`,
        { allowedFields: [...supportedFields], field, path },
      );
    }
  }
  if (image) {
    if (isRecord(paint.mediaRef)) {
      validateAssetReference(paint.mediaRef, `${path}.mediaRef`, "media_");
    } else {
      stableId(
        paint.mediaRef,
        "media_",
        "invalid_media_id",
        `${path}.mediaRef`,
      );
    }
  } else if (paint.colorRef !== undefined) {
    if (isRecord(paint.colorRef)) {
      validateAssetReference(paint.colorRef, `${path}.colorRef`, "color_");
    } else {
      stableId(
        paint.colorRef,
        "color_",
        "invalid_color_id",
        `${path}.colorRef`,
      );
    }
  }
  if (image) {
    // Media metadata is resolved from the local Asset Library.
  } else if (gradient) {
    for (const field of ["endX", "endY", "gradientWidth", "startX", "startY"]) {
      finiteNumber(paint[field], `${path}.${field}`);
    }
    if (!Array.isArray(paint.stops) || paint.stops.length === 0) {
      fail("invalid_gradient_stops", `${path}.stops must be non-empty`);
    }
    for (const [index, stopValue] of paint.stops.entries()) {
      const stopPath = `${path}.stops[${index}]`;
      const stop = requireRecord(
        stopValue,
        "invalid_gradient_stop",
        `${stopPath} must contain an object`,
      );
      for (const field of Object.keys(stop)) {
        if (!new Set(["color", "offset", "opacity"]).has(field)) {
          fail(
            "unsupported_gradient_stop",
            `${stopPath}.${field} is unsupported`,
          );
        }
      }
      if (typeof stop.color !== "string" || stop.color.length === 0) {
        fail(
          "invalid_fill_color",
          `${stopPath}.color must be a color string such as "#1d4ed8"; ${received(stop.color)}`,
          { path: `${stopPath}.color`, value: stop.color },
        );
      }
      finiteNumber(stop.offset, `${stopPath}.offset`);
      if (stop.offset < 0 || stop.offset > 1) {
        fail(
          "invalid_gradient_offset",
          `${stopPath}.offset must be between 0 and 1`,
        );
      }
      if (stop.opacity !== undefined) {
        validatePaintOpacity(stop.opacity, `${stopPath}.opacity`);
      }
    }
  } else if (typeof paint.color !== "string" || paint.color.length === 0) {
    fail(
      "invalid_fill_color",
      `${path}.color must be a color string such as "#1d4ed8"; ${received(paint.color)}` +
        (paint.color === undefined && paint.colorRef === undefined
          ? `. A ${paint.type} paint needs color (bind a Token with tokenBindings to make it follow one)`
          : ""),
      { path: `${path}.color`, value: paint.color },
    );
  }
  if (paint.opacity !== undefined) {
    validatePaintOpacity(paint.opacity, `${path}.opacity`);
  }
}

export function validateStrokes(value, path) {
  if (!Array.isArray(value)) {
    fail("invalid_node_strokes", `${path} must be an array; ${received(value)}`, { path, value });
  }
  const strokeFields = new Set([
    "alignment",
    "capEnd",
    "capStart",
    "dash",
    "gap",
    "hidden",
    "style",
    "width",
    // Per-side widths of a rectangle or board, as Penpot's
    // stroke-width-top/right/bottom/left; a missing side uses width.
    "widthTop",
    "widthRight",
    "widthBottom",
    "widthLeft",
  ]);
  for (const [index, strokeValue] of value.entries()) {
    const strokePath = `${path}[${index}]`;
    const stroke = requireRecord(
      strokeValue,
      "invalid_node_stroke",
      `${strokePath} must contain an object`,
    );
    validatePaint(stroke, strokePath, strokeFields);
    if (stroke.width !== undefined) {
      finiteNumber(stroke.width, `${strokePath}.width`);
      if (stroke.width < 0) {
        fail("invalid_stroke_width", `${strokePath}.width cannot be negative; ${received(stroke.width)}`);
      }
    }
    if (
      stroke.alignment !== undefined &&
      !STROKE_ALIGNMENTS.includes(stroke.alignment)
    ) {
      failEnum("invalid_stroke_alignment", `${strokePath}.alignment`, stroke.alignment, STROKE_ALIGNMENTS);
    }
    if (stroke.style !== undefined && !STROKE_STYLES.includes(stroke.style)) {
      failEnum("invalid_stroke_style", `${strokePath}.style`, stroke.style, STROKE_STYLES);
    }
    for (const field of ["dash", "gap"]) {
      if (stroke[field] !== undefined)
        finiteNumber(stroke[field], `${strokePath}.${field}`);
    }
    for (const field of ["widthTop", "widthRight", "widthBottom", "widthLeft"]) {
      if (stroke[field] === undefined) continue;
      finiteNumber(stroke[field], `${strokePath}.${field}`);
      if (stroke[field] < 0) fail("invalid_stroke_width", `${strokePath}.${field} cannot be negative; ${received(stroke[field])}`);
    }
    for (const field of ["capStart", "capEnd"]) {
      if (stroke[field] !== undefined && !STROKE_CAPS.includes(stroke[field])) {
        failEnum("invalid_stroke_cap", `${strokePath}.${field}`, stroke[field], STROKE_CAPS);
      }
    }
    if (stroke.hidden !== undefined && typeof stroke.hidden !== "boolean") {
      fail("invalid_stroke_visibility", `${strokePath}.hidden must be boolean; ${received(stroke.hidden)}`);
    }
  }
}

// The fields of a type Token a text may set itself (typography-overrides).
export const TYPOGRAPHY_OVERRIDE_FIELDS = new Set(["fontFamily", "fontSize", "fontWeight", "letterSpacing", "lineHeight"]);

export function validateNodeChange(field, value, nodeId) {
  const path = `${nodeId}.${field}`;
  if (value === null && OPTIONAL_NODE_FIELDS.has(field)) return;
  if (field === "fillRule") {
    if (!["evenodd", "nonzero"].includes(value)) fail("invalid_fill_rule", "Expected evenodd or nonzero");
  } else if (field === "bool-type") {
    if (!["union", "difference", "intersection", "exclude"].includes(value)) {
      fail("invalid_boolean_operation", `${path} must be union, difference, intersection or exclude`);
    }
  } else if (field === "type") {
    if (!["GROUP", "PATH", "RECTANGLE", "ELLIPSE", "TEXT", "IMAGE"].includes(value)) {
      fail("invalid_shape_conversion", `Invalid conversion target at ${path}`);
    }
  } else if (field === "appliedTokens") {
    validateAppliedTokens(value, path);
  } else if (field === "token-values") {
    if (!isRecord(value) || Object.keys(value).some(isReservedKey)) {
      fail("invalid_token_values", `${path} requires a map of token values`);
    }
  } else if (field === "typography-overrides") {
    if (!Array.isArray(value) || new Set(value).size !== value.length || !value.every((name) => TYPOGRAPHY_OVERRIDE_FIELDS.has(name))) {
      fail("invalid_typography_overrides", `${path} must list text style fields a type Token does not set here: ${[...TYPOGRAPHY_OVERRIDE_FIELDS].join(", ")}; ${received(value)}`);
    }
  } else if (field === "lint-ignore") {
    if (!Array.isArray(value) || !value.every((code) => typeof code === "string" && /^[a-z][a-z0-9_]*$/.test(code))) {
      fail("invalid_node_lint_ignore", `${path} must list warning codes such as repeated_raw_value; ${received(value)}`);
    }
  } else if (field === "cornerRadius") {
    validateCornerRadius(value, path);
  } else if (field === "fills") {
    validateFills(value, path);
  } else if (field === "flipX" || field === "flipY") {
    if (typeof value !== "boolean") {
      fail("invalid_node_flip", `${path} must be boolean; ${received(value)}`);
    }
  } else if (field === "growType") {
    if (!TEXT_GROW_TYPES.has(value)) {
      fail(
        "invalid_text_grow_type",
        `${path} is not a supported grow type. Values: ${[...TEXT_GROW_TYPES].join(", ")}; ${received(value)}`,
        { allowedValues: [...TEXT_GROW_TYPES], path, value },
      );
    }
  } else if (
    new Set([
      "hide-fill-on-export",
      "hide-in-viewer",
      "masked-group",
      "show-content",
    ]).has(field)
  ) {
    if (typeof value !== "boolean") {
      fail("invalid_node_boolean", `${path} must be boolean; ${received(value)}`);
    }
  } else if (field === "blend-mode") {
    if (typeof value !== "string" || value.length === 0) {
      fail("invalid_blend_mode", `${path} must be a non-empty string`);
    }
  } else if (field === "grids") {
    if (!Array.isArray(value) || value.some((grid) => !isRecord(grid))) {
      fail("invalid_grids", `${path} must be an array of objects`);
    }
  } else if (field === "interactions") {
    if (
      !Array.isArray(value) ||
      value.some((interaction) => !isRecord(interaction))
    ) {
      fail("invalid_node_interactions", `${path} must be an array of objects`);
    }
  } else if (field === "locked" || field === "proportionLock") {
    if (typeof value !== "boolean") {
      fail("invalid_node_boolean", `${path} must be boolean; ${received(value)}`);
    }
  } else if (field === "strokes") {
    validateStrokes(value, path);
  } else if (["shadow", "blur", "backgroundBlur"].includes(field)) {
    if (!(
      (Array.isArray(value) && value.every((entry) => isRecord(entry))) ||
      isRecord(value)
    )) {
      fail(
        "invalid_node_effect",
        `${path} must be an object or array of objects` +
          (field === "shadow" ? " {offsetX, offsetY, blur, spread, color}" : "") +
          `; ${received(value)}`,
        { path, value },
      );
    }
  } else if (field === "layout-grid-rows" || field === "layout-grid-columns") {
    validateGridTracks(value, path);
  } else if (field === "layout-grid-cells") {
    validateGridCells(value, path);
  } else if (
    ["layout-gap", "layout-padding", "layout-item-margin"].includes(field)
  ) {
    if (!isRecord(value))
      fail("invalid_node_layout", `${path} must be an object; ${received(value)}`);
  } else if (field === "exports") {
    if (!Array.isArray(value))
      fail("invalid_node_export", `${path} must be an array; ${received(value)}`);
  } else if (["layout-item-absolute", "fixed-scroll"].includes(field)) {
    if (typeof value !== "boolean")
      fail("invalid_node_layout", `${path} must be boolean; ${received(value)}`);
  } else if (
    [
      "layout-item-max-h",
      "layout-item-min-h",
      "layout-item-max-w",
      "layout-item-min-w",
      "layout-item-z-index",
    ].includes(field)
  ) {
    finiteNumber(value, path);
  } else if (["constraints-h", "constraints-v"].includes(field)) {
    // Older packages may hold an object; Penpot takes only these names.
    const allowed = NODE_CONSTRAINTS[field];
    if (!(allowed.includes(value) || isRecord(value)))
      failEnum("invalid_node_constraints", path, value, allowed);
  } else if (field.startsWith("layout")) {
    if (typeof value !== "string")
      fail("invalid_node_layout", `${path} must be a string; ${received(value)}`);
  } else if (["height", "width", "x", "y"].includes(field)) {
    finiteNumber(value, path);
  } else if (field === "mediaRef") {
    if (isRecord(value)) {
      validateAssetReference(value, path, "media_");
    } else {
      stableId(value, "media_", "invalid_media_id", path);
    }
  } else if (field === "name") {
    validateNodeName(value, path);
  } else if (field === "opacity") {
    finiteNumber(value, path);
    if (value < 0 || value > 1) {
      fail("invalid_opacity", `${path} must be between 0 and 1; ${received(value)}`, { path, value });
    }
  } else if (field === "rotation") {
    finiteNumber(value, path);
    if (value < 0 || value >= 360) {
      fail("invalid_node_rotation", `${path} must be at least 0 and below 360; ${received(value)}`);
    }
  } else if (field === "visible") {
    validateNodeVisibility(value, path);
  } else if (field === "text") {
    if (typeof value !== "string") {
      fail("invalid_text_content", `${path} must be a string; ${received(value)}`);
    }
  } else if (field === "textBlocks") {
    if (!Array.isArray(value)) {
      fail("invalid_text_blocks", `${path} must be an array; ${received(value)}`);
    }
  } else if (field === "textStyle") {
    validateTextStyle(value, path);
  } else if (field === "tokenBindings") {
    validateTokenBindings(value, path);
  } else if (field === "touched") {
    validateTouched(value, path);
  }
}

// Grid tracks as Penpot keeps them: {type, value}; fr shares are flex.
const GRID_TRACK_TYPES = ["auto", "fixed", "flex", "percent"];
function validateGridTracks(value, path) {
  if (!Array.isArray(value)) fail("invalid_node_layout", `${path} must be an array of tracks; ${received(value)}`);
  for (const [index, track] of value.entries()) {
    if (!isRecord(track) || !GRID_TRACK_TYPES.includes(track.type)) {
      failEnum("invalid_node_layout", `${path}[${index}].type`, track?.type, GRID_TRACK_TYPES);
    }
    if (track.value !== undefined && track.value !== null && !(Number.isFinite(track.value) && track.value >= 0)) {
      fail("invalid_node_layout", `${path}[${index}].value must be a non-negative number; ${received(track.value)}`);
    }
  }
}

// Grid cells by id, each naming the children it holds by node id.
const GRID_CELL_FIELDS = new Set(["align-self", "area-name", "column", "column-span", "id", "justify-self", "position", "row", "row-span", "shapes"]);
function validateGridCells(value, path) {
  if (!isRecord(value)) fail("invalid_node_layout", `${path} must be an object of cells; ${received(value)}`);
  for (const [key, cell] of Object.entries(value)) {
    const cellPath = `${path}.${key}`;
    if (!isRecord(cell)) fail("invalid_node_layout", `${cellPath} must be an object`);
    const unknown = Object.keys(cell).find((field) => !GRID_CELL_FIELDS.has(field));
    if (unknown) fail("invalid_node_layout", `${cellPath}.${unknown} is not a grid cell field`);
    for (const field of ["row", "column", "row-span", "column-span"]) {
      if (!Number.isSafeInteger(cell[field]) || cell[field] < 1) {
        fail("invalid_node_layout", `${cellPath}.${field} must be a whole number from 1; ${received(cell[field])}`);
      }
    }
    if (!Array.isArray(cell.shapes) || cell.shapes.some((shape) => typeof shape !== "string")) {
      fail("invalid_node_layout", `${cellPath}.shapes must be an array of node ids`);
    }
  }
}
