import { fail } from "../errors.mjs";
import { isRecord, MAX_NODE_DEPTH, ownValue, stableId } from "../internal.mjs";
import { NODE_CHANGE_FIELDS, NODE_TYPES, requireRecord, TEXT_GROW_TYPES } from "./common.mjs";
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
import {
  validateCornerRadius,
  validateDomainInstance,
  validateFills,
  validateNodeChange,
  validateStrokes,
  validateTextBlocks,
  validateTextStyle,
} from "./validate-styles.mjs";

export function presentationRootIds(presentation) {
  if (Array.isArray(presentation.rootIds)) return presentation.rootIds;
  return typeof presentation.rootId === "string" ? [presentation.rootId] : [];
}

export function setPresentationRootIds(presentation, rootIds) {
  if (rootIds.length === 1) {
    presentation.rootId = rootIds[0];
    delete presentation.rootIds;
    return;
  }
  presentation.rootId = rootIds[0] ?? null;
  presentation.rootIds = [...rootIds];
}

function scalar(value) {
  return (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  );
}

function validateInteractionAction(actionValue, path, nodes) {
  const action = requireRecord(
    actionValue,
    "invalid_interaction_action",
    `${path} must contain an object`,
  );
  if (action.type === "navigate") {
    const fields = new Set(["presentationId", "screen", "type"]);
    if (Object.keys(action).some((field) => !fields.has(field))) {
      fail("unsupported_interaction_action", `${path} fields are invalid`);
    }
    validateAssetReference(action.screen, `${path}.screen`, "scr_");
    if (
      action.presentationId !== undefined &&
      (typeof action.presentationId !== "string" ||
        !action.presentationId.startsWith("pres_"))
    ) {
      fail("invalid_interaction_action", `${path}.presentationId is invalid`);
    }
    return;
  }
  if (action.type === "set-state") {
    if (
      Object.keys(action).length !== 3 ||
      typeof action.stateKey !== "string" ||
      action.stateKey.length === 0 ||
      !scalar(action.value)
    ) {
      fail("invalid_interaction_action", `${path} set-state is invalid`);
    }
    return;
  }
  if (action.type === "set-visibility") {
    if (
      Object.keys(action).length !== 3 ||
      typeof action.nodeId !== "string" ||
      !isRecord(ownValue(nodes, action.nodeId)) ||
      typeof action.visible !== "boolean"
    ) {
      fail("invalid_interaction_action", `${path} set-visibility is invalid`);
    }
    return;
  }
  fail(
    "unsupported_interaction_action",
    `${path} must use a finite declarative action`,
  );
}

function validateInteractions(value, path, nodes) {
  if (!Array.isArray(value)) {
    fail("invalid_interactions", `${path} must be an array`);
  }
  const ids = new Set();
  for (const [index, interactionValue] of value.entries()) {
    const interactionPath = `${path}[${index}]`;
    const interaction = requireRecord(
      interactionValue,
      "invalid_interaction",
      `${interactionPath} must contain an object`,
    );
    const fields = new Set([
      "action",
      "condition",
      "id",
      "intentId",
      "name",
      "sourceNodeId",
      "trigger",
    ]);
    if (Object.keys(interaction).some((field) => !fields.has(field))) {
      fail("invalid_interaction", `${interactionPath} fields are invalid`);
    }
    stableId(
      interaction.id,
      "int_",
      "invalid_interaction_id",
      `${interactionPath}.id`,
    );
    if (ids.has(interaction.id)) {
      fail(
        "duplicate_interaction_id",
        `Duplicate Interaction id: ${interaction.id}`,
      );
    }
    ids.add(interaction.id);
    if (typeof interaction.name !== "string" || interaction.name.length === 0) {
      fail(
        "invalid_interaction_name",
        `${interactionPath}.name must be non-empty`,
      );
    }
    stableId(
      interaction.sourceNodeId,
      "node_",
      "invalid_node_id",
      `${interactionPath}.sourceNodeId`,
    );
    if (!isRecord(ownValue(nodes, interaction.sourceNodeId))) {
      fail(
        "missing_interaction_source",
        `${interactionPath}.sourceNodeId does not exist`,
      );
    }
    if (
      interaction.intentId !== undefined &&
      (typeof interaction.intentId !== "string" ||
        !interaction.intentId.startsWith("intent_"))
    ) {
      fail(
        "invalid_interaction_intent",
        `${interactionPath}.intentId is invalid`,
      );
    }
    if (!new Set(["activate", "change", "submit"]).has(interaction.trigger)) {
      fail(
        "invalid_interaction_trigger",
        `${interactionPath}.trigger is unsupported`,
      );
    }
    if (interaction.condition !== undefined) {
      const condition = requireRecord(
        interaction.condition,
        "invalid_interaction_condition",
        `${interactionPath}.condition must contain an object`,
      );
      if (
        Object.keys(condition).length !== 3 ||
        typeof condition.stateKey !== "string" ||
        condition.stateKey.length === 0 ||
        !new Set(["equals", "not-equals"]).has(condition.operator) ||
        !scalar(condition.value)
      ) {
        fail(
          "invalid_interaction_condition",
          `${interactionPath}.condition is invalid`,
        );
      }
    }
    validateInteractionAction(
      interaction.action,
      `${interactionPath}.action`,
      nodes,
    );
  }
}

function validatePrototypeFlows(value, path, nodes) {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    fail("invalid_prototype_flows", `${path} must be an array`);
  }
  const ids = new Set();
  for (const [index, flowValue] of value.entries()) {
    const flowPath = `${path}[${index}]`;
    const flow = requireRecord(
      flowValue,
      "invalid_prototype_flow",
      `${flowPath} must contain an object`,
    );
    if (
      Object.keys(flow).length !== 3 ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
        flow.id,
      ) ||
      typeof flow.name !== "string" ||
      flow.name.length === 0
    ) {
      fail("invalid_prototype_flow", `${flowPath} is invalid`);
    }
    if (ids.has(flow.id)) {
      fail(
        "duplicate_prototype_flow",
        `Duplicate Prototype Flow id: ${flow.id}`,
      );
    }
    ids.add(flow.id);
    stableId(
      flow.startingNodeId,
      "node_",
      "invalid_node_id",
      `${flowPath}.startingNodeId`,
    );
    if (
      !["FRAME", "COMPONENT"].includes(ownValue(nodes, flow.startingNodeId)?.type)
    ) {
      fail(
        "invalid_prototype_flow_start",
        `${flowPath}.startingNodeId must identify a FRAME`,
      );
    }
  }
}

// Visual and text attributes shared by Presentation nodes and Component
// Variant nodes; both feed the same projection and renderer.
function validateNodeAttributes(node, nodeId, nodePath) {
  if (node.opacity !== undefined) {
    finiteNumber(node.opacity, `${nodePath}.opacity`);
    if (node.opacity < 0 || node.opacity > 1) {
      fail(
        "invalid_opacity",
        `${nodePath}.opacity must be between 0 and 1; ${received(node.opacity)}`,
        { path: `${nodePath}.opacity`, value: node.opacity },
      );
    }
  }
  if (node.rotation !== undefined) {
    finiteNumber(node.rotation, `${nodePath}.rotation`);
    if (node.rotation < 0 || node.rotation >= 360) {
      fail(
        "invalid_node_rotation",
        `${nodePath}.rotation must be at least 0 and below 360; ${received(node.rotation)}`,
      );
    }
  }
  for (const field of ["flipX", "flipY"]) {
    if (node[field] !== undefined && typeof node[field] !== "boolean") {
      fail("invalid_node_flip", `${nodePath}.${field} must be boolean; ${received(node[field])}`);
    }
  }
  if (node.visible !== undefined) {
    validateNodeVisibility(node.visible, `${nodePath}.visible`);
  }
  if (node.fillRule !== undefined) {
    if (node.type !== "PATH") fail("invalid_fill_rule", "Only paths have an SVG fill rule");
    validateNodeChange("fillRule", node.fillRule, nodeId);
  }
  if (node.type === "PATH" && node.children?.length) {
    fail("invalid_path_children", "Flattening a group must also remove its child nodes");
  }
  if (node["bool-type"] !== undefined) {
    if (node.type !== "GROUP" || node["masked-group"] || !node.children?.length) {
      fail("invalid_boolean_group", `${nodePath} needs a nonempty, unmasked group for a boolean operation`);
    }
    validateNodeChange("bool-type", node["bool-type"], nodeId);
  }
  for (const field of ["locked", "proportionLock"]) {
    if (node[field] !== undefined && typeof node[field] !== "boolean") {
      fail("invalid_node_boolean", `${nodePath}.${field} must be boolean; ${received(node[field])}`);
    }
  }
  for (const field of [
    "blend-mode",
    "grids",
    "hide-fill-on-export",
    "hide-in-viewer",
    "lint-ignore",
    "masked-group",
    "show-content",
    "token-values", "typography-overrides",
  ]) {
    if (node[field] !== undefined) {
      validateNodeChange(field, node[field], nodeId);
    }
  }
  if (node.cornerRadius !== undefined) {
    validateCornerRadius(node.cornerRadius, `${nodePath}.cornerRadius`);
  }
  if (node.fills !== undefined) {
    validateFills(node.fills, `${nodePath}.fills`);
  }
  if (node.strokes !== undefined) {
    validateStrokes(node.strokes, `${nodePath}.strokes`);
  }
  if (node.appliedTokens !== undefined) {
    validateAppliedTokens(node.appliedTokens, `${nodePath}.appliedTokens`);
  }
  if (node.touched !== undefined) {
    validateTouched(node.touched, `${nodePath}.touched`);
  }
  if (node.type === "TEXT") {
    if (typeof node.text !== "string") {
      fail("invalid_text_content", `${nodePath}.text must be a string; ${received(node.text)}`);
    }
    if (node.growType !== undefined && !TEXT_GROW_TYPES.has(node.growType)) {
      failEnum("invalid_text_grow_type", `${nodePath}.growType`, node.growType, [...TEXT_GROW_TYPES]);
    }
    if (node.textStyle !== undefined) {
      validateTextStyle(node.textStyle, `${nodePath}.textStyle`);
    }
    if (node.textBlocks !== undefined) {
      validateTextBlocks(node.textBlocks, node.text, `${nodePath}.textBlocks`);
    }
  } else if (
    node.text !== undefined ||
    node.textBlocks !== undefined ||
    node.growType !== undefined ||
    node.textStyle !== undefined
  ) {
    fail(
      "unexpected_text_attribute",
      `Only TEXT nodes can contain text attributes: ${nodeId}`,
    );
  }
}

export const TEXT_ATTRIBUTES = new Set(["growType", "text", "textBlocks", "textStyle"]);
export const COMPONENT_NODE_CHANGE_FIELDS = new Set([...NODE_CHANGE_FIELDS].filter((field) => field !== "type").concat("instance"));

// Variant nodes predate attribute validation: update-component-node stored
// null for a cleared field, and text attributes on non-TEXT nodes are
// ignored by projection. Validate only what projection and render read.
export function validateVariantNodeAttributes(node, nodeId, nodePath) {
  const read = Object.fromEntries(
    Object.entries(node).filter(
      ([field, value]) =>
        value !== null && (node.type === "TEXT" || !TEXT_ATTRIBUTES.has(field)),
    ),
  );
  validateNodeAttributes(read, nodeId, nodePath);
}

export function validatePresentation(screen, presentation, path) {
  requireRecord(
    presentation,
    "invalid_presentation",
    `${path} must contain an object`,
  );
  stableId(presentation.id, "pres_", "invalid_presentation_id", `${path}.id`);
  if (typeof presentation.name !== "string" || presentation.name.length === 0) {
    fail(
      "invalid_presentation_name",
      `${path}.name must be a non-empty string`,
    );
  }
  if (
    !isRecord(presentation.viewport) ||
    typeof presentation.viewport.width !== "number" ||
    !Number.isFinite(presentation.viewport.width) ||
    presentation.viewport.width <= 0 ||
    typeof presentation.viewport.height !== "number" ||
    !Number.isFinite(presentation.viewport.height) ||
    presentation.viewport.height <= 0
  ) {
    fail(
      "invalid_presentation_viewport",
      `${path}.viewport must contain positive finite width and height`,
    );
  }
  if (
    presentation.platform !== undefined &&
    (typeof presentation.platform !== "string" ||
      presentation.platform.length === 0)
  ) {
    fail("invalid_presentation_platform", `${path}.platform is invalid`);
  }
  for (const field of ["background", "pixel-grid-color"]) {
    if (
      presentation[field] !== undefined &&
      typeof presentation[field] !== "string"
    ) {
      fail("invalid_presentation_color", `${path}.${field} must be a string`);
    }
  }
  if (
    presentation["pixel-grid-opacity"] !== undefined &&
    (typeof presentation["pixel-grid-opacity"] !== "number" ||
      !Number.isFinite(presentation["pixel-grid-opacity"]) ||
      presentation["pixel-grid-opacity"] < 0 ||
      presentation["pixel-grid-opacity"] > 1)
  ) {
    fail(
      "invalid_presentation_opacity",
      `${path}.pixel-grid-opacity must be between zero and one`,
    );
  }
  const nodes = requireRecord(
    presentation.nodes,
    "invalid_presentation_nodes",
    `${path}.nodes must contain an object`,
  );
  let rootIds;
  if (presentation.rootIds === undefined) {
    if (typeof presentation.rootId !== "string") {
      fail("invalid_presentation_root", `${path}.rootId must be a string`);
    }
    rootIds = [presentation.rootId];
  } else {
    if (!Array.isArray(presentation.rootIds)) {
      fail("invalid_presentation_roots", `${path}.rootIds must be an array`);
    }
    if (presentation.rootIds.length === 1) {
      fail(
        "noncanonical_presentation_roots",
        `${path} must use rootId for a single root`,
      );
    }
    if (new Set(presentation.rootIds).size !== presentation.rootIds.length) {
      fail(
        "duplicate_presentation_root",
        `${path}.rootIds must not contain duplicates`,
      );
    }
    rootIds = presentation.rootIds;
    const expectedRootId = rootIds[0] ?? null;
    if (presentation.rootId !== expectedRootId) {
      fail(
        "presentation_root_mismatch",
        `${path}.rootId must identify the first rootId`,
      );
    }
  }
  for (const rootId of rootIds) {
    if (!isRecord(ownValue(nodes, rootId))) {
      fail(
        "missing_root_node",
        `Presentation root node does not exist: ${String(rootId)}`,
      );
    }
  }

  const parents = new Map();
  for (const [nodeId, value] of Object.entries(nodes)) {
    stableId(nodeId, "node_", "invalid_node_id", `${path}.nodes.${nodeId}`);
    const node = requireRecord(
      value,
      "invalid_node",
      `${path}.nodes.${nodeId} must contain an object`,
    );
    if (node.id !== nodeId)
      fail("node_id_mismatch", `Node key and id differ: ${nodeId}`);
    if (!NODE_TYPES.has(node.type))
      fail(
        "unsupported_node_type",
        `Unsupported node type ${JSON.stringify(node.type ?? null)} at ${nodeId}. ` +
          `Types: ${[...NODE_TYPES].join(", ")}`,
        { allowedValues: [...NODE_TYPES], nodeId, type: node.type },
      );
    validateNodeName(node.name, `${path}.nodes.${nodeId}.name`);
    for (const field of ["x", "y", "width", "height"])
      finiteNumber(node[field], `${path}.nodes.${nodeId}.${field}`);
    validateNodeAttributes(node, nodeId, `${path}.nodes.${nodeId}`);
    if (node.tokenBindings !== undefined) {
      validateTokenBindings(
        node.tokenBindings,
        `${path}.nodes.${nodeId}.tokenBindings`,
      );
    }
    for (const [field, prefix] of [
      ["componentId", "cmp_"],
      ["mediaRef", "media_"],
      ["sourceNodeId", "node_"],
    ]) {
      if (node[field] !== undefined) {
        if (
          (field === "componentId" || field === "mediaRef") &&
          isRecord(node[field])
        ) {
          validateAssetReference(
            node[field],
            `${path}.nodes.${nodeId}.${field}`,
            prefix,
          );
        } else {
          stableId(
            node[field],
            prefix,
            field === "componentId"
              ? "invalid_component_id"
              : field === "mediaRef"
                ? "invalid_media_id"
                : "invalid_node_id",
            `${path}.nodes.${nodeId}.${field}`,
          );
        }
      }
    }
    if (node.componentVariantId !== undefined) {
      stableId(
        node.componentVariantId,
        "var_",
        "invalid_variant_id",
        `${path}.nodes.${nodeId}.componentVariantId`,
      );
      if (node.type !== "INSTANCE" || node.componentId === undefined) {
        fail(
          "invalid_component_variant",
          `${path}.nodes.${nodeId}.componentVariantId requires an Instance`,
        );
      }
    }
    if (node.instance !== undefined) {
      if (node.type !== "INSTANCE" || node.componentId !== undefined) {
        fail(
          "invalid_component_instance",
          `${path}.nodes.${nodeId} cannot mix domain and located Component forms`,
        );
      }
      validateDomainInstance(node.instance, `${path}.nodes.${nodeId}.instance`);
    } else if (
      (node.type === "COMPONENT" || node.type === "INSTANCE") !==
      (node.componentId !== undefined)
    ) {
      fail(
        "invalid_component_node",
        node.type === "INSTANCE"
          ? `${path}.nodes.${nodeId} is an INSTANCE without instance: add ` +
              "instance:{component:{packageId, assetId:cmp_...}, variant:{axisId: value}}. " +
              "See: smallpen schema instance"
          : `${path}.nodes.${nodeId} must pair its component type and componentId`,
      );
    }
    if (
      node.type === "INSTANCE" &&
      node.instance === undefined &&
      node.sourceNodeId === undefined
    ) {
      fail(
        "missing_component_source",
        `${path}.nodes.${nodeId} must identify its sourceNodeId`,
      );
    }
    if ((node.type === "IMAGE") !== (node.mediaRef !== undefined)) {
      fail(
        "invalid_image_node",
        `${path}.nodes.${nodeId} must pair IMAGE type and mediaRef`,
      );
    }
    if (node.children !== undefined && !Array.isArray(node.children)) {
      fail(
        "invalid_node_children",
        `Node children must be an array: ${nodeId}`,
      );
    }
    for (const childId of node.children ?? []) {
      if (!isRecord(ownValue(nodes, childId)))
        fail("missing_child_node", `Node child does not exist: ${childId}`);
      if (parents.has(childId))
        fail(
          "multiple_node_parents",
          `Node has more than one parent: ${childId}`,
        );
      parents.set(childId, nodeId);
    }
  }
  for (const rootId of rootIds) {
    if (parents.has(rootId)) {
      fail(
        "root_node_has_parent",
        `Presentation root node has a parent: ${rootId}`,
      );
    }
  }

  // Every node has at most one parent and roots have none, so a walk from the
  // roots meets a node twice only through a cycle.
  const visited = new Set();
  for (const rootId of rootIds) {
    const stack = [[rootId, 1]];
    while (stack.length > 0) {
      const [nodeId, depth] = stack.pop();
      if (visited.has(nodeId))
        fail("node_cycle", `Node tree contains a cycle at: ${nodeId}`);
      if (depth > MAX_NODE_DEPTH) {
        fail(
          "node_tree_too_deep",
          `Node tree is deeper than ${MAX_NODE_DEPTH} levels at: ${nodeId}`,
          { maxDepth: MAX_NODE_DEPTH, nodeId },
        );
      }
      visited.add(nodeId);
      for (const childId of nodes[nodeId].children ?? []) {
        stack.push([childId, depth + 1]);
      }
    }
  }
  if (visited.size !== Object.keys(nodes).length) {
    fail(
      "orphan_node",
      `Presentation contains nodes outside its root tree: ${screen.id}`,
    );
  }
  validateInteractions(
    presentation.interactions,
    `${path}.interactions`,
    nodes,
  );
  validatePrototypeFlows(
    presentation.prototypeFlows,
    `${path}.prototypeFlows`,
    nodes,
  );
}

export function screenPresentation(
  snapshotEntries,
  manifest,
  screenId,
  presentationId,
) {
  const entry = manifest.entries.screens.find(
    (candidate) => snapshotEntries[candidate].id === screenId,
  );
  const screen = entry ? snapshotEntries[entry] : undefined;
  return screen?.presentations.find(({ id }) => id === presentationId);
}
