import { validateCanvases } from "../canvases.mjs";
import { fail } from "../errors.mjs";
import { isRecord, isReservedKey, ownValue, stableId } from "../internal.mjs";
import {
  ENTRY_KINDS,
  failUnknownNodeField,
  insertionIndex,
  knownIds,
  requireRecord,
  restoreEntryInverse,
  safeEntry,
} from "./common.mjs";
import { COMPONENT_NODE_CHANGE_FIELDS, TEXT_ATTRIBUTES } from "./validate-presentation.mjs";

// Each write to an entry adds a restore of the whole entry, so a batch of
// many writes to one file repeated that file once per write. Of two
// adjacent restores of one existing entry at one place, only the second
// (the older content) decides the result: the first one is dropped.
export function compactInverseOperations(operations) {
  return operations.filter((operation, index) => {
    const next = operations[index + 1];
    return !(
      operation.type === "restore-canonical-entry" &&
      next?.type === "restore-canonical-entry" &&
      operation.kind === next.kind &&
      operation.entry === next.entry &&
      operation.index === next.index &&
      operation.value !== null &&
      next.value !== null
    );
  });
}

export function applyRestoreCanonicalEntry(snapshot, operation, inverseOperations) {
  if (!ENTRY_KINDS.includes(operation.kind)) {
    fail(
      "invalid_entry_kind",
      `Unknown Canonical entry kind: ${operation.kind}`,
    );
  }
  safeEntry(operation.entry);
  restoreEntryInverse(
    snapshot,
    operation.kind,
    operation.entry,
    inverseOperations,
  );
  const currentIndex = snapshot.manifest.entries[operation.kind].indexOf(
    operation.entry,
  );
  if (operation.value === null) {
    if (currentIndex >= 0) {
      snapshot.manifest.entries[operation.kind].splice(currentIndex, 1);
    }
    delete snapshot.entries[operation.entry];
    return {
      affectedIds: [operation.entry],
      deletedEntries: [operation.entry],
      entries: ["manifest.json"],
    };
  }
  if (!isRecord(operation.value)) {
    fail(
      "invalid_entry_value",
      "restore-canonical-entry value must contain an object or null",
    );
  }
  if (currentIndex < 0) {
    const index = insertionIndex(
      operation.index,
      snapshot.manifest.entries[operation.kind].length,
    );
    snapshot.manifest.entries[operation.kind].splice(index, 0, operation.entry);
  }
  snapshot.entries[operation.entry] = structuredClone(operation.value);
  return {
    affectedIds: [operation.entry],
    entries:
      currentIndex < 0 ? ["manifest.json", operation.entry] : [operation.entry],
  };
}

function collectionEntry(snapshot, kind, field, id, operation, defaultEntry) {
  const existing = snapshot.manifest.entries[kind].find((entry) =>
    snapshot.entries[entry]?.[field]?.some((candidate) => candidate.id === id),
  );
  if (existing) return { entry: existing, created: false };
  const compatible = snapshot.manifest.entries[kind].find((entry) =>
    Array.isArray(snapshot.entries[entry]?.[field]),
  );
  if (compatible) return { entry: compatible, created: false };
  const entry = operation.entry ?? defaultEntry;
  safeEntry(entry);
  if (snapshot.manifest.entries[kind].includes(entry)) {
    fail("entry_kind_mismatch", `Canonical entry has another schema: ${entry}`);
  }
  return { entry, created: true };
}

function putCollectionItem(
  snapshot,
  operation,
  inverseOperations,
  { defaultEntry, field, id, item, kind },
) {
  const target = collectionEntry(
    snapshot,
    kind,
    field,
    id,
    operation,
    defaultEntry,
  );
  restoreEntryInverse(snapshot, kind, target.entry, inverseOperations);
  if (target.created) {
    snapshot.manifest.entries[kind].push(target.entry);
    snapshot.entries[target.entry] = { [field]: [] };
  }
  const values = snapshot.entries[target.entry][field];
  const index = values.findIndex((candidate) => candidate.id === id);
  if (index < 0) values.push(structuredClone(item));
  else values[index] = structuredClone(item);
  return {
    affectedIds: [id],
    entries: target.created ? ["manifest.json", target.entry] : [target.entry],
    replaced: index >= 0,
  };
}

function deleteCollectionItem(
  snapshot,
  operation,
  inverseOperations,
  { field, id, kind, missingCode },
) {
  const entry = snapshot.manifest.entries[kind].find((candidate) =>
    snapshot.entries[candidate]?.[field]?.some((item) => item.id === id),
  );
  if (!entry) fail(missingCode, `${field} item does not exist: ${id}`);
  restoreEntryInverse(snapshot, kind, entry, inverseOperations);
  snapshot.entries[entry][field] = snapshot.entries[entry][field].filter(
    (item) => item.id !== id,
  );
  return { affectedIds: [id], entries: [entry] };
}

export function applyPutComponentSet(snapshot, operation, inverseOperations) {
  const componentSet = requireRecord(
    operation.componentSet,
    "invalid_component_set",
    "put-component-set requires componentSet",
  );
  stableId(
    componentSet.id,
    "cmp_",
    "invalid_component_id",
    "operation.componentSet.id",
  );
  const { replaced, ...applied } = putCollectionItem(
    snapshot,
    operation,
    inverseOperations,
    {
      defaultEntry: "components/components.json",
      field: "componentSets",
      id: componentSet.id,
      item: componentSet,
      kind: "components",
    },
  );
  if (!replaced && operation.index !== undefined && operation.index !== null) {
    // A new set lands where it is asked to (an undo puts a set back in its
    // old place); a replaced set keeps its place.
    const sets = snapshot.entries[applied.entries.at(-1)].componentSets;
    const index = insertionIndex(operation.index, sets.length - 1);
    sets.splice(index, 0, sets.pop());
  }
  return {
    ...applied,
    affectedIds: componentSetAffectedIds(componentSet),
  };
}

export function applyDeleteComponentSet(snapshot, operation, inverseOperations) {
  const { componentSet } = componentSetRaw(snapshot, operation.componentId);
  const applied = deleteCollectionItem(snapshot, operation, inverseOperations, {
    field: "componentSets",
    id: operation.componentId,
    kind: "components",
    missingCode: "missing_component",
  });
  return {
    ...applied,
    affectedIds: componentSetAffectedIds(componentSet),
  };
}

function componentSetRaw(snapshot, componentSetId) {
  for (const entry of snapshot.manifest.entries.components) {
    const componentSet = snapshot.entries[entry]?.componentSets?.find(
      ({ id }) => id === componentSetId,
    );
    if (componentSet) return { componentSet, entry };
  }
  const componentSetIds = snapshot.manifest.entries.components.flatMap(
    (entry) => (snapshot.entries[entry]?.componentSets ?? []).map(({ id }) => id),
  );
  fail(
    "missing_component",
    `Component Set does not exist in ${snapshot.manifest.packageId}: ` +
      `${componentSetId}. Component Sets: ${knownIds(componentSetIds)}`,
    { componentSetId, componentSetIds },
  );
}

function componentSetAffectedIds(componentSet) {
  return [
    componentSet.id,
    ...componentSet.axes.map(({ id }) => id),
    ...componentSet.variants.flatMap((variant) => [
      variant.id,
      ...Object.keys(variant.nodes),
    ]),
  ];
}

export function applyUpdateComponentNode(snapshot, operation, inverseOperations) {
  const { componentSet, entry } = componentSetRaw(
    snapshot,
    operation.componentId,
  );
  const variant = componentSet.variants.find(
    ({ id }) => id === operation.variantId,
  );
  if (!variant) {
    const variantIds = componentSet.variants.map(({ id }) => id);
    fail(
      "missing_variant",
      `Variant does not exist in ${componentSet.id}: ${operation.variantId}. ` +
        `Variants: ${knownIds(variantIds)}`,
      { variantId: operation.variantId, variantIds },
    );
  }
  const node = ownValue(variant.nodes, operation.nodeId);
  if (!node) {
    const nodeIds = Object.keys(variant.nodes);
    fail(
      "missing_node",
      `Variant Node does not exist in ${variant.id}: ${operation.nodeId}. ` +
        `Nodes: ${knownIds(nodeIds)}`,
      { nodeId: operation.nodeId, nodeIds },
    );
  }
  const changes = requireRecord(
    operation.changes,
    "invalid_node_changes",
    "update-component-node requires changes",
  );
  if (!Array.isArray(operation.unset ?? [])) {
    fail("invalid_node_unset", "update-component-node unset must be an array");
  }
  for (const field of [...Object.keys(changes), ...(operation.unset ?? [])]) {
    if (typeof field !== "string" || isReservedKey(field)) {
      fail(
        "unsupported_node_change",
        `update-component-node cannot change field: ${String(field)}`,
        { field },
      );
    }
    // A variant node keeps the same attributes as a Presentation node, plus
    // the instance of a nested component.
    if (!COMPONENT_NODE_CHANGE_FIELDS.has(field)) {
      failUnknownNodeField(operation, field, COMPONENT_NODE_CHANGE_FIELDS);
    }
    if (TEXT_ATTRIBUTES.has(field) && node.type !== "TEXT") {
      fail(
        "unexpected_text_attribute",
        `Only TEXT nodes can change ${field}: ${operation.nodeId} is ${node.type}`,
        { field, nodeId: operation.nodeId, nodeType: node.type },
      );
    }
  }
  restoreEntryInverse(snapshot, "components", entry, inverseOperations);
  for (const field of operation.unset ?? []) delete node[field];
  // null clears a field, as in update-presentation-node.
  for (const [field, value] of Object.entries(changes)) {
    if (value === null) delete node[field];
    else node[field] = structuredClone(value);
  }
  return {
    affectedIds: [componentSet.id, variant.id, node.id],
    entries: [entry],
  };
}

// Ids a written Screen touches. The Screen is not validated yet (the whole
// candidate is, after the batch), so a missing list reports through that
// validation instead of crashing here.
function screenAffectedIds(screen) {
  const list = (value) => (Array.isArray(value) ? value : []);
  return [
    screen.id,
    ...list(screen.counterparts).map((item) => item?.id),
    ...list(screen.presentations).flatMap((presentation) => [
      presentation?.id,
      ...list(presentation?.interactions).map((item) => item?.id),
      ...Object.keys(isRecord(presentation?.nodes) ? presentation.nodes : {}),
    ]),
  ].filter((id) => typeof id === "string");
}

export function applyDeleteScreen(snapshot, operation, inverseOperations) {
  const entry = snapshot.manifest.entries.screens.find(
    (candidate) => snapshot.entries[candidate].id === operation.screenId,
  );
  if (!entry)
    fail("missing_screen", `Screen does not exist: ${operation.screenId}`);
  const screen = snapshot.entries[entry];
  const previousDefaultScreenId = snapshot.manifest.defaultScreenId;
  restoreEntryInverse(snapshot, "screens", entry, inverseOperations);
  inverseOperations.splice(1, 0, {
    screenId: previousDefaultScreenId,
    type: "set-default-screen",
  });
  snapshot.manifest.entries.screens = snapshot.manifest.entries.screens.filter(
    (candidate) => candidate !== entry,
  );
  delete snapshot.entries[entry];
  // A deleted page leaves its canvas.
  if (snapshot.manifest.canvases?.some((canvas) => canvas.screens.includes(operation.screenId))) {
    inverseOperations.splice(1, 0, { canvases: structuredClone(snapshot.manifest.canvases), type: "put-canvases" });
    snapshot.manifest.canvases = snapshot.manifest.canvases.map((canvas) => ({
      ...canvas,
      screens: canvas.screens.filter((id) => id !== operation.screenId),
    }));
  }
  if (snapshot.manifest.defaultScreenId === operation.screenId) {
    snapshot.manifest.defaultScreenId = snapshot.manifest.entries.screens[0]
      ? snapshot.entries[snapshot.manifest.entries.screens[0]].id
      : undefined;
  }
  return {
    affectedIds: screenAffectedIds(screen),
    deletedEntries: [entry],
    entries: ["manifest.json"],
  };
}

// The whole canvas list: which pages sit on which canvas, in what order.
export function applyPutCanvases(snapshot, operation, inverseOperations) {
  validateCanvases(
    operation.canvases,
    new Set(snapshot.manifest.entries.screens.map((entry) => snapshot.entries[entry].id)),
  );
  inverseOperations.unshift(
    snapshot.manifest.canvases === undefined
      ? { type: "put-canvases" }
      : { type: "put-canvases", canvases: structuredClone(snapshot.manifest.canvases) },
  );
  if (operation.canvases === undefined || operation.canvases === null) delete snapshot.manifest.canvases;
  else snapshot.manifest.canvases = structuredClone(operation.canvases);
  return { affectedIds: ["canvases"], entries: ["manifest.json"] };
}

export function applySetDefaultScreen(snapshot, operation, inverseOperations) {
  if (
    operation.screenId !== undefined &&
    !snapshot.manifest.entries.screens.some(
      (entry) => snapshot.entries[entry].id === operation.screenId,
    )
  ) {
    fail("missing_screen", `Screen does not exist: ${operation.screenId}`);
  }
  inverseOperations.unshift({
    screenId: snapshot.manifest.defaultScreenId,
    type: "set-default-screen",
  });
  snapshot.manifest.defaultScreenId = operation.screenId;
  return {
    affectedIds: [operation.screenId ?? "default-screen"],
    entries: ["manifest.json"],
  };
}

function tokenLocation(snapshot, tokenIdOrPath, byPath = false) {
  const token = byPath
    ? [...snapshot.domain.tokens.values()].find(
        (candidate) => candidate.path === tokenIdOrPath,
      )
    : snapshot.domain.tokens.get(tokenIdOrPath);
  if (!token) fail("missing_token", `Token does not exist: ${tokenIdOrPath}`);
  const root = snapshot.entries[token.filePath];
  for (const tokenSet of root?.sets ?? []) {
    const definition = tokenSet.tokens.find(({ id }) => id === token.id);
    if (definition) return { definition, entry: token.filePath, token };
  }
  fail("missing_token_path", `Token path does not exist: ${token.path}`);
}

export function applySetTokenValue(snapshot, operation, inverseOperations) {
  const location =
    typeof operation.tokenId === "string" && operation.tokenId.length > 0
      ? tokenLocation(snapshot, operation.tokenId, false)
      : tokenLocation(snapshot, operation.path, true);
  restoreEntryInverse(snapshot, "tokens", location.entry, inverseOperations);
  location.definition.value = structuredClone(operation.value);
  return { affectedIds: [location.token.id], entries: [location.entry] };
}

// A main can live on a design page. Keep its metadata and the frame type
// together so an inverse operation restores both in one step.
export function applyPageComponent(snapshot, operation, inverseOperations) {
  const { componentId, component } = operation;
  stableId(componentId, "cmp_", "invalid_component_id", "componentId");
  const entries = snapshot.manifest.entries;
  const key = entries.components.find((entry) => snapshot.entries[entry].id === componentId) ??
    `components/${componentId}.json`;
  const before = snapshot.entries[key];
  if (before && before.id !== componentId || before?.componentSets || (!before && !component)) {
    fail("invalid_component_main", "Unknown page component or conflicting entry");
  }
  const target = component ?? before;
  const screen = entries.screens.find((entry) => snapshot.entries[entry].id === target.screenId);
  const page = snapshot.entries[screen]?.presentations.find(({ id }) => id === target.presentationId);
  const node = page?.nodes[target.mainNodeId];
  if (!node || (before ? node.componentId !== componentId : node.type !== "FRAME")) {
    fail("invalid_component_main", "Select a frame on the component's page");
  }
  inverseOperations.unshift({ type: operation.type, componentId, ...(before && { component: structuredClone(before) }) });
  if (component) {
    if (!before) entries.components.push(key);
    snapshot.entries[key] = { ...component, id: componentId };
    node.type = "COMPONENT";
    node.componentId = componentId;
  } else {
    entries.components.splice(entries.components.indexOf(key), 1);
    delete snapshot.entries[key];
    node.type = "FRAME";
    delete node.componentId;
  }
  return { entries: ["manifest.json", key, screen], affectedIds: [componentId, node.id] };
}

export function applyCopySource(snapshot, operation, inverseOperations) {
  const { nodeId, presentationId, screenId, componentId, sourceNodeId } = operation;
  const screen = snapshot.manifest.entries.screens.find((entry) => snapshot.entries[entry].id === screenId);
  const page = snapshot.entries[screen]?.presentations.find(({ id }) => id === presentationId);
  const node = page?.nodes[nodeId];
  if (!node || node.instance || node.type === "COMPONENT" || (componentId && (!sourceNodeId ||
      !["FRAME", "INSTANCE"].includes(node.type)))) {
    fail("invalid_component_source", "Expected a local component copy or a detached shape");
  }
  const undo = { type: operation.type, nodeId, screenId, presentationId };
  for (const key of ["sourceNodeId", "componentId"]) {
    if (node[key] !== undefined) undo[key] = node[key];
    if (operation[key] == null) delete node[key];
    else node[key] = operation[key];
  }
  if (componentId) node.type = "INSTANCE";
  else if (node.type === "INSTANCE") node.type = "FRAME";
  inverseOperations.unshift(undo);
  return { entries: [screen], affectedIds: [nodeId] };
}
