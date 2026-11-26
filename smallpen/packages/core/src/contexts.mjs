import { fail } from "./errors.mjs";
import { compareStrings, isRecord, isReservedKey } from "./internal.mjs";

function stringRecord(value, code, path) {
  if (!isRecord(value)) fail(code, `${path} must contain an object`, { path });
  for (const [key, child] of Object.entries(value)) {
    if (
      typeof key !== "string" ||
      key.length === 0 ||
      isReservedKey(key) ||
      typeof child !== "string" ||
      child.length === 0
    ) {
      fail(code, `${path} must map non-empty strings to non-empty strings`, {
        path,
      });
    }
  }
  return value;
}

export function combineContextAxes(product, foundation) {
  const axes = new Map(foundation?.domain?.contextAxes ?? []);
  for (const [axisId, axis] of product.domain.contextAxes) {
    if (axes.has(axisId)) {
      fail(
        "duplicate_workspace_context_axis",
        "Product cannot redefine a Foundation Context Axis",
        { axisId, path: `contexts.${axisId}` },
      );
    }
    axes.set(axisId, axis);
  }
  return axes;
}

export function resolveContext(product, foundation, selection = {}) {
  const axes = combineContextAxes(product, foundation);
  stringRecord(selection, "invalid_context_selection", "context");
  for (const [axisId, valueId] of Object.entries(selection)) {
    const axis = axes.get(axisId);
    if (!axis || !axis.values.some(({ id }) => id === valueId)) {
      fail(
        "invalid_context_selection",
        "Context selection references an unknown Axis or value",
        { axisId, path: `context.${axisId}`, valueId },
      );
    }
  }
  return Object.fromEntries(
    [...axes.values()]
      .sort((left, right) => compareStrings(left.id, right.id))
      .map((axis) => [axis.id, selection[axis.id] ?? axis.defaultValue]),
  );
}
