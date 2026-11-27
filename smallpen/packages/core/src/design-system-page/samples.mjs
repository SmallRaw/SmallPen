import { colorAlpha, compactTextWidth, designSystemTextMetrics, hexColor, isWhite, lineWidth, luminance, wrapText } from "./text.mjs";
import { compare, stableStringify } from "./util.mjs";
import { CARD_PAD, CARD_STROKE, INK, NOTE_COLOR, NOTE_GAP, PREVIEW_FIELDS } from "./constants.mjs";
import { flow } from "./token-sections.mjs";

export function sampleSize(sample) {
  if (sample.error) {
    const metrics = designSystemTextMetrics(sample.error, 14);
    return [metrics.width, metrics.height];
  }
  let width = 0;
  let height = 0;
  const walk = (id, ox, oy) => {
    const node = sample.nodes?.[id];
    if (!node) return;
    const x = id === sample.rootId ? 0 : ox + (node.x ?? 0);
    const y = id === sample.rootId ? 0 : oy + (node.y ?? 0);
    width = Math.max(width, x + (node.width ?? 0));
    height = Math.max(height, y + (node.height ?? 0));
    for (const child of node.children ?? []) walk(child, x, y);
  };
  walk(sample.rootId, 0, 0);
  return [width, height];
}

function sampleFeatures(sample, colors) {
  if (sample.error) return new Set([stableStringify(["error", sample.error])]);
  const features = new Set();
  const strip = (value) => {
    if (Array.isArray(value)) return value.map(strip);
    if (value && typeof value === "object") {
      const out = {};
      for (const [key, item] of Object.entries(value)) {
        if (key === "text" || key === "typographyRef" || (!colors && key === "color")) continue;
        out[key] = strip(item);
      }
      return out;
    }
    return value;
  };
  const walk = (id, path) => {
    const node = sample.nodes?.[id];
    if (!node) return;
    const children = (node.children ?? []).filter((child) => sample.nodes?.[child]?.visible !== false);
    features.add(stableStringify([path, "children", children.length]));
    for (const [field, value] of Object.entries(node)) {
      if (!PREVIEW_FIELDS.has(field)) continue;
      const shown = path.length === 0 && (field === "x" || field === "y") ? 0 : value;
      features.add(stableStringify([path, field, strip(shown)]));
    }
    if (path.length === 0) {
      features.add(stableStringify([path, "x", 0]));
      features.add(stableStringify([path, "y", 0]));
    }
    children.forEach((child, index) => walk(child, [...path, index]));
  };
  walk(sample.rootId, []);
  return features;
}

const THEME_AXIS = { id: "\0theme", name: "Theme" };

function sampleAxisValue(sample, axis) {
  return axis === THEME_AXIS
    ? sample.combinationId ?? sample.combinationLabel
    : sample.selection?.[axis.id];
}

// Default, isolated axis changes, then structurally unusual combinations.
// Palette-only combinations belong to Tokens, not repeated component trees.
export function representativeComponentSamples(samples) {
  const baseline = samples[0];
  const axes = [...(baseline.axes ?? []), THEME_AXIS];
  const distance = (sample) =>
    axes.filter((axis) => sampleAxisValue(baseline, axis) !== sampleAxisValue(sample, axis)).length;
  const records = samples.map((sample, index) => {
    const features = sampleFeatures(sample, true);
    const structure = sampleFeatures(sample, false);
    const far = distance(sample);
    return { distance: far, features, index, novelty: far > 1 ? structure : features, sample, structure };
  });
  const subset = (set, covered) => [...set].every((feature) => covered.has(feature));
  const chosen = [baseline];
  const covered = new Set([...records[0].features, ...records[0].structure]);
  const done = new Set([0]);
  const add = (record) => {
    done.add(record.index);
    if (subset(record.features, covered)) return;
    chosen.push(record.sample);
    for (const feature of record.features) covered.add(feature);
    for (const feature of record.structure) covered.add(feature);
  };
  for (const axis of axes) {
    const values = [];
    for (const sample of samples) {
      const value = sampleAxisValue(sample, axis);
      if (!values.includes(value)) values.push(value);
    }
    for (const value of values) {
      const record = records
        .filter((candidate) => sampleAxisValue(candidate.sample, axis) === value)
        .sort((left, right) => compare([left.distance, left.index], [right.distance, right.index]))[0];
      if (record && !done.has(record.index)) add(record);
    }
  }
  for (;;) {
    let best = null;
    let bestKey = null;
    for (const record of records) {
      if (done.has(record.index)) continue;
      let novelty = 0;
      for (const feature of record.novelty) if (!covered.has(feature)) novelty += 1;
      const key = [-novelty, record.distance, record.index];
      if (!bestKey || compare(key, bestKey) < 0) {
        best = record;
        bestKey = key;
      }
    }
    if (!best || subset(best.novelty, covered)) return chosen;
    add(best);
  }
}

function axisValueLabel(builder, axis, value) {
  return builder.axisLabel(axis.labels?.[value] ?? value);
}

function sampleCaption(builder, baseline, sample) {
  const own = (sample.axes ?? []).filter((axis) => sampleAxisValue(sample, axis) !== undefined)
    .map((axis) => axisValueLabel(builder, axis, sampleAxisValue(sample, axis)));
  if (builder.transparentComponents) {
    if (sample.combinationLabel) own.push(builder.axisLabel(sample.combinationLabel));
    return own.length > 0 ? own.join(" · ") : builder.label("axis.default");
  }
  const axes = [...(sample.axes ?? []), THEME_AXIS];
  const changes = axes.flatMap((axis) => {
    const value = sampleAxisValue(sample, axis);
    if (value === sampleAxisValue(baseline, axis)) return [];
    return [axis === THEME_AXIS ? builder.axisLabel(sample.combinationLabel) : axisValueLabel(builder, axis, value)];
  });
  if (changes.length > 0) return changes.join(" · ");
  // The first sample names its own values ("todo"), not "Default": a reader
  // looks for the variant by the names the component uses.
  return own.length > 0 ? own.join(" · ") : builder.label("axis.default");
}

// Name each axis and its values; compact sheets put each axis on its own line.
export function familySummary(builder, samples, separator = " · ") {
  const axes = samples[0].axes ?? [];
  const parts = axes.map((axis) => {
    const used = [];
    for (const sample of samples) {
      const value = sampleAxisValue(sample, axis);
      if (value !== undefined && !used.includes(String(value))) used.push(String(value));
    }
    const ordered = (axis.domain ?? used).map(String).filter((value) => used.includes(value));
    return `${builder.axisLabel(axis.name)}: ${ordered.map((value) => axisValueLabel(builder, axis, value)).join(" / ")}`;
  });
  const themes = [];
  for (const sample of samples) {
    if (!sample.allCombinations && sample.combinationLabel && !themes.includes(sample.combinationLabel)) {
      themes.push(sample.combinationLabel);
    }
  }
  if (themes.length > 1) {
    parts.push(`${builder.axisLabel("Theme")}: ${themes.map((theme) => builder.axisLabel(theme)).join(" / ")}`);
  }
  return parts.join(separator);
}

function opaqueBackground(node) {
  return node && node.type !== "TEXT" && (node.opacity ?? 1) === 1 &&
    (node.fills ?? []).some((fill) => {
      const hex = hexColor(fill.color);
      return hex && (fill.opacity ?? 1) * colorAlpha(hex) === 1;
    });
}

function sampleBackdrop(sample) {
  if (opaqueBackground(sample.nodes?.[sample.rootId])) return null;
  let white = false;
  let light = false;
  const visit = (id, covered = false) => {
    const node = sample.nodes?.[id];
    if (!node || node.visible === false || node.opacity === 0) return;
    const background = covered || opaqueBackground(node);
    white ||= (node.fills ?? []).some((fill) =>
      isWhite(fill.color) && (fill.opacity ?? 1) * colorAlpha(hexColor(fill.color)) > 0,
    );
    if (!background && node.type === "TEXT" &&
      [...(node.fills ?? []), ...(node.textBlocks ?? []).flatMap((block) => (block.runs ?? []).flatMap((run) => run.fills ?? []))]
        .some((fill) => {
          const hex = hexColor(fill.color);
          return hex && (fill.opacity ?? 1) * colorAlpha(hex) > 0 && luminance(hex) > 160;
        })) light = true;
    for (const child of node.children ?? []) visit(child, background);
  };
  visit(sample.rootId);
  return light ? INK : white ? "#f1f5f9" : null;
}

export function sampleItem(builder, sampleIndex, baseline, sample, showCaption = true) {
  const [w, h] = sampleSize(sample);
  const backing = builder.transparentComponents ? null : sampleBackdrop(sample);
  const captionSize = builder.transparentComponents ? 14 : 12;
  const rawCaption = [sampleCaption(builder, baseline, sample), ...(backing ? [builder.label("preview.background", backing)] : [])].join("\n");
  const caption = builder.compactComponents
    ? wrapText(rawCaption, captionSize, Math.max(240, w), compactTextWidth) : rawCaption;
  const metrics = designSystemTextMetrics(caption, captionSize);
  if (builder.compactComponents)
    metrics.width = Math.max(metrics.width, ...caption.split("\n").map((line) => compactTextWidth(line, captionSize)));
  const captionHeight = metrics.height + (builder.transparentComponents ? 6 : 0);
  const width = Math.max(120, w, metrics.width);
  const top = !showCaption ? 0 : builder.transparentComponents ? captionHeight + NOTE_GAP : Math.max(28, metrics.height + 8);
  return {
    backing,
    height: h + top + 8,
    width,
    draw(x, y) {
      const ids = showCaption ? [
        builder.text(x, y, caption, { fontSize: captionSize, ...(builder.transparentComponents ? { color: NOTE_COLOR, fontWeight: 600 } : { opacity: 0.6 }) },
          { role: "caption", runtimeId: sample.caption, ...(builder.transparentComponents ? { componentNote: true } : {}) },
          { name: caption, height: captionHeight }),
      ] : [];
      if (backing) ids.push(builder.rect(x, y + top, w, h, backing, { cornerRadius: 4 }));
      ids.push(builder.add({
        fills: [],
        height: h,
        name: sample.familyName ?? "Component",
        type: "FRAME",
        width: w,
        x,
        y: y + top,
      }, { role: "component-sample", sample: sampleIndex.get(sample) }));
      return ids;
    },
  };
}

export function familyCard(builder, title, summary, items, innerWidth) {
  const cardPad = builder.compactComponents ? 0 : CARD_PAD;
  const titleSize = 18;
  const titleText = title && builder.transparentComponents
    ? wrapText(`${builder.label("preview.annotation")} · ${title}`, titleSize, innerWidth,
      builder.compactComponents ? compactTextWidth : lineWidth) : title;
  const titleHeight = title ? designSystemTextMetrics(titleText, titleSize).height + (builder.transparentComponents ? 6 : 0) : 0;
  const titleSpace = title ? builder.transparentComponents ? titleHeight + 8 : 30 : 0;
  const summarySize = builder.transparentComponents ? 14 : 12;
  const summaryText = summary ? wrapText(summary, summarySize, innerWidth) : "";
  const summaryHeight = summaryText ? designSystemTextMetrics(summaryText, summarySize).height + (builder.transparentComponents ? 6 : 0) : 0;
  const top =
    cardPad +
    titleSpace +
    (summaryText ? summaryHeight + 8 : 0) +
    (title || summaryText ? builder.transparentComponents ? NOTE_GAP : 12 : 0);
  const placed = flow(items, innerWidth, 24, builder.transparentComponents ? 24 : 32);
  const width = innerWidth + 2 * cardPad;
  const height = top + placed.endY + cardPad;
  return {
    height,
    width,
    draw(x, y) {
      const annotationGroup = builder.transparentComponents ? `component-note-${x}-${y}` : undefined;
      // An outline only: a card fill would hide the edges of components
      // drawn in the same color.
      const ids = builder.transparentComponents ? [] : [builder.rect(x, y, width, height, null, {
        cornerRadius: 12,
        name: `Component card · ${title ?? ""}`,
        strokes: [{ alignment: "inner", color: CARD_STROKE, type: "solid", width: 1 }],
      })];
      if (title) ids.push(builder.text(x + cardPad, y + cardPad, titleText,
        { fontSize: titleSize, fontWeight: builder.transparentComponents ? 700 : 600, ...(builder.transparentComponents ? { color: NOTE_COLOR } : {}) },
        annotationGroup ? { annotationGroup } : undefined,
        builder.transparentComponents ? { width: innerWidth, height: titleHeight, name: title } : {}));
      if (summaryText) {
        ids.push(builder.text(x + cardPad, y + cardPad + titleSpace, summaryText,
          { fontSize: summarySize, ...(builder.transparentComponents ? { color: NOTE_COLOR, fontWeight: 600 } : { opacity: 0.55 }) },
          annotationGroup ? { annotationGroup } : undefined, { width: innerWidth, height: summaryHeight }));
      }
      items.forEach((item, index) => {
        ids.push(...item.draw(x + cardPad + placed.positions[index][0], y + top + placed.positions[index][1]));
      });
      return ids;
    },
  };
}

export function locatedItem(builder, family, familyIndex, size) {
  const label = family.label ?? builder.label("component");
  const caption = builder.transparentComponents ? `${builder.label("preview.annotation")} · ${label}` : label;
  const [w, h] = size;
  const captionSize = builder.transparentComponents ? 14 : 13;
  const metrics = designSystemTextMetrics(caption, captionSize);
  const captionHeight = metrics.height + (builder.transparentComponents ? 6 : 0);
  const top = builder.transparentComponents ? captionHeight + NOTE_GAP : 28;
  return {
    height: Math.max(h, 48) + top,
    width: Math.max(w, 200, metrics.width),
    draw(x, y) {
      return [
        builder.text(x, y, caption, { fontSize: captionSize, ...(builder.transparentComponents ? { color: NOTE_COLOR, fontWeight: 600 } : { opacity: 0.75 }) },
          { role: "caption", runtimeId: family.caption, ...(builder.transparentComponents ? { annotationGroup: `located-note-${familyIndex}` } : {}) },
          { name: label, height: captionHeight }),
        builder.add({ fills: [], height: h, name: label, type: "FRAME", width: w, x, y: y + top },
          { family: familyIndex, role: "located-family" }),
      ];
    },
  };
}

export function classificationOrder(sample) {
  return sample.classification === "Primitive" ? 0 : 1;
}

// --- the page ---------------------------------------------------------------
