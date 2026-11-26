import { findComponentVariant, parseComponentEntries } from "../components-domain.mjs";
import { fail, SmallPenError } from "../errors.mjs";
import {
  isRecord,
  isReservedKey,
  MAX_NODE_DEPTH,
  OVERRIDE_FIELDS,
  ownValue,
} from "../internal.mjs";
import { mergeInstanceOverrides } from "../named-targets.mjs";
import {
  BATCH_DEPENDENCIES,
  ENTRY_KINDS,
  failMissingNode,
  findScreenContext,
  presentationNode,
  restoreEntryInverse,
} from "./common.mjs";
import { validateNodeChange, validateOverrideValue } from "./validate-styles.mjs";

function basePresentationContext(snapshot, operation) {
  const { entry, screen } = findScreenContext(snapshot, operation.screenId);
  const presentationId = operation.presentationId ?? screen.basePresentationId;
  const presentation = screen.presentations.find(
    ({ id }) => id === presentationId,
  );
  if (!presentation) {
    fail(
      "missing_presentation",
      `Presentation does not exist: ${presentationId}`,
    );
  }
  return { entry, presentation, screen };
}

export function applySelectInstanceVariant(snapshot, operation, inverseOperations) {
  const { entry, presentation } = basePresentationContext(snapshot, operation);
  const node = presentationNode(presentation, operation.nodeId);
  if (!node) failMissingNode(presentation, operation.nodeId);
  if (!node.instance) {
    fail(
      "missing_instance",
      `Node is not a component Instance: ${operation.nodeId} is ${node.type}. ` +
        "See: smallpen schema instance",
      { nodeId: operation.nodeId, nodeType: node.type },
    );
  }
  restoreEntryInverse(snapshot, "screens", entry, inverseOperations);
  node.instance.variant = structuredClone(operation.selection);
  return { affectedIds: [node.id], entries: [entry] };
}

function knownComponentSet(snapshot, reference) {
  if (reference.packageId === snapshot.manifest.packageId) {
    // Earlier operations of the batch may have changed the Components; a
    // candidate that does not parse yet fails its own validation later.
    try {
      return parseComponentEntries(
        snapshot.manifest,
        snapshot.entries,
      ).componentSets.get(reference.assetId);
    } catch (error) {
      if (error instanceof SmallPenError) return undefined;
      throw error;
    }
  }
  const dependencies = BATCH_DEPENDENCIES.get(snapshot);
  return [
    dependencies?.foundation,
    ...(dependencies?.libraries ?? []),
    ...(snapshot.libraries ?? []),
  ]
    .find((library) => library?.manifest?.packageId === reference.packageId)
    ?.domain?.componentSets?.get(reference.assetId);
}

// The source node an override path names inside an Instance: a node of the
// selected variant, or `<nested>__<path>` inside a nested Instance, as the
// projection derives its ids. Undefined when the owner is not loaded here.
function overrideSourceNode(snapshot, instance, sourcePath, depth = 0) {
  const componentSet = knownComponentSet(snapshot, instance.component);
  if (!componentSet || depth >= MAX_NODE_DEPTH) return undefined;
  const variant = findComponentVariant(componentSet, instance.variant).variant;
  if (!variant) return undefined;
  const node = ownValue(variant.nodes, sourcePath);
  if (node) return node;
  for (const nested of Object.values(variant.nodes)) {
    if (nested.instance && sourcePath.startsWith(`${nested.id}__`)) {
      const overrides = Object.fromEntries(Object.entries(instance.overrides ?? {})
        .filter(([path]) => path.startsWith(`${nested.id}__`) && path.endsWith(":variant"))
        .map(([path, value]) => [path.slice(nested.id.length + 2), value]));
      return overrideSourceNode(
        snapshot,
        {
          ...nested.instance,
          variant: { ...nested.instance.variant, ...instance.overrides?.[`${nested.id}:variant`] },
          overrides: mergeInstanceOverrides(nested.instance.overrides, overrides),
        },
        sourcePath.slice(nested.id.length + 2),
        depth + 1,
      );
    }
  }
  return null;
}

function instanceOverrideContext(snapshot, operation) {
  const { entry, presentation } = basePresentationContext(snapshot, operation);
  const node = presentationNode(presentation, operation.nodeId);
  if (!node) failMissingNode(presentation, operation.nodeId);
  if (!node.instance) {
    fail(
      "missing_instance",
      `Node is not a component Instance: ${operation.nodeId} is ${node.type}. ` +
        "See: smallpen schema instance",
      { nodeId: operation.nodeId, nodeType: node.type },
    );
  }
  const overridePath = operation.overridePath;
  const separator =
    typeof overridePath === "string" ? overridePath.indexOf(":") : -1;
  if (separator <= 0 || separator === overridePath.length - 1) {
    fail(
      "invalid_component_override_path",
      `Component override path is invalid: ${String(overridePath)}`,
      { overridePath },
    );
  }
  const sourcePath = overridePath.slice(0, separator);
  const field = overridePath.slice(separator + 1);
  if (overridePath.split(":").some(isReservedKey)) {
    fail(
      "invalid_component_override",
      `Component override path uses a reserved key: ${overridePath}`,
      { overridePath },
    );
  }
  if (!OVERRIDE_FIELDS.has(field)) {
    fail(
      "unsupported_component_override",
      `Component override field is unsupported: ${field}`,
      { field, overridePath },
    );
  }
  return { entry, field, node, overridePath, sourcePath };
}

function overrideTarget(operation, node, overridePath) {
  return {
    nodeId: node.id,
    overridePath,
    ...(operation.presentationId === undefined
      ? {}
      : { presentationId: operation.presentationId }),
    screenId: operation.screenId,
  };
}

export function applySetInstanceOverride(snapshot, operation, inverseOperations) {
  const { entry, field, node, overridePath, sourcePath } =
    instanceOverrideContext(snapshot, operation);
  if (operation.value === null || operation.value === undefined) {
    fail(
      "invalid_component_override",
      `Component override value is missing: ${overridePath}`,
      { overridePath },
    );
  }
  if (["tokenBindings", "variant"].includes(field))
    validateOverrideValue(field, operation.value, `${node.id}.${overridePath}`);
  else validateNodeChange(field, operation.value, `${node.id}.${overridePath}`);
  const source = overrideSourceNode(snapshot, node.instance, sourcePath);
  if (source === null) {
    fail(
      "missing_component_override_target",
      `Component override target is missing: ${overridePath}`,
      { instanceId: node.id, overridePath },
    );
  }
  if (field === "text" && source !== undefined && source.type !== "TEXT") {
    fail(
      "component_override_type_mismatch",
      `Text override target is not TEXT: ${sourcePath}`,
      { instanceId: node.id, overridePath },
    );
  }
  const overrides = node.instance.overrides ?? {};
  inverseOperations.unshift({
    ...overrideTarget(operation, node, overridePath),
    ...(Object.hasOwn(overrides, overridePath)
      ? {
          type: "set-instance-override",
          value: structuredClone(overrides[overridePath]),
        }
      : { type: "clear-instance-override" }),
  });
  node.instance.overrides = {
    ...overrides,
    [overridePath]: structuredClone(operation.value),
  };
  return { affectedIds: [node.id], entries: [entry] };
}

export function applyClearInstanceOverride(snapshot, operation, inverseOperations) {
  const { entry, node, overridePath } = instanceOverrideContext(
    snapshot,
    operation,
  );
  const overrides = node.instance.overrides ?? {};
  if (!Object.hasOwn(overrides, overridePath)) {
    fail(
      "missing_component_override",
      `Component override does not exist: ${overridePath}`,
      { instanceId: node.id, overridePath },
    );
  }
  inverseOperations.unshift({
    ...overrideTarget(operation, node, overridePath),
    type: "set-instance-override",
    value: structuredClone(overrides[overridePath]),
  });
  delete overrides[overridePath];
  // An Instance without overrides stores none, so clearing the last one
  // restores the bytes (and revision) it had before the first was set.
  if (Object.keys(overrides).length === 0) delete node.instance.overrides;
  return { affectedIds: [node.id], entries: [entry] };
}

function rawReferenceLocation(snapshot, referencePath) {
  const entry = Object.keys(snapshot.entries)
    .sort((left, right) => right.length - left.length)
    .find((candidate) => referencePath.startsWith(`${candidate}.`));
  if (!entry) {
    fail(
      "unsupported_repair_path",
      `Repair path is not a Canonical entry: ${referencePath}`,
    );
  }
  const source = referencePath.slice(entry.length + 1);
  const segments = [];
  const expression = /([^.\[\]]+)|\[(\d+)\]/g;
  let match;
  while ((match = expression.exec(source))) {
    segments.push(match[1] ?? Number(match[2]));
  }
  if (segments.some(isReservedKey)) {
    fail(
      "unsupported_repair_path",
      `Repair path uses a reserved key: ${referencePath}`,
    );
  }
  let parent = snapshot.entries[entry];
  for (const segment of segments.slice(0, -1)) {
    parent = ownValue(parent, segment);
  }
  const key = segments.at(-1);
  if (
    parent === null ||
    typeof parent !== "object" ||
    key === undefined ||
    !Object.hasOwn(parent, key)
  ) {
    fail(
      "missing_repair_reference",
      `Repair reference is missing: ${referencePath}`,
    );
  }
  const kind = ENTRY_KINDS.find((candidate) =>
    snapshot.manifest.entries[candidate].includes(entry),
  );
  return { entry, key, kind, parent };
}

export function applyRepairReference(snapshot, operation, inverseOperations) {
  if (
    operation.action !== "retarget-reference" &&
    operation.action !== "remove-dependent-usage"
  ) {
    fail(
      "unsupported_repair_action",
      `Repair action is unsupported: ${operation.action}`,
    );
  }
  const location = rawReferenceLocation(snapshot, operation.referencePath);
  restoreEntryInverse(
    snapshot,
    location.kind,
    location.entry,
    inverseOperations,
  );
  if (operation.action === "retarget-reference") {
    if (!isRecord(operation.replacement)) {
      fail(
        "missing_repair_replacement",
        "Retarget Repair requires replacement",
      );
    }
    location.parent[location.key] = structuredClone(operation.replacement);
  } else if (
    !Array.isArray(location.parent) &&
    isRecord(location.parent[location.key]) &&
    typeof location.parent[location.key].id === "string" &&
    location.parent[location.key].id.startsWith("node_") &&
    operation.referencePath.includes(".nodes.")
  ) {
    const removedIds = [];
    const pending = [location.parent[location.key].id];
    while (pending.length > 0) {
      const nodeId = pending.pop();
      const node = ownValue(location.parent, nodeId);
      if (!node) continue;
      pending.push(...(node.children ?? []));
      delete location.parent[nodeId];
      removedIds.push(nodeId);
    }
    const removed = new Set(removedIds);
    for (const node of Object.values(location.parent)) {
      if (Array.isArray(node?.children)) {
        node.children = node.children.filter(
          (childId) => !removed.has(childId),
        );
      }
    }
    return {
      affectedIds: removedIds,
      entries: [location.entry],
    };
  } else if (Array.isArray(location.parent)) {
    const removed = location.parent.splice(location.key, 1)[0];
    return {
      affectedIds: [removed?.id ?? operation.referencePath],
      entries: [location.entry],
    };
  } else {
    delete location.parent[location.key];
  }
  return {
    affectedIds:
      operation.action === "retarget-reference"
        ? [operation.replacement.assetId]
        : [operation.referencePath],
    entries: [location.entry],
  };
}
