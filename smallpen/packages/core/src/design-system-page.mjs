import { projectScreen } from "./design-projection.mjs";
import { CARD_GAP, CARD_PAD, COMPONENT_INNER_MIN, DESIGN_SYSTEM_PAGE_VERSION, NOTE_COLOR, NOTE_GAP, PAD, PAGE_FILL, TOKEN_TYPES } from "./design-system-page/constants.mjs";
import { PageBuilder, designSystemTextMetrics } from "./design-system-page/text.mjs";
import { compare } from "./design-system-page/util.mjs";
import { classificationOrder, familyCard, familySummary, locatedItem, representativeComponentSamples, sampleItem, sampleSize } from "./design-system-page/samples.mjs";
import { SECTION_GAP, allTokenSpecimens, colorFamily, colorSection, flow, spanColumns, tokenSection } from "./design-system-page/token-sections.mjs";
export { DESIGN_SYSTEM_PAGE_VERSION } from "./design-system-page/constants.mjs";
export { designSystemTextMetrics } from "./design-system-page/text.mjs";
export { allTokenSpecimens, colorFamily, designSystemColumns } from "./design-system-page/token-sections.mjs";
export { representativeComponentSamples } from "./design-system-page/samples.mjs";

// refs: runtime.designSystemRefs (full, not the compact wire form).
// ids: runtime.designSystem (board, tokenLabel, componentsSection,
// tokensEmpty, componentsEmpty, types). options.locale picks the label
// language; options.locatedSize(family) measures located families.
// A part of the page: options.only ("tokens" | "components") drops the
// other half, options.allVariantsOf (Set of Component Set ids) shows every
// variant of those sets instead of a representative few, and
// options.minWidth and options.minColumns narrow a small page.
// options.transparentComponents keeps generated export chrome outside the
// component pixels: transparent canvas/samples and spaced, unbacked notes.
export function buildDesignSystemPage(refs = {}, ids = {}, options = {}) {
  const compactComponents = options.transparentComponents === true && options.only === "components";
  const pagePad = compactComponents ? NOTE_GAP : PAD;
  const cardPad = compactComponents ? 0 : CARD_PAD;
  const builder = new PageBuilder({ locale: options.locale, seed: options.seed ?? ids.board, transparentComponents: options.transparentComponents, compactComponents });
  const typeIds = ids.types ?? {};

  // Components first: their columns set the page width the tokens use.
  const samples = refs.componentSamples ?? [];
  const sampleIndex = new Map(samples.map((sample, index) => [sample, index]));
  const ordered = samples
    .map((sample, index) => ({ index, sample }))
    .sort((left, right) =>
      compare(
        [classificationOrder(left.sample), left.sample.classification, left.sample.componentSetId, left.sample.variantIndex, left.sample.combinationIndex, left.index],
        [classificationOrder(right.sample), right.sample.classification, right.sample.componentSetId, right.sample.variantIndex, right.sample.combinationIndex, right.index],
      ))
    .map(({ sample }) => sample);
  const entries = [];
  for (const sample of ordered) {
    const last = entries.at(-1);
    if (last && last.setId === sample.componentSetId) last.samples.push(sample);
    else entries.push({ category: sample.classification ?? null, samples: [sample], setId: sample.componentSetId });
  }
  for (const entry of entries) {
    const firstCombination = Math.min(...entry.samples.map((sample) => sample.combinationIndex ?? 0));
    const allVariants = options.allVariantsOf?.has(entry.setId);
    const chosen = allVariants
      ? entry.samples.filter((sample) => (sample.combinationIndex ?? 0) === firstCombination)
      : representativeComponentSamples(entry.samples);
    entry.title = entry.samples[0].familyName;
    const variants = new Map(entry.samples.map((sample) => [sample.variantId, sample]));
    const omitDefaultCaption = compactComponents && variants.size === 1 && chosen.length === 1 &&
      !(chosen[0].axes ?? []).length && !chosen[0].combinationLabel;
    entry.items = chosen.map((sample) => sampleItem(builder, sampleIndex, chosen[0], sample, !omitDefaultCaption));
    const shown = new Set(chosen.map((sample) => sample.variantId));
    const props = (sample) => Object.fromEntries((sample.axes ?? []).map((axis) => [axis.name, sample.selection?.[axis.id]]));
    entry.preview = {
      component: entry.title,
      mode: allVariants ? "all-variants" : "representative",
      shownVariants: shown.size,
      totalVariants: variants.size,
      shownSamples: chosen.length,
      totalSamples: entry.samples.length,
      omittedVariants: [...variants].filter(([id]) => !shown.has(id)).map(([, sample]) => props(sample)),
      backdrops: chosen.flatMap((sample, index) => entry.items[index].backing ? [{
        variant: props(sample),
        ...(sample.combinationLabel ? { theme: sample.combinationLabel } : {}),
        color: entry.items[index].backing,
      }] : []),
    };
    const scope = builder.label("preview.variants", shown.size, variants.size);
    entry.summary = [
      familySummary(builder, entry.samples, compactComponents ? "\n" : " · "),
      compactComponents ? [scope, ...(allVariants ? [] : [builder.label("preview.representative")])].join("\n")
        : `${scope} · ${builder.label(allVariants ? "preview.all-variants" : "preview.representative")}`,
    ].filter(Boolean).join("\n");
  }
  const located = (refs.families ?? [])
    .map((family, index) => ({ family, index }))
    .filter(({ family }) => samples.length === 0 || family.kind === "located");
  for (const { family, index } of located) {
    const size = options.locatedSize?.(family);
    if (!size) continue;
    entries.push({ category: null, items: [locatedItem(builder, family, index, size)], summary: null, title: null });
  }
  // Compact exports fit two small samples per row and allow a taller card
  // before widening it. The normal design-system grid keeps its sizing.
  const inner = Math.max(compactComponents ? 240 : COMPONENT_INNER_MIN, ...entries.map((entry) => {
    const widest = Math.max(...entry.items.map((item) => item.width));
    return compactComponents && entry.items.length > 1 && widest <= 240 ? 2 * widest + NOTE_GAP : widest;
  }));
  const columnWidth = inner + 2 * cardPad;
  const cardAt = (entry, span) =>
    familyCard(builder, entry.title, entry.summary, entry.items, span * columnWidth + (span - 1) * CARD_GAP - 2 * cardPad);
  for (const entry of entries) {
    entry.span = 1;
    while (entry.span < 4) {
      const card = cardAt(entry, entry.span);
      if (card.height <= card.width * (compactComponents ? 1.5 : 1)) break;
      entry.span += 1;
    }
  }
  const area = entries.reduce((sum, entry) => {
    const card = cardAt(entry, entry.span);
    return sum + card.width * card.height;
  }, 0);
  const columns =
    entries.length === 0
      ? 1
      : Math.min(8, Math.max(options.minColumns ?? (compactComponents ? 1 : 4), ...entries.map((entry) => entry.span), Math.ceil(Math.sqrt(area / (1.5 * columnWidth * columnWidth)))));
  const contentWidth = Math.max(options.minWidth ?? (compactComponents ? 0 : 2000), columns * columnWidth + (columns - 1) * CARD_GAP);

  // Tokens, top to bottom: each color family, typography, then the smaller
  // sections across four columns. Wide specimens reserve more columns.
  const specimens = options.only === "components" ? [] : allTokenSpecimens(refs.specimens, refs.combinations);
  const families = [];
  const byFamily = new Map();
  for (const ref of specimens.filter((candidate) => candidate.type === "color")) {
    const family = colorFamily(ref.path);
    if (!byFamily.has(family)) {
      byFamily.set(family, []);
      families.push(family);
    }
    byFamily.get(family).push(ref);
  }
  const colorBlocks = families.map((family) => colorSection(builder, refs, family, byFamily.get(family), contentWidth));
  const wide = [];
  if (colorBlocks.length > 0) {
    const placed = flow(colorBlocks, contentWidth, SECTION_GAP, 56);
    wide.push({
      height: placed.endY,
      draw: (x, y0) => colorBlocks.flatMap((block, index) =>
        block.draw(x + placed.positions[index][0], y0 + placed.positions[index][1])),
    });
  }
  const typography = specimens.filter((ref) => ref.type === "typography");
  if (typography.length > 0) {
    wide.push(tokenSection(builder, refs, "typography", typography, contentWidth, typeIds.typography));
  }
  const smallWidth = (contentWidth - 3 * 64) / 4;
  const small = [];
  for (const type of TOKEN_TYPES) {
    if (type === "color" || type === "typography") continue;
    const members = specimens.filter((ref) => ref.type === type);
    if (members.length > 0) {
      const item = tokenSection(builder, refs, type, members, smallWidth, typeIds[type]);
      const span = Math.ceil((item.width + CARD_GAP) / (smallWidth + CARD_GAP));
      if (span > 4) wide.push(item);
      else small.push({ ...item, span });
    }
  }

  const children = [];
  let y = pagePad;
  if (options.only !== "components") {
    children.push(builder.text(pagePad, y, builder.label("title"), { fontSize: 28, fontWeight: 700 }, { runtimeId: ids.tokenLabel }));
    y += 64;
    if (wide.length === 0 && small.length === 0) {
      children.push(builder.text(pagePad, y, builder.label("no-tokens"), { fontSize: 13, opacity: 0.55 }, { runtimeId: ids.tokensEmpty }));
      y += 28 + SECTION_GAP;
    }
    for (const item of wide) {
      children.push(...item.draw(pagePad, y));
      y += item.height + SECTION_GAP;
    }
    if (small.length > 0) {
      const placed = spanColumns(small, pagePad, y, 4, smallWidth);
      small.forEach((item, index) => children.push(...item.draw(placed.positions[index][0], placed.positions[index][1])));
      y = placed.endY + SECTION_GAP;
    }
    y += 16;
  }

  // Components under the tokens, grouped by classification.
  let right = pagePad + (compactComponents && entries.length
    ? Math.max(0, options.minWidth ?? 0) : Math.max(contentWidth, ...wide.map((item) => item.width ?? 0)));
  if (options.only !== "tokens") {
    if (!builder.transparentComponents || entries.length === 0) {
      children.push(builder.text(pagePad, y, builder.label("components-source"),
        { fontSize: 22, fontWeight: 700, ...(builder.transparentComponents ? { color: NOTE_COLOR } : {}) },
        { runtimeId: ids.componentsSection, ...(builder.transparentComponents ? { componentNote: true } : {}) }));
      y += 48;
    }
    const groups = [];
    for (const entry of entries) {
      const span = Math.min(entry.span, columns);
      const card = { ...cardAt(entry, span), span };
      const last = groups.at(-1);
      if (last && last.category === entry.category) last.cards.push(card);
      else groups.push({ cards: [card], category: entry.category });
    }
    if (groups.length === 0) {
      const emptySize = builder.transparentComponents ? 14 : 13;
      const emptyHeight = designSystemTextMetrics(builder.label("no-components"), emptySize).height + (builder.transparentComponents ? 6 : 0);
      children.push(builder.text(pagePad, y, builder.label("no-components"),
        { fontSize: emptySize, ...(builder.transparentComponents ? { color: NOTE_COLOR, fontWeight: 600 } : { opacity: 0.55 }) },
        { runtimeId: ids.componentsEmpty, ...(builder.transparentComponents ? { componentNote: true } : {}) }, { height: emptyHeight }));
      y += builder.transparentComponents ? emptyHeight + 16 : 28;
    }
    for (const group of groups) {
      if (!builder.transparentComponents)
        children.push(builder.text(pagePad, y, `${group.category ?? builder.label("component")} · ${group.cards.length}`, { fontSize: 15, fontWeight: 600, opacity: 0.6 }));
      const placed = spanColumns(group.cards, pagePad, y + (builder.transparentComponents ? 0 : 34), columns, columnWidth);
      group.cards.forEach((card, index) => {
        children.push(...card.draw(placed.positions[index][0], placed.positions[index][1]));
      });
      right = Math.max(right, placed.maxX);
      y = placed.endY + SECTION_GAP;
    }
  }
  const width = right + pagePad;
  const height = y - (compactComponents && entries.length === 0 ? 0 : SECTION_GAP) + pagePad;
  // Component notes have no panels. Keep unrelated Token label backings.
  const pageChildren = builder.transparentComponents ? children.flatMap((id) => {
    const node = builder.nodes[id];
    if (node.type !== "TEXT" || node.designSystem.annotationGroup || node.designSystem.componentNote) return [id];
    return [builder.rect(node.x - 4, node.y - 2, node.width + 8, node.height + 4, "#ffffff",
      { name: `Annotation background · ${node.name}` },
      { role: "annotation-background" }), id];
  }) : children;
  const rootId = builder.add(
    {
      children: pageChildren,
      fills: builder.transparentComponents ? [] : [{ color: PAGE_FILL, type: "solid" }],
      height,
      id: "node_ds_page",
      name: builder.label("title"),
      type: "FRAME",
      width,
      x: 0,
      y: 0,
    },
    ids.board ? { runtimeId: ids.board } : undefined,
  );
  return {
    height,
    nodes: builder.nodes,
    ...(options.only === "tokens" || !samples.length ? {} : { preview: {
      kind: "component-catalog",
      ...(builder.transparentComponents ? {
        componentBackground: "transparent", annotationBackground: "transparent",
        annotationBorder: "none", annotationLabel: builder.label("preview.annotation"),
      } : {}),
      components: entries.flatMap((entry) => entry.preview ? [entry.preview] : []),
      note: builder.transparentComponents
        ? "Displayed samples only; this preview does not validate every theme or context combination. Component notes use larger bold text with no background or frame and leave clear space around samples. Component regions retain authored fills and alpha without added backgrounds."
        : "Displayed samples only; this preview does not validate every theme or context combination. Backdrops are added for preview and are not component fills.",
    } }),
    rootId,
    runtimeIds: builder.runtimeIds,
    version: DESIGN_SYSTEM_PAGE_VERSION,
    width,
  };
}

// The page as one renderable node tree: each sample placeholder becomes the
// sample's own nodes (ids prefixed so samples never collide) at its spot.
// locatedNodes(family) returns {nodes, rootId} for a located family.
export function expandDesignSystemPage(page, refs = {}, options = {}) {
  const nodes = {};
  for (const [id, node] of Object.entries(page.nodes)) {
    const { designSystem, ...rest } = node;
    nodes[id] = { ...rest, children: [...(node.children ?? [])] };
  }
  for (const [id, node] of Object.entries(page.nodes)) {
    const role = node.designSystem?.role;
    let source = null;
    if (role === "component-sample") {
      const sample = refs.componentSamples?.[node.designSystem.sample];
      if (sample?.nodes && !sample.error) source = { nodes: sample.nodes, rootId: sample.rootId };
    } else if (role === "located-family") {
      source = options.locatedNodes?.(refs.families?.[node.designSystem.family]) ?? null;
    }
    if (!source) continue;
    const prefix = `${id}::`;
    for (const [childId, child] of Object.entries(source.nodes)) {
      nodes[prefix + childId] = {
        ...structuredClone(child),
        children: (child.children ?? []).map((grandchild) => prefix + grandchild),
        id: prefix + childId,
        ...(childId === source.rootId ? { x: 0, y: 0 } : {}),
      };
    }
    nodes[id].children = [prefix + source.rootId];
  }
  return { nodes, rootId: page.rootId, ...(page.preview ? { preview: page.preview } : {}) };
}

// A located family's component tree as its screen projects it, for the
// page (size) and the renderer (nodes). Null when it cannot be projected.
export function locatedFamilySource(snapshot, family, options = {}) {
  if (!family?.screenId || !family.mainNodeId) return null;
  let projected;
  try {
    projected = projectScreen(snapshot, family.screenId, {
      foundation: options.foundation,
      libraries: options.libraries,
      presentationId: family.presentationId,
    });
  } catch {
    return null;
  }
  const nodes = {};
  const visit = (id) => {
    const node = projected.nodes[id];
    if (!node || nodes[id]) return;
    nodes[id] = node;
    for (const child of node.children ?? []) visit(child);
  };
  visit(family.mainNodeId);
  if (!nodes[family.mainNodeId]) return null;
  const source = { nodes, rootId: family.mainNodeId };
  return { ...source, size: sampleSize(source) };
}

// Page options for a Package: located families measured from their screens.
export function designSystemPageOptions(snapshot, options = {}) {
  return {
    locale: options.locale,
    locatedSize: (family) => locatedFamilySource(snapshot, family, options)?.size ?? null,
  };
}
