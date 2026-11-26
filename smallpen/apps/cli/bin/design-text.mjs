// Component summaries, outlines, wireframes and variant differences as text.

import { appliedTokenFields, asciiWireframe } from "@smallpen/core";
import { alphaText, instanceReference, readingOrder } from "./lib/design-helpers.mjs";

const CHANGE_LABELS = {
  cornerRadius: "radius",
  fills: "fill",
  height: "size",
  instance: "nested variant",
  strokes: "stroke",
  textBlocks: "text",
  tokenBindings: "token binding",
  visible: "visibility",
  width: "size",
  x: "position",
  y: "position",
};

function variantPositions(variant) {
  const nodes = new Map();
  const visit = (id, position) => {
    const node = variant.nodes[id];
    if (!node) return;
    nodes.set(position, node);
    for (const [index, childId] of (node.children ?? []).entries())
      visit(childId, `${position}/${index}`);
  };
  visit(variant.rootId, "root");
  return nodes;
}

// What one variant changes against another: node name -> change labels.
function variantChanges(left, right, changes = new Map()) {
  const add = (name, label) => {
    if (!changes.has(name)) changes.set(name, new Set());
    changes.get(name).add(label);
  };
  const a = variantPositions(left);
  const b = variantPositions(right);
  for (const position of new Set([...a.keys(), ...b.keys()])) {
    const before = a.get(position);
    const after = b.get(position);
    const name = (after ?? before).name;
    if (!before || !after) {
      add(name, before ? "removed" : "added");
      continue;
    }
    for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (["id", "name", "children", "sourceNodeId", "touched"].includes(field)) continue;
      if (JSON.stringify(before[field]) === JSON.stringify(after[field])) continue;
      // A nested copy says what changed in it: its variant, its overrides
      // (texts and styles), or the component it places.
      if (field === "instance") {
        const from = before.instance ?? {}, to = after.instance ?? {};
        if (JSON.stringify(from.component) !== JSON.stringify(to.component)) add(name, "component");
        if (JSON.stringify(from.variant) !== JSON.stringify(to.variant)) add(name, "nested variant");
        if (JSON.stringify(from.overrides ?? {}) !== JSON.stringify(to.overrides ?? {})) add(name, "copy overrides");
        continue;
      }
      add(name, CHANGE_LABELS[field] ?? field);
    }
  }
  return changes;
}

// "Node: a, b" lines; a rebinding that also changes the value says nothing more.
function changeLines(changes) {
  return [...changes].map(([name, labels]) => {
    const shown = [...labels].filter((label) =>
      label !== "token binding" || labels.size === 1);
    return `${name}: ${shown.join(", ")}`;
  });
}

export function axisLabel(axis, value) {
  return `${axis.name}: ${axis.labels?.[value] ?? value}`;
}

// names: {token(reference) -> path, component(reference) -> name}, so the
// summary reads by name once IDs are left out of the reply.
export function componentSummary(component, names = {}) {
  const variants = component.variants;
  const first = variants[0];
  const tokens = new Map(),
    nested = new Map(),
    differences = new Set();
  const baseline = variantPositions(first);
  for (const variant of variants)
    for (const [position, node] of variantPositions(variant)) {
      const base = baseline.get(position);
      for (const field of new Set([...Object.keys(node), ...Object.keys(base ?? {})]))
        if (!["id", "name", "children"].includes(field) &&
            JSON.stringify(node[field]) !== JSON.stringify(base?.[field]))
          differences.add(field);
      if ((node.children ?? []).length !== (base?.children ?? []).length) differences.add("children");
      for (const reference of Object.values(node.tokenBindings ?? {}))
        tokens.set(JSON.stringify(reference), reference);
      if (node.instance)
        nested.set(JSON.stringify(node.instance.component), node.instance.component);
    }
  // Each property: what changes between variants that differ only in it.
  const axes = (component.axes ?? []).map((axis) => {
    const changes = new Map();
    let pairs = 0;
    for (const left of variants) {
      for (const right of variants) {
        if (pairs >= 24) break;
        if (left === right) continue;
        const only = (component.axes ?? []).every((other) =>
          other.id === axis.id
            ? left.selection?.[other.id] !== right.selection?.[other.id]
            : left.selection?.[other.id] === right.selection?.[other.id]);
        if (!only || left.selection?.[axis.id] !== first.selection?.[axis.id]) continue;
        pairs += 1;
        variantChanges(left, right, changes);
      }
    }
    const used = [...new Set(variants.map((variant) => variant.selection?.[axis.id]))]
      .filter((value) => value !== undefined);
    const values = (axis.domain ?? used).filter((value) => used.includes(value));
    const lines = changeLines(changes);
    return {
      id: axis.id,
      name: axis.name,
      values: values.map((value) => axis.labels?.[value] ?? value),
      changes: lines.slice(0, 6),
      ...(lines.length > 6 ? { moreChanges: lines.length - 6 } : {}),
    };
  });
  return {
    id: component.id,
    name: component.name,
    variantCount: variants.length,
    mainVariant: {
      id: first.id,
      selection: (component.axes ?? []).map((axis) => axisLabel(axis, first.selection?.[axis.id])),
    },
    axes,
    // Raw fields any variant changes against the main one.
    differences: [...differences].sort(),
    tokenBindings: [...tokens.values()].map((reference) => ({ ...reference, ...(names.token?.(reference) ? { path: names.token(reference) } : {}) })),
    nestedComponents: [...nested.values()].map((reference) => ({ ...reference, ...(names.component?.(reference) ? { name: names.component(reference) } : {}) })),
  };
}

// Readable header lines for a component summary.
// heading names what the structure below shows; by default the main variant.
export function componentSummaryText(summary, components, heading = "Main variant structure:") {
  const lines = [
    `${summary.name} · component · ${summary.variantCount} variant${summary.variantCount === 1 ? "" : "s"}${summary.mainVariant.selection.length ? ` · main: ${summary.mainVariant.selection.join("; ")}` : ""}`,
  ];
  for (const axis of summary.axes) {
    lines.push(`  ${axis.name}: ${axis.values.join(" / ")}${axis.changes.length ? ` → changes ${axis.changes.join("; ")}${axis.moreChanges ? `; +${axis.moreChanges} more` : ""}` : " → no visible change"}`);
  }
  if (summary.nestedComponents.length) {
    lines.push(`  nested: ${summary.nestedComponents.map((reference) => components?.(reference)?.name ?? reference.assetId).join(", ")}`);
  }
  lines.push(heading);
  return lines.join("\n");
}

// Texts in the order a flex line reads them.
function descendantTexts(node, projection) {
  if (!node.visible) return [];
  const children = readingOrder(projection?.nodes?.[node.id], node.children ?? [], { grid: false });
  return [node.text, ...children.flatMap((child) => descendantTexts(child, projection))].filter(
    Boolean,
  );
}

// Quoted; a long text says how much the outline left out, so a cut here is
// not read as text the design clips.
function shortText(texts, limit = 60) {
  const text = texts.join(" / ");
  return text.length > limit ? `"${text.slice(0, limit - 1)}…" (+${text.length - limit + 1} chars)` : `"${text}"`;
}

// Visual values written as literals: the places a Token could be bound.
function literalFields(raw) {
  // Applied Token names from older App edits bind as well.
  const applied = appliedTokenFields(raw.appliedTokens);
  const bound = (...fields) => fields.some((field) => raw.tokenBindings?.[field] || applied[field]);
  const literal = [];
  if (raw.fills?.length && !bound("fill", "fills.0")) literal.push("fill");
  if (raw.strokes?.length && !bound("stroke", "strokes.0")) literal.push("stroke");
  if (raw.cornerRadius && !bound("cornerRadius", "radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft")) literal.push("radius");
  if (raw.shadow && (!Array.isArray(raw.shadow) || raw.shadow.length) && !bound("shadow")) literal.push("shadow");
  if (raw.type === "TEXT" && raw.textStyle && !bound("typography", "fontSize", "fontFamily", "fontWeight", "lineHeight", "letterSpacing")) literal.push("type");
  return literal;
}

// Effects kept but not drawn (the App's eye button on a stroke, shadow or
// blur), so the outline does not read as if they show.
function hiddenEffects(raw) {
  const list = (value) => (Array.isArray(value) ? value : value ? [value] : []);
  const hidden = [];
  if (list(raw.strokes).some((stroke) => stroke?.hidden === true)) hidden.push("stroke");
  if (list(raw.shadow).some((layer) => layer?.hidden === true)) hidden.push("shadow");
  if (raw.blur?.hidden === true) hidden.push("blur");
  if (raw.backgroundBlur?.hidden === true) hidden.push("backdrop blur");
  return hidden;
}

// An instance's variant as "Property: value" pairs, in property order.
function variantPairs(selection, set) {
  if (!selection) return [];
  const axes = set?.axes ?? [];
  const known = axes.filter((axis) => selection[axis.id] !== undefined)
    .map((axis) => [axis.id, axisLabel(axis, selection[axis.id])]);
  const rest = Object.entries(selection)
    .filter(([id]) => !axes.some((axis) => axis.id === id))
    .map(([id, value]) => [id, `${id}: ${value}`]);
  return [...known, ...rest];
}

// One line per meaningful element: what it is, its size and layout, its
// text, and any visual values left as literals. Component internals are
// folded; adjacent copies of one component share a line that lists only
// what differs between them.
// Node IDs show only with full: agents read and edit by name.
export function outlineTree(tree, projection, { full = false, components, ids = full } = {}) {
  const lines = [];
  const dimension = value => Number.isFinite(value) ? Math.round(value) : "?";
  const size = (node) => `${dimension(node.bounds?.width)}×${dimension(node.bounds?.height)}`;
  const describe = (node) => {
    const raw = projection.nodes[node.id];
    const reference = instanceReference(node, projection);
    if (reference) {
      const set = components?.(reference);
      return { reference, set, pairs: variantPairs(node.variant ?? raw.instance?.variant, set) };
    }
    return { reference: null };
  };
  const label = (node) => {
    const raw = projection.nodes[node.id];
    const { reference, set, pairs } = describe(node);
    if (reference) {
      const texts = descendantTexts(node, projection);
      // The element's own name first when it is not the component's, so
      // --element finds it: "Save button: Button (Style=primary)".
      const own = node.name && set?.name && node.name.trim().toLowerCase() !== set.name.trim().toLowerCase() ? `${node.name}: ` : "";
      return `${own}${set?.name ?? reference.assetId}${pairs.length ? ` (${pairs.map(([, text]) => text).join("; ")})` : ""}${texts.length ? ` ${shortText(texts)}` : ""} · ${size(node)}${ids ? ` #${node.id}` : ""}`;
    }
    const children = node.children.filter(({ visible }) => visible).length;
    // Hidden children are left out of the outline; say how many.
    const hiddenChildren = node.children.length - children;
    const more = hiddenChildren ? `, ${hiddenChildren} hidden` : "";
    const layout = raw.layout === "flex"
      ? ` · ${raw["layout-flex-dir"]?.startsWith("column") ? "column" : "row"} layout (${children}${more})`
      : raw.layout
        ? ` · ${raw.layout} layout (${children}${more})`
        : (children || hiddenChildren) && node.type !== "TEXT"
          ? ` · ${children} item${children === 1 ? "" : "s"}${hiddenChildren ? ` (+${hiddenChildren} hidden)` : ""}`
          : "";
    const literal = literalFields(raw);
    const hidden = hiddenEffects(raw);
    const type = raw["masked-group"] === true ? "MASK" : node.type;
    return `${node.name} · ${type} ${size(node)}${layout}${node.text ? ` ${shortText([node.text])}` : ""}${literal.length ? ` · literal ${literal.join(",")}` : ""}${hidden.length ? ` · hidden ${hidden.join(",")}` : ""}${ids ? ` #${node.id}` : ""}`;
  };
  const visit = (node, depth) => {
    if (!node.visible) return;
    const raw = projection.nodes[node.id];
    if (!full && raw.designSystem?.role === "decoration") return;
    lines.push(`${"  ".repeat(depth)}${label(node)}`);
    if (!full && node !== tree.root && instanceReference(node, projection))
      return;
    const children = readingOrder(raw, node.children.filter(({ visible }) => visible));
    for (let i = 0; i < children.length;) {
      const child = children[i];
      const ref = instanceReference(child, projection);
      let end = i + 1;
      if (!full && ref)
        while (
          end < children.length &&
          JSON.stringify(instanceReference(children[end], projection)) ===
            JSON.stringify(ref)
        )
          end++;
      if (end - i > 1) {
        const group = children.slice(i, end).map((item) => ({ item, ...describe(item) }));
        // Variant pairs every copy shares are written once.
        const shared = group[0].pairs.filter(([id, text]) =>
          group.every(({ pairs }) => pairs.some(([other, value]) => other === id && value === text)));
        const sizes = new Set(group.map(({ item }) => size(item)));
        const items = group.map(({ item, pairs }) => {
          const own = pairs.filter(([id]) => !shared.some(([other]) => other === id)).map(([, text]) => text);
          const texts = descendantTexts(item, projection);
          // Without IDs a copy is named, so --element can find it.
          const shown = ids
            ? (texts.length ? shortText(texts, 48) : item.name)
            : `${item.name}${texts.length ? ` ${shortText(texts, 48)}` : ""}`;
          return `${shown}${own.length ? ` (${own.join("; ")})` : ""}${sizes.size > 1 ? ` ${size(item)}` : ""}${ids ? ` #${item.id}` : ""}`;
        });
        lines.push(
          `${"  ".repeat(depth + 1)}${group[0].set?.name ?? ref.assetId} ×${end - i}${shared.length ? ` (${shared.map(([, text]) => text).join("; ")})` : ""}${sizes.size === 1 ? ` · ${[...sizes][0]}` : ""}: ${items.join("; ")}`,
        );
      } else visit(child, depth + 1);
      i = end;
    }
  };
  visit(tree.root, 0);
  return lines.join("\n");
}

export function localWireframe(design, { full = false } = {}) {
  const collapse = (node) => ({
    ...node,
    children:
      !full &&
      node !== design.tree.root &&
      instanceReference(node, design.projection)
        ? []
        : node.children.filter(({ visible }) => design.layoutSnapshot || visible).map(collapse),
  });
  if (design.layoutSnapshot) {
    const snapshot = design.layoutSnapshot;
    const header = `Geometry: ${snapshot.status} · renderer: ${snapshot.renderer} · revision: ${snapshot.revision}\nSnapshot: ${snapshot.id}\nWireframe: spatial orientation only; use spec for constraints and PNG for appearance.\n`;
    const unknown = Object.entries(snapshot.nodes).filter(([, value]) => !value.bounds);
    if (unknown.length)
      return `${header}No spatial drawing: native geometry is incomplete.\n${unknown.map(([id, value]) => `${design.projection.nodes[id]?.name ?? "Element"}: x=? y=? width=? height=? · partial (${value.reason})`).join("\n")}`;
    return header + asciiWireframe({ ...design.tree, root: collapse(design.tree.root) })
      .replace("view --as text lists exact sizes", "view --as spec lists native bounds and authored constraints");
  }
  return asciiWireframe({ ...design.tree, root: collapse(design.tree.root) });
}

// What each variant changes against the first, by part, with values and
// the Tokens behind them: "Style: secondary — Button fill #e7e0ec
// {color-surface-variant}; Label fill #6750a4 {color-primary}".
export function variantDifferences(set, tokenPath) {
  const main = set.variants[0];
  const pathsOf = (variant) => {
    const paths = new Map();
    const visit = (id, path) => {
      const node = variant.nodes[id];
      if (!node) return;
      paths.set(path, node);
      for (const child of node.children ?? []) visit(child, path ? `${path} / ${variant.nodes[child]?.name}` : variant.nodes[child]?.name ?? "");
    };
    visit(variant.rootId, "");
    return paths;
  };
  const token = (node, ...keys) => {
    const reference = keys.map((key) => node.tokenBindings?.[key]).find(Boolean);
    const path = reference && tokenPath(reference);
    return path ? ` {${path}}` : "";
  };
  const paint = (list) => {
    const first = Array.isArray(list) ? list.find((item) => !item.hidden) : undefined;
    if (!first) return "none";
    return `${first.color ?? first.type}${alphaText(first.opacity)}`;
  };
  const fields = [
    ["fill", (node) => `${paint(node.fills)}${token(node, "fill", "fills.0")}`],
    ["stroke", (node) => `${node.strokes?.length ? `${node.strokes[0].width ?? 1}px ${paint(node.strokes)}` : "none"}${token(node, "stroke", "strokes.0")}`],
    ["opacity", (node) => `${node.opacity ?? 1}${token(node, "opacity")}`],
    ["visible", (node) => (node.visible === false ? "hidden" : "shown")],
    ["text", (node) => (node.type === "TEXT" ? `"${String(node.text ?? "").slice(0, 40)}"${token(node, "text")}` : "")],
    ["font", (node) => (node.textStyle ? `${node.textStyle.fontWeight ?? ""} ${node.textStyle.fontSize ?? ""}px${token(node, "typography")}`.trim() : "")],
    ["size", (node) => `${Math.round(node.width ?? 0)}×${Math.round(node.height ?? 0)}`],
    ["radius", (node) => `${JSON.stringify(node.cornerRadius ?? 0)}${token(node, "cornerRadius")}`],
    ["position", (node) => `${Math.round(node.x ?? 0)},${Math.round(node.y ?? 0)}`],
  ];
  const label = (variant) => set.axes.map((axis) => `${axis.name}: ${variant.selection?.[axis.id]}`).join("; ");
  const base = pathsOf(main);
  const lines = [`Variants: what each changes against ${label(main)}`];
  for (const variant of set.variants.slice(1)) {
    const parts = [];
    for (const [path, node] of pathsOf(variant)) {
      const before = base.get(path);
      const name = path || set.name;
      if (!before) {
        parts.push(`${name} added`);
        continue;
      }
      const changed = fields.filter(([, show]) => show(node) !== show(before)).map(([field, show]) => `${field} ${show(node)}`);
      if (changed.length) parts.push(`${name} ${changed.join(", ")}`);
    }
    lines.push(`  ${label(variant)} — ${parts.join("; ") || "same as the first"}`);
  }
  return lines.join("\n");
}
