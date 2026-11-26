import {
  defaultTokenWorkspace,
  duplicateNameIssues,
  elementPath,
  findComponent,
  findElement,
  findPage,
  findPresentation,
  findVariant,
  listEffectiveTokens,
  listTokenThemes,
  projectComponentVariant,
  projectScreen,
  selectTokenThemes,
  SmallPenError,
  staleInstanceDiagnostics,
  tokenOptionValues,
  variantLabel,
} from "@smallpen/core";
import { resolveWorkspace } from "@smallpen/local-package";
import { option, options } from "./args.mjs";
import { packageOwners, screenById } from "./design-helpers.mjs";

export async function readableWorkspace(packagePath) {
  const resolution = await resolveWorkspace(packagePath);
  if (resolution.status === "ready") return resolution.workspace;
  if (resolution.conflicts.every(({ degraded }) => degraded === true)) {
    return {
      foundation: resolution.foundation,
      libraries: resolution.libraries ?? [],
      product: resolution.product,
    };
  }
  throw new SmallPenError(
    "repair_required",
    "SmallPen workspace requires dependency Repair",
    { conflicts: resolution.conflicts },
  );
}

export async function tokenWorkspace(packagePath, args = []) {
  const workspace = await readableWorkspace(packagePath);
  const themes = options(args, "--theme");
  const defaults = defaultTokenWorkspace(workspace);
  const selected = selectTokenThemes(defaults, themes);
  return {
    foundation: selected.foundation,
    libraries: workspace.libraries ?? [],
    product: selected.product,
    appSelection: {
      themes: listTokenThemes(workspace.product, workspace.foundation)
        .filter(({ active }) => active)
        .map(({ path }) => path),
    },
  };
}

export function workspaceRevisions(product, foundation, libraries = []) {
  return {
    ...(foundation ? { foundationRevision: foundation.revision } : {}),
    ...(libraries.length > 0
      ? {
          libraryRevisions: Object.fromEntries(
            libraries.map((library) => [
              library.manifest.packageId,
              library.revision,
            ]),
          ),
        }
      : {}),
    // A package is one directory: its revision is the revision; the
    // product/foundation pair only shows with a foundation.
    ...(foundation ? { productRevision: product.revision } : {}),
    revision: product.revision,
  };
}

// Instances, in the Package and its Foundation, whose variant selection
// matches no variant of their Component Set.
export function workspaceStaleInstances(resolution) {
  const {
    foundation,
    libraries = [],
    product,
  } = resolution.status === "ready" ? resolution.workspace : resolution;
  return [
    ...(foundation && foundation !== product
      ? [[foundation, { libraries }]]
      : []),
    [product, { foundation, libraries }],
  ].flatMap(([snapshot, options]) =>
    // The stored path and operation spell IDs; where and fix name the copy.
    // Selections and problems are keyed by axis IDs; variants lists them by name.
    staleInstanceDiagnostics(snapshot, options).map(({ path: _path, operationFix: _fix, problems: _problems, validSelections: _valid, selection: _selection, ...diagnostic }) => ({
      ...diagnostic,
      packageId: snapshot.manifest.packageId,
    })),
  );
}

// Names stored twice in the package (pages, components, canvases, theme
// options, assets, sibling elements); they cannot be edited by name.
export function packageNameIssues({ product, foundation }) {
  return duplicateNameIssues(product, { foundation: foundation !== product ? foundation : undefined });
}

// The stored nodes behind a selection (a page version or a variant): the
// projection draws copies but keeps their overrides only here.
export function storedNodesOf(workspace, selection = {}) {
  for (const snapshot of packageOwners(workspace)) {
    if (selection.screenId) {
      const screen = screenById(snapshot, selection.screenId);
      const presentation = screen?.presentations.find(({ id }) => id === (selection.presentationId ?? screen.basePresentationId));
      if (presentation) return presentation.nodes;
    }
    const set = selection.componentId && snapshot.domain.componentSets.get(selection.componentId);
    if (set) return (set.variants.find(({ id }) => id === selection.variantId) ?? set.variants[0]).nodes;
  }
  return {};
}

// What a design selection is, by name: page and platform, or component and
// variant, so a reply without IDs still says what was checked.
export function selectionNames({ product, foundation, libraries = [] }, selection = {}) {
  if (selection.screenId) {
    const screen = screenById(product, selection.screenId);
    const presentation = screen?.presentations.find(({ id }) => id === selection.presentationId);
    const nodes = selection.nodeId && presentation
      ? projectScreen(product, screen.id, { foundation, libraries, presentationId: presentation.id, context: selection.context }).nodes
      : undefined;
    return screen ? { page: screen.name, ...(presentation ? { platform: presentation.platform ?? presentation.name } : {}),
      ...(nodes ? { element: elementPath(nodes, presentation.rootId, selection.nodeId) || nodes[selection.nodeId]?.name } : {}) } : {};
  }
  if (selection.componentId) {
    for (const owner of [product, foundation, ...libraries].filter(Boolean)) {
      const set = owner.domain.componentSets.get(selection.componentId);
      if (!set) continue;
      const variant = set.variants.find(({ id }) => id === selection.variantId);
      const nodes = selection.nodeId && variant
        ? projectComponentVariant(product, variant, { owner, foundation, libraries, context: selection.context })
        : undefined;
      return { component: set.name, ...(variant ? { variant: variantLabel(set, variant) } : {}),
        ...(nodes ? { element: elementPath(nodes, variant.rootId, selection.nodeId) || nodes[selection.nodeId]?.name } : {}) };
    }
  }
  return {};
}

export function validationLabel(workspace, selection) {
  const named = selectionNames(workspace, selection);
  const parts = [named.page ?? named.component, named.platform ?? named.variant].filter(Boolean);
  const label = parts.length > 1 ? `${parts[0]} (${parts[1]})` : parts[0] ?? "design";
  return named.element ? `${label} / ${named.element}` : label;
}

// tokens.css names group with dashes (spacing-4 is under spacing).
export function tokenUnder(path, prefix) {
  return path === prefix || path.startsWith(`${prefix}-`) || path.startsWith(`${prefix}.`);
}

// Each Token's value under the other theme options, where it differs.
export async function optionValuesFor(packagePath, args, items, { context, libraries }) {
  const raw = await readableWorkspace(packagePath);
  const chosen = options(args, "--theme");
  return tokenOptionValues(
    raw.foundation ?? raw.product,
    items.map((item) => ({ path: item.token.path, value: item.value })),
    (path) => {
      const group = path.split("/")[0];
      const selected = selectTokenThemes(
        { foundation: raw.foundation, product: raw.product },
        [...chosen.filter((theme) => theme.split("/")[0] !== group), path],
      );
      return new Map(
        listEffectiveTokens(selected.product, {
          context,
          foundation: selected.foundation,
          libraries,
        }).map((item) => [item.token.path, item.value]),
      );
    },
  );
}

// A located component (made in the App on a page) by "Path / Name" or name.
export function findLocatedComponent(workspace, name) {
  const normal = (text) => String(text).split("/").map((part) => part.trim().toLowerCase()).filter(Boolean).join("/");
  const wanted = normal(name);
  for (const owner of packageOwners(workspace))
    for (const component of owner.domain.locatedComponents?.values() ?? []) {
      if (wanted !== normal([component.path, component.name].filter(Boolean).join("/")) && wanted !== normal(component.name)) continue;
      const screen = screenById(owner, component.screenId);
      const presentation = screen?.presentations.find(({ id }) => id === component.presentationId);
      if (presentation) return { component, screen, presentation, name: component.name };
    }
  return undefined;
}

// Instances expose the descendants of their selected variants. Read their
// names in the same expanded tree that specifications and exports use.
export function pageElementForRead(workspace, screen, presentation, element, rootId = presentation.rootId) {
  const projection = projectScreen(workspace.product, screen.id, {
    presentationId: presentation.id,
    foundation: workspace.foundation,
    libraries: workspace.libraries,
  });
  return findElement(projection.nodes, rootId, element, screen.name, { allowRoot: true });
}

export function componentElementForRead(workspace, owner, set, variant, element) {
  const nodes = projectComponentVariant(workspace.product, variant, {
    owner: owner === workspace.product ? undefined : owner,
    foundation: workspace.foundation,
    libraries: workspace.libraries,
  });
  return findElement(nodes, variant.rootId, element, set.name, { allowRoot: true });
}

// The IDs a page or component named as view names it stands for. With
// every, a page without --platform means all its versions and a component
// without --variant all its variants (validate); otherwise the main ones.
export async function nameTargetArgs(packagePath, args, { every = false } = {}) {
  const page = option(args, "--page");
  const component = option(args, "--component");
  const element = option(args, "--element");
  if (page !== undefined && component !== undefined)
    throw new SmallPenError("too_many_view_targets", "Name one target: --page or --component");
  const needs = (name, parent) => {
    if (option(args, name) !== undefined && option(args, parent) === undefined)
      throw new SmallPenError("incomplete_view_target", `${name} needs ${parent}`);
  };
  needs("--platform", "--page");
  needs("--variant", "--component");
  if (element !== undefined && page === undefined && component === undefined)
    throw new SmallPenError("incomplete_view_target", "--element needs --page or --component");
  const workspace = await readableWorkspace(packagePath);
  if (page !== undefined) {
    const screen = findPage(workspace.product, page);
    const platform = option(args, "--platform");
    if (every && platform === undefined && element === undefined) return ["--screen-id", screen.id, "--all"];
    const presentation = findPresentation(screen, platform);
    return [
      "--screen-id", screen.id, "--presentation-id", presentation.id,
      ...(element !== undefined ? ["--node-id", pageElementForRead(workspace, screen, presentation, element)] : []),
    ];
  }
  if (component !== undefined) {
    const located = findLocatedComponent(workspace, component);
    if (located)
      return [
        "--screen-id", located.screen.id, "--presentation-id", located.presentation.id, "--node-id",
        element !== undefined ? pageElementForRead(workspace, located.screen, located.presentation, element, located.component.mainNodeId) : located.component.mainNodeId,
      ];
    const lookups = {
      foundation: workspace.foundation !== workspace.product ? workspace.foundation : undefined,
      libraries: workspace.libraries ?? [],
    };
    const { owner, set } = findComponent(workspace.product, component, lookups);
    const owned = owner === workspace.product ? [] : ["--package-id", owner.manifest.packageId];
    const variantName = option(args, "--variant");
    if (every && variantName === undefined && element === undefined) return ["--component-id", set.id, ...owned, "--all"];
    const variant = findVariant(set, variantName);
    return [
      "--component-id", set.id, ...owned, "--variant-id", variant.id,
      ...(element !== undefined ? ["--node-id", componentElementForRead(workspace, owner, set, variant, element)] : []),
    ];
  }
  return [];
}
