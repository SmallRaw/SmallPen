import { fail } from "../errors.mjs";
import { isRecord, stableId } from "../internal.mjs";
import {
  FONT_TYPES,
  FONT_WEIGHTS,
  MEDIA_TYPES,
  requireRecord,
  safeEntry,
  SHA256_PATTERN,
  TYPOGRAPHY_STYLE_FIELDS,
} from "./common.mjs";
import { validatePaint, validateTextStyle } from "./validate-styles.mjs";

function validateBinaryDescriptor(value, path, expectedMimeType) {
  const descriptor = requireRecord(
    value,
    "invalid_binary_descriptor",
    `${path} must contain an object`,
  );
  const fields = new Set(["blob", "byteLength", "mimeType", "sha256"]);
  if (
    Object.keys(descriptor).length !== fields.size ||
    Object.keys(descriptor).some((field) => !fields.has(field)) ||
    !Number.isSafeInteger(descriptor.byteLength) ||
    descriptor.byteLength <= 0 ||
    descriptor.mimeType !== expectedMimeType ||
    typeof descriptor.sha256 !== "string" ||
    !SHA256_PATTERN.test(descriptor.sha256) ||
    descriptor.blob !== `blobs/${descriptor.sha256}`
  ) {
    fail("invalid_binary_descriptor", `${path} is invalid`);
  }
  safeEntry(descriptor.blob);
  return descriptor;
}

export function validateAssetLibrary(value, entry) {
  const library = requireRecord(
    value,
    "invalid_asset_library",
    `Asset entry must contain an object: ${entry}`,
  );
  for (const field of Object.keys(library)) {
    if (
      !new Set(["colors", "fonts", "id", "media", "typographies"]).has(field)
    ) {
      fail(
        "unsupported_asset_library_field",
        `${entry}.${field} is unsupported`,
      );
    }
  }
  stableId(library.id, "alib_", "invalid_asset_library_id", `${entry}.id`);
  if (
    !Array.isArray(library.colors) ||
    !Array.isArray(library.fonts) ||
    !Array.isArray(library.media) ||
    !Array.isArray(library.typographies)
  ) {
    fail(
      "invalid_asset_library",
      `${entry}.colors, fonts, media, and typographies must be arrays`,
    );
  }
  const colorIds = new Set();
  for (const [index, value] of library.colors.entries()) {
    const path = `${entry}.colors[${index}]`;
    const color = requireRecord(
      value,
      "invalid_library_color",
      `${path} must contain an object`,
    );
    for (const field of Object.keys(color)) {
      if (!new Set(["id", "name", "paint", "path"]).has(field)) {
        fail(
          "unsupported_library_color_field",
          `${path}.${field} is unsupported`,
        );
      }
    }
    stableId(color.id, "color_", "invalid_color_id", `${path}.id`);
    if (colorIds.has(color.id)) {
      fail("duplicate_color_id", `Duplicate Color id: ${color.id}`);
    }
    if (
      typeof color.name !== "string" ||
      color.name.length === 0 ||
      typeof color.path !== "string"
    ) {
      fail("invalid_library_color", `${path} name or path is invalid`);
    }
    const paint = requireRecord(
      color.paint,
      "invalid_library_color",
      `${path}.paint must contain an object`,
    );
    if (paint.colorRef !== undefined) {
      fail("nested_color_reference", `${path}.paint cannot reference a Color`);
    }
    validatePaint(paint, `${path}.paint`);
    colorIds.add(color.id);
  }
  const fontIds = new Set();
  const fontVariantIds = new Set();
  for (const [index, value] of library.fonts.entries()) {
    const path = `${entry}.fonts[${index}]`;
    const font = requireRecord(
      value,
      "invalid_library_font",
      `${path} must contain an object`,
    );
    const fields = new Set(["family", "id", "variants"]);
    if (
      Object.keys(font).length !== fields.size ||
      Object.keys(font).some((field) => !fields.has(field))
    ) {
      fail("invalid_library_font", `${path} fields are invalid`);
    }
    stableId(font.id, "font_", "invalid_font_id", `${path}.id`);
    if (fontIds.has(font.id)) {
      fail("duplicate_font_id", `Duplicate Font id: ${font.id}`);
    }
    if (
      typeof font.family !== "string" ||
      font.family.length === 0 ||
      font.family.length > 250 ||
      !/^[\p{L}\d _.-]+$/u.test(font.family) ||
      !Array.isArray(font.variants) ||
      font.variants.length === 0
    ) {
      fail("invalid_library_font", `${path} family or variants are invalid`);
    }
    for (const [variantIndex, variantValue] of font.variants.entries()) {
      const variantPath = `${path}.variants[${variantIndex}]`;
      const variant = requireRecord(
        variantValue,
        "invalid_font_variant",
        `${variantPath} must contain an object`,
      );
      const variantFields = new Set(["files", "id", "name", "style", "weight"]);
      if (
        Object.keys(variant).length !== variantFields.size ||
        Object.keys(variant).some((field) => !variantFields.has(field))
      ) {
        fail("invalid_font_variant", `${variantPath} fields are invalid`);
      }
      stableId(
        variant.id,
        "fvar_",
        "invalid_font_variant_id",
        `${variantPath}.id`,
      );
      if (fontVariantIds.has(variant.id)) {
        fail(
          "duplicate_font_variant_id",
          `Duplicate Font Variant id: ${variant.id}`,
        );
      }
      if (
        typeof variant.name !== "string" ||
        variant.name.length === 0 ||
        !FONT_WEIGHTS.has(variant.weight) ||
        !new Set(["italic", "normal"]).has(variant.style) ||
        !isRecord(variant.files) ||
        !["ttf", "otf", "woff"].some((format) => Object.hasOwn(variant.files, format))
      ) {
        fail("invalid_font_variant", `${variantPath} is invalid`);
      }
      const fileTypes = {
        otf: "font/otf",
        ttf: "font/ttf",
        woff: "font/woff",
        woff2: "font/woff2",
      };
      for (const [format, file] of Object.entries(variant.files)) {
        const mimeType = fileTypes[format];
        if (!mimeType || !FONT_TYPES.has(mimeType)) {
          fail(
            "unsupported_font_file",
            `${variantPath}.files.${format} is unsupported`,
          );
        }
        validateBinaryDescriptor(
          file,
          `${variantPath}.files.${format}`,
          mimeType,
        );
      }
      fontVariantIds.add(variant.id);
    }
    fontIds.add(font.id);
  }
  const mediaIds = new Set();
  for (const [index, value] of library.media.entries()) {
    const path = `${entry}.media[${index}]`;
    const media = requireRecord(
      value,
      "invalid_library_media",
      `${path} must contain an object`,
    );
    const fields = new Set([
      "blob",
      "byteLength",
      "height",
      "id",
      "mimeType",
      "name",
      "path",
      "sha256",
      "width",
    ]);
    for (const field of Object.keys(media)) {
      if (!fields.has(field)) {
        fail(
          "unsupported_library_media_field",
          `${path}.${field} is unsupported`,
        );
      }
    }
    stableId(media.id, "media_", "invalid_media_id", `${path}.id`);
    if (mediaIds.has(media.id)) {
      fail("duplicate_media_id", `Duplicate Media id: ${media.id}`);
    }
    if (
      typeof media.name !== "string" ||
      media.name.length === 0 ||
      typeof media.path !== "string" ||
      !Number.isSafeInteger(media.width) ||
      media.width <= 0 ||
      !Number.isSafeInteger(media.height) ||
      media.height <= 0 ||
      !Number.isSafeInteger(media.byteLength) ||
      media.byteLength < 0 ||
      !MEDIA_TYPES.has(media.mimeType) ||
      typeof media.sha256 !== "string" ||
      !SHA256_PATTERN.test(media.sha256) ||
      media.blob !== `blobs/${media.sha256}`
    ) {
      fail("invalid_library_media", `${path} is invalid`);
    }
    safeEntry(media.blob);
    mediaIds.add(media.id);
  }
  const typographyIds = new Set();
  for (const [index, value] of library.typographies.entries()) {
    const path = `${entry}.typographies[${index}]`;
    const typography = requireRecord(
      value,
      "invalid_library_typography",
      `${path} must contain an object`,
    );
    for (const field of Object.keys(typography)) {
      if (!new Set(["id", "name", "path", "style"]).has(field)) {
        fail(
          "unsupported_library_typography_field",
          `${path}.${field} is unsupported`,
        );
      }
    }
    stableId(typography.id, "typo_", "invalid_typography_id", `${path}.id`);
    if (typographyIds.has(typography.id)) {
      fail(
        "duplicate_typography_id",
        `Duplicate Typography id: ${typography.id}`,
      );
    }
    if (
      typeof typography.name !== "string" ||
      typography.name.length === 0 ||
      typeof typography.path !== "string"
    ) {
      fail("invalid_library_typography", `${path} name or path is invalid`);
    }
    validateTextStyle(typography.style, `${path}.style`);
    const styleFields = Object.keys(typography.style);
    if (
      styleFields.length !== TYPOGRAPHY_STYLE_FIELDS.size ||
      styleFields.some((field) => !TYPOGRAPHY_STYLE_FIELDS.has(field))
    ) {
      fail(
        "invalid_library_typography",
        `${path}.style must contain every Typography style field`,
      );
    }
    typographyIds.add(typography.id);
  }
  return library;
}
