import { fail } from "@smallpen/core";

import { isRecord, normalizeType, PENPOT_WRITE } from "./compile-common.mjs";
import { extractTextContent } from "./compile-text.mjs";

// ---------------------------------------------------------------------------
// DSE-004/005/006: the generated Design System page and the Components page
// project real source content (Token Cell specimens, component variant
// trees). Native edits on those shapes are translated back to their source:
//   - token-cell specimens  -> set-token-value on the owning Token Cell
//   - component node shapes -> update-component-node on the variant node
// Generated decorations (board, label, specimen fillers) and auto-layout
// geometry are presentation-only and are rejected with precise codes so the
// client rolls its optimistic state back instead of storing a generated
// page into the Package.
// ---------------------------------------------------------------------------

function penpotRgbaToHex(value) {
  if (typeof value === "string" && value.startsWith("#")) return value;
  if (!isRecord(value)) return undefined;
  const channel = (input) => {
    const number = Number(input);
    if (!Number.isFinite(number)) return 0;
    const scaled = number <= 1 ? number * 255 : number;
    return Math.max(0, Math.min(255, Math.round(scaled)));
  };
  const hex = (input) => channel(input).toString(16).padStart(2, "0");
  const alpha = value.a === undefined ? 1 : Number(value.a);
  const color = `#${hex(value.r)}${hex(value.g)}${hex(value.b)}`;
  return alpha >= 1 ? color : `${color}${hex(alpha * 255)}`;
}

// Native shadow color attrs ({color: "#hex", opacity: 0..1}) -> the DTCG
// literal stored in the Cell: "#rrggbb", or "#rrggbbaa" when translucent.
function penpotShadowColorToCell(color) {
  if (!isRecord(color)) return undefined;
  const hex = typeof color.color === "string" ? color.color : undefined;
  const opacity = color.opacity === undefined ? 1 : Number(color.opacity);
  if (hex === undefined || !/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hex)) {
    return undefined;
  }
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
    return undefined;
  }
  const full =
    hex.length === 4
      ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
      : hex;
  if (opacity >= 1) return full;
  const alpha = Math.max(0, Math.min(255, Math.round(opacity * 255)));
  return `${full}${alpha.toString(16).padStart(2, "0")}`;
}

function penpotShadowToCell(value) {
  const single = Array.isArray(value) ? value[0] : value;
  if (!isRecord(single)) {
    fail("invalid_penpot_effect", "Penpot shadow must be an object", { value });
  }
  // The native effects panel keeps :shadow as a vector of full shadow
  // records (id/style/hidden/color attrs), but a Token Cell only holds the
  // DTCG drop-shadow literal; other styles are not representable.
  const style = normalizeType(single.style);
  if (style !== undefined && style !== "drop-shadow") {
    fail(
      "design_system_unsupported_attribute",
      `Penpot shadow style is not representable in a Token Cell: ${String(single.style)}`,
      { style: String(single.style) },
    );
  }
  const color = penpotShadowColorToCell(single.color);
  if (color === undefined) {
    fail("invalid_penpot_effect", "Penpot shadow color must be a hex color with opacity", {
      color: single.color,
    });
  }
  const blur = Number(single.blur ?? 0);
  const offsetX = Number(single["offset-x"] ?? single.offsetX ?? 0);
  const offsetY = Number(single["offset-y"] ?? single.offsetY ?? 0);
  const spread = Number(single.spread ?? 0);
  if (
    ![blur, offsetX, offsetY, spread].every((number) =>
      Number.isFinite(number),
    )
  ) {
    fail("invalid_penpot_effect", "Penpot shadow geometry needs finite numbers", {
      value,
    });
  }
  return { blur, color, offsetX, offsetY, spread };
}

function sameShadowCell(cellValue, other) {
  return (
    isRecord(cellValue) &&
    Number(cellValue.blur) === other.blur &&
    Number(cellValue.offsetX) === other.offsetX &&
    Number(cellValue.offsetY) === other.offsetY &&
    Number(cellValue.spread) === other.spread &&
    typeof cellValue.color === "string" &&
    cellValue.color.toLowerCase() === other.color.toLowerCase()
  );
}

// Presentation-state attributes a Token Cell shape never binds.
const TOKEN_CELL_PRESENTATION_ATTRIBUTES = new Set([
  "x",
  "y",
  "points",
  "selrect",
  "position-data",
]);

// Attributes a Token Cell specimen can bind (write through to the Cell).
// DSE-R19~R24: every canonical type binds its natural native attribute (or
// the scalar value/content path), so all 20 types have a real write route.
const TOKEN_CELL_BOUND_ATTRIBUTES = new Set([
  "fills",
  "fill-color",
  "r1",
  "r2",
  "r3",
  "r4",
  "height",
  "width",
  "layout-gap",
  "strokes",
  "stroke-width",
  "shadow",
  "opacity",
  "rotation",
  "font-size",
  "letter-spacing",
  "font-family",
  "font-weight",
  "text-transform",
  "text-decoration",
  "content",
  "token-value",
]);

// DSE-R24: parse a scalar Cell literal from its value-card text (or the
// Token inspector input). `type` selects the accepted syntax; anything else
// fails with a precise code BEFORE any write happens.
function parseScalarTokenValue(type, raw) {
  if (typeof raw !== "string") return raw;
  const text = raw.trim();
  switch (type) {
    case "boolean":
      if (text === "true" || text === "false") return text === "true";
      fail(
        "design_system_token_value_invalid",
        `Boolean Token Cell needs "true" or "false": ${JSON.stringify(raw)}`,
        { type, value: raw },
      );
      return undefined;
    case "number": {
      const parsed = Number(text);
      if (text.length > 0 && Number.isFinite(parsed)) return parsed;
      fail(
        "design_system_token_value_invalid",
        `Number Token Cell needs a finite number: ${JSON.stringify(raw)}`,
        { type, value: raw },
      );
      return undefined;
    }
    case "string":
      return raw;
    case "other":
      // Canonical `other` Cells hold a STRING (commonly JSON-as-text), so
      // the edit is validated as parseable JSON but stored verbatim —
      // reformatting the author's text would be a silent rewrite.
      try {
        JSON.parse(text);
      } catch {
        fail(
          "design_system_token_value_invalid",
          "Other Token Cell needs valid JSON",
          { type, value: raw },
        );
        return undefined;
      }
      return raw;
    default:
      return raw;
  }
}

// DSE-R24/R26: validate a complete Cell value (literal or "{ref}" alias
// expression) against its type. The Token inspector edits alias Cells by
// rewriting the expression, so "{...}" values are legal for every type.
function validatedTokenValue(ref, raw) {
  if (typeof raw === "string" && /^\{[^{}]+\}$/.test(raw.trim())) {
    return raw.trim();
  }
  switch (ref.type) {
    case "typography":
    case "shadow":
      if (!isRecord(raw)) {
        fail(
          "design_system_token_value_invalid",
          `${ref.type} Token Cell needs a ${ref.type} record`,
          { type: ref.type, value: raw },
        );
      }
      return raw;
    case "boolean":
    case "number":
    case "string":
    case "other":
      return parseScalarTokenValue(ref.type, raw);
    case "dimensions":
    case "sizing":
    case "spacing":
    case "stroke-width":
    case "border-radius":
    case "font-size":
    case "letter-spacing":
    case "opacity":
    case "rotation": {
      const parsed = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (!Number.isFinite(parsed)) {
        fail(
          "design_system_token_value_invalid",
          `${ref.type} Token Cell needs a finite number: ${JSON.stringify(raw)}`,
          { type: ref.type, value: raw },
        );
      }
      return parsed;
    }
    default:
      if (raw === undefined || raw === null) {
        fail(
          "design_system_token_value_invalid",
          `Token Cell ${ref.path} needs a value`,
          { type: ref.type },
        );
      }
      return raw;
  }
}

// A Product's Design System page shows its Foundation's Token Cells; they
// belong to the Foundation and are edited there.
export function foundationTokenReadOnly(snapshot, ref) {
  const owner = snapshot.libraries.find(
    (library) => library.manifest.packageId === ref.ownerPackageId,
  );
  fail(
    "foundation_tokens_read_only",
    `Token ${ref.path} belongs to the Foundation ${owner?.manifest.name ?? ref.ownerPackageId} and is read-only in this Product; edit it in the Foundation`,
    { foundationPackageId: ref.ownerPackageId, tokenId: ref.tokenId },
  );
}

export function tokenCellUpdate(snapshot, ref, change, operationsByToken) {
  if (ref.readOnly === true) foundationTokenReadOnly(snapshot, ref);
  const key = String(ref.tokenId);
  let operation = operationsByToken.get(key);
  if (!operation) {
    operation = { tokenId: ref.tokenId, path: ref.path, type: "set-token-value" };
    operationsByToken.set(key, operation);
  }
  for (const item of change.operations ?? []) {
    if (!isRecord(item)) {
      fail("unsupported_penpot_operation", `Phase 0 cannot compile Penpot operation: ${String(item?.type)}`);
    }
    const itemType = normalizeType(item.type);
    if (itemType === "set-touched" || itemType === "set-remote-synced") {
      continue;
    }
    const attr = normalizeType(item.attr);
    if (itemType === "unset") {
      fail(
        "design_system_unsupported_attribute",
        `Token Cell ${ref.path} cannot clear ${attr}; edit the Cell value instead`,
        { attr, tokenId: ref.tokenId },
      );
    }
    if (!PENPOT_WRITE.operationTypes.includes(itemType)) {
      fail("unsupported_penpot_operation", `Phase 0 cannot compile Penpot operation: ${String(item?.type)}`);
    }
    switch (attr) {
      case "fills": {
        if (ref.attribute !== "fill") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind a fill color`, { attr });
        }
        // The color picker rewrites the whole fills array; a Token Cell
        // specimen binds the first solid fill's color.
        const solid = (Array.isArray(item.val) ? item.val : [item.val]).find(
          (fill) => isRecord(fill) && fill["fill-color"] !== undefined,
        );
        const hex = solid === undefined ? undefined : penpotRgbaToHex(solid["fill-color"]);
        if (typeof hex !== "string" || !hex.startsWith("#")) {
          fail("invalid_penpot_fill", "Token Cell fill must be a solid color", { value: item.val });
        }
        const opacity = solid["fill-opacity"];
        if (opacity !== undefined && opacity !== 1) {
          fail(
            "design_system_token_opacity_unsupported",
            `Token Cell ${ref.path} keeps its own opacity; edit the Cell color value`,
            { tokenId: ref.tokenId, value: opacity },
          );
        }
        operation.value = hex;
        break;
      }
      case "fill-color": {
        if (ref.attribute !== "fill") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind fill color`, { attr });
        }
        const hex = penpotRgbaToHex(item.val);
        if (typeof hex !== "string" || !hex.startsWith("#")) {
          fail("invalid_penpot_fill", "Token Cell fill must be a solid color", { value: item.val });
        }
        operation.value = hex;
        break;
      }
      case "fill-opacity": {
        if (item.val === 1 || item.val === undefined) break;
        fail(
          "design_system_token_opacity_unsupported",
          `Token Cell ${ref.path} keeps its own opacity; edit the Cell color value`,
          { tokenId: ref.tokenId, value: item.val },
        );
        break;
      }
      case "r1":
      case "r2":
      case "r3":
      case "r4": {
        if (ref.attribute !== "radius") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind corner radius`, { attr });
        }
        if (typeof item.val !== "number" || !Number.isFinite(item.val) || item.val < 0) {
          fail("invalid_corner_radius", "Radius Token Cell needs a finite non-negative value", { value: item.val });
        }
        operation.value = item.val;
        break;
      }
      case "height":
      case "width": {
        if (ref.attribute === "dimensions") {
          // DSE-R21: a dimensions Cell drives BOTH box dimensions; the two
          // native fields bind the same single value. Same-value edits in
          // one batch collapse to one write, differing values are ambiguous
          // and rejected without writes.
          if (typeof item.val !== "number" || !Number.isFinite(item.val)) {
            fail("invalid_node_number", "Dimensions Token Cell needs a finite number", { value: item.val });
          }
          if (
            operation.value !== undefined &&
            Number(operation.value) !== item.val
          ) {
            fail(
              "design_system_unsupported_attribute",
              `Token Cell ${ref.path} binds one dimension value; width and height must match`,
              { value: item.val },
            );
          }
          operation.value = item.val;
          break;
        }
        if (ref.attribute !== "height") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind size`, { attr });
        }
        if (typeof item.val !== "number" || !Number.isFinite(item.val)) {
          fail("invalid_node_number", "Size Token Cell needs a finite number", { value: item.val });
        }
        operation.value = item.val;
        break;
      }
      case "layout-gap": {
        if (ref.attribute !== "gap") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind spacing`, { attr });
        }
        // Penpot writes row-gap/column-gap; older specimens held camelCase.
        const rowGap = item.val?.["row-gap"] ?? item.val?.rowGap;
        const columnGap = item.val?.["column-gap"] ?? item.val?.columnGap;
        if (!Number.isFinite(rowGap) || !Number.isFinite(columnGap)) {
          fail("invalid_penpot_layout", "Spacing Token Cell needs numeric gaps", { value: item.val });
        }
        if (rowGap !== columnGap) {
          fail(
            "design_system_unsupported_attribute",
            `Token Cell ${ref.path} binds one spacing value; row and column gap must match`,
            { value: item.val },
          );
        }
        operation.value = rowGap;
        break;
      }
      case "stroke-width": {
        if (ref.attribute !== "stroke-width") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind stroke width`, { attr });
        }
        if (typeof item.val !== "number" || !Number.isFinite(item.val) || item.val < 0) {
          fail("invalid_penpot_stroke", "Stroke width Token Cell needs a finite non-negative number", { value: item.val });
        }
        operation.value = item.val;
        break;
      }
      case "strokes": {
        if (ref.attribute !== "stroke-width") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind strokes`, { attr });
        }
        // The native strokes panel rewrites the whole :strokes vector; the
        // Cell binds exactly one stroke's width, so anything else (multiple
        // strokes, deletions) has no unambiguous target.
        if (
          !Array.isArray(item.val) ||
          item.val.length !== 1 ||
          !isRecord(item.val[0])
        ) {
          fail(
            "design_system_unsupported_attribute",
            `Token Cell ${ref.path} binds a single stroke width; only a one-stroke edit can be mapped`,
            { attr, count: Array.isArray(item.val) ? item.val.length : undefined },
          );
        }
        const width = item.val[0]["stroke-width"];
        if (typeof width !== "number" || !Number.isFinite(width) || width < 0) {
          fail("invalid_penpot_stroke", "Stroke width Token Cell needs a finite non-negative number", { value: width });
        }
        // The Cell binds only the width: a restyle of unbound fields (color,
        // opacity, alignment) leaves the width unchanged and must not write.
        if (ref.value === width) break;
        operation.value = width;
        break;
      }
      case "shadow": {
        if (ref.attribute !== "shadow") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind an effect`, { attr });
        }
        // The native effects panel keeps :shadow as a vector; the specimen
        // binds exactly one effect.
        if (Array.isArray(item.val) && item.val.length === 0) {
          fail("invalid_penpot_effect", "Penpot shadow edit removed every effect; clear the Cell value instead", { value: item.val });
        }
        const shadows = Array.isArray(item.val) ? item.val : [item.val];
        if (shadows.length !== 1) {
          fail(
            "design_system_unsupported_attribute",
            `Token Cell ${ref.path} binds one effect; only a single shadow can be mapped`,
            { attr, count: shadows.length },
          );
        }
        const cellValue = penpotShadowToCell(shadows[0]);
        // Visibility/ordering restyles that keep the literal value compile
        // to no write at all.
        if (sameShadowCell(ref.value, cellValue)) break;
        operation.value = cellValue;
        break;
      }
      case "opacity": {
        if (ref.attribute !== "opacity") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind opacity`, { attr });
        }
        // Native shape opacity is 0..100 percent; a Token Cell keeps 0..1.
        const raw = Number(item.val);
        if (!Number.isFinite(raw) || raw < 0 || raw > 100) {
          fail("invalid_node_number", "Opacity Token Cell needs a number between 0 and 100", { value: item.val });
        }
        operation.value = raw > 1 ? Math.round(raw) / 100 : raw;
        break;
      }
      case "rotation": {
        if (ref.attribute !== "rotation") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind rotation`, { attr });
        }
        // Degrees are kept verbatim: negative angles and values beyond a
        // full turn are legal Cell values (DSE-R23 boundary display).
        if (typeof item.val !== "number" || !Number.isFinite(item.val)) {
          fail("invalid_node_number", "Rotation Token Cell needs a finite number of degrees", { value: item.val });
        }
        operation.value = item.val;
        break;
      }
      case "font-size": {
        if (ref.attribute !== "font-size" && ref.attribute !== "typography") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind font size`, { attr });
        }
        if (typeof item.val !== "number" || !Number.isFinite(item.val) || item.val <= 0) {
          fail("invalid_node_number", "Font size needs a positive finite number", { value: item.val });
        }
        if (ref.attribute === "typography") {
          operation.value = { ...(ref.value ?? {}), fontSize: item.val };
        } else {
          operation.value = item.val;
        }
        break;
      }
      case "letter-spacing": {
        if (ref.attribute !== "letter-spacing" && ref.attribute !== "typography") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind letter spacing`, { attr });
        }
        if (typeof item.val !== "number" || !Number.isFinite(item.val)) {
          fail("invalid_node_number", "Letter spacing needs a finite number", { value: item.val });
        }
        if (ref.attribute === "typography") {
          operation.value = { ...(ref.value ?? {}), letterSpacing: item.val };
        } else {
          operation.value = item.val;
        }
        break;
      }
      case "font-family": {
        if (ref.attribute !== "font-family" && ref.attribute !== "typography") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind a font family`, { attr });
        }
        if (typeof item.val !== "string" || item.val.trim().length === 0) {
          fail("design_system_token_value_invalid", "Font family needs a non-empty name", { value: item.val });
        }
        if (ref.attribute === "typography") {
          operation.value = { ...(ref.value ?? {}), fontFamily: item.val, fontId: undefined };
        } else {
          operation.value = item.val;
        }
        break;
      }
      case "font-weight": {
        if (ref.attribute !== "font-weight" && ref.attribute !== "typography") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind a font weight`, { attr });
        }
        // Native font variants may arrive as variant ids; a Cell keeps the
        // numeric weight when the value is numeric, otherwise the raw name.
        const weight =
          typeof item.val === "number"
            ? item.val
            : Number.isFinite(Number(item.val)) && String(item.val).trim() !== ""
              ? Number(item.val)
              : item.val;
        if (weight === undefined || weight === null || weight === "") {
          fail("design_system_token_value_invalid", "Font weight needs a value", { value: item.val });
        }
        if (ref.attribute === "typography") {
          operation.value = { ...(ref.value ?? {}), fontWeight: weight };
        } else {
          operation.value = weight;
        }
        break;
      }
      case "text-transform": {
        if (ref.attribute !== "text-transform" && ref.attribute !== "typography") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind text case`, { attr });
        }
        const allowedCase = ["none", "uppercase", "lowercase", "title-case"];
        if (!allowedCase.includes(item.val)) {
          fail(
            "design_system_token_value_invalid",
            `Text case must be one of ${allowedCase.join(", ")}`,
            { value: item.val },
          );
        }
        if (ref.attribute === "typography") {
          operation.value = { ...(ref.value ?? {}), textCase: item.val };
        } else {
          operation.value = item.val;
        }
        break;
      }
      case "text-decoration": {
        if (ref.attribute !== "text-decoration" && ref.attribute !== "typography") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind text decoration`, { attr });
        }
        const allowedDecoration = ["none", "underline", "line-through"];
        if (!allowedDecoration.includes(item.val)) {
          fail(
            "design_system_token_value_invalid",
            `Text decoration must be one of ${allowedDecoration.join(", ")}`,
            { value: item.val },
          );
        }
        if (ref.attribute === "typography") {
          operation.value = { ...(ref.value ?? {}), textDecoration: item.val };
        } else {
          operation.value = item.val;
        }
        break;
      }
      case "line-height": {
        if (ref.attribute !== "typography") {
          fail("design_system_unsupported_attribute", `Token Cell ${ref.path} does not bind line height`, { attr });
        }
        // Native line height is a record ({type, value}); the Cell keeps the
        // unitless number.
        const lh =
          isRecord(item.val) ? Number(item.val.value) : Number(item.val);
        if (!Number.isFinite(lh) || lh <= 0) {
          fail("invalid_node_number", "Line height needs a positive finite number", { value: item.val });
        }
        operation.value = { ...(ref.value ?? {}), lineHeight: lh };
        break;
      }
      case "content": {
        // DSE-R24: scalar value cards are native TEXT shapes; editing the
        // text rewrites the Cell literal (string verbatim, boolean/number/
        // other parsed+validated). Typography displays keep their fixed
        // "Ag" glyph text — editing it is not a Cell edit.
        if (ref.attribute !== "value") {
          fail(
            "design_system_unsupported_attribute",
            `Token Cell ${ref.path} does not bind display text; edit the Cell value instead`,
            { attr },
          );
        }
        const text = extractTextContent(item.val);
        operation.value = parseScalarTokenValue(ref.type, text);
        break;
      }
      case "token-value": {
        // DSE-R26: the Token inspector rewrites the whole Cell value —
        // literal or "{ref}" alias expression — explicitly distinguished
        // from attribute edits. Legal on alias Cells (that is HOW their
        // expression changes) and on every literal Cell.
        operation.value = validatedTokenValue(ref, item.val);
        break;
      }
      case "name":
        fail("design_system_decoration", "Specimen names are presentation state and follow the Token Cell", {
          tokenId: ref.tokenId,
        });
        break;
      case "x":
      case "y":
      case "points":
      case "selrect":
      case "position-data": {
        // Position and derived geometry are presentation state on the
        // auto-arranged board. A PURE position edit stays rejected; such an
        // op riding along with a bound-field edit (e.g. a height resize
        // recompute) is dropped.
        const hasBoundEdit = (change.operations ?? []).some((op) => {
          if (!isRecord(op) || normalizeType(op.type) !== "set") return false;
          const boundAttr = normalizeType(op.attr);
          return (
            !TOKEN_CELL_PRESENTATION_ATTRIBUTES.has(boundAttr) &&
            TOKEN_CELL_BOUND_ATTRIBUTES.has(boundAttr)
          );
        });
        if (!hasBoundEdit) {
          fail(
            "design_system_layout_locked",
            "The Design System board is auto-arranged; object positions are presentation state",
            { attr },
          );
        }
        break;
      }
      default:
        fail(
          "design_system_unsupported_attribute",
          `Phase 0 cannot map Penpot attribute ${attr} to a Token Cell`,
          { attr, tokenId: ref.tokenId },
        );
    }
  }
}
