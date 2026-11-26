import {
  createSemanticTree,
  defaultTokenThemeIds,
  elementPath,
  listTokenThemes,
  layoutProjectionDiagnostics,
  projectComponentVariant,
  projectDesignView,
  resolveContext,
  resolveDesignView,
  resolveEffectiveToken,
  SmallPenError,
  tokenLibraryOf,
} from "@smallpen/core";
import { inspectProjection, layoutSizingRules } from "@smallpen/local-package";
import { axisLabel, componentSummary } from "./design-text.mjs";
import { instanceReference, packageOwners, screenById } from "./lib/design-helpers.mjs";

export {
  axisLabel,
  componentSummary,
  componentSummaryText,
  localWireframe,
  outlineTree,
  variantDifferences,
} from "./design-text.mjs";

export async function resolveDesignLayout(workspace, design, options = {}) {
  if (design.layoutSnapshot && (!options.raster || design.render?.bytes?.length)) return design;
  const result = await inspectProjection(workspace.product, design.renderProjection ?? design.projection, {
    ...workspace, ...options, selection: design.selection, nodeId: design.tree.root.id,
  });
  const tree = structuredClone(design.tree);
  const update = node => {
    node.bounds = result.snapshot.nodes[node.id]?.bounds ?? null;
    node.visible = result.snapshot.nodes[node.id]?.visible ?? node.visible;
    node.children.forEach(update);
  };
  update(tree.root);
  const nodes = Object.fromEntries(Object.entries(design.projection.nodes).map(([id, node]) => {
    const bounds = result.snapshot.nodes[id]?.layoutBox;
    return [id, bounds ? { ...node, width: bounds.width, height: bounds.height } : node];
  }));
  const relevant = new Set([...Object.keys(design.projection.nodes), ...(design.ancestors ?? []).map(node => node.id)]);
  const imported = [...new Set(packageOwners(workspace).flatMap(owner => owner.manifest.entries.assets.flatMap(entry =>
      (owner.entries[entry].fonts ?? []).map(font => font.family))))].sort();
  const snapshot = { ...result.snapshot, diagnostics: result.snapshot.diagnostics.filter(issue =>
    !issue.nodeId || relevant.has(issue.nodeId)).map(issue => {
      if (issue.code !== "font_render_fallback") return issue;
      const requestedFont = issue.details.requestedFont;
      const availableFonts = ["Source Sans Pro (bundled)", ...imported.map(name => `${name} (imported)`)];
      return { ...issue, requestedFont, availableFonts,
        message: `${issue.message}. Available fonts: ${availableFonts.join(", ")}. Put a ${requestedFont} TTF, OTF or WOFF file in assets/fonts/ and declare it with @font-face in tokens.css, or use an available family.`,
        nextOperations: [{ operation: "smallpen.help", argv: ["help", "rules", "format"] }],
      };
    }) };
  return {
    ...design, tree, ancestors: design.ancestors ?? [], authoredProjection: design.authoredProjection ?? design.projection,
    projection: { ...design.projection, nodes,
      diagnostics: snapshot.diagnostics },
    layoutSnapshot: snapshot, render: result.render,
  };
}

export function themeSettings(workspace, { full = false } = {}) {
  const { product, foundation } = workspace;
  const themes = listTokenThemes(product, foundation);
  const defaults = new Map(
    [
      product,
      ...(foundation && foundation !== product ? [foundation] : []),
    ].map((snapshot) => [
      snapshot.manifest.packageId,
      defaultTokenThemeIds(tokenLibraryOf(snapshot)),
    ]),
  );
  const groups = [...new Set(themes.map(({ group }) => group))].map((name) => {
    const options = themes
      .filter(({ group }) => group === name)
      .map(({ setIds, sets, ...theme }) => ({
        ...theme,
        // Which token Sets an option activates is storage; --full shows it.
        ...(full ? { setIds, sets } : {}),
        default: defaults.get(theme.packageId)?.includes(theme.id) ?? false,
      }));
    // Agents name options as Group/Option; IDs and Sets need --full.
    if (!full)
      return {
        name,
        default: options.find((option) => option.default)?.path,
        selected: options.find(({ active }) => active)?.path,
        options: options.map(({ path }) => path),
      };
    return {
      name,
      default: options.find((option) => option.default),
      selected: options.find(({ active }) => active)?.path,
      options,
    };
  });
  return {
    groups,
    selection: {
      themes: themes.filter(({ active }) => active).map(({ path }) => path),
    },
    ...(full && workspace.appSelection
      ? { appSelection: workspace.appSelection }
      : {}),
  };
}

// Component Sets by reference, across the Product, Foundation and libraries.
export function componentLookup(workspace) {
  const sets = new Map();
  for (const snapshot of packageOwners(workspace))
    for (const set of snapshot.domain.componentSets.values()) {
      sets.set(`${snapshot.manifest.packageId}\0${set.id}`, set);
      if (!sets.has(set.id)) sets.set(set.id, set);
    }
  return (reference) =>
    reference
      ? (reference.packageId ? sets.get(`${reference.packageId}\0${reference.assetId}`) : sets.get(reference.assetId))
      : undefined;
}

export function selectedDesign(workspace, selector, target = {}) {
  const { product, foundation, libraries = [] } = workspace;
  const options = { foundation, libraries };
  let projection, selection, component;
  if (target.componentId) {
    const owners = [...new Set([product, foundation, ...libraries])].filter(
      (snapshot) =>
        snapshot?.domain.componentSets.has(target.componentId) &&
        (!target.packageId || target.packageId === snapshot.manifest.packageId),
    );
    if (owners.length > 1)
      throw new SmallPenError(
        "ambiguous_component",
        "Component ID exists in several owners; pass --package-id",
        { packageIds: owners.map((snapshot) => snapshot.manifest.packageId) },
      );
    const owner = owners[0];
    const set = owner?.domain.componentSets.get(target.componentId);
    if (!set)
      throw new SmallPenError(
        "missing_component",
        `No Component Set ${target.componentId}; use search-components to find its owning package`,
      );
    const variant = target.variantId
      ? set.variants.find(({ id }) => id === target.variantId)
      : set.variants[0];
    if (!variant)
      throw new SmallPenError(
        "missing_variant",
        `No variant ${target.variantId}`,
        { validVariantIds: set.variants.map(({ id }) => id) },
      );
    const context = resolveContext(product, foundation, selector.context ?? {});
    const nodes = projectComponentVariant(product, variant, {
      ...options,
      owner,
      context,
    });
    projection = {
      nodes,
      rootId: variant.rootId,
      context,
      diagnostics: layoutProjectionDiagnostics(nodes),
    };
    selection = {
      componentId: set.id,
      variantId: variant.id,
      packageId: owner.manifest.packageId,
      context,
    };
    const known = packageOwners(workspace);
    const ownerOf = (reference) => known.find((snapshot) => snapshot.manifest.packageId === reference?.packageId);
    component = componentSummary(set, {
      token: (reference) => ownerOf(reference)?.domain.tokens.get(reference.assetId)?.path,
      component: (reference) => ownerOf(reference)?.domain.componentSets.get(reference.assetId)?.name,
    });
  } else {
    const resolved = resolveDesignView(product, {
      ...options,
      selector: { ...selector, viewFormat: "semantic" },
    });
    projection = projectDesignView(product, resolved, options);
    const { viewFormat: _format, ...resolvedSelection } = resolved.selection;
    selection = resolvedSelection;
  }
  const wholeTree = createSemanticTree(product, projection);
  const renderProjection = projection;
  let ancestors = [];
  const find = (node, parents = []) => {
    if (node.id === target.nodeId) {
      ancestors = parents;
      return node;
    }
    for (const child of node.children ?? []) {
      const found = find(child, [...parents, projection.nodes[node.id]]);
      if (found) return found;
    }
  };
  let root = target.nodeId ? find(wholeTree.root) : wholeTree.root;
  if (!root)
    throw new SmallPenError(
      "missing_node",
      `Projected Node not found: ${target.nodeId}`,
    );
  if (ancestors.some((node) => node.visible === false))
    root = { ...root, visible: false };
  if (target.nodeId) {
    const nodes = {};
    const visit = (node) => {
      nodes[node.id] = projection.nodes[node.id];
      for (const child of node.children) visit(child);
    };
    visit(root);
    const relevant = new Set([
      ...Object.keys(nodes),
      ...ancestors.map((node) => node.id),
    ]);
    projection = {
      ...projection,
      nodes,
      rootId: root.id,
      diagnostics: (projection.diagnostics ?? []).filter(
        (diagnostic) => !diagnostic.nodeId || relevant.has(diagnostic.nodeId),
      ),
    };
    selection = { ...selection, nodeId: target.nodeId };
  }
  const references = new Map();
  for (const node of Object.values(projection.nodes))
    for (const reference of Object.values(node.tokenBindings ?? {}))
      references.set(JSON.stringify(reference), reference);
  const tokenSources = [...references.values()].map((reference) => {
    const resolved = resolveEffectiveToken(product, reference, {
      ...options,
      context: selection.context,
    });
    return {
      reference,
      path: resolved.token.path,
      value: resolved.value,
      sourcePackageId: resolved.sourcePackageId,
      sourceTokenId: resolved.sourceTokenId,
    };
  });
  const origin = renderProjection.nodes[renderProjection.rootId];
  const crop = target.nodeId
    ? {
        x: root.bounds.x - origin.x,
        y: root.bounds.y - origin.y,
        width: root.bounds.width,
        height: root.bounds.height,
      }
    : undefined;
  return {
    projection,
    renderProjection,
    crop,
    ancestors,
    tree: { ...wholeTree, root },
    tokenSources,
    selection: { ...selection, ...themeSettings(workspace).selection },
    ...(component ? { component } : {}),
  };
}

function solidColor(node) {
  if ((node.opacity ?? 1) !== 1 || node.fills?.length !== 1) return undefined;
  const paint = node.fills[0];
  if (
    paint.type !== "solid" ||
    (paint.opacity ?? 1) !== 1 ||
    !/^#[0-9a-f]{6}$/i.test(paint.color ?? "")
  )
    return undefined;
  return [1, 3, 5].map(
    (offset) => parseInt(paint.color.slice(offset, offset + 2), 16) / 255,
  );
}
const luminance = (rgb) =>
  rgb
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (left, right) => {
  const a = luminance(left), b = luminance(right);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

const PLATFORM_AXIS = /^(platform|viewport|device)$/i;

// Reminders, not issues: a Presentation for one platform checked without
// that platform's theme option, or using another platform's variant. The
// caller decides; nothing is stored.
export function platformHints(workspace, design) {
  const { product, foundation } = workspace;
  const selection = design.selection ?? {};
  if (!selection.screenId) return [];
  const screen = screenById(product, selection.screenId);
  const presentation = screen?.presentations?.find(({ id }) => id === selection.presentationId);
  const contextPlatform = Object.entries(selection.context ?? {})
    .find(([axis]) => /platform|viewport|device/i.test(axis))?.[1];
  const platform = String(presentation?.platform ?? contextPlatform ?? "").toLowerCase();
  if (!platform) return [];
  const hints = [];
  const chosen = new Set(selection.themes ?? []);
  const option = listTokenThemes(product, foundation)
    .find((theme) => theme.name.toLowerCase() === platform && !chosen.has(theme.path));
  if (option)
    hints.push({
      code: "platform_theme_available",
      message: `This Presentation is ${platform}; theme option ${option.path} exists but is not selected. Pass --theme ${option.path} to check its values.`,
      theme: option.path,
    });
  const components = componentLookup(workspace);
  const visit = (node, path) => {
    if (!node.visible) return;
    const raw = design.projection.nodes[node.id];
    const here = node === design.tree.root ? path : [...path, node.name];
    const reference = instanceReference(node, design.projection);
    if (reference && node !== design.tree.root) {
      const set = components(reference);
      const axis = set?.axes?.find((candidate) => PLATFORM_AXIS.test(candidate.name));
      const value = axis ? (node.variant ?? raw.instance?.variant)?.[axis.id] : undefined;
      const match = axis?.domain?.find((candidate) => String(candidate).toLowerCase() === platform);
      if (value !== undefined && match !== undefined && String(value).toLowerCase() !== platform)
        hints.push({
          code: "platform_variant_mismatch",
          nodeId: node.id,
          where: here.join(" › "),
          message: `A ${platform} Presentation uses ${axisLabel(axis, value)} of ${set.name}; ${axisLabel(axis, match)} exists.`,
        });
      return;
    }
    for (const child of node.children) visit(child, here);
  };
  visit(design.tree.root, []);
  return hints;
}

const SIZING = { width: "layout-item-h-sizing", height: "layout-item-v-sizing" };
const LIMITS = { minWidth: "layout-item-min-w", maxWidth: "layout-item-max-w", minHeight: "layout-item-min-h", maxHeight: "layout-item-max-h" };
const layoutContainer = (node) => node?.layout === "flex" || node?.layout === "grid";

// Stored sizes the App cannot set: hug on an element without a row or
// column layout, fill without a layout parent, min / max on an axis that
// does not fill, and a container that hugs what a child fills (the App's
// own rule, fixSizing, would make it fixed). Hidden elements and elements
// inside copies count too: a copy may show what its component hides, and
// repeats inside copies are reported once, against the component.
function appLayoutIssues(nodes, fixSizing) {
  const issues = [];
  const own = Object.keys(nodes);
  const parentOf = new Map();
  for (const [id, node] of Object.entries(nodes)) for (const child of node.children ?? []) parentOf.set(child, id);
  const add = (nodeId, message, detail) => issues.push({ code: "layout_not_in_app", severity: "error", check: "app-layout", nodeId, message, ...detail });
  for (const id of own) {
    const node = nodes[id], parent = nodes[parentOf.get(id)];
    for (const [axis, field] of Object.entries(SIZING)) {
      if (node[field] === "auto" && !layoutContainer(node))
        add(id, node.type === "TEXT"
          ? `${node.name}: a text cannot hug its ${axis} in the App; it hugs by ${axis === "width" ? "auto width" : "auto height"}. Run project repair --action text-sizing to store every such text the App's way (nothing moves)`
          : `${node.name} hugs its ${axis} without a row or column layout; the App offers hug only to such containers. Give it a ${axis} or a layout`, { field: axis });
      if (node[field] === "fill" && parent && !layoutContainer(parent))
        add(id, `${node.name} fills its ${axis} but ${parent.name} has no row or column layout; the App offers fill only inside one. Give it a ${axis} or give ${parent.name} a layout`, { field: axis });
    }
    for (const [name, field] of Object.entries(LIMITS)) {
      const axis = name.endsWith("Width") ? "width" : "height";
      if (node[field] !== undefined && node[field] !== null && node[SIZING[axis]] !== "fill")
        add(id, `${node.name} has ${name} ${node[field]} but its ${axis} does not fill; the App sets min and max sizes only on an axis that fills. Set ${axis} to fill or ${name}=null`, { field: name });
    }
  }
  const containers = own.filter((id) => nodes[id].layout === "flex");
  const changes = containers.length ? fixSizing({ nodes, parents: containers, children: [] }) : {};
  for (const [id, fields] of Object.entries(changes)) {
    if (!own.includes(id)) continue;
    for (const [field, axis] of [["layout-item-h-sizing", "width"], ["layout-item-v-sizing", "height"]]) {
      if (!fields[field]) continue;
      const fillers = (nodes[id].children ?? []).filter((child) => nodes[child]?.[field] === "fill");
      const filling = fillers.map((child) => nodes[child].name);
      add(id, `${nodes[id].name} hugs its ${axis} while ${filling.join(", ")} fill${filling.length === 1 ? "s" : ""} it; the App makes such a container fixed, and the filling element shrinks to nothing when drawn. Give ${nodes[id].name} a ${axis}, or let ${filling.join(", ")} hug`, { field: axis });
    }
  }
  return issues;
}

export async function validateDesign(workspace, design) {
  design = await resolveDesignLayout(workspace, design);
  if (design.layoutSnapshot.status !== "resolved") {
    const issues = design.layoutSnapshot.diagnostics.map(issue => ({ ...issue, severity: "warning" }));
    const visibleCount = node => node.visible ? 1 + node.children.reduce((sum, child) => sum + visibleCount(child), 0) : 0;
    return {
      issues, issueCount: issues.length,
      coverage: { complete: false, nodeCount: Object.keys(design.projection.nodes).length,
        visibleNodeCount: visibleCount(design.tree.root), checks: [], skipped: [{ check: "native-layout",
          reason: "Actual geometry is incomplete; seed bounds are not checked" }] },
    };
  }
  const issues = (design.projection.diagnostics ?? []).map((diagnostic) => ({
      ...diagnostic,
      severity: "warning",
    })),
    skipped = [];
  for (const diagnostic of design.projection.diagnostics ?? [])
    if (diagnostic.code === "layout_projection_partial")
      skipped.push({ check: "layout-reflow", ...diagnostic });
  const nodes = design.projection.nodes;
  const visibleIds = new Set();
  const visible = (node) => {
    if (!node.visible) return;
    visibleIds.add(node.id);
    for (const child of node.children) visible(child);
  };
  visible(design.tree.root);
  if (!visibleIds.size)
    skipped.push({
      check: "visual",
      reason: "The selected node is hidden by itself or an ancestor",
    });
  const metrics = {
    items: design.render.textMetrics.filter(item => visibleIds.has(item.nodeId)),
    diagnostics: design.layoutSnapshot.diagnostics,
  };
  for (const item of metrics.items) {
    const node = nodes[item.nodeId];
    if (item.missingGlyphs.length) {
      skipped.push({
        check: "text-fit",
        nodeId: node.id,
        reason: "missing-glyphs",
        codepoints: item.missingGlyphs.map(
          (char) => `U+${char.codePointAt(0).toString(16)}`,
        ),
      });
      // Text in another language often needs another font; without one the
      // PNG and text checks cannot see it.
      issues.push({
        code: "text_missing_glyphs",
        severity: "warning",
        nodeId: node.id,
        message: `The font has no glyphs for ${[...new Set(item.missingGlyphs)].slice(0, 6).join(" ")}; put a font that covers this language in assets/fonts/, declare it with @font-face in tokens.css and use it in the text style`,
      });
    } else if (
      // Sub-pixel line-height rounding is not an overflow; a clipped word
      // or an extra line is.
      (item.growType !== "auto-width" &&
        item.width > node.width + Math.max(1, node.width * 0.02)) ||
      (!["auto-width", "auto-height"].includes(item.growType) &&
        item.height > node.height + Math.max(1.5, node.height * 0.08))
    ) {
      issues.push({
        code: "text_overflow",
        severity: "warning",
        nodeId: node.id,
        message: "Measured text exceeds its fixed box",
        measured: { width: item.width, height: item.height },
        box: { width: node.width, height: node.height },
      });
    } else if (
      // A wrapping box narrower than one word splits the word itself.
      item.growType !== "auto-width" && item.longestPiece &&
      item.longestPiece.width > node.width + Math.max(1, node.width * 0.02)
    ) {
      issues.push({
        code: "text_word_split",
        severity: "warning",
        nodeId: node.id,
        message: `"${item.longestPiece.text}" is ${Math.ceil(item.longestPiece.width)}px wide but its box is ${Math.round(node.width)}px, so the word breaks across lines; give the text a width or min width, or let it hug its content (width=hug)`,
        measured: { width: item.longestPiece.width, text: item.longestPiece.text },
        box: { width: node.width, height: node.height },
      });
    }
  }
  // The App draws the nearest weight a font has; say so when it differs.
  // A missing font is its own problem, so its texts are left out here.
  const substituted = new Set(metrics.diagnostics.filter((diagnostic) => diagnostic.code === "font_render_fallback").map((diagnostic) => diagnostic.nodeId));
  for (const item of metrics.items) {
    if (substituted.has(item.nodeId)) continue;
    const node = nodes[item.nodeId];
    const wanted = Number(node?.textStyle?.fontWeight ?? 400);
    const faces = (design.render?.fontRequests ?? []).filter((face) => face.nodeId === item.nodeId && !face.isFallback);
    if (!faces.length || faces.some((face) => Number(face.weight) === wanted)) continue;
    issues.push({
      code: "font_weight_substituted",
      severity: "warning",
      nodeId: item.nodeId,
      family: faces[0].family,
      requestedWeight: wanted,
      drawnWeight: Number(faces[0].weight),
      message: `${faces[0].family} has no ${wanted} weight, so the App draws ${faces[0].weight}; use a weight the font has, or add the ${wanted} file in assets/fonts/ with @font-face`,
    });
  }
  // A substituted font is still measured: text fit runs with the font drawn.
  for (const diagnostic of metrics.diagnostics)
    if (diagnostic.code !== "font_render_fallback") skipped.push({ check: "text-fit", ...diagnostic });
  const measuredText = new Map(metrics.items.filter((item) => !item.missingGlyphs.length).map((item) => [item.nodeId, item]));
  // Where each node sits, by name, so an issue reads without its ID.
  const places = new Map();
  const painted = [];
  const locate = (semantic, path) => {
    if (!semantic.visible) return;
    const here = semantic === design.tree.root ? path : [...path, semantic.name];
    places.set(semantic.id, here);
    painted.push(semantic);
    for (const child of semantic.children) locate(child, here);
  };
  locate(design.tree.root, []);
  const where = (id) => (places.get(id) ?? []).join(" › ") || design.tree.root.name;
  const contains = (outer, inner) =>
    outer.x <= inner.x + 0.5 &&
    outer.y <= inner.y + 0.5 &&
    outer.x + outer.width >= inner.x + inner.width - 0.5 &&
    outer.y + outer.height >= inner.y + inner.height - 0.5;
  // The opaque solid paint right under a text: the last node painted
  // before it that covers it (an ancestor, or a shape behind it).
  const backdrop = (semantic) => {
    for (let index = painted.indexOf(semantic) - 1; index >= 0; index -= 1) {
      const candidate = painted[index];
      const raw = nodes[candidate.id];
      if (raw.type === "TEXT" || !contains(candidate.bounds, semantic.bounds)) continue;
      if ((raw.opacity ?? 1) !== 1) return undefined;
      if (raw.fills?.length) return solidColor(raw);
    }
    return undefined;
  };
  const rootBounds = design.tree.root.bounds;
  const outside = (bounds, parent) =>
    bounds.x < parent.x - 0.5 ||
    bounds.y < parent.y - 0.5 ||
    bounds.x + bounds.width > parent.x + parent.width + 0.5 ||
    bounds.y + bounds.height > parent.y + parent.height + 0.5;
  const walk = (semantic, ancestors = [], holder = undefined) => {
    if (!semantic.visible) return;
    const node = nodes[semantic.id];
    // A text that hugs grows with a longer text; past its container's edge
    // it is cut (the box alone does not show that).
    const measured = measuredText.get(semantic.id);
    if (holder && node.type === "TEXT" && measured && node.growType === "auto-width" &&
      measured.width > semantic.bounds.width + Math.max(1, semantic.bounds.width * 0.02) &&
      semantic.bounds.x + measured.width > holder.bounds.x + holder.bounds.width + 0.5)
      issues.push({
        code: "text_overflow",
        severity: "warning",
        nodeId: node.id,
        message: `Text needs ${Math.ceil(measured.width)}px and runs past ${holder.name}; give it room, let it wrap (width fill) or shorten it`,
        measured: { width: measured.width, height: measured.height },
        box: { width: semantic.bounds.width, height: semantic.bounds.height },
      });
    if (semantic !== design.tree.root && outside(semantic.bounds, rootBounds))
      issues.push({
        code: "outside_root",
        severity: "warning",
        nodeId: node.id,
        message: "Node extends beyond the selected root",
        bounds: semantic.bounds,
      });
    // A small control drawn only by its outline (an empty checkbox, a radio
    // ring): WCAG asks 3:1 between that outline and what is under it.
    const outline = (node.strokes ?? []).find((stroke) => !stroke.hidden && stroke.type !== "image" && /^#[0-9a-f]{6}/i.test(stroke.color ?? ""));
    if (node.type !== "TEXT" && outline &&
      semantic.bounds && semantic.bounds.width <= 48 && semantic.bounds.height <= 48 &&
      ancestors.every((parent) => (parent.opacity ?? 1) === 1) && (outline.opacity ?? 1) === 1) {
      let background = backdrop(semantic);
      if (!background)
        for (const ancestor of [...design.ancestors].reverse())
          if (ancestor.fills?.length) {
            background = solidColor(ancestor);
            break;
          }
      const rgb = (hex) => [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
      // Its fill, if any, is the colour of what is under it: only the
      // outline shows the control.
      const visibleFills = (node.fills ?? []).filter((fill) => !fill.hidden);
      const fill = visibleFills.length ? solidColor(node) : undefined;
      const outlineOnly = background && (!visibleFills.length || (fill && contrast(fill, background) < 1.1));
      if (outlineOnly) {
        const ratio = contrast(rgb(outline.color), background);
        if (ratio < 3)
          issues.push({
            code: "low_ui_contrast",
            severity: "warning",
            nodeId: node.id,
            ratio: Math.round(ratio * 100) / 100,
            minimum: 3,
            message: `This ${Math.round(semantic.bounds.width)}×${Math.round(semantic.bounds.height)} control is drawn only by its outline, at ${Math.round(ratio * 100) / 100}:1 against what is under it (3:1 needed to see it); darken or lighten the stroke`,
          });
      }
    }
    if (node.type === "TEXT" && node.text) {
      const foreground = solidColor(node);
      let background = backdrop(semantic);
      if (!background)
        for (const ancestor of [...design.ancestors].reverse()) {
          if (ancestor.fills?.length) {
            background = solidColor(ancestor);
            break;
          }
        }
      const rich = node.textBlocks?.some((block) =>
        block.runs?.some((run) => run.fills || run.textStyle),
      );
      if (
        foreground &&
        background &&
        !rich &&
        ancestors.every((parent) => (parent.opacity ?? 1) === 1)
      ) {
        const ratio = contrast(foreground, background);
        const size = node.textStyle?.fontSize ?? 14,
          weight = Number(node.textStyle?.fontWeight ?? 400);
        const minimum =
          size >= 24 || (size >= 18.67 && weight >= 700) ? 3 : 4.5;
        if (ratio < minimum)
          issues.push({
            code: "low_text_contrast",
            severity: "warning",
            nodeId: node.id,
            ratio: Math.round(ratio * 100) / 100,
            minimum,
            message: `Text contrast ${Math.round(ratio * 100) / 100}:1 is below ${minimum}:1 against the solid paint under it; darken or lighten the text or its background`,
          });
      } else
        skipped.push({
          check: "text-contrast",
          nodeId: node.id,
          reason:
            "requires opaque solid text and ancestor backgrounds without mixed runs",
        });
    }
    const children = semantic.children.filter(({ visible }) => visible);
    // Content wider or taller than its container runs past its edge (the
    // root's own edge is outside_root). An auto layout says how much room
    // its content needs.
    if (semantic !== design.tree.root && children.length && ["FRAME", "COMPONENT"].includes(node.type)) {
      const past = children.filter((child) => nodes[child.id]?.["layout-item-absolute"] !== true && outside(child.bounds, semantic.bounds));
      if (past.length) {
        const flex = node.layout === "flex";
        const row = flex && !String(node["layout-flex-dir"] ?? "row").startsWith("column");
        const inFlow = children.filter((child) => nodes[child.id]?.["layout-item-absolute"] !== true);
        const gap = Number((row ? node["layout-gap"]?.["column-gap"] : node["layout-gap"]?.["row-gap"]) ?? 0);
        const pad = node["layout-padding"] ?? {};
        const needed = flex
          ? Math.round(inFlow.reduce((sum, child) => sum + (row ? child.bounds.width : child.bounds.height), 0) + gap * Math.max(0, inFlow.length - 1) +
            (row ? (pad.p2 ?? 0) + (pad.p4 ?? 0) : (pad.p1 ?? 0) + (pad.p3 ?? 0)))
          : undefined;
        const side = row ? "wide" : "tall";
        const has = Math.round(row ? semantic.bounds.width : semantic.bounds.height);
        issues.push({
          code: "content_overflow",
          severity: "warning",
          nodeId: node.id,
          message: flex && needed > has
            ? `Its content needs ${needed}px ${side} but it is ${has}px; give it more room, let it hug, or make a child smaller`
            : "Children run past its edge; give it more room or move them in",
          past: past.map((child) => child.name),
        });
      }
    }
    // A stroke drawn outside or a shadow needs room past its element; a
    // board that clips its content (the default) cuts what does not fit.
    if (["FRAME", "COMPONENT"].includes(node.type) && node["show-content"] !== true)
      for (const child of children) {
        const raw = nodes[child.id];
        const box = child.bounds, frame = semantic.bounds;
        if (!box || !frame || outside(box, frame)) continue;
        const reach = { left: 0, right: 0, top: 0, bottom: 0 };
        const why = [];
        for (const stroke of raw?.strokes ?? []) {
          if (stroke.hidden) continue;
          const share = stroke.alignment === "outer" ? 1 : stroke.alignment === "center" ? 0.5 : 0;
          if (!share) continue;
          const side = (field) => (stroke[field] ?? stroke.width ?? 1) * share;
          reach.left = Math.max(reach.left, side("widthLeft"));
          reach.right = Math.max(reach.right, side("widthRight"));
          reach.top = Math.max(reach.top, side("widthTop"));
          reach.bottom = Math.max(reach.bottom, side("widthBottom"));
          why.push(`its ${stroke.alignment === "outer" ? "outside" : "centred"} stroke`);
        }
        for (const shadow of Array.isArray(raw?.shadow) ? raw.shadow : []) {
          const inset = shadow.inset === true || shadow.style === "inner-shadow";
          if (shadow.hidden || inset) continue;
          const x = Number(shadow.offsetX ?? shadow["offset-x"] ?? 0), y = Number(shadow.offsetY ?? shadow["offset-y"] ?? 0);
          const spread = Number(shadow.blur ?? 0) + Number(shadow.spread ?? 0);
          reach.left = Math.max(reach.left, spread - x);
          reach.right = Math.max(reach.right, spread + x);
          reach.top = Math.max(reach.top, spread - y);
          reach.bottom = Math.max(reach.bottom, spread + y);
          why.push("its shadow");
        }
        const cut = [
          ["left", frame.x - (box.x - reach.left)],
          ["right", box.x + box.width + reach.right - (frame.x + frame.width)],
          ["top", frame.y - (box.y - reach.top)],
          ["bottom", box.y + box.height + reach.bottom - (frame.y + frame.height)],
        ].filter(([, amount]) => amount > 0.5);
        if (cut.length)
          issues.push({
            code: "clipped_by_parent",
            severity: "warning",
            nodeId: child.id,
            message: `${[...new Set(why)].join(" and ")} ${why.length > 1 ? "are" : "is"} cut off by ${semantic.name}, which clips its content (${cut.map(([side, amount]) => `${Math.ceil(amount)}px ${side}`).join(", ")}); give ${semantic.name} overflow-visible or room around ${child.name}`,
          });
      }
    for (let i = 0; i < children.length; i++)
      for (let j = i + 1; j < children.length; j++) {
        const a = children[i],
          b = children[j];
        if (
          !["TEXT", "INSTANCE", "FRAME"].includes(a.type) ||
          !["TEXT", "INSTANCE", "FRAME"].includes(b.type)
        )
          continue;
        const width =
          Math.min(a.bounds.x + a.bounds.width, b.bounds.x + b.bounds.width) -
          Math.max(a.bounds.x, b.bounds.x);
        const height =
          Math.min(a.bounds.y + a.bounds.height, b.bounds.y + b.bounds.height) -
          Math.max(a.bounds.y, b.bounds.y);
        if (width > 1 && height > 1)
          issues.push({
            code: "possible_overlap",
            severity: "info",
            nodeId: a.id,
            otherNodeId: b.id,
            message: "Sibling bounds overlap; may be intentional",
            area: width * height,
          });
      }
    for (const child of children) walk(child, [...ancestors, node], semantic);
  };
  walk(design.tree.root, design.ancestors);
  issues.push(...appLayoutIssues(design.authoredProjection?.nodes ?? nodes, await layoutSizingRules()));
  for (const issue of issues) {
    if (issue.nodeId && places.has(issue.nodeId)) issue.where = where(issue.nodeId);
    // A hidden element is not drawn, so it is named by its path.
    else if (issue.nodeId && nodes[issue.nodeId]) issue.where = elementPath(nodes, design.projection.rootId, issue.nodeId).replaceAll(" / ", " › ");
    if (issue.otherNodeId && places.has(issue.otherNodeId)) issue.otherWhere = where(issue.otherNodeId);
    const text = nodes[issue.nodeId]?.type === "TEXT" ? nodes[issue.nodeId].text : undefined;
    if (text) issue.text = text.length > 40 ? `${text.slice(0, 39)}…` : text;
  }
  skipped.push({
    check: "visual-intent",
    reason:
      "Automated geometry, text-fit and solid contrast cannot prove a design is visually correct; check the requested combinations and optionally PNG",
  });
  // One problem inside a component shows in every copy of it; it is fixed
  // once, in the component, so it is reported once with its copies counted.
  const grouped = [];
  const byDefinition = new Map();
  for (const issue of issues) {
    const segments = String(issue.nodeId ?? "").split("__");
    if (segments.length < 2 || issue.otherNodeId) {
      grouped.push(issue);
      continue;
    }
    // Copies differ in their text overrides, not in the definition at fault.
    const key = [issue.code, segments.at(-1), issue.ratio ?? "", issue.field ?? ""].join("\0");
    const first = byDefinition.get(key);
    if (!first) {
      const entry = { ...issue, occurrences: 1 };
      byDefinition.set(key, entry);
      grouped.push(entry);
    } else {
      first.occurrences += 1;
      if ((first.alsoAt ??= []).length < 2 && issue.where) first.alsoAt.push(issue.where);
    }
  }
  for (const issue of grouped)
    if (issue.occurrences === undefined) continue;
    else if (issue.occurrences === 1) delete issue.occurrences;
    else issue.message = `${issue.message} (inside a component: ${issue.occurrences} copies; fix it in the component)`;
  issues.length = 0;
  issues.push(...grouped);
  const hints = platformHints(workspace, design);
  return {
    issues,
    ...(hints.length ? { hints } : {}),
    coverage: {
      complete: false,
      nodeCount: Object.keys(nodes).length,
      visibleNodeCount: visibleIds.size,
      checks: [
        "text-fit",
        "root-bounds",
        "sibling-overlap",
        "solid-text-contrast",
      ],
      skipped,
    },
    issueCount: issues.length,
  };
}

