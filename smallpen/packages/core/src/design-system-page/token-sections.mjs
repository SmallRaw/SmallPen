import { compare, stableStringify } from "./util.mjs";
import { BRAND, CARD_GAP, COLOR_CELL, FONT, INK, SWATCH_H, SWATCH_W, VISUAL_WIDTH } from "./constants.mjs";
import { clamp, colorAlpha, designSystemTextMetrics, displayValue, hexColor, humanValue, wrapText } from "./text.mjs";

// Every Token Cell once: a Cell observed in several combinations shows the
// same value in each. Cells sharing a path (one per theme) sit together.
export function allTokenSpecimens(specimens, combinations) {
  const comboIndex = new Map((combinations ?? []).map((combo, index) => [combo.id, index]));
  const comboLabel = new Map((combinations ?? []).map((combo) => [combo.id, combo.label]));
  const entries = Object.entries(specimens ?? {}).map(([key, ref]) => ({ ...ref, key }));
  entries.sort((left, right) =>
    compare(
      [left.order ?? 0, left.tokenId, comboIndex.get(left.combinationId) ?? 0],
      [right.order ?? 0, right.tokenId, comboIndex.get(right.combinationId) ?? 0],
    ),
  );
  const seen = new Set();
  const cells = [];
  for (const ref of entries) {
    const key = `${ref.ownerPackageId}\0${ref.setId}\0${ref.tokenId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cells.push(ref);
  }
  // A Token with the same value in every theme shows once.
  const valuesByPath = new Map();
  for (const ref of cells) {
    if (!valuesByPath.has(ref.path)) valuesByPath.set(ref.path, new Set());
    valuesByPath.get(ref.path).add(stableStringify(ref.resolved ?? ref.value));
  }
  const shown = new Set();
  cells.splice(0, cells.length, ...cells.filter((ref) => {
    if (valuesByPath.get(ref.path).size > 1) return true;
    if (shown.has(ref.path)) return false;
    shown.add(ref.path);
    return true;
  }));
  // A string shows in the font its theme option uses (a Chinese value needs
  // the font that holds Chinese): the font-family Token of that option.
  const fontOf = new Map();
  for (const ref of entries)
    if (["font-family", "fontFamilies"].includes(ref.type))
      for (const id of [ref.combinationId, ...(ref.combinationIds ?? [])].filter(Boolean))
        if (!fontOf.has(id)) {
          const value = ref.resolved ?? ref.value;
          const family = Array.isArray(value) ? value[0] : value;
          if (typeof family === "string" && family) fontOf.set(id, family);
        }
  for (const [index, ref] of cells.entries())
    if (ref.type === "string") {
      const family = [ref.combinationId, ...(ref.combinationIds ?? [])].map((id) => fontOf.get(id)).find(Boolean);
      if (family) cells[index] = { ...ref, fontFamily: family };
    }
  const pathOrder = new Map();
  for (const ref of cells) if (!pathOrder.has(ref.path)) pathOrder.set(ref.path, pathOrder.size);
  const pathCount = new Map();
  for (const ref of cells) pathCount.set(ref.path, (pathCount.get(ref.path) ?? 0) + 1);
  return cells
    .map((ref) => {
      if (pathCount.get(ref.path) < 2) return ref;
      const ids = ref.combinationIds ?? [];
      const themeLabel =
        ids.length === 1 ? comboLabel.get(ids[0]) ?? ref.setName : ref.setName;
      return { ...ref, themeLabel };
    })
    .sort((left, right) =>
      compare(
        [pathOrder.get(left.path), comboIndex.get((left.combinationIds ?? [])[0]) ?? 0],
        [pathOrder.get(right.path), comboIndex.get((right.combinationIds ?? [])[0]) ?? 0],
      ),
    );
}

export function colorFamily(path) {
  const parts = String(path).split(/[./]/);
  return parts.slice(0, Math.min(2, parts.length - 1)).join(".");
}

function colorShortName(path, family) {
  if (!family) return String(path);
  const rest = String(path).slice(Math.min(String(path).length, family.length + 1));
  return rest || String(path);
}

// Masonry where a card may span several equal columns: it goes where the
// columns it covers end highest.
export function spanColumns(cards, x, y, columns, columnWidth) {
  const bottoms = Array.from({ length: Math.max(1, columns) }, () => y);
  const positions = [];
  let maxX = x;
  let endY = y;
  for (const card of cards) {
    const span = Math.min(card.span ?? 1, bottoms.length);
    let best = 0;
    let bestTop = Infinity;
    for (let column = 0; column + span <= bottoms.length; column += 1) {
      const top = Math.max(...bottoms.slice(column, column + span));
      if (top < bestTop) {
        best = column;
        bestTop = top;
      }
    }
    const px = x + best * (columnWidth + CARD_GAP);
    positions.push([px, bestTop]);
    for (let column = best; column < best + span; column += 1) {
      bottoms[column] = bestTop + card.height + CARD_GAP;
    }
    maxX = Math.max(maxX, px + card.width);
    endY = Math.max(endY, bestTop + card.height);
  }
  return { endY, maxX, positions };
}

// Both zones grow downwards: about sqrt(area) columns, aiming at a block
// 1.5 times taller than wide, so columns are added slowly as cards (and
// their variants) pile up.
export function designSystemColumns(cards, low, high) {
  if (cards.length === 0) return 1;
  const width = Math.max(1, ...cards.map((card) => card.width));
  const area = cards.reduce((sum, card) => sum + width * card.height, 0);
  const columns = Math.ceil(Math.sqrt(area / (1.5 * width * width)));
  return Math.min(Math.max(columns, low), high, cards.length);
}

// Greedy wrapped rows of measured items.
export function flow(items, width, rowGap, columnGap) {
  const positions = [];
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let maxX = 0;
  for (const item of items) {
    if (x > 0 && x + item.width > width) {
      x = 0;
      y += rowHeight + rowGap;
      rowHeight = 0;
    }
    positions.push([x, y]);
    x += item.width + columnGap;
    rowHeight = Math.max(rowHeight, item.height);
    maxX = Math.max(maxX, x - columnGap);
  }
  return { endY: y + rowHeight, maxX, positions };
}

// --- Token specimens --------------------------------------------------------

function specimenName(ref, comboLabel) {
  return `Token / ${ref.setName}/${ref.path}${comboLabel ? ` · ${comboLabel}` : ""}`;
}

function checker(builder, x, y, width, height) {
  const cell = 16;
  const children = [];
  const frame = builder.add({
    fills: [],
    height,
    name: "Board decoration",
    type: "FRAME",
    width,
    x,
    y,
  });
  for (let row = 0; row < Math.ceil(height / cell); row += 1) {
    for (let col = 0; col < Math.ceil(width / cell); col += 1) {
      children.push(
        builder.rect(
          col * cell,
          row * cell,
          Math.min(cell, width - col * cell),
          Math.min(cell, height - row * cell),
          (row + col) % 2 === 0 ? "#e2e8f0" : "#ffffff",
        ),
      );
    }
  }
  builder.nodes[frame].children = children;
  return frame;
}

function ruler(builder, x, y, length, vertical) {
  const tick = 8;
  const mk = (rx, ry, w, h) => builder.rect(rx, ry, w, h, "#94a3b8");
  return vertical
    ? [mk(x, y, 1, length), mk(x - 4.5, y, tick, 1), mk(x - 4.5, y + length - 1, tick, 1)]
    : [mk(x, y, length, 1), mk(x, y - 4.5, 1, tick), mk(x + length - 1, y - 4.5, 1, tick)];
}

function tokenMeta(ref) {
  return { role: "token-cell", runtimeId: ref.shape, specimen: ref.key };
}

function specimenText(builder, ref, comboLabel, x, y, width, text, style) {
  const size = style.fontSize ?? 14;
  const lines = Math.max(1, String(text).split("\n").length);
  return builder.add(
    {
      fills: [{ color: INK, type: "solid" }],
      growType: "fixed",
      height: Math.max(24, 1.45 * size * lines),
      name: specimenName(ref, comboLabel),
      text: String(text),
      textStyle: {
        fontFamily: FONT,
        fontSize: 14,
        fontWeight: 400,
        letterSpacing: 0,
        lineHeight: 1.45,
        textDecoration: "none",
        textTransform: "none",
        ...style,
      },
      type: "TEXT",
      width,
      x,
      y,
    },
    tokenMeta(ref),
  );
}

function typographyStyle(value) {
  const style = {};
  for (const field of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textDecoration", "textTransform"]) {
    if (value?.[field] !== undefined) style[field] = value[field];
  }
  if (value?.textCase && !style.textTransform) {
    style.textTransform = value.textCase === "title-case" ? "capitalize" : value.textCase;
  }
  if (style.fontWeight !== undefined) style.fontWeight = Number(style.fontWeight);
  if (style.fontSize !== undefined) style.fontSize = Number(style.fontSize);
  return style;
}

// The visual of one specimen at (x, y): returns its height and a draw
// function, so a row can align every specimen on a shared bottom edge.
function specimenVisual(builder, ref, comboLabel) {
  const display = displayValue(ref);
  const kind = ref.attribute ?? ref.type;
  const name = specimenName(ref, comboLabel);
  const card = (height, draw, width = VISUAL_WIDTH) => ({ draw, height, width });
  switch (kind) {
    case "fill": {
      const hex = hexColor(display);
      const transparent = hex !== null && colorAlpha(hex) === 0;
      const seeThrough = hex !== null && colorAlpha(hex) < 1;
      return card(SWATCH_H, (x, y) => {
        const ids = seeThrough ? [checker(builder, x, y, SWATCH_W, SWATCH_H)] : [];
        ids.push(
          builder.rect(x, y, SWATCH_W, SWATCH_H, hex, {
            cornerRadius: 8,
            name,
            strokes: [{
              alignment: "inner",
              color: transparent ? "#64748b" : "#e2e8f0",
              style: transparent ? "dashed" : "solid",
              type: "solid",
              width: 1,
            }],
          }, tokenMeta(ref)),
        );
        return ids;
      }, SWATCH_W);
    }
    case "radius":
      return card(48, (x, y) => [
        builder.rect(x, y, 48, 48, "#eef2ff", {
          cornerRadius: Math.max(0, Number(display) || 0),
          name,
          strokes: [{ alignment: "inner", color: BRAND, type: "solid", width: 1.5 }],
        }, tokenMeta(ref)),
      ], 48);
    case "height": {
      const height = clamp(display, 8, 160);
      return card(height + 12, (x, y) => [
        builder.rect(x + 16, y, 96, height, "#eef2ff", { name }, tokenMeta(ref)),
        ...ruler(builder, x, y, height, true),
      ]);
    }
    case "stroke-width":
      return card(28, (x, y) => [
        builder.rect(x, y, 120, 28, "#ffffff", {
          cornerRadius: 6,
          name,
          strokes: [{ alignment: "inner", color: INK, type: "solid", width: Number(display) }],
        }, tokenMeta(ref)),
      ]);
    case "shadow":
      return card(72, (x, y) => [
        builder.rect(x, y + 4, 80, 64, "#ffffff", {
          cornerRadius: 10,
          name,
          shadow: display,
        }, tokenMeta(ref)),
      ], 80);
    case "opacity":
      return card(48, (x, y) => [
        checker(builder, x, y, 96, 48),
        builder.rect(x, y, 96, 48, "#6750a4", {
          name,
          opacity: clamp(display, 0, 1),
        }, tokenMeta(ref)),
      ]);
    case "rotation": {
      const angle = ((Number(display) % 360) + 360) % 360;
      return card(88, (x, y) => [
        builder.rect(x, y + 26, 88, 36, "#eef2ff", { name, rotation: angle }, tokenMeta(ref)),
        builder.rect(x - 7, y + 40, 8, 8, "#6750a4"),
      ]);
    }
    case "dimensions": {
      const side = clamp(display, 8, 160);
      return card(side + 14, (x, y) => [
        builder.rect(x, y, side, side, "#eef2ff", { name }, tokenMeta(ref)),
        ...ruler(builder, x, y + side + 3, side, false),
      ]);
    }
    case "font-family":
      return card(32, (x, y) => [
        specimenText(builder, ref, comboLabel, x, y, VISUAL_WIDTH,
          builder.label("specimen.font-family"),
          { fontFamily: String(display), fontSize: 18 }),
      ]);
    case "font-size": {
      const size = clamp(display, 8, 96);
      return card(size * 1.5, (x, y) => [
        specimenText(builder, ref, comboLabel, x, y, VISUAL_WIDTH, "Ag",
          { fontSize: size, lineHeight: 1.4 }),
      ]);
    }
    case "font-weight":
      return card(32, (x, y) => [
        specimenText(builder, ref, comboLabel, x, y, VISUAL_WIDTH,
          builder.label("specimen.font-weight"),
          { fontWeight: Number(display) }),
      ]);
    case "letter-spacing":
      return card(32, (x, y) => [
        specimenText(builder, ref, comboLabel, x, y, VISUAL_WIDTH,
          builder.label("specimen.letter-spacing"),
          { letterSpacing: Number(display) }),
      ]);
    case "text-transform":
    case "text-case":
      return card(32, (x, y) => [
        specimenText(builder, ref, comboLabel, x, y, VISUAL_WIDTH,
          builder.label("specimen.text-case"),
          { textTransform: String(display) === "title-case" ? "capitalize" : String(display) }),
      ]);
    case "text-decoration":
      return card(32, (x, y) => [
        specimenText(builder, ref, comboLabel, x, y, VISUAL_WIDTH,
          builder.label("specimen.text-decoration"),
          { textDecoration: String(display) }),
      ]);
    default: {
      // Scalar and semantic types show the raw value as editable text.
      const raw = ref.raw;
      const text =
        typeof raw === "string" ? raw : raw && typeof raw === "object" ? JSON.stringify(raw) : String(raw);
      const height = Math.max(30, 18 * Math.max(1, Math.ceil(text.length / 26)));
      return card(height + 10, (x, y) => [
        builder.rect(x, y, VISUAL_WIDTH, height + 10, "#f8fafc"),
        specimenText(builder, ref, comboLabel, x + 8, y + 5, VISUAL_WIDTH - 16, text,
          { fontSize: 14, lineHeight: 1.3, ...(ref.fontFamily ? { fontFamily: ref.fontFamily } : {}) }),
      ]);
    }
  }
}

function valueCaption(builder, ref) {
  const value = displayValue(ref);
  let shown = humanValue(ref.type, value);
  if (ref.type === "other" && shown.length > 64) shown = `${shown.slice(0, 64)}…`;
  if (ref.aliasCycle) return builder.label("alias-cycle", shown);
  if (ref.unresolvedAlias) return builder.label("alias-unresolved", shown);
  return shown;
}

// One specimen with its name and value under it, in a `width` column.
function specimenItem(builder, ref, comboLabel, width, align = "left") {
  const nameText = wrapText(
    ref.displayName ?? (ref.themeLabel ? `${ref.path} · ${ref.themeLabel}` : ref.path),
    11,
    width,
  );
  const valueText = wrapText(valueCaption(builder, ref), 10, width);
  const visual = specimenVisual(builder, ref, comboLabel);
  const nameHeight = 1.4 * 11 * nameText.split("\n").length;
  const valueHeight = 1.4 * 10 * valueText.split("\n").length;
  return {
    nameHeight,
    valueHeight,
    visualHeight: visual.height,
    draw(x, y, layout) {
      const top = y + layout.visualHeight - visual.height;
      const ids = visual.draw(align === "center" ? x + (width - visual.width) / 2 : x, top);
      ids.push(
        builder.text(x, y + layout.visualHeight + 8, nameText,
          { fontSize: 11, opacity: 0.8, textAlign: align },
          { role: "caption", runtimeId: ref.caption },
          { height: nameHeight, name: `Label · ${ref.path}`, width }),
        builder.text(x, y + layout.visualHeight + 8 + layout.nameHeight, valueText,
          { fontSize: 10, opacity: 0.45, textAlign: align, ...(ref.fontFamily ? { fontFamily: ref.fontFamily } : {}) }, undefined,
          { height: valueHeight, width }),
      );
      return ids;
    },
  };
}

function comboLabelOf(refs, ref, builder) {
  return (
    ref.combinationLabel ??
    (refs.combinations ?? []).find((combo) => combo.id === ref.combinationId)?.label ??
    builder.label("archived")
  );
}

// A grid of specimens sharing one row height.
function specimenGrid(builder, refs, members, cellWidth, innerWidth, align, gaps = {}) {
  const items = members.map((ref) =>
    specimenItem(builder, ref, comboLabelOf(refs, ref, builder), cellWidth, align));
  const layout = {
    nameHeight: Math.max(0, ...items.map((item) => item.nameHeight)),
    visualHeight: Math.max(0, ...items.map((item) => item.visualHeight)),
  };
  const valueHeight = Math.max(0, ...items.map((item) => item.valueHeight));
  const rowHeight = layout.visualHeight + 8 + layout.nameHeight + valueHeight;
  const placed = flow(
    items.map(() => ({ height: rowHeight, width: cellWidth })),
    innerWidth,
    gaps.rowGap ?? 24,
    gaps.columnGap ?? 16,
  );
  return {
    height: placed.endY,
    draw(x, y) {
      return items.flatMap((item, index) =>
        item.draw(x + placed.positions[index][0], y + placed.positions[index][1], layout));
    },
  };
}

// A token section: a heading and its body, no card around it.
const SECTION_HEAD = 34;
export const SECTION_GAP = 44;

function section(builder, title, name, width, bodyHeight, drawBody, titleId) {
  return {
    height: SECTION_HEAD + bodyHeight,
    width,
    draw(x, y) {
      return [
        builder.text(x, y, title, { fontSize: 16, fontWeight: 600 },
          titleId ? { runtimeId: titleId } : undefined, { name }),
        ...drawBody(x, y + SECTION_HEAD),
      ];
    },
  };
}

function familyTitle(builder, family) {
  if (!family) return builder.label("type.color");
  const last = family.split(".").at(-1);
  return last.charAt(0).toUpperCase() + last.slice(1);
}

// One color family: a row of rounded swatches per theme, names under them.
export function colorSection(builder, refs, family, members, width) {
  const combos = refs.combinations ?? [];
  const comboIndex = new Map(combos.map((combo, index) => [combo.id, index]));
  const comboLabel = new Map(combos.map((combo) => [combo.id, combo.label]));
  // A Cell of exactly one combination belongs to that theme's row; shared
  // Cells form the default row.
  const rowKey = (ref) => ((ref.combinationIds ?? []).length === 1 ? ref.combinationIds[0] : null);
  const groups = new Map();
  for (const ref of members) {
    const key = rowKey(ref);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ref);
  }
  const keys = [...groups.keys()].sort(
    (left, right) =>
      (left === null ? -1 : comboIndex.get(left) ?? 99) -
      (right === null ? -1 : comboIndex.get(right) ?? 99),
  );
  const labelled = keys.length > 1;
  const rows = keys.map((key) => {
    const grid = specimenGrid(
      builder,
      refs,
      groups.get(key).map((ref) => ({ ...ref, displayName: colorShortName(ref.path, family) })),
      COLOR_CELL,
      width,
      "center",
      { columnGap: 8, rowGap: 16 },
    );
    const label = labelled
      ? key === null
        ? builder.label("axis.default")
        : builder.axisLabel(comboLabel.get(key))
      : null;
    return { grid, height: (label ? 22 : 0) + grid.height, label };
  });
  const bodyHeight = rows.reduce((sum, row) => sum + row.height, 0) + 16 * (rows.length - 1);
  // A small family takes only the width of its swatches, so several sit on
  // one line.
  const cells = Math.max(...keys.map((key) => groups.get(key).length));
  const natural = Math.min(width, Math.max(160, cells * (COLOR_CELL + 8) - 8));
  return section(builder, familyTitle(builder, family), `Token type · color${family ? ` · ${family}` : ""}`, natural, bodyHeight, (x, y) => {
    const ids = [];
    let cy = y;
    for (const row of rows) {
      if (row.label) ids.push(builder.text(x, cy, row.label, { fontSize: 11, opacity: 0.5 }));
      ids.push(...row.grid.draw(x, cy + (row.label ? 22 : 0)));
      cy += row.height + 16;
    }
    return ids;
  });
}

// Spacing as solid bars six times the value long. The bar is the specimen
// frame: its two end blocks sit the Cell value apart (the layout gap), so
// editing the gap in the editor writes the Cell.
const BAR_SCALE = 6;

function spacingSection(builder, refs, members, width, titleId) {
  const sorted = [...members].sort((left, right) => Number(displayValue(left)) - Number(displayValue(right)));
  const rows = sorted.map((ref) => {
    const gap = Math.max(0, Number(displayValue(ref)) || 0);
    const block = Math.max(2, ((BAR_SCALE - 1) * gap) / 2);
    const caption = `${ref.themeLabel ? `${ref.path} · ${ref.themeLabel}` : ref.path}  ${valueCaption(builder, ref)}`;
    return { block, caption, gap, ref, width: 2 * block + gap };
  });
  const longest = Math.max(48, ...rows.map((row) => row.width));
  const captionWidth = Math.min(240, Math.max(120, ...rows.map((row) => designSystemTextMetrics(row.caption, 12).width)));
  const barX = captionWidth + 12;
  const sectionWidth = Math.max(width, barX + longest);
  for (const row of rows) {
    row.caption = wrapText(row.caption, 12, captionWidth);
    row.height = Math.max(26, designSystemTextMetrics(row.caption, 12).height + 8);
  }
  const bodyHeight = rows.reduce((sum, row) => sum + row.height, 0);
  return section(builder, builder.label("type.spacing"), "Token type · spacing", sectionWidth, bodyHeight, (x, y) => {
    let top = y;
    return rows.flatMap(({ block, caption, gap, height, ref, width: barWidth }) => {
      const rowY = top;
      top += height;
      const [left, right] = ref.children ?? [];
      const blockLeft = builder.rect(0, 0, block, 12, BRAND, { name: "Specimen filler" },
        left ? { runtimeId: left } : undefined);
      const blockRight = builder.rect(block + gap, 0, block, 12, BRAND, { name: "Specimen filler" },
        right ? { runtimeId: right } : undefined);
      const frame = builder.add({
        children: [blockRight, blockLeft],
        cornerRadius: 2,
        fills: [{ color: BRAND, type: "solid" }],
        height: 12,
        layout: "flex",
        "layout-align-items": "center",
        "layout-flex-dir": "row",
        "layout-gap": { "column-gap": gap, "row-gap": gap },
        "layout-gap-type": "fixed",
        "layout-padding": { p1: 0, p2: 0, p3: 0, p4: 0 },
        "layout-padding-type": "multiple",
        name: specimenName(ref, comboLabelOf(refs, ref, builder)),
        type: "FRAME",
        width: barWidth,
        x: x + barX,
        y: rowY + 3,
      }, tokenMeta(ref));
      return [
        frame,
        builder.text(x, rowY, caption,
          { fontSize: 12, opacity: 0.6, textAlign: "right" }, { role: "caption", runtimeId: ref.caption },
          { name: `Label · ${ref.path}`, width: captionWidth }),
      ];
    });
  }, titleId);
}

// Typography as real-size lines, its numbers in the line itself.
function typographySection(builder, refs, members, width, titleId) {
  const rows = members.map((ref) => {
    const style = typographyStyle(displayValue(ref) ?? {});
    const size = style.fontSize ?? 16;
    const lineHeight = style.lineHeight ?? 1.2;
    const name = ref.path.split(/[./]/).at(-1);
    const sample = `${name.charAt(0).toUpperCase()}${name.slice(1)} ${size}/${style.fontWeight ?? 400}`;
    return { height: Math.max(20, size * lineHeight) + 2 + 16, lineHeight, ref, sample, size, style };
  }).sort((left, right) => right.size - left.size);
  const bodyHeight = rows.reduce((sum, row) => sum + row.height + 12, 0) - 12;
  return section(builder, builder.label("type.typography"), "Token type · typography", width, bodyHeight, (x, y) => {
    const ids = [];
    let cy = y;
    for (const row of rows) {
      const textHeight = Math.max(20, row.size * row.lineHeight);
      ids.push(
        builder.add({
          fills: [{ color: INK, type: "solid" }],
          growType: "fixed",
          height: textHeight,
          name: specimenName(row.ref, comboLabelOf(refs, row.ref, builder)),
          text: row.sample,
          textStyle: { fontFamily: FONT, lineHeight: 1.2, ...row.style },
          type: "TEXT",
          width,
          x,
          y: cy,
        }, tokenMeta(row.ref)),
        builder.text(x, cy + textHeight + 2,
          `${row.ref.themeLabel ? `${row.ref.path} · ${row.ref.themeLabel}` : row.ref.path} · ${valueCaption(builder, row.ref)}`,
          { fontSize: 11, opacity: 0.5 }, { role: "caption", runtimeId: row.ref.caption },
          { name: `Label · ${row.ref.path}`, height: 16, width }),
      );
      cy += row.height + 12;
    }
    return ids;
  }, titleId);
}

export function tokenSection(builder, refs, type, members, width, titleId) {
  if (type === "spacing" && members.every((ref) => (ref.attribute ?? type) === "gap")) {
    return spacingSection(builder, refs, members, width, titleId);
  }
  if (type === "typography") return typographySection(builder, refs, members, width, titleId);
  const cell = type === "border-radius" ? 72 : type === "stroke-width" ? 140 : type === "shadow" ? 104 : VISUAL_WIDTH;
  const grid = specimenGrid(builder, refs, members, cell, width, type === "border-radius" || type === "shadow" ? "center" : "left");
  return section(builder, builder.label(`type.${type}`), `Token type · ${type}`, width, grid.height, (x, y) => grid.draw(x, y), titleId);
}

// --- component samples ------------------------------------------------------
