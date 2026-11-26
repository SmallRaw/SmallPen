import {
  appliedTokenFields,
  listTokenThemes,
  resolveEffectiveToken,
  tokenLibraryOf,
  wireframeLayers,
} from "@smallpen/core";
import { animationText, known } from "./inspection-text.mjs";
import { isInstance, packageOwners, readingOrder, screenById, selectionPairs } from "./lib/design-helpers.mjs";

export { inspectionCoverage, inspectionText } from "./inspection-text.mjs";

function inspectionTree(design, { full = false } = {}) {
  const visit = (node) => ({
    ...node,
    children:
      !full && node !== design.tree.root && isInstance(design.projection.nodes[node.id])
        ? []
        : readingOrder(design.projection.nodes[node.id], node.children).map(visit),
  });
  return { ...design.tree, root: visit(design.tree.root) };
}

// Raw values retain the sizing contract; native bounds supply actual values.
// A value equal to a Token is still a literal unless a binding exists.
export function inspectionReport(
  workspace,
  design,
  { components, stored = {}, full = false } = {},
) {
  const snapshot = design.layoutSnapshot;
  const projection = design.authoredProjection ?? design.projection;
  const owners = packageOwners(workspace);
  const ownerOf = (id) =>
    owners.find((owner) => owner.manifest.packageId === id);
  const ownerName = (owner) =>
    owner?.manifest.name ?? owner?.manifest.packageId ?? "unknown package";
  const ownerToken = (owner, id) => owner?.domain.tokens.get(id);
  const layers = wireframeLayers(inspectionTree(design, { full }).root);
  const references = new Map(
    layers.map((layer) => [
      layer.node.id,
      String(layer.index).padStart(2, "0"),
    ]),
  );
  const parents = new Map();
  const index = (node) => {
    node.children.forEach((child) => {
      parents.set(child.id, node);
      index(child);
    });
  };
  index(design.tree.root);
  // A grid child's cell, from its parent's cells.
  const gridCellOf = (node) => {
    const parent = parents.get(node.id) && projection.nodes[parents.get(node.id).id];
    if (parent?.layout !== "grid") return {};
    const cell = Object.values(parent["layout-grid-cells"] ?? {}).find((entry) => (entry.shapes ?? []).includes(node.id));
    if (!cell) return {};
    return {
      gridCell: {
        row: cell.row, column: cell.column, rowSpan: cell["row-span"] ?? 1, columnSpan: cell["column-span"] ?? 1,
        alignSelf: cell["align-self"] ?? "auto", justifySelf: cell["justify-self"] ?? "auto",
      },
    };
  };
  const ancestry = (node) => {
    const result = [];
    for (
      let parent = parents.get(node.id);
      parent;
      parent = parents.get(parent.id)
    )
      result.unshift(projection.nodes[parent.id]);
    return [...(design.ancestors ?? []), ...result];
  };
  const componentInfo = (node) => {
    const raw = projection.nodes[node.id];
    const reference =
      raw.componentRef ?? raw.instance?.component ?? node.component;
    if (!reference && design.selection.componentId) {
      const set = components?.({
        assetId: design.selection.componentId,
        packageId: design.selection.packageId,
      });
      const variant = set?.variants.find(
        (item) => item.id === design.selection.variantId,
      );
      const source = variant?.nodes?.[raw.id];
      return {
        name: set?.name ?? "unknown shared component",
        package: ownerName(ownerOf(design.selection.packageId)),
        element: source?.name ?? "unknown source element",
        role: "definition",
        variant: selectionPairs(set, variant?.selection),
        overrides: [],
        overridesKnown: Boolean(source),
        ...(source
          ? {}
          : { status: "partial", reason: "component_definition_unavailable" }),
      };
    }
    if (!reference) {
      if (!raw.componentId && !raw.sourceNodeId) return null;
      const owner = owners.find((candidate) =>
        candidate.domain.locatedComponents?.has(raw.componentId),
      );
      const located = owner?.domain.locatedComponents.get(raw.componentId);
      return {
        name: located?.name ?? "unknown shared component",
        package: ownerName(owner),
        element: "unknown source element",
        variant: [],
        overrides: [],
        overridesKnown: false,
        status: "partial",
        reason: "located_component_field_chain_not_exposed",
      };
    }
    const set = components?.(reference);
    const selection =
      raw.variantSelection ?? raw.instance?.variant ?? node.variant ?? {};
    const variant =
      set?.variants.find((candidate) => candidate.id === raw.variantId) ??
      set?.variants.find((candidate) =>
        Object.entries(selection).every(
          ([key, value]) => candidate.selection?.[key] === value,
        ),
      );
    const source = variant?.nodes?.[raw.sourceNodeId ?? variant.rootId];
    const copies = [...ancestry(node), raw].filter(
      (candidate) => (stored[candidate.id] ?? candidate).instance,
    );
    const overrides = [];
    const fieldOverrides = [];
    for (const copy of copies) {
      for (const [key, value] of Object.entries((stored[copy.id] ?? copy).instance?.overrides ?? {})) {
        const path = key.slice(0, key.lastIndexOf(":"));
        const target = path === copy.sourceNodeId ? copy.id : `${copy.id}__${path}`;
        const field = key.slice(key.lastIndexOf(":") + 1);
        const item = {
          element: target === raw.id ? source?.name ?? "component element"
            : variant?.nodes?.[path]?.name ?? projection.nodes[target]?.name ?? "component element",
          field,
          value: readableOverride(field, value),
        };
        // The instance summary includes edits inside it. A field's source
        // depends only on overrides that target that exact projected node.
        if (copy.id === raw.id || target === raw.id) overrides.push(item);
        if (target === raw.id) fieldOverrides.push(item);
      }
    }
    const placed = stored[raw.id];
    if (placed?.instance && source) {
      for (const name of [
        "fills",
        "strokes",
        "opacity",
        "visible",
        "textStyle",
        "tokenBindings",
        "layout-gap",
        "layout-padding",
        "layout-item-margin",
        "cornerRadius",
        "shadow",
      ])
        if (
          Object.hasOwn(placed, name) &&
          (name !== "tokenBindings" || Object.keys(placed[name] ?? {}).length > 0) &&
          JSON.stringify(placed[name]) !== JSON.stringify(source[name])
        ) {
          // Token bindings differ field by field: the ones the copy shares
          // with its component are not overrides.
          const changed = name === "tokenBindings"
            ? Object.fromEntries(Object.entries(placed[name]).filter(([key, value]) =>
              JSON.stringify(value) !== JSON.stringify(source[name]?.[key])))
            : placed[name];
          if (name === "tokenBindings" && Object.keys(changed).length === 0) continue;
          const item = {
            element: source.name,
            field: name,
            value: readableOverride(name, changed),
          };
          overrides.push(item);
          fieldOverrides.push(item);
        }
    }
    return {
      name: set?.name ?? "unknown component",
      package: ownerName(ownerOf(reference.packageId)),
      element: source?.name ?? "unknown source element",
      variant: selectionPairs(set, selection),
      overrides,
      fieldOverrides,
      // A located App copy may lack its full source chain. Absence of
      // metadata is not proof that no overrides exist.
      overridesKnown:
        copies.length > 0 || Boolean(design.selection.componentId),
    };
  };
  const resolveToken = (reference) => {
    const resolution = resolveEffectiveToken(workspace.product, reference, {
      ...workspace,
      context: design.selection.context ?? {},
      traceSources: true,
    });
    if (!resolution)
      return {
        status: "unknown",
        path: "unknown Token",
        reason: "token_value_unavailable",
      };
    const owner = ownerOf(resolution.sourcePackageId);
    const library = tokenLibraryOf(owner);
    const set = library?.sets.find((candidate) =>
      candidate.tokens.some((item) => item.id === resolution.sourceTokenId),
    );
    return {
      status: "resolved",
      path:
        ownerToken(ownerOf(reference.packageId), reference.assetId)?.path ??
        resolution.token.path,
      effectivePath: resolution.token.path,
      value: resolution.value,
      package: ownerName(owner),
      ...(set ? { set: set.name } : {}),
      themes: listTokenThemes(workspace.product, workspace.foundation)
        .filter(
          (theme) =>
            theme.active &&
            theme.packageId === resolution.sourcePackageId &&
            (!set || theme.setIds.includes(set.id)),
        )
        .map((theme) => theme.path),
      chain: (resolution.sourceChain ?? []).map((source) => ({
        package: ownerName(ownerOf(source.packageId)),
        path:
          ownerToken(ownerOf(source.packageId), source.tokenId)?.path ??
          "unknown Token",
        role: source.role,
      })),
      aliases: (resolution.aliasChain ?? []).map((source) => {
        const owner = ownerOf(source.packageId);
        const set = tokenLibraryOf(owner)?.sets.find((candidate) =>
          candidate.tokens.some((token) => token.id === source.tokenId),
        );
        return {
          path: source.path,
          package: ownerName(owner),
          set: set?.name,
          alias: source.alias,
          contextRule: source.rule,
        };
      }),
    };
  };
  const tokenCache = new Map();
  const token = (reference) => {
    const key = `${reference.packageId}\0${reference.assetId}`;
    if (!tokenCache.has(key)) tokenCache.set(key, resolveToken(reference));
    return tokenCache.get(key);
  };
  const field = (raw, component, name, value, aliases = [], fallback) => {
    const keys = [name, ...aliases];
    let reference = keys.map((key) => raw.tokenBindings?.[key]).find(Boolean);
    if (!reference) {
      const applied = appliedTokenFields(raw.appliedTokens);
      const path = keys.map((key) => applied[key]).find(Boolean);
      if (path) {
        const owner = owners.find((candidate) =>
          [...candidate.domain.tokens.values()].some(
            (item) => item.path === path,
          ),
        );
        const found =
          owner &&
          [...owner.domain.tokens.values()].find((item) => item.path === path);
        if (found)
          reference = {
            packageId: owner.manifest.packageId,
            assetId: found.id,
          };
        else
          return {
            value: value ?? fallback,
            kind: "unknown",
            path,
            reason: "token_source_unavailable",
          };
      }
    }
    const overridden = (component?.fieldOverrides ?? component?.overrides)?.some(
      (item) =>
        item.element === component.element &&
        (keys.includes(item.field) ||
          (/^fill\d*$/.test(name) && item.field === "fills") ||
          (/^stroke\d*$/.test(name) && item.field === "strokes") ||
          (name === "gap" && item.field === "layout-gap") ||
          (name.startsWith("padding") && item.field === "layout-padding") ||
          (name.startsWith("margin") && item.field === "layout-item-margin") ||
          (name.startsWith("radius") && item.field === "cornerRadius") ||
          (item.field === "textStyle" &&
            Object.hasOwn(item.value ?? {}, name)) ||
          (item.field === "tokenBindings" &&
            keys.some((key) => Object.hasOwn(item.value ?? {}, key)))),
    );
    return {
      value: value ?? fallback,
      kind: reference ? "token" : value === undefined ? "default" : "literal",
      ...(reference ? { token: token(reference) } : {}),
      source:
        component?.status === "partial"
          ? `unknown (${component.reason})`
          : overridden
            ? `instance override → ${component.name} / ${component.element}`
            : component
              ? `${component.name} / ${component.element}`
              : "page",
    };
  };
  const metrics = new Map(
    (design.render?.textMetrics ?? []).map((item) => [item.nodeId, item]),
  );
  // Override values by name: Token bindings as Token names, links as the
  // pages they open.
  const readableOverride = (field, value) => {
    if (field === "tokenBindings" && value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([name, reference]) =>
        [name, reference && typeof reference === "object" ? token(reference).path : reference]));
    if (field === "interactions" && Array.isArray(value)) return value.map(interactionRule);
    return value;
  };
  const interactionRule = (rule) => {
    const destination = rule.destination ?? rule.target;
    const location =
      typeof destination === "string"
        ? workspace.product.runtime.reverseNodes?.[destination]
        : destination;
    const screen = location && screenById(workspace.product, location.screenId);
    const presentation = screen?.presentations.find(
      (candidate) => candidate.id === location.presentationId,
    );
    return {
      on: rule["event-type"] ?? rule.trigger ?? "unspecified",
      action: rule["action-type"] ?? rule.type ?? rule.action ?? "unspecified",
      ...(destination
        ? {
            destination: screen
              ? {
                  page: screen.name,
                  ...(presentation
                    ? { platform: presentation.platform ?? presentation.name }
                    : {}),
                }
              : { status: "unknown", reason: "destination_name_unavailable" },
          }
        : {}),
      ...(rule.url ? { url: rule.url } : {}),
      ...(rule.delay !== undefined ? { delay: rule.delay } : {}),
      ...(rule["overlay-pos-type"] ? { position: rule["overlay-pos-type"] === "manual" ? `manual ${rule["overlay-position"]?.x ?? 0}px ${rule["overlay-position"]?.y ?? 0}px` : rule["overlay-pos-type"] } : {}),
      ...(rule["position-relative-to"] ? { relativeTo: relativeName(rule["position-relative-to"]) } : {}),
      ...(rule["close-click-outside"] ? { closeOutside: true } : {}),
      ...(rule["background-overlay"] ? { backdrop: true } : {}),
      ...(rule["preserve-scroll"] ? { preserveScroll: true } : {}),
      ...(rule.animation ? { animation: animationText(rule.animation) } : {}),
    };
  };
  // An overlay's place by name: the page, or the element it is relative to.
  const relativeName = (runtimeId) => {
    const target = workspace.product.runtime.reverseNodes?.[runtimeId];
    const node = target && projection.nodes[target.nodeId];
    return node ? (target.nodeId === design.tree.root.id ? "page" : node.name) : "an element";
  };
  const nodes = layers.map(({ node, depth, index }) => {
    const raw = projection.nodes[node.id];
    const component = componentInfo(node);
    const { fieldOverrides: _fieldOverrides, ...componentSource } = component ?? {};
    const actual = snapshot.nodes[node.id];
    const parent = parents.get(node.id);
    const parentBounds =
      parent?.bounds ?? snapshot.nodes[design.ancestors?.at(-1)?.id]?.bounds;
    const fields = {};
    const add = (name, value, aliases, fallback) =>
      (fields[name] = field(raw, component, name, value, aliases, fallback));
    const sizing = (axis, mode) =>
      mode === "fill"
        ? "fill"
        : mode === "auto"
          ? "hug"
          : raw.type === "TEXT" &&
              (raw.growType === "auto-width" ||
                (axis === "height" && raw.growType === "auto-height"))
            ? "hug"
            : "fixed";
    const constraints = {
      width: sizing("width", raw["layout-item-h-sizing"]),
      height: sizing("height", raw["layout-item-v-sizing"]),
      position: raw["layout-item-absolute"] ? "absolute" : "flow",
      horizontal: raw.horizontalConstraint ?? "MIN",
      vertical: raw.verticalConstraint ?? "MIN",
    };
    for (const axis of ["width", "height"])
      if (constraints[axis] === "fixed" || raw.tokenBindings?.[axis])
        add(axis, raw[axis]);
    for (const [key, binding] of [
      ["min-w", "minWidth"],
      ["max-w", "maxWidth"],
      ["min-h", "minHeight"],
      ["max-h", "maxHeight"],
    ])
      if (raw[`layout-item-${key}`] !== undefined)
        add(binding, raw[`layout-item-${key}`]);
    let layout;
    if (raw.layout) {
      const direction = raw["layout-flex-dir"] ?? "row";
      const column = direction.startsWith("column");
      layout = {
        type: raw.layout,
        direction,
        justify: raw["layout-justify-content"] ?? (raw.layout === "grid" ? "stretch" : "start"),
        align: raw["layout-align-items"] ?? "start",
        wrap: raw["layout-wrap-type"] ?? "nowrap",
      };
      add(
        "gap",
        raw["layout-gap"]?.[column ? "row-gap" : "column-gap"],
        [column ? "rowGap" : "columnGap", "itemSpacing"],
        0,
      );
      for (const [side, key] of [
        ["Top", "p1"],
        ["Right", "p2"],
        ["Bottom", "p3"],
        ["Left", "p4"],
      ])
        add(`padding${side}`, raw["layout-padding"]?.[key], [], 0);
      const children = node.children.filter(
        (child) =>
          child.visible &&
          !projection.nodes[child.id]?.["layout-item-absolute"],
      );
      // The tree lists children in reading order already.
      const transformed = [
        ...ancestry(node),
        raw,
        ...children.map((child) => projection.nodes[child.id]),
      ].some((item) => item.rotation || item.flipX || item.flipY);
      if (raw.layout === "grid") {
        // Tracks and cells, as the HTML writes them.
        const track = (entry) => entry.type === "auto" ? "auto"
          : entry.type === "flex" ? `${entry.value ?? 1}fr`
            : entry.type === "percent" ? `${entry.value ?? 0}%` : `${entry.value ?? 0}px`;
        layout.flow = raw["layout-grid-dir"] ?? "row";
        layout.columns = (raw["layout-grid-columns"] ?? []).map(track);
        layout.rows = (raw["layout-grid-rows"] ?? []).map(track);
        layout.justifyItems = raw["layout-justify-items"] ?? "start";
        layout.rowGap = raw["layout-gap"]?.["row-gap"] ?? 0;
        layout.columnGap = raw["layout-gap"]?.["column-gap"] ?? 0;
        // Each gap with the Token it follows, as a flex gap shows it.
        add("rowGap", layout.rowGap, ["itemSpacing"], 0);
        add("columnGap", layout.columnGap, ["itemSpacing"], 0);
        delete layout.direction;
        delete layout.wrap;
      }
      if (raw.layout !== "flex" || layout.wrap !== "nowrap")
        layout.spacingUnknown = "wrapped_or_grid_spacing_not_exposed";
      layout.spaces =
        raw.layout === "flex" && layout.wrap === "nowrap"
          ? children.slice(1).map((child, i) => {
              const a = children[i].bounds,
                b = child.bounds;
              const start = column ? "y" : "x",
                extent = column ? "height" : "width";
              const distance =
                !transformed && known(a) && known(b)
                  ? direction.endsWith("reverse")
                    ? a[start] - b[start] - b[extent]
                    : b[start] - a[start] - a[extent]
                  : null;
              return {
                from: children[i].name,
                to: child.name,
                actual: distance,
                source:
                  layout.justify === "space-between"
                    ? "space-between allocation (includes gap and margins)"
                    : "resolved edge distance (includes gap and margins)",
                ...(distance === null
                  ? {
                      reason: transformed
                        ? "transformed_spacing_not_exposed"
                        : "native_bounds_unavailable",
                    }
                  : {}),
              };
            })
          : [];
    }
    const margin = raw["layout-item-margin"];
    if (margin)
      for (const [side, key] of [
        ["Top", "m1"],
        ["Right", "m2"],
        ["Bottom", "m3"],
        ["Left", "m4"],
      ])
        add(`margin${side}`, margin[key], [], 0);
    const visible = add("visible", raw.visible, [], true);
    // Every fill and stroke layer, top first: fill, fill2, ...
    const layers = (list, word) => (Array.isArray(list) ? list : []).map((value, index) =>
      [index === 0 ? word : `${word}${index + 1}`, value, [`${word}s.${index}`]]);
    for (const [name, value, aliases] of [
      ...layers(raw.fills, "fill"),
      ...layers(raw.strokes, "stroke"),
      ["blur", raw.blur],
      ["backgroundBlur", raw.backgroundBlur],
      ["opacity", raw.opacity],
      ["rotation", raw.rotation],
      ["shadow", raw.shadow],
      ["hideFillOnExport", raw["hide-fill-on-export"]],
    ])
      if (value !== undefined) add(name, value, aliases);
    if (raw.cornerRadius !== undefined)
      for (const [i, corner] of [
        "TopLeft",
        "TopRight",
        "BottomRight",
        "BottomLeft",
      ].entries())
        add(
          `radius${corner}`,
          Array.isArray(raw.cornerRadius)
            ? raw.cornerRadius[i]
            : raw.cornerRadius,
          ["cornerRadius"],
        );
    let text;
    if (raw.type === "TEXT") {
      add("text", raw.text, [], "");
      // A field the text sets over its type Token is not the Token's.
      const own = new Set(raw["typography-overrides"] ?? []);
      for (const [key, value] of Object.entries(raw.textStyle ?? {}))
        add(key, value, own.has(key) ? [] : ["typography"]);
      const measured = metrics.get(node.id);
      text = {
        value: raw.text ?? "",
        growType: raw.growType ?? "fixed",
        wrapping:
          raw.growType === "auto-width"
            ? "unconstrained width"
            : "constrained by resolved width",
        measured: measured
          ? { width: measured.width, height: measured.height }
          : null,
        primaryFaces: [
          ...new Map(
            (design.render?.fontRequests ?? [])
              .filter((face) => face.nodeId === node.id)
              .map(({ nodeId, ...face }) => [JSON.stringify(face), face]),
          ).values(),
        ],
        glyphFallback: {
          status: "unknown",
          reason: "native_per_glyph_font_not_exposed",
        },
        lines: { status: "unknown", reason: "native_line_count_not_exposed" },
        truncation: {
          status: "unspecified",
          reason: "no_explicit_ellipsis_rule",
        },
      };
    }
    const interactions =
      (design.renderProjection ?? design.projection).presentation
        ?.interactions ?? [];
    const defined = [
      ...(raw.interactions ?? []),
      ...interactions.filter(
        (item) => item.nodeId === node.id || item.sourceNodeId === node.id,
      ),
    ];
    return {
      ref: String(index).padStart(2, "0"),
      nodeId: node.id,
      name: node.name,
      depth,
      geometry: {
        ...actual,
        coordinateSpace: "page",
        relativeToParent:
          known(node.bounds) && known(parentBounds)
            ? {
                x: node.bounds.x - parentBounds.x,
                y: node.bounds.y - parentBounds.y,
              }
            : null,
      },
      constraints,
      ...(layout ? { layout } : {}),
      ...gridCellOf(node),
      fields,
      source: component
        ? { kind: "component", ...componentSource }
        : { kind: "page" },
      visibility: {
        value: node.visible,
        source: visible,
        ...(!node.visible && raw.visible !== false
          ? { reason: "hidden by ancestor" }
          : {}),
      },
      interaction: defined.length
        ? {
            status: "declared",
            rules: defined,
            readable: defined.map(interactionRule),
          }
        : { status: "unspecified" },
      disabledReason: {
        status: "unspecified",
        reason: "no_declared_business_rule",
      },
      ...(text ? { text } : {}),
    };
  });
  const refOf = (id) => {
    for (let current = id; current; current = parents.get(current)?.id)
      if (references.has(current)) return references.get(current);
    return null;
  };
  const issues = (design.validation?.issues ?? snapshot.diagnostics).map(
    (issue) => ({
      ...issue,
      ...(issue.nodeId ? { ref: refOf(issue.nodeId) } : {}),
      ...(issue.otherNodeId ? { otherRef: refOf(issue.otherNodeId) } : {}),
    }),
  );
  for (const node of nodes)
    if (node.source.status === "partial")
      issues.push({
        ref: node.ref,
        nodeId: node.nodeId,
        code: "component_source_unavailable",
        severity: "warning",
        message: `Component field provenance is unknown: ${node.source.reason}`,
      });
  for (const node of nodes)
    for (const [name, value] of Object.entries(node.fields))
      if (value.kind === "unknown" || value.token?.status === "unknown")
        issues.push({
          ref: node.ref,
          nodeId: node.nodeId,
          field: name,
          code: "token_source_unavailable",
          severity: "warning",
          message: `${name}: ${value.path ?? value.token?.path ?? "Token"} has no known source`,
        });
  const screen = screenById(workspace.product, design.selection.screenId);
  const presentation = screen?.presentations.find(
    (candidate) => candidate.id === design.selection.presentationId,
  );
  const set =
    design.selection.componentId &&
    components?.({
      packageId: design.selection.packageId,
      assetId: design.selection.componentId,
    });
  const target = {
    ...(screen
      ? {
          page: screen.name,
          platform: presentation?.platform ?? presentation?.name,
        }
      : {}),
    ...(set
      ? {
          component: set.name,
          variant: selectionPairs(
            set,
            set.variants.find((variant) => variant.id === design.selection.variantId)?.selection,
          ).join("; "),
        }
      : {}),
    ...(design.selection.nodeId ? { element: design.tree.root.name } : {}),
  };
  // A page version that starts a prototype flow (data-flow) says so.
  const flowStarts = !design.selection.nodeId ? (presentation?.prototypeFlows ?? []).map((flow) => flow.name) : [];
  return {
    ...(flowStarts.length ? { flowStarts } : {}),
    snapshot: { ...snapshot, nodes: undefined, target },
    nodes,
    issues,
    coverage: {
      ...(design.validation?.coverage ?? {
        checks: ["native-layout"],
        skipped: [],
      }),
      selection: design.selection,
      viewport: snapshot.viewport,
      combinations: 1,
      otherSizesAndStates: "not checked",
    },
  };
}

