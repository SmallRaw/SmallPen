import { fail } from "@smallpen/core";

import {
  isRecord,
  normalizeType,
  stableRuntimeReference,
} from "./compile-common.mjs";
import { compileGradient, compileMediaReference } from "./compile-paint.mjs";
import { canonicalFontId, textStyleValue } from "./compile-text.mjs";

function currentAssetLibrary(snapshot) {
  const entry = snapshot.manifest.entries.assets[0];
  return entry
    ? structuredClone(snapshot.entries[entry])
    : { colors: [], fonts: [], id: "alib_design", media: [], typographies: [] };
}

function compileLibraryPaint(state, value) {
  const opacity = value.opacity;
  if (
    opacity !== undefined &&
    opacity !== null &&
    (typeof opacity !== "number" ||
      !Number.isFinite(opacity) ||
      opacity < 0 ||
      opacity > 1)
  ) {
    fail("invalid_fill_opacity", "Penpot library Color opacity is invalid");
  }
  if (value.image !== undefined && value.image !== null) {
    return {
      mediaRef: compileMediaReference(state.snapshot, value.image),
      ...(value.opacity === undefined || value.opacity === null
        ? {}
        : { opacity: value.opacity }),
      type: "image",
    };
  }
  if (typeof value.color === "string" && value.gradient == null) {
    return {
      color: value.color,
      ...(opacity === undefined || opacity === null ? {} : { opacity }),
      type: "solid",
    };
  }
  if (
    value.gradient !== undefined &&
    value.gradient !== null &&
    value.color == null
  ) {
    return {
      ...compileGradient(value.gradient),
      ...(opacity === undefined || opacity === null ? {} : { opacity }),
    };
  }
  fail(
    "invalid_library_color",
    "Penpot library Color must contain exactly one color or gradient",
  );
}

function compileLibraryColor(state, value) {
  if (!isRecord(value)) {
    fail("invalid_library_color", "Penpot library Color must be an object");
  }
  const id = stableRuntimeReference(
    state.runtimeColors,
    value.id,
    "color_",
    "invalid_runtime_color",
  );
  if (typeof value.name !== "string" || value.name.length === 0) {
    fail(
      "invalid_library_color",
      "Penpot library Color name must be non-empty",
    );
  }
  if (
    value.path !== undefined &&
    value.path !== null &&
    typeof value.path !== "string"
  ) {
    fail("invalid_library_color", "Penpot library Color path must be a string");
  }
  return {
    id,
    name: value.name,
    paint: compileLibraryPaint(state, value),
    path: value.path ?? "",
  };
}

function compileLibraryTypography(state, value) {
  if (!isRecord(value)) {
    fail("invalid_library_typography", "Penpot Typography must be an object");
  }
  const id = stableRuntimeReference(
    state.runtimeTypographies,
    value.id,
    "typo_",
    "invalid_runtime_typography",
  );
  if (typeof value.name !== "string" || value.name.length === 0) {
    fail(
      "invalid_library_typography",
      "Penpot Typography name must be non-empty",
    );
  }
  if (
    value.path !== undefined &&
    value.path !== null &&
    typeof value.path !== "string"
  ) {
    fail(
      "invalid_library_typography",
      "Penpot Typography path must be a string",
    );
  }
  const style = {};
  for (const [field, canonicalField] of [
    ["font-family", "fontFamily"],
    ["font-id", "fontId"],
    ["font-size", "fontSize"],
    ["font-style", "fontStyle"],
    ["font-variant-id", "fontVariantId"],
    ["font-weight", "fontWeight"],
    ["letter-spacing", "letterSpacing"],
    ["line-height", "lineHeight"],
    ["text-transform", "textTransform"],
  ]) {
    if (value[field] === undefined || value[field] === null) {
      fail(
        "invalid_library_typography",
        `Penpot Typography is missing ${field}`,
      );
    }
    style[canonicalField] =
      canonicalField === "fontId"
        ? canonicalFontId(state.snapshot, value[field])
        : textStyleValue(canonicalField, value[field]);
  }
  return { id, name: value.name, path: value.path ?? "", style };
}

function existingMediaId(state, runtimeId) {
  return stableRuntimeReference(
    state.runtimeMedia,
    runtimeId,
    "media_",
    "invalid_runtime_media",
  );
}

function compileLibraryMedia(state, value, type) {
  if (!isRecord(value)) {
    fail("invalid_library_media", "Penpot Media must contain an object");
  }
  const id = existingMediaId(state, value.id);
  const index = state.library.media.findIndex((media) => media.id === id);
  if (index < 0) {
    fail(
      "missing_uploaded_media",
      "Penpot Media must be uploaded to the local Package before its library change",
      { mediaId: id },
    );
  }
  const previous = state.library.media[index];
  if (
    (value.width !== undefined && value.width !== previous.width) ||
    (value.height !== undefined && value.height !== previous.height) ||
    (value.mtype !== undefined && value.mtype !== previous.mimeType)
  ) {
    fail(
      "immutable_media_content",
      "Penpot Media content cannot change through a library metadata edit",
      { mediaId: id },
    );
  }
  if (type === "add-media") return;
  if (typeof value.name !== "string" || value.name.length === 0) {
    fail("invalid_library_media", "Penpot Media name must be non-empty");
  }
  if (
    value.path !== undefined &&
    value.path !== null &&
    typeof value.path !== "string"
  ) {
    fail("invalid_library_media", "Penpot Media path must be a string");
  }
  state.library.media[index] = {
    ...previous,
    name: value.name,
    path: value.path ?? previous.path,
  };
}

export function compileAssetLibraryChanges(snapshot, changes) {
  const state = {
    library: currentAssetLibrary(snapshot),
    snapshot,
    runtimeColors: new Map(
      Object.entries(snapshot.runtime.reverseColors ?? {}).map(
        ([runtimeId, { colorId }]) => [runtimeId, colorId],
      ),
    ),
    runtimeTypographies: new Map(
      Object.entries(snapshot.runtime.reverseTypographies ?? {}).map(
        ([runtimeId, { typographyId }]) => [runtimeId, typographyId],
      ),
    ),
    runtimeMedia: new Map(
      Object.entries(snapshot.runtime.reverseMedia ?? {}).map(
        ([runtimeId, { mediaId }]) => [runtimeId, mediaId],
      ),
    ),
  };
  for (const change of changes) {
    const type = normalizeType(change.type);
    if (type === "add-color" || type === "mod-color") {
      const color = compileLibraryColor(state, change.color);
      const index = state.library.colors.findIndex(({ id }) => id === color.id);
      if (type === "add-color" && index >= 0) {
        fail("duplicate_color_id", `Color already exists: ${color.id}`);
      }
      if (type === "mod-color" && index < 0) {
        fail("missing_color", `Color does not exist: ${color.id}`);
      }
      if (index < 0) state.library.colors.push(color);
      else state.library.colors[index] = color;
    } else if (type === "del-color") {
      const colorId = stableRuntimeReference(
        state.runtimeColors,
        change.id,
        "color_",
        "invalid_runtime_color",
      );
      const index = state.library.colors.findIndex(({ id }) => id === colorId);
      if (index < 0)
        fail("missing_color", `Color does not exist: ${String(change.id)}`);
      state.library.colors.splice(index, 1);
    } else if (type === "add-media" || type === "mod-media") {
      compileLibraryMedia(state, change.object, type);
    } else if (type === "del-media") {
      const mediaId = existingMediaId(state, change.id);
      const index = state.library.media.findIndex(({ id }) => id === mediaId);
      if (index < 0) {
        fail("missing_media", `Media does not exist: ${String(change.id)}`);
      }
      state.library.media.splice(index, 1);
    } else if (type === "add-typography" || type === "mod-typography") {
      const typography = compileLibraryTypography(state, change.typography);
      const index = state.library.typographies.findIndex(
        ({ id }) => id === typography.id,
      );
      if (type === "add-typography" && index >= 0) {
        fail(
          "duplicate_typography_id",
          `Typography already exists: ${typography.id}`,
        );
      }
      if (type === "mod-typography" && index < 0) {
        fail(
          "missing_typography",
          `Typography does not exist: ${typography.id}`,
        );
      }
      if (index < 0) state.library.typographies.push(typography);
      else state.library.typographies[index] = typography;
    } else if (type === "del-typography") {
      const typographyId = stableRuntimeReference(
        state.runtimeTypographies,
        change.id,
        "typo_",
        "invalid_runtime_typography",
      );
      const index = state.library.typographies.findIndex(
        ({ id }) => id === typographyId,
      );
      if (index < 0) {
        fail(
          "missing_typography",
          `Typography does not exist: ${String(change.id)}`,
        );
      }
      state.library.typographies.splice(index, 1);
    }
  }
  return { library: state.library, type: "replace-asset-library" };
}
