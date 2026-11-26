import { stableRuntimeUuid } from "../canonical.mjs";
import { SMALLPEN_FORMAT_CAPABILITIES } from "../capabilities.mjs";
import { createComponentSamples } from "../component-samples.mjs";
import { activeTokenSetIds, productFoundationThemeIds } from "../tokens/themes.mjs";

export const DTCG_RUNTIME_TOKEN_SET_ID = "smallpen:dtcg";

// DSE-004: stable, deterministic source identities for the generated
// Design System page. Both the Web projection (frontend shapes) and the
// Penpot change adapter (write-back translation) consume these refs, so a
// specimen resolves to the same Token Cell on both sides. Only the
// package's OWN token library is referenced: linked libraries are
// read-only and must never become write targets.
function tokenLibraryEntry(manifest, entries) {
  for (const entry of manifest.entries.tokens) {
    const value = entries[entry];
    if (Array.isArray(value?.sets) && Array.isArray(value?.themes)) {
      return value;
    }
  }
  return null;
}

// Attribute a projected Token Cell display binds for direct edits.
// DSE-R19~R24/R26: EVERY canonical type binds at least one native attribute
// (or the scalar "value"/"content" path), so a locally-owned Cell of any of
// the 20 supported types has a real editing path on the generated page and
// none of them can be degraded to read-only by missing UI wiring.
function designSystemTokenAttribute(type) {
  switch (type) {
    case "color":
      return "fill";
    case "border-radius":
      return "radius";
    case "sizing":
      return "height";
    case "spacing":
      return "gap";
    case "stroke-width":
      return "stroke-width";
    case "shadow":
      return "shadow";
    case "opacity":
      return "opacity";
    case "rotation":
      return "rotation";
    case "dimensions":
      return "dimensions";
    case "font-size":
      return "font-size";
    case "letter-spacing":
      return "letter-spacing";
    case "font-family":
      return "font-family";
    case "font-weight":
      return "font-weight";
    case "text-case":
      return "text-transform";
    case "text-decoration":
      return "text-decoration";
    case "typography":
      return "typography";
    case "boolean":
    case "number":
    case "string":
    case "other":
      return "value";
    default:
      return null;
  }
}

// DSE-R18/R26: the valid Workbench Combinations declared by a token library
// — the cartesian product of the Paired Themes grouped per Token Domain.
// Nothing is fabricated: domains and variants come verbatim from the source
// themes; a library without themes yields exactly one "default" combination.
// The product is capped to keep pathological packages from flooding the
// panorama; hitting the cap records a diagnostic instead of silently
// sampling.
const MAX_WORKBENCH_COMBINATIONS = 64;

function listWorkbenchCombinations(library) {
  const domains = new Map();
  for (const theme of library.themes ?? []) {
    const domain = String(theme.group ?? "");
    if (!domains.has(domain)) domains.set(domain, []);
    domains.get(domain).push(theme);
  }
  const capped = { capped: false };
  const domainEntries = [...domains.entries()].sort(([a], [b]) =>
    a < b ? -1 : 1,
  );
  let combos = [
    { selection: [], setIds: [], themeIds: [], variantCountByDomain: {} },
  ];
  for (const [domain, variants] of domainEntries) {
    const next = [];
    for (const combo of combos) {
      for (const theme of variants) {
        next.push({
          selection: [
            ...combo.selection,
            { domain, themeId: theme.id, themeName: theme.name },
          ],
          setIds: [...combo.setIds, ...(theme.setIds ?? [])],
          themeIds: [...combo.themeIds, theme.id],
          variantCountByDomain: {
            ...combo.variantCountByDomain,
            [domain]: variants.length,
          },
        });
      }
    }
    if (next.length > MAX_WORKBENCH_COMBINATIONS) {
      capped.capped = true;
      next.length = MAX_WORKBENCH_COMBINATIONS;
    }
    combos = next;
  }
  const combinations = combos.map((combo) => {
    const varying = combo.selection.filter(
      (part) => combo.variantCountByDomain[part.domain] > 1,
    );
    return {
      id:
        combo.themeIds.length === 1
          ? combo.themeIds[0]
          : combo.themeIds.join("+"),
      label:
        varying.length > 0
          ? varying.map((part) => part.themeName).join(" · ")
          : "Default",
      selection: combo.selection,
      setIds: combo.setIds,
      themeIds: combo.themeIds,
    };
  });
  return { combinations, capped: capped.capped };
}

// Alias chain resolver inside one package token library: "{path}" looks up
// the token by NAME across the library sets (declaration order). Cycles and
// depth overruns return the raw value with a diagnostic status instead of
// throwing, so one broken alias can not break the whole panorama.
function resolveTokenCellAlias(library, raw) {
  let value = raw;
  let resolvedFrom = null;
  const seen = new Set();
  for (let depth = 0; depth < 8; depth += 1) {
    const match =
      typeof value === "string" ? /^\{([^{}]+)\}$/.exec(value) : null;
    if (!match) return { resolved: value, resolvedFrom };
    const path = match[1];
    if (seen.has(path)) return { resolved: value, resolvedFrom, cycle: true };
    seen.add(path);
    const target = (library.sets ?? [])
      .flatMap((set) => set.tokens ?? [])
      .find((token) => token.name === path);
    if (!target) return { resolved: value, resolvedFrom, unresolved: true };
    resolvedFrom = target.id;
    value = target.$value ?? target.value;
  }
  return { resolved: value, resolvedFrom, unresolved: true };
}

// DSE-R09/R10: EVERY Cell of every set in the package's token library —
// literal, alias, archived, typography, unknown — with a stable shape id and
// its display/edit contract. Literal Cells of a spec-supported type are
// direct write targets; alias Cells and typography Cells are visible
// displays that FAIL edits with a precise code (alias expressions must be
// replaced via the Token tooling, DSE-016, never overwritten from a shape).
// The token library a generated Design System page shows. A Product of a
// Foundation + Product pair shows the Foundation's sets first, then its own,
// and the themes of both; the Foundation's sets active per the Product's
// theme selection (docs/TOKEN-THEMES.md). Foundation Cells are read-only
// there: they change in the Foundation.
function designSystemLibrary(manifest, entries, foundation) {
  const own = tokenLibraryEntry(manifest, entries);
  const foundationLibrary = foundation
    ? tokenLibraryEntry(foundation.manifest, foundation.entries)
    : null;
  if (!foundationLibrary) {
    return own
      ? { library: own, owners: new Map(own.sets.map((set) => [set.id, manifest.packageId])) }
      : null;
  }
  const selected = productFoundationThemeIds({ entries, manifest }, foundation);
  const foundationActive = activeTokenSetIds({
    ...foundationLibrary,
    activeThemeIds: selected,
  });
  const ownSets = own?.sets ?? [];
  const ownActive = own ? activeTokenSetIds(own) : new Set();
  // A Product theme with a Foundation theme's id or group/name is ambiguous
  // (docs/TOKEN-THEMES.md); the page shows the Foundation's and says so.
  const pathOf = (theme) => `${theme.group}/${theme.name}`;
  const foundationIds = new Set(foundationLibrary.themes.map(({ id }) => id));
  const foundationPaths = new Set(foundationLibrary.themes.map(pathOf));
  const conflicts = (own?.themes ?? []).filter(
    (theme) => foundationIds.has(theme.id) || foundationPaths.has(pathOf(theme)),
  );
  return {
    diagnostics: conflicts.map((theme) => ({
      code: "design_system_theme_conflict",
      message: `Product theme ${pathOf(theme)} (${theme.id}) repeats a Foundation theme; the page shows the Foundation's`,
      themeId: theme.id,
    })),
    library: {
      activeSetIds: [...foundationActive, ...ownActive],
      sets: [...foundationLibrary.sets, ...ownSets],
      themes: [
        ...foundationLibrary.themes,
        ...(own?.themes ?? []).filter((theme) => !conflicts.includes(theme)),
      ],
    },
    owners: new Map([
      ...foundationLibrary.sets.map((set) => [set.id, foundation.manifest.packageId]),
      ...ownSets.map((set) => [set.id, manifest.packageId]),
    ]),
  };
}

function designSystemTokenRefs(manifest, entries, source) {
  if (!source) return [];
  const { library, owners } = source;
  const refs = [];
  const activeSetIds = new Set(library.activeSetIds ?? []);
  let index = 0;
  for (const set of library.sets) {
    const ownerPackageId = owners.get(set.id);
    const readOnly = ownerPackageId !== manifest.packageId;
    for (const token of set.tokens ?? []) {
      const type = String(token.type ?? "");
      const value = token.$value ?? token.value;
      // Alias syntax is exactly "{path}" with no nested braces — the same
      // strict shape the resolver accepts. A JSON-string `other` Cell with
      // inner braces is a literal, not an alias reference.
      const alias =
        typeof value === "string" && /^\{[^{}]+\}$/.test(value.trim());
      const attribute = designSystemTokenAttribute(type);
      refs.push({
        ownerPackageId,
        order: index,
        path: token.name,
        raw: value,
        setId: set.id,
        setName: set.name,
        status: activeSetIds.has(set.id) ? "active" : "archived",
        tokenId: token.id,
        type,
        value,
        attribute,
        // Direct edits only for literal Cells whose type maps to an
        // editable shape attribute; everything else displays and fails.
        writable: attribute !== null && !alias && !readOnly,
        alias,
        readOnly,
      });
      index += 1;
    }
  }
  return refs;
}

// DSE-004: register the generated Design System page's editable shapes so
// the change adapter can translate native edits back to their source
// (Token Cell / component definition). Decorations (board, label)
// intentionally get NO entry: the adapter rejects writes to unmapped
// shapes on this page, which is the isolation gate (DSE-005).
export async function registerDesignSystemRuntime(runtime, registerRuntimeId, manifest, entries, domain, options) {
  const specimens = {};
  const refs = {
    specimens,
  };
  // DSE-R18/R26: the source-declared valid Workbench Combinations and the
  // 20-type catalog travel with the refs so the projection can lay out one
  // column per combination and one section per canonical type without
  // re-deriving any of it client-side.
  const source = designSystemLibrary(manifest, entries, options.foundation);
  const library = source?.library;
  const tokenRefs = designSystemTokenRefs(manifest, entries, source);
  let combinations = [];
  let combinationCellIndex = new Map();
  if (library) {
    const { combinations: listed, capped } = listWorkbenchCombinations(
      library,
    );
    combinations = listed;
    if (capped) {
      refs.diagnostics = [
        {
          code: "combination_product_capped",
          message: `Workbench Combination product exceeded ${MAX_WORKBENCH_COMBINATIONS}; the panorama keeps the first ${MAX_WORKBENCH_COMBINATIONS}.`,
        },
      ];
    }
    if (source.diagnostics?.length > 0) {
      refs.diagnostics = [...(refs.diagnostics ?? []), ...source.diagnostics];
    }
    const domainSetIds = new Set(
      (library.themes ?? []).flatMap((theme) => theme.setIds ?? []),
    );
    const activeSetIds = new Set(library.activeSetIds ?? []);
    const allCombinationIds = combinations.map((combo) => combo.id);
    for (const ref of tokenRefs) {
      let combinationIds;
      if (domainSetIds.has(ref.setId)) {
        combinationIds = combinations
          .filter((combo) => combo.setIds.includes(ref.setId))
          .map((combo) => combo.id);
      } else if (activeSetIds.has(ref.setId)) {
        // Active sets that no domain claims stay on in every combination.
        combinationIds = allCombinationIds;
      } else {
        combinationIds = [];
      }
      combinationCellIndex.set(ref.tokenId, combinationIds);
      const { resolved, resolvedFrom, unresolved, cycle } =
        resolveTokenCellAlias(library, ref.raw);
      ref.resolved = resolved;
      ref.resolvedFrom = resolvedFrom;
      ref.unresolvedAlias = unresolved === true;
      ref.aliasCycle = cycle === true;
      ref.combinationIds = combinationIds;
    }
  }
  refs.combinations = combinations;
  // One specimen shape per (Cell × combination-in-view): the panorama
  // materializes every valid combination side by side, so a Cell active in
  // N combinations carries N shapes, all mapping back to the SAME Cell.
  // With at most one combination (or legacy refs without combinations) the
  // plain `design-system-specimen:<tokenId>` id is kept.
  const specimenKeyOf = (tokenId, combinationId) =>
    combinations.length > 1 ? `${tokenId}@${combinationId}` : tokenId;
  const multiCombination = combinations.length > 1;
  const tokenGroups = new Map();
  const typeCatalog = new Map(
    SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.tokenTypes.map(
      (type) => [type, { cells: 0, type }],
    ),
  );
  for (const candidate of tokenRefs) {
    const { attribute, alias } = candidate;
    if (typeCatalog.has(candidate.type)) {
      typeCatalog.get(candidate.type).cells += 1;
    }
    const combinationIds = multiCombination
      ? (candidate.combinationIds?.length
          ? candidate.combinationIds
          : [null])
      : [null];
    for (const combinationId of combinationIds) {
      // Foundation Cells are keyed by their Package: its token ids may
      // repeat the Product's.
      const key = specimenKeyOf(
        candidate.readOnly
          ? `${candidate.ownerPackageId}:${candidate.tokenId}`
          : candidate.tokenId,
        combinationId,
      );
      const shape = await stableRuntimeUuid(
        manifest.packageId,
        "design-system-specimen",
        key,
      );
      registerRuntimeId(shape, `design-system-specimen:${key}`);
      const caption = await stableRuntimeUuid(
        manifest.packageId,
        "design-system-specimen-caption",
        key,
      );
      registerRuntimeId(
        caption,
        `design-system-specimen-caption:${key}`,
      );
      runtime.reverseDesignSystem[caption] = { kind: "label" };
      const ref = {
        ...candidate,
        attribute,
        caption,
        combinationId,
        shape,
        // DSE-R26: literal Cells of every supported type are editable
        // write targets (attribute- or value-path); alias Cells keep their
        // expression display-only for shape edits — the expression itself
        // is edited through the token-value path (Token inspector).
        writable: candidate.writable,
        alias,
      };
      if (attribute === "gap") {
        // Spacing specimens visualize the gap with two filler rects, also
        // for read-only (alias, Foundation) Cells; the fillers are mapped as
        // decoration so editing them is rejected with a precise message
        // instead of an unknown-shape error.
        ref.children = [];
        for (const childIndex of [0, 1]) {
          const child = await stableRuntimeUuid(
            manifest.packageId,
            "design-system-specimen-child",
            `${key}\0${childIndex}`,
          );
          registerRuntimeId(
            child,
            `design-system-specimen-child:${key}/${childIndex}`,
          );
          ref.children.push(child);
          runtime.reverseDesignSystem[child] = {
            kind: "specimen-child",
            ownerPackageId: candidate.ownerPackageId,
            tokenId: candidate.tokenId,
          };
        }
      }
      specimens[key] = ref;
      runtime.reverseDesignSystem[shape] = {
        kind: "token-cell",
        ...ref,
      };
    }
    const groupKey = [
      candidate.ownerPackageId,
      candidate.setId,
      candidate.type,
    ].join("\0");
    if (!tokenGroups.has(groupKey)) {
      const header = await stableRuntimeUuid(
        manifest.packageId,
        "design-system-token-group",
        groupKey,
      );
      registerRuntimeId(header, `design-system-token-group:${groupKey}`);
      runtime.reverseDesignSystem[header] = { kind: "label" };
      tokenGroups.set(groupKey, {
        header,
        ownerPackageId: candidate.ownerPackageId,
        setId: candidate.setId,
        setName: candidate.setName,
        type: candidate.type,
      });
    }
  }
  refs.tokenGroups = [...tokenGroups.values()];
  refs.types = [...typeCatalog.values()];
  // DSE-R18: Cells whose type is outside the canonical 20 are diagnosed,
  // never folded into the catalog as a 21st type.
  refs.unknownTypes = tokenRefs
    .filter((ref) => !typeCatalog.has(ref.type))
    .map((ref) => ({ path: ref.path, tokenId: ref.tokenId, type: ref.type }));
  refs.specimenKeysByToken = {};
  for (const key of Object.keys(specimens)) {
    const tokenId = specimens[key].tokenId;
    (refs.specimenKeysByToken[tokenId] ??= []).push(key);
  }
  // DSE-R17/R25: stable decoration ids for the combination column shells
  // (the floating controller focuses one combination by zooming to its
  // shell) and the 20-type catalog labels (the panorama gutter). Shells
  // and labels are presentation-only and map as labels: edits no-op.
  runtime.designSystem.combinations = {};
  for (const combo of combinations) {
    const shell = await stableRuntimeUuid(
      manifest.packageId,
      "design-system-combination-shell",
      combo.id,
    );
    registerRuntimeId(
      shell,
      `design-system-combination-shell:${combo.id}`,
    );
    runtime.designSystem.combinations[combo.id] = shell;
  }
  runtime.designSystem.types = {};
  for (const type of SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage
    .tokenTypes) {
    const label = await stableRuntimeUuid(
      manifest.packageId,
      "design-system-type-label",
      type,
    );
    registerRuntimeId(label, `design-system-type-label:${type}`);
    runtime.designSystem.types[type] = label;
  }
  // DSE-R09/R11: FULL component family catalog for the generated page —
  // every Component Set variant and every located (mainNodeId) component,
  // with no first-with-TEXT sampling and no white/unused filtering. Board
  // copies of located trees reuse the source screen node runtime ids, so
  // native edits on the copy resolve to that very node (no second id
  // space, no duplicated source). Captions are presentation-only and map
  // as decoration so text reflow riding along with a commit is a no-op.
  const familyLabel = (set, variant) => {
    const parts = (set.axes ?? [])
      .map((axis) => {
        const value = variant.selection?.[axis.id];
        return value === undefined || value === null
          ? null
          : `${axis.name}: ${value}`;
      })
      .filter((part) => part !== null);
    return parts.length > 0
      ? `${set.name} · ${parts.join("; ")}`
      : (set.name ?? "Component");
  };
  const families = [];
  {
    const setEntries = [];
    for (const entry of manifest.entries.components) {
      const value = entries[entry];
      if (!Array.isArray(value?.componentSets)) continue;
      for (const set of value.componentSets) setEntries.push(set);
    }
    setEntries.sort((left, right) =>
      String(left.id) < String(right.id) ? -1 : 1,
    );
    for (const set of setEntries) {
      for (const [variantIndex, variant] of (set.variants ?? []).entries()) {
        const caption = await stableRuntimeUuid(
          manifest.packageId,
          "design-system-component-caption",
          `${set.id}\0${variant.id}`,
        );
        registerRuntimeId(
          caption,
          `design-system-component-caption:${set.id}/${variant.id}`,
        );
        runtime.reverseDesignSystem[caption] = { kind: "label" };
        families.push({
          caption,
          componentSetId: set.id,
          kind: "variant",
          label: familyLabel(set, variant),
          rootId: variant.rootId,
          variantId: variant.id,
          variantIndex,
        });
      }
    }
  }
  {
    const locatedEntries = [...(domain.locatedComponents ?? new Map())];
    locatedEntries.sort(([left], [right]) => (left < right ? -1 : 1));
    for (const [componentId, component] of locatedEntries) {
      const caption = await stableRuntimeUuid(
        manifest.packageId,
        "design-system-component-caption",
        `${componentId}\0main`,
      );
      registerRuntimeId(
        caption,
        `design-system-component-caption:${componentId}/main`,
      );
      runtime.reverseDesignSystem[caption] = { kind: "label" };
      const family = {
        caption,
        componentId,
        kind: "located",
        label: component.name,
        mainNodeId: component.mainNodeId,
        nodeCount: 0,
        presentationId: component.presentationId,
        screenId: component.screenId,
      };
      const screenEntry = manifest.entries.screens.find(
        (candidate) => entries[candidate].id === component.screenId,
      );
      const presentation = screenEntry
        ? entries[screenEntry].presentations?.find(
            ({ id }) => id === component.presentationId,
          )
        : null;
      if (presentation?.nodes?.[component.mainNodeId]) {
        const stack = [component.mainNodeId];
        const seen = new Set();
        while (stack.length > 0) {
          const nodeId = stack.pop();
          if (seen.has(nodeId)) continue;
          seen.add(nodeId);
          const node = presentation.nodes[nodeId];
          if (!node) continue;
          seen.add(nodeId);
          family.nodeCount += 1;
          const nodeRuntimeId =
            runtime.nodes[component.screenId]?.[
              component.presentationId
            ]?.[nodeId];
          if (nodeRuntimeId) {
            runtime.reverseDesignSystem[nodeRuntimeId] = {
              componentId,
              kind: "located-component-node",
              nodeId,
              ownerPackageId: manifest.packageId,
              presentationId: component.presentationId,
              screenId: component.screenId,
            };
          }
          for (const child of node.children ?? []) stack.push(child);
        }
      }
      families.push(family);
    }
  }
  refs.families = families;
  const componentSamples = await createComponentSamples(
    { manifest, entries, domain }, families, combinations,
  );
  refs.componentSamples = componentSamples.samples;
  Object.assign(runtime.reverseDesignSystem, componentSamples.reverse);
  // A Product's page also shows the Foundation Component Sets its Screens
  // use. They stay read-only here: they are edited in the Foundation.
  const sharedFoundation = options.foundation;
  if (
    sharedFoundation &&
    sharedFoundation.manifest.packageId !== manifest.packageId
  ) {
    const foundationId = sharedFoundation.manifest.packageId;
    const used = new Set();
    for (const entry of manifest.entries.screens) {
      for (const presentation of entries[entry].presentations ?? []) {
        for (const node of Object.values(presentation.nodes ?? {})) {
          const reference = node.instance?.component;
          if (reference?.packageId === foundationId) {
            used.add(reference.assetId);
          }
        }
      }
    }
    const usedSets = [...sharedFoundation.domain.componentSets.values()]
      .filter((set) => used.has(set.id))
      .sort((left, right) => (String(left.id) < String(right.id) ? -1 : 1));
    const foundationFamilies = [];
    for (const set of usedSets) {
      for (const [variantIndex, variant] of (set.variants ?? []).entries()) {
        foundationFamilies.push({
          componentSetId: set.id,
          kind: "variant",
          label: familyLabel(set, variant),
          rootId: variant.rootId,
          variantId: variant.id,
          variantIndex,
        });
      }
    }
    if (foundationFamilies.length > 0) {
      const shared = await createComponentSamples(
        sharedFoundation,
        foundationFamilies,
        combinations,
      );
      // Fresh ids in this Package, so the Product's page never reuses the
      // Foundation file's shape ids. The cached samples stay unchanged.
      const local = async (id) =>
        stableRuntimeUuid(manifest.packageId, "foundation-sample", id);
      for (const sample of shared.samples) {
        const runtimeNodes = {};
        const sources = {};
        for (const [nodeId, runtimeId] of Object.entries(sample.runtimeNodes)) {
          const id = await local(runtimeId);
          runtimeNodes[nodeId] = id;
          sources[nodeId] = { ...sample.sources[nodeId], readOnly: true };
          runtime.reverseDesignSystem[id] = sources[nodeId];
        }
        const caption = await local(sample.caption);
        runtime.reverseDesignSystem[caption] = { kind: "label" };
        refs.componentSamples.push({
          ...sample,
          caption,
          readOnly: true,
          runtimeNodes,
          sources,
        });
      }
    }
  }
  // DSE-R12: every screen presentation appears as a page-content entry.
  // Board copies reuse the source node runtime ids, so edits translate to
  // that occurrence on its own screen (instance overrides stay overrides —
  // masters are only touched through component-definition nodes).
  const pages = [];
  for (const entry of manifest.entries.screens) {
    const screen = entries[entry];
    for (const presentation of screen.presentations ?? []) {
      const rootIds = Array.isArray(presentation.rootIds)
        ? [...presentation.rootIds]
        : presentation.rootId
          ? [presentation.rootId]
          : [];
      const caption = await stableRuntimeUuid(
        manifest.packageId,
        "design-system-page-caption",
        `${screen.id}\0${presentation.id}`,
      );
      registerRuntimeId(
        caption,
        `design-system-page-caption:${screen.id}/${presentation.id}`,
      );
      runtime.reverseDesignSystem[caption] = { kind: "label" };
      const page = {
        caption,
        kind: "page",
        label: `${screen.name} · ${presentation.name}`,
        nodeCount: 0,
        presentationId: presentation.id,
        rootId: rootIds[0] ?? null,
        rootIds,
        screenId: screen.id,
      };
      for (const nodeId of Object.keys(presentation.nodes ?? {})) {
        const nodeRuntimeId =
          runtime.nodes[screen.id]?.[presentation.id]?.[nodeId];
        // Component-definition registrations (located trees) win: their
        // semantics are identical, but the precise kind is kept for
        // diagnostics.
        if (nodeRuntimeId && !runtime.reverseDesignSystem[nodeRuntimeId]) {
          runtime.reverseDesignSystem[nodeRuntimeId] = {
            kind: "page-node",
            nodeId,
            ownerPackageId: manifest.packageId,
            presentationId: presentation.id,
            screenId: screen.id,
          };
        }
      }
      page.nodeCount = Object.keys(presentation.nodes ?? {}).length;
      pages.push(page);
    }
  }
  refs.pages = pages;
  runtime.designSystemRefs = refs;
  runtime.reverseDesignSystem[runtime.designSystem.board] = {
    kind: "board",
  };
  runtime.reverseDesignSystem[runtime.designSystem.tokenLabel] = {
    kind: "label",
  };
  // Section headers are decoration: the workspace's text measurement pass
  // resizes auto-width texts on the open page, and those rides-along edits
  // must no-op instead of failing the whole commit.
  runtime.reverseDesignSystem[runtime.designSystem.tokensSection] = {
    kind: "label",
  };
  runtime.reverseDesignSystem[runtime.designSystem.componentsSection] = {
    kind: "label",
  };
  runtime.reverseDesignSystem[runtime.designSystem.pagesSection] = {
    kind: "label",
  };
  runtime.reverseDesignSystem[runtime.designSystem.tokensEmpty] = {
    kind: "label",
  };
  runtime.reverseDesignSystem[runtime.designSystem.componentsEmpty] = {
    kind: "label",
  };
  runtime.reverseDesignSystem[runtime.designSystem.pagesEmpty] = {
    kind: "label",
  };
}
