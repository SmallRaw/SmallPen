import { fail } from "@smallpen/core";

import {
  isRecord,
  normalizeType,
  referencedLibrary,
  stableIdFromRuntime,
} from "./compile-common.mjs";
import { compileFills, sameFills } from "./compile-paint.mjs";

export const DEFAULT_TEXT_STYLE = {
  fontFamily: "sourcesanspro",
  fontId: "sourcesanspro",
  fontSize: 14,
  fontStyle: "normal",
  fontVariantId: "regular",
  fontWeight: 400,
  letterSpacing: 0,
  lineHeight: 1.2,
  textAlign: "left",
  textDecoration: "none",
  textDirection: "ltr",
  textTransform: "none",
  verticalAlign: "top",
};
const PENPOT_TEXT_STYLE_FIELDS = new Map([
  ["direction", "textDirection"],
  ["font-family", "fontFamily"],
  ["font-id", "fontId"],
  ["font-size", "fontSize"],
  ["font-style", "fontStyle"],
  ["font-variant-id", "fontVariantId"],
  ["font-weight", "fontWeight"],
  ["letter-spacing", "letterSpacing"],
  ["line-height", "lineHeight"],
  ["text-align", "textAlign"],
  ["text-decoration", "textDecoration"],
  ["text-direction", "textDirection"],
  ["text-transform", "textTransform"],
  ["vertical-align", "verticalAlign"],
]);
// Penpot copies the library grouping path from a Typography asset into the
// rich-text nodes when that asset is applied. It is asset metadata, not a text
// style, so it must not leak into the canonical node style.
const TEXT_STRUCTURAL_FIELDS = new Set([
  "children",
  "key",
  "path",
  "text",
  "type",
]);
export const DEFAULT_TEXT_FILLS = [{ color: "#000000", opacity: 1, type: "solid" }];

export function textStyleValue(field, value) {
  if (
    ["fontSize", "fontWeight", "letterSpacing", "lineHeight"].includes(field)
  ) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      fail("invalid_penpot_text_style", `Penpot ${field} must be numeric`);
    }
    return numeric;
  }
  if (typeof value !== "string" || value.length === 0) {
    fail("invalid_penpot_text_style", `Penpot ${field} must be non-empty`);
  }
  return value;
}

export function canonicalFontId(snapshot, value) {
  const fontId = textStyleValue("fontId", value);
  if (!fontId.startsWith("custom-")) return fontId;
  const runtimeId = fontId.slice("custom-".length);
  const stableFontId = snapshot.runtime.reverseFonts?.[runtimeId]?.fontId;
  if (!stableFontId) {
    fail("invalid_runtime_font", `Custom Font does not exist: ${fontId}`);
  }
  return stableFontId;
}

function mergeTextStyle(inherited, value, allowFills = false, snapshot) {
  const style = { ...inherited };
  if (
    Object.hasOwn(value, "typography-ref-file") ||
    Object.hasOwn(value, "typography-ref-id")
  ) {
    const refFile = value["typography-ref-file"];
    const refId = value["typography-ref-id"];
    if (refFile === null && refId === null) {
      delete style.typographyRef;
    } else {
      if (
        refFile === undefined ||
        refFile === null ||
        refId === undefined ||
        refId === null
      ) {
        fail(
          "invalid_typography_reference",
          "Penpot Typography reference must contain id and file",
        );
      }
      const owner = referencedLibrary(snapshot, refFile);
      const typographyId =
        owner.runtime.reverseTypographies?.[String(refId)]?.typographyId ??
        stableIdFromRuntime(refId, "typo_", "invalid_runtime_typography");
      style.typographyRef =
        owner === snapshot
          ? typographyId
          : { assetId: typographyId, packageId: owner.manifest.packageId };
    }
  }
  for (const [field, fieldValue] of Object.entries(value)) {
    if (TEXT_STRUCTURAL_FIELDS.has(field)) continue;
    if (field === "fills" && allowFills) continue;
    if (field === "typography-ref-file" || field === "typography-ref-id") {
      continue;
    }
    // A font-weight Token merges its variant ({weight, style}) into the
    // text node beside the font-weight and font-style it sets.
    if (
      (field === "weight" && fieldValue === value["font-weight"]) ||
      (field === "style" && fieldValue === value["font-style"])
    ) {
      continue;
    }
    const canonicalField = PENPOT_TEXT_STYLE_FIELDS.get(field);
    if (!canonicalField) {
      fail(
        "unsupported_penpot_rich_text",
        `Penpot text style is not supported yet: ${field}`,
        { field, value: fieldValue },
      );
    }
    if (normalizeType(fieldValue) === "unset") continue;
    style[canonicalField] =
      canonicalField === "fontId"
        ? canonicalFontId(snapshot, fieldValue)
        : textStyleValue(canonicalField, fieldValue);
  }
  return style;
}

export function sameTextStyle(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function textStyleOverrides(style) {
  return Object.fromEntries(
    Object.entries(style).filter(([field, value]) => {
      return value !== DEFAULT_TEXT_STYLE[field];
    }),
  );
}

function textStyleDifference(style, inherited) {
  return Object.fromEntries(
    Object.entries(style).filter(
      ([field, value]) => value !== inherited[field],
    ),
  );
}

export function compilePlainTextContent(
  value,
  { allowMissing = false, snapshot } = {},
) {
  if (value === undefined && allowMissing) {
    return {
      fills: DEFAULT_TEXT_FILLS,
      text: "",
      textBlocks: undefined,
      textStyle: {},
    };
  }
  if (
    !isRecord(value) ||
    value.type !== "root" ||
    !Array.isArray(value.children)
  ) {
    fail(
      "invalid_penpot_text_content",
      "Penpot text content must contain a root",
    );
  }
  const rootStyle = mergeTextStyle(DEFAULT_TEXT_STYLE, value, false, snapshot);
  const paragraphs = [];
  const textBlocks = [];
  let uniformFills;
  let uniformStyle;
  let fillsAreUniform = true;
  let stylesAreUniform = true;
  for (const paragraphSet of value.children) {
    if (
      !isRecord(paragraphSet) ||
      paragraphSet.type !== "paragraph-set" ||
      !Array.isArray(paragraphSet.children) ||
      paragraphSet.children.length === 0
    ) {
      fail(
        "invalid_penpot_text_content",
        "Penpot text root must contain non-empty paragraph sets",
      );
    }
    const paragraphSetStyle = mergeTextStyle(
      rootStyle,
      paragraphSet,
      false,
      snapshot,
    );
    for (const paragraph of paragraphSet.children) {
      if (
        !isRecord(paragraph) ||
        paragraph.type !== "paragraph" ||
        !Array.isArray(paragraph.children) ||
        paragraph.children.length === 0
      ) {
        fail(
          "invalid_penpot_text_content",
          "Penpot paragraph must contain at least one text span",
        );
      }
      const paragraphStyle = mergeTextStyle(
        paragraphSetStyle,
        paragraph,
        true,
        snapshot,
      );
      const paragraphFills =
        paragraph.fills === undefined || paragraph.fills === null
          ? undefined
          : compileFills(paragraph.fills, snapshot);
      let paragraphText = "";
      const runs = [];
      for (const span of paragraph.children) {
        if (
          !isRecord(span) ||
          typeof span.text !== "string" ||
          span.type !== undefined
        ) {
          fail(
            "invalid_penpot_text_content",
            "Penpot paragraph child must be a text span",
          );
        }
        const spanStyle = mergeTextStyle(paragraphStyle, span, true, snapshot);
        // Penpot keeps stale paragraph attributes on text spans when alignment
        // or direction changes. Those controls are paragraph-scoped, so the
        // paragraph must remain authoritative over its spans.
        spanStyle.textAlign = paragraphStyle.textAlign;
        spanStyle.textDirection = paragraphStyle.textDirection;
        paragraphText += span.text;
        const fills =
          span.fills === undefined || span.fills === null
            ? (paragraphFills ?? DEFAULT_TEXT_FILLS)
            : compileFills(span.fills, snapshot);
        if (uniformFills && !sameFills(uniformFills, fills)) {
          fillsAreUniform = false;
        }
        uniformFills ??= fills;
        if (uniformStyle && !sameTextStyle(uniformStyle, spanStyle)) {
          stylesAreUniform = false;
        }
        uniformStyle ??= spanStyle;
        const runStyle = textStyleDifference(spanStyle, paragraphStyle);
        runs.push({
          fills,
          text: span.text,
          ...(Object.keys(runStyle).length === 0
            ? {}
            : { textStyle: runStyle }),
        });
      }
      paragraphs.push(paragraphText);
      const blockStyle = textStyleDifference(paragraphStyle, rootStyle);
      textBlocks.push({
        runs,
        ...(Object.keys(blockStyle).length === 0
          ? {}
          : { textStyle: blockStyle }),
      });
    }
  }
  if (paragraphs.length === 0) {
    fail("invalid_penpot_text_content", "Penpot text must contain a paragraph");
  }
  const rich = !fillsAreUniform || !stylesAreUniform;
  if (rich) {
    for (const block of textBlocks) {
      for (const run of block.runs) {
        if (fillsAreUniform) delete run.fills;
      }
    }
  }
  return {
    fills: fillsAreUniform
      ? (uniformFills ?? DEFAULT_TEXT_FILLS)
      : DEFAULT_TEXT_FILLS,
    text: paragraphs.join("\n"),
    textBlocks: rich ? textBlocks : undefined,
    textStyle: rich
      ? textStyleOverrides(rootStyle)
      : textStyleOverrides(uniformStyle ?? rootStyle),
  };
}

export function compileTextContent(operation, value, node, snapshot) {
  if (node.type !== "TEXT") {
    fail(
      "unexpected_text_attribute",
      "Only a Penpot text shape can change content",
    );
  }
  const compiled = compilePlainTextContent(value, { snapshot });
  if (compiled.text !== node.text) operation.changes.text = compiled.text;
  if (compiled.textBlocks === undefined) {
    if (Object.hasOwn(node, "textBlocks")) operation.changes.textBlocks = null;
  } else if (
    JSON.stringify(compiled.textBlocks) !== JSON.stringify(node.textBlocks)
  ) {
    operation.changes.textBlocks = compiled.textBlocks;
  }
  if (Object.keys(compiled.textStyle).length === 0) {
    if (Object.hasOwn(node, "textStyle")) operation.changes.textStyle = null;
  } else if (!sameTextStyle(compiled.textStyle, node.textStyle ?? {})) {
    operation.changes.textStyle = compiled.textStyle;
  }
  if (sameFills(compiled.fills, DEFAULT_TEXT_FILLS)) {
    if (Object.hasOwn(node, "fills")) operation.changes.fills = null;
  } else if (!node.fills || !sameFills(compiled.fills, node.fills)) {
    operation.changes.fills = compiled.fills;
  }
}

// DSE-R24: pull the plain text out of native text content ({:type "root"}
// → paragraph-set → paragraphs → runs) so scalar value cards can parse the
// user's edit.
export function extractTextContent(value) {
  const collect = (node, acc) => {
    if (typeof node === "string") {
      acc.push(node);
      return acc;
    }
    if (!isRecord(node)) return acc;
    if (typeof node.text === "string") {
      acc.push(node.text);
    }
    for (const child of Array.isArray(node.children) ? node.children : []) {
      collect(child, acc);
    }
    return acc;
  };
  return collect(value, []).join("");
}
