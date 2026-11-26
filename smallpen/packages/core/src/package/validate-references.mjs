import { sha256Hex } from "../canonical.mjs";
import { fail } from "../errors.mjs";
import { isRecord, ownValue, stableId } from "../internal.mjs";
import { requireRecord, safeEntry } from "./common.mjs";
import { screenPresentation, validatePresentation } from "./validate-presentation.mjs";

export function validateComponentReferences(manifest, entries) {
  const components = new Map();
  const componentSets = new Map();
  const masterNodes = new Map();
  for (const entry of manifest.entries.components) {
    const component = entries[entry];
    if (Array.isArray(component.componentSets)) {
      for (const componentSet of component.componentSets) {
        componentSets.set(componentSet.id, componentSet);
      }
      continue;
    }
    if (components.has(component.id)) {
      fail("duplicate_component_id", `Duplicate Component id: ${component.id}`);
    }
    const presentation = screenPresentation(
      entries,
      manifest,
      component.screenId,
      component.presentationId,
    );
    const main = ownValue(presentation?.nodes, component.mainNodeId);
    if (
      !main ||
      main.type !== "COMPONENT" ||
      main.componentId !== component.id
    ) {
      fail(
        "invalid_component_main",
        `Component main node is missing or inconsistent: ${component.id}`,
      );
    }
    if (masterNodes.has(component.mainNodeId)) {
      fail(
        "duplicate_component_main",
        `Component main node is indexed twice: ${component.mainNodeId}`,
      );
    }
    components.set(component.id, { component, presentation });
    masterNodes.set(component.mainNodeId, component.id);
  }

  function indexMasterSubtree(
    componentId,
    presentation,
    nodeId,
    parentSourceId,
    result,
  ) {
    const node = presentation.nodes[nodeId];
    if (
      nodeId !== result.rootId &&
      (node.type === "COMPONENT" || node.type === "INSTANCE")
    ) {
      fail(
        "unsupported_nested_component",
        `Nested component structures are not supported yet: ${nodeId}`,
      );
    }
    result.nodes.set(nodeId, { node, parentSourceId });
    for (const childId of node.children ?? []) {
      indexMasterSubtree(componentId, presentation, childId, nodeId, result);
    }
  }

  const masters = new Map();
  for (const [componentId, { component, presentation }] of components) {
    const result = { nodes: new Map(), rootId: component.mainNodeId };
    indexMasterSubtree(
      componentId,
      presentation,
      component.mainNodeId,
      null,
      result,
    );
    masters.set(componentId, result);
  }

  for (const entry of manifest.entries.screens) {
    const screen = entries[entry];
    for (const presentation of screen.presentations) {
      const parents = new Map();
      const copyIds = new Set();
      for (const node of Object.values(presentation.nodes)) {
        for (const childId of node.children ?? [])
          parents.set(childId, node.id);
      }
      for (const node of Object.values(presentation.nodes)) {
        if (node.type === "COMPONENT") {
          const component = components.get(node.componentId)?.component;
          if (
            !component ||
            component.mainNodeId !== node.id ||
            component.presentationId !== presentation.id ||
            component.screenId !== screen.id
          ) {
            fail(
              "invalid_component_main",
              `Unindexed Component node: ${node.id}`,
            );
          }
        }
        if (node.type !== "INSTANCE" || node.instance !== undefined) continue;
        let master = masters.get(node.componentId);
        if (node.componentVariantId !== undefined) {
          const componentSet = componentSets.get(node.componentId);
          const variant = componentSet?.variants.find(
            ({ id }) => id === node.componentVariantId,
          );
          if (variant) {
            master = { nodes: new Map(), rootId: variant.rootId };
            indexMasterSubtree(
              componentSet.id,
              { nodes: variant.nodes },
              variant.rootId,
              null,
              master,
            );
          } else if (!isRecord(node.componentId)) {
            fail(
              "invalid_component_source",
              `Invalid Instance source: ${node.id}`,
            );
          }
        }
        const external = isRecord(node.componentId);
        if (
          (!external && !master) ||
          (master && node.sourceNodeId !== master.rootId) ||
          (external && node.sourceNodeId === undefined)
        ) {
          fail(
            "invalid_component_source",
            `Invalid Instance source: ${node.id}`,
          );
        }
        const visitCopy = (copyId, expectedParentSourceId) => {
          const copy = presentation.nodes[copyId];
          const source = master?.nodes.get(copy.sourceNodeId);
          if (
            copy.sourceNodeId === undefined ||
            (master &&
              (!source || source.parentSourceId !== expectedParentSourceId))
          ) {
            fail("invalid_component_source", `Invalid copy source: ${copyId}`);
          }
          const expectedType = source
            ? copyId === node.id || source.node.type === "COMPONENT"
              ? "INSTANCE"
              : source.node.type
            : undefined;
          if (expectedType !== undefined && copy.type !== expectedType) {
            fail(
              "component_copy_type_mismatch",
              `Component copy type does not match its source: ${copyId}`,
            );
          }
          copyIds.add(copyId);
          if (copyId !== node.id && copy.componentId !== undefined) {
            fail(
              "unsupported_nested_component",
              `Nested component structures are not supported yet: ${copyId}`,
            );
          }
          for (const childId of copy.children ?? []) {
            visitCopy(childId, copy.sourceNodeId);
          }
        };
        visitCopy(node.id, null);
        if (parents.has(node.id)) {
          let ancestorId = parents.get(node.id);
          while (ancestorId) {
            if (presentation.nodes[ancestorId].type === "INSTANCE") {
              fail(
                "unsupported_nested_component",
                `Nested component structures are not supported yet: ${node.id}`,
              );
            }
            ancestorId = parents.get(ancestorId);
          }
        }
      }
      for (const node of Object.values(presentation.nodes)) {
        if (node.sourceNodeId !== undefined && !copyIds.has(node.id)) {
          fail(
            "unexpected_component_source",
            `Only component copies can identify a sourceNodeId: ${node.id}`,
          );
        }
        if (node.sourceNodeId === undefined && node.touched !== undefined) {
          fail(
            "unexpected_component_touched",
            `Only component copies can contain touched groups: ${node.id}`,
          );
        }
      }
    }
  }
}

export function validateAppliedTokenReferences(manifest, entries, domain) {
  const tokenNames = new Set();
  for (const entry of manifest.entries.tokens) {
    for (const tokenSet of entries[entry].sets ?? []) {
      for (const token of tokenSet.tokens) tokenNames.add(token.name);
    }
  }
  for (const token of domain.tokens.values()) tokenNames.add(token.path);
  for (const entry of manifest.entries.screens) {
    const screen = entries[entry];
    for (const presentation of screen.presentations) {
      for (const node of Object.values(presentation.nodes)) {
        for (const tokenName of Object.values(node.appliedTokens ?? {})) {
          if (!tokenNames.has(tokenName)) {
            fail(
              "missing_applied_token",
              `Applied Token does not exist: ${tokenName}`,
              { nodeId: node.id, tokenName },
            );
          }
        }
      }
    }
  }
}

export function validateAssetReferences(manifest, entries) {
  const colorIds = new Set();
  const fontIds = new Set();
  const mediaIds = new Set();
  const typographyIds = new Set();
  for (const entry of manifest.entries.assets) {
    const library = entries[entry];
    for (const color of library.colors) colorIds.add(color.id);
    for (const font of library.fonts) fontIds.add(font.id);
    for (const media of library.media) mediaIds.add(media.id);
    for (const typography of library.typographies) {
      typographyIds.add(typography.id);
    }
  }
  const validateStyle = (style, nodeId) => {
    if (style?.fontId?.startsWith("font_") && !fontIds.has(style.fontId)) {
      fail(
        "missing_font_reference",
        `Custom Font reference does not exist: ${style.fontId}`,
        { fontId: style.fontId, nodeId },
      );
    }
    if (
      typeof style?.typographyRef === "string" &&
      !typographyIds.has(style.typographyRef)
    ) {
      fail(
        "missing_typography_reference",
        `Typography reference does not exist: ${style.typographyRef}`,
        { nodeId },
      );
    }
  };
  const validatePaintReference = (paint, nodeId) => {
    if (typeof paint.colorRef === "string" && !colorIds.has(paint.colorRef)) {
      fail(
        "missing_color_reference",
        `Color reference does not exist: ${paint.colorRef}`,
        { nodeId },
      );
    }
    if (
      typeof paint.mediaRef === "string" &&
      !mediaIds.has(paint.mediaRef)
    ) {
      fail(
        "missing_media_reference",
        `Media reference does not exist: ${paint.mediaRef}`,
        { nodeId },
      );
    }
  };
  for (const entry of manifest.entries.assets) {
    for (const color of entries[entry].colors) {
      validatePaintReference(color.paint, color.id);
    }
  }
  for (const entry of manifest.entries.screens) {
    for (const presentation of entries[entry].presentations) {
      for (const node of Object.values(presentation.nodes)) {
        if (
          typeof node.mediaRef === "string" &&
          !mediaIds.has(node.mediaRef)
        ) {
          fail(
            "missing_media_reference",
            `Media reference does not exist: ${node.mediaRef}`,
            { nodeId: node.id },
          );
        }
        for (const paint of [...(node.fills ?? []), ...(node.strokes ?? [])]) {
          validatePaintReference(paint, node.id);
        }
        validateStyle(node.textStyle, node.id);
        for (const block of node.textBlocks ?? []) {
          validateStyle(block.textStyle, node.id);
          for (const run of block.runs) {
            validateStyle(run.textStyle, node.id);
            for (const paint of run.fills ?? []) {
              validatePaintReference(paint, node.id);
            }
          }
        }
      }
    }
  }
}

// Blob copies this module made and hashed, keyed to their verified path.
// Snapshot blobs are immutable, so a write that passes the same object back
// at the same content-addressed path reuses it without copying or hashing it
// again. Bytes supplied by callers are never in this map and are always
// hashed.
const verifiedBlobPaths = new WeakMap();

// trusted: a blob map the reader built from files it already identified
// (by hash, size and type); its bytes load on first use, so opening a
// package never reads or hashes fonts and images.
export async function validateBlobValues(manifest, entries, values, trusted) {
  if (trusted) {
    for (const entry of manifest.entries.assets) {
      const descriptors = [
        ...entries[entry].media.map((media) => ["Media", media.id, media]),
        ...entries[entry].fonts.flatMap((font) =>
          font.variants.flatMap((variant) =>
            Object.values(variant.files).map((file) => ["Font", `${font.id}/${variant.id}`, file]),
          ),
        ),
      ];
      for (const [kind, id, descriptor] of descriptors) {
        if (!trusted.has(descriptor.blob)) {
          fail(`missing_${kind.toLowerCase()}_blob`, `${kind} blob is missing: ${descriptor.blob}`, { blob: descriptor.blob, id, kind });
        }
      }
    }
    return trusted;
  }
  const blobs = new Map();
  const hashes = new Map();
  const descriptors = [];
  for (const entry of manifest.entries.assets) {
    for (const media of entries[entry].media) {
      descriptors.push({ descriptor: media, id: media.id, kind: "Media" });
    }
    for (const font of entries[entry].fonts) {
      for (const variant of font.variants) {
        for (const [format, descriptor] of Object.entries(variant.files)) {
          descriptors.push({
            descriptor,
            id: `${font.id}/${variant.id}/${format}`,
            kind: "Font",
          });
        }
      }
    }
  }
  const blobKinds = new Map(
    descriptors.map(({ descriptor, kind }) => [descriptor.blob, kind]),
  );
  for (const [path, value] of values) {
    if (!path.startsWith("blobs/")) continue;
    safeEntry(path);
    if (!/^blobs\/[a-f0-9]{64}$/.test(path) || !(value instanceof Uint8Array)) {
      fail(
        "invalid_media_blob",
        `Invalid content-addressed Media blob: ${path}`,
      );
    }
    if (verifiedBlobPaths.get(value) === path) {
      hashes.set(path, path.slice("blobs/".length));
      blobs.set(path, value);
      continue;
    }
    const digest = await sha256Hex(value);
    if (path !== `blobs/${digest}`) {
      const kind = blobKinds.get(path) ?? "Binary";
      fail(
        `${kind.toLowerCase()}_blob_hash_mismatch`,
        `Content-addressed ${kind} blob has the wrong path: ${path}`,
        { actual: digest, expected: path.slice("blobs/".length) },
      );
    }
    hashes.set(path, digest);
    const copy = new Uint8Array(value);
    verifiedBlobPaths.set(copy, path);
    blobs.set(path, copy);
  }
  for (const { descriptor, id, kind } of descriptors) {
    const prefix = kind.toLowerCase();
    const value = values.get(descriptor.blob);
    if (!(value instanceof Uint8Array)) {
      fail(
        `missing_${prefix}_blob`,
        `${kind} blob is missing: ${descriptor.blob}`,
        { blob: descriptor.blob, id, kind },
      );
    }
    if (value.byteLength !== descriptor.byteLength) {
      fail(
        `${prefix}_blob_size_mismatch`,
        `${kind} blob size does not match its descriptor: ${id}`,
        {
          actual: value.byteLength,
          expected: descriptor.byteLength,
          id,
          kind,
        },
      );
    }
    let digest = hashes.get(descriptor.blob);
    if (!digest) {
      digest = await sha256Hex(value);
      hashes.set(descriptor.blob, digest);
    }
    if (digest !== descriptor.sha256) {
      fail(
        `${prefix}_blob_hash_mismatch`,
        `${kind} blob hash does not match its descriptor: ${id}`,
        { actual: digest, expected: descriptor.sha256, id, kind },
      );
    }
  }
  return blobs;
}

export function validateScreen(value, entry) {
  const screen = requireRecord(
    value,
    "invalid_screen",
    `Screen entry must contain an object: ${entry}`,
  );
  stableId(screen.id, "scr_", "invalid_screen_id", `${entry}.id`);
  if (typeof screen.name !== "string" || screen.name.length === 0) {
    fail("invalid_screen_name", `${entry}.name must be a non-empty string`);
  }
  if (
    !Array.isArray(screen.presentations) ||
    screen.presentations.length === 0
  ) {
    fail(
      "invalid_presentations",
      `Screen must contain at least one Presentation: ${entry}`,
    );
  }
  const ids = new Set();
  for (const [index, presentation] of screen.presentations.entries()) {
    validatePresentation(
      screen,
      presentation,
      `${entry}.presentations[${index}]`,
    );
    if (ids.has(presentation.id))
      fail(
        "duplicate_presentation_id",
        `Duplicate Presentation id: ${presentation.id}`,
      );
    ids.add(presentation.id);
  }
  if (!ids.has(screen.basePresentationId)) {
    fail(
      "invalid_base_presentation",
      `Base Presentation is not indexed by Screen: ${screen.id}`,
    );
  }
  if (!Array.isArray(screen.counterparts)) {
    fail("invalid_counterparts", `${entry}.counterparts must be an array`);
  }
  const counterpartIds = new Set();
  const presentations = new Map(
    screen.presentations.map((presentation) => [presentation.id, presentation]),
  );
  for (const [index, counterpartValue] of screen.counterparts.entries()) {
    const path = `${entry}.counterparts[${index}]`;
    const counterpart = requireRecord(
      counterpartValue,
      "invalid_counterpart",
      `${path} must contain an object`,
    );
    if (
      Object.keys(counterpart).length !== 3 ||
      !Object.hasOwn(counterpart, "from") ||
      !Object.hasOwn(counterpart, "id") ||
      !Object.hasOwn(counterpart, "to")
    ) {
      fail("invalid_counterpart", `${path} fields are invalid`);
    }
    stableId(
      counterpart.id,
      "counterpart_",
      "invalid_counterpart_id",
      `${path}.id`,
    );
    if (counterpartIds.has(counterpart.id)) {
      fail(
        "duplicate_counterpart_id",
        `Duplicate Counterpart id: ${counterpart.id}`,
      );
    }
    counterpartIds.add(counterpart.id);
    for (const endpointName of ["from", "to"]) {
      const endpointPath = `${path}.${endpointName}`;
      const endpoint = requireRecord(
        counterpart[endpointName],
        "invalid_counterpart_endpoint",
        `${endpointPath} must contain an object`,
      );
      if (
        Object.keys(endpoint).length !== 2 ||
        typeof endpoint.presentationId !== "string" ||
        typeof endpoint.nodeId !== "string"
      ) {
        fail("invalid_counterpart_endpoint", `${endpointPath} is invalid`);
      }
      const presentation = presentations.get(endpoint.presentationId);
      if (!isRecord(ownValue(presentation?.nodes, endpoint.nodeId))) {
        fail(
          "missing_counterpart_endpoint",
          `${endpointPath} does not identify a Presentation node`,
          { endpoint, path: endpointPath },
        );
      }
    }
  }
  return screen;
}
