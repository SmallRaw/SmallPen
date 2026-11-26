import { fail } from "@smallpen/core";

import {
  isRecord,
  normalizeType,
  referencedLibrary,
  stableIdFromRuntime,
} from "./compile-common.mjs";

const PENPOT_FILL_FIELDS = new Set([
  "fill-color",
  "fill-color-gradient",
  "fill-color-ref-file",
  "fill-color-ref-id",
  "fill-image",
  "fill-opacity",
]);
const PENPOT_STROKE_FIELDS = new Set([
  "hidden",
  "stroke-alignment",
  "stroke-cap-end",
  "stroke-cap-start",
  "stroke-color",
  "stroke-color-gradient",
  "stroke-color-ref-file",
  "stroke-color-ref-id",
  "stroke-image",
  "stroke-dash",
  "stroke-gap",
  "stroke-opacity",
  "stroke-style",
  "stroke-width",
]);
export const PENPOT_STROKE_SIDE_FIELDS = [
  "stroke-width-bottom",
  "stroke-width-left",
  "stroke-width-right",
  "stroke-width-top",
];

function compileColorReference(snapshot, refId, refFile, index) {
  if (
    (refId === undefined || refId === null) &&
    (refFile === undefined || refFile === null)
  ) {
    return undefined;
  }
  if (
    refId === undefined ||
    refId === null ||
    refFile === undefined ||
    refFile === null
  ) {
    fail(
      "invalid_color_reference",
      "Penpot Color reference must contain id and file",
      { index },
    );
  }
  const owner = referencedLibrary(snapshot, refFile);
  const colorId =
    owner.runtime.reverseColors?.[String(refId)]?.colorId ??
    stableIdFromRuntime(refId, "color_", "invalid_runtime_color");
  return owner === snapshot
    ? colorId
    : { assetId: colorId, packageId: owner.manifest.packageId };
}

function canonicalMedia(snapshot, mediaId) {
  const entry = snapshot.manifest.entries.assets[0];
  return entry
    ? snapshot.entries[entry].media.find(({ id }) => id === mediaId)
    : undefined;
}

function referencedMedia(snapshot, runtimeId) {
  for (const owner of [snapshot, ...(snapshot.libraries ?? [])]) {
    const mediaId = owner.runtime.reverseMedia?.[String(runtimeId)]?.mediaId;
    if (mediaId) return { mediaId, owner };
  }
  return {
    mediaId: stableIdFromRuntime(
      runtimeId,
      "media_",
      "invalid_runtime_media",
    ),
    owner: snapshot,
  };
}

export function compileMediaReference(snapshot, value, index) {
  if (!isRecord(value)) {
    fail(
      "invalid_media_reference",
      "Penpot Media reference must be an object",
      {
        index,
      },
    );
  }
  const supported = new Set([
    "height",
    "id",
    "keep-aspect-ratio",
    "mtype",
    "name",
    "width",
  ]);
  const unsupported = Object.keys(value).filter(
    (field) => !supported.has(field),
  );
  if (unsupported.length > 0) {
    fail(
      "unsupported_media_reference",
      `Penpot Media reference field is unsupported: ${unsupported[0]}`,
      { fields: unsupported, index },
    );
  }
  const { mediaId, owner } = referencedMedia(snapshot, value.id);
  const descriptor = canonicalMedia(owner, mediaId);
  if (
    descriptor &&
    ((value.width !== undefined && value.width !== descriptor.width) ||
      (value.height !== undefined && value.height !== descriptor.height) ||
      (value.mtype !== undefined && value.mtype !== descriptor.mimeType))
  ) {
    fail(
      "media_reference_mismatch",
      `Penpot Media metadata does not match the local asset: ${mediaId}`,
      { index, mediaId },
    );
  }
  return owner === snapshot
    ? mediaId
    : { assetId: mediaId, packageId: owner.manifest.packageId };
}

export function compileFills(value, snapshot, existing = []) {
  if (!Array.isArray(value)) {
    fail("invalid_penpot_fills", "Penpot fills must be an array", { value });
  }
  return value.map((fill, index) => {
    if (!isRecord(fill)) {
      fail("invalid_penpot_fill", "Penpot fill must contain an object", {
        index,
        value: fill,
      });
    }
    const unsupportedFields = Object.entries(fill)
      .filter(([field, fieldValue]) => {
        return !PENPOT_FILL_FIELDS.has(field) && fieldValue !== null;
      })
      .map(([field]) => field);
    if (unsupportedFields.length > 0) {
      fail(
        "unsupported_penpot_fill",
        "Penpot fill contains unsupported gradient, image, or reference data",
        { fields: unsupportedFields, index },
      );
    }
    const color = fill["fill-color"];
    const gradient = fill["fill-color-gradient"];
    const image = fill["fill-image"];
    const opacity = fill["fill-opacity"];
    if (
      [color, gradient, image].filter((item) => item !== undefined).length !== 1
    ) {
      fail(
        "invalid_penpot_fill",
        "Penpot fill must contain exactly one color, gradient, or image",
        { index },
      );
    }
    if (
      opacity !== undefined &&
      (typeof opacity !== "number" ||
        !Number.isFinite(opacity) ||
        opacity < 0 ||
        opacity > 1)
    ) {
      fail(
        "invalid_fill_opacity",
        "Penpot fill-opacity must be between 0 and 1",
        { index, value: opacity },
      );
    }
    const includeOpacity =
      opacity !== undefined &&
      (opacity !== 1 || existing[index]?.opacity !== undefined);
    const result =
      image !== undefined
        ? {
            mediaRef: compileMediaReference(snapshot, image, index),
            ...(includeOpacity ? { opacity } : {}),
            type: "image",
          }
        : gradient === undefined
          ? {
              color,
              ...(includeOpacity ? { opacity } : {}),
              type: "solid",
            }
          : {
              ...compileGradient(gradient),
              ...(includeOpacity ? { opacity } : {}),
            };
    const colorRef = compileColorReference(
      snapshot,
      fill["fill-color-ref-id"],
      fill["fill-color-ref-file"],
      index,
    );
    if (colorRef !== undefined) {
      if (image !== undefined) {
        fail(
          "invalid_penpot_fill",
          "Penpot image fill cannot reference a Color",
        );
      }
      result.colorRef = colorRef;
    }
    return result;
  });
}

export function compileGradient(value) {
  if (!isRecord(value)) {
    fail("invalid_penpot_gradient", "Penpot gradient must contain an object");
  }
  const type = normalizeType(value.type);
  if (type !== "linear" && type !== "radial") {
    fail(
      "unsupported_penpot_gradient",
      `Unsupported Penpot gradient: ${String(type)}`,
    );
  }
  for (const field of ["start-x", "start-y", "end-x", "end-y", "width"]) {
    if (typeof value[field] !== "number" || !Number.isFinite(value[field])) {
      fail(
        "invalid_penpot_gradient",
        `Penpot gradient ${field} must be finite`,
      );
    }
  }
  if (!Array.isArray(value.stops) || value.stops.length === 0) {
    fail("invalid_penpot_gradient", "Penpot gradient stops must be non-empty");
  }
  return {
    endX: value["end-x"],
    endY: value["end-y"],
    gradientWidth: value.width,
    startX: value["start-x"],
    startY: value["start-y"],
    stops: value.stops.map((stop, index) => {
      if (
        !isRecord(stop) ||
        typeof stop.color !== "string" ||
        typeof stop.offset !== "number" ||
        !Number.isFinite(stop.offset) ||
        stop.offset < 0 ||
        stop.offset > 1
      ) {
        fail(
          "invalid_penpot_gradient_stop",
          `Invalid Penpot gradient stop: ${index}`,
        );
      }
      if (
        stop.opacity !== undefined &&
        (typeof stop.opacity !== "number" ||
          !Number.isFinite(stop.opacity) ||
          stop.opacity < 0 ||
          stop.opacity > 1)
      ) {
        fail(
          "invalid_penpot_gradient_stop",
          `Invalid Penpot stop opacity: ${index}`,
        );
      }
      return {
        color: stop.color,
        offset: stop.offset,
        ...(stop.opacity === undefined ? {} : { opacity: stop.opacity }),
      };
    }),
    type: `${type}-gradient`,
  };
}

export function compileStrokes(value, snapshot) {
  if (!Array.isArray(value)) {
    fail("invalid_penpot_strokes", "Penpot strokes must be an array");
  }
  return value.map((stroke, index) => {
    if (!isRecord(stroke)) {
      fail(
        "invalid_penpot_stroke",
        `Penpot stroke must be an object: ${index}`,
      );
    }
    const unsupported = Object.entries(stroke)
      .filter(([field, fieldValue]) => {
        // The width input writes every side along with stroke-width; only
        // sides that differ from it are a per-side width.
        if (PENPOT_STROKE_SIDE_FIELDS.includes(field)) return false;
        return !PENPOT_STROKE_FIELDS.has(field) && fieldValue !== null;
      })
      .map(([field]) => field);
    if (unsupported.length > 0) {
      fail(
        "unsupported_penpot_stroke",
        "Penpot stroke contains an unsupported image or reference",
        { fields: unsupported, index },
      );
    }
    const color = stroke["stroke-color"];
    const gradient = stroke["stroke-color-gradient"];
    const image = stroke["stroke-image"];
    if (
      [color, gradient, image].filter((item) => item !== undefined).length !== 1
    ) {
      fail(
        "invalid_penpot_stroke",
        "Penpot stroke must contain exactly one color, gradient, or image",
      );
    }
    const result =
      image !== undefined
        ? {
            mediaRef: compileMediaReference(snapshot, image, index),
            type: "image",
          }
        : gradient === undefined
          ? { color, type: "solid" }
          : compileGradient(gradient);
    const mappings = [
      ["stroke-alignment", "alignment"],
      ["stroke-cap-end", "capEnd"],
      ["stroke-cap-start", "capStart"],
      ["stroke-dash", "dash"],
      ["stroke-gap", "gap"],
      ["stroke-opacity", "opacity"],
      ["stroke-style", "style"],
      ["stroke-width", "width"],
      ["hidden", "hidden"],
    ];
    for (const [source, target] of mappings) {
      if (stroke[source] !== undefined && stroke[source] !== null) {
        result[target] = [
          "stroke-alignment",
          "stroke-cap-end",
          "stroke-cap-start",
          "stroke-style",
        ].includes(source)
          ? normalizeType(stroke[source])
          : stroke[source];
      }
    }
    // A side that differs from the stroke width is its own width.
    for (const [attribute, field] of [
      ["stroke-width-top", "widthTop"],
      ["stroke-width-right", "widthRight"],
      ["stroke-width-bottom", "widthBottom"],
      ["stroke-width-left", "widthLeft"],
    ]) {
      const side = stroke[attribute];
      if (side !== undefined && side !== null && side !== stroke["stroke-width"]) result[field] = side;
    }
    const colorRef = compileColorReference(
      snapshot,
      stroke["stroke-color-ref-id"],
      stroke["stroke-color-ref-file"],
      index,
    );
    if (colorRef !== undefined) {
      if (image !== undefined) {
        fail(
          "invalid_penpot_stroke",
          "Penpot image stroke cannot reference a Color",
        );
      }
      result.colorRef = colorRef;
    }
    return result;
  });
}

function normalizedFills(value) {
  return value.map((fill) => {
    if (fill.type === "solid") {
      return {
        color: fill.color.toLowerCase(),
        ...(fill.colorRef === undefined ? {} : { colorRef: fill.colorRef }),
        opacity: fill.opacity ?? 1,
        type: fill.type,
      };
    }
    if (fill.type === "image") {
      return {
        mediaRef: fill.mediaRef,
        opacity: fill.opacity ?? 1,
        type: fill.type,
      };
    }
    return {
      ...fill,
      opacity: fill.opacity ?? 1,
      stops: fill.stops.map((stop) => ({
        ...stop,
        color: stop.color.toLowerCase(),
        opacity: stop.opacity ?? 1,
      })),
    };
  });
}

export function sameFills(left, right) {
  return (
    JSON.stringify(normalizedFills(left)) ===
    JSON.stringify(normalizedFills(right))
  );
}
