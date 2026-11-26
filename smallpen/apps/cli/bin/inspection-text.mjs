// The specification text of an inspection report.

import { lineHeightText } from "@smallpen/core";
import { alphaText } from "./lib/design-helpers.mjs";

const number = (value) =>
  Number.isFinite(value) ? String(Math.round(value * 100) / 100) : "?";
const size = (bounds) => `${number(bounds?.width)}×${number(bounds?.height)}`;
export const known = (bounds) =>
  bounds &&
  ["x", "y", "width", "height"].every((key) => Number.isFinite(bounds[key]));
const plain = (value) =>
  typeof value === "string" ? value : JSON.stringify(value);

export function inspectionCoverage(coverage) {
  const grouped = new Map();
  for (const item of coverage.skipped) {
    const key = JSON.stringify([item.check, item.reason, item.code]);
    const entry = grouped.get(key);
    if (entry) entry.count++;
    else
      grouped.set(key, {
        check: item.check,
        reason: item.reason,
        code: item.code,
        count: 1,
      });
  }
  return {
    ...coverage,
    skipped: [...grouped.values()],
    skippedCount: coverage.skipped.length,
  };
}

// Padding in one line, each Token's source said once: "padding T/R/B/L:
// 12 {spacing-3} / 24 {spacing-6} / … ← Habit Tracker / base".
function paddingLine(indent, sides) {
  const texts = sides.map(fieldText);
  if (texts.every((text) => text === texts[0])) return `${indent}  padding (all sides): ${texts[0]}`;
  const value = (field) => (field.kind === "token" ? `${field.value} {${field.token.path}}` : `${field.value ?? 0}${field.kind === "default" ? "" : ` · ${field.kind}`}`);
  const sources = [...new Set(sides.filter((field) => field.kind === "token").map((field) => fieldText(field).split(" ← ")[1]).filter(Boolean))];
  return `${indent}  padding T/R/B/L: ${sides.map(value).join(" / ")}${sources.length ? ` ← ${sources.join("; ")}` : ""}`;
}

// A link's animation in the words the file writes: "slide in left 300ms ease-out".
export function animationText(animation) {
  if (!animation || typeof animation !== "object") return String(animation ?? "");
  const type = animation["animation-type"] ?? animation.type;
  const parts = [type === "slide" ? `slide ${animation.way ?? "in"} ${animation.direction ?? "right"}` : type === "push" ? `push ${animation.direction ?? "right"}` : type];
  if (animation.duration !== undefined) parts.push(`${animation.duration}ms`);
  if (animation.easing) parts.push(animation.easing);
  if (animation["offset-effect"]) parts.push("offset");
  return parts.filter(Boolean).join(" ");
}

// A declared link as one line: "click → navigate Habits / Detail (desktop) · slide in left 300ms".
function interactionLine(rule) {
  const to = rule.destination?.page ? `${rule.destination.page}${rule.destination.platform ? ` (${rule.destination.platform})` : ""}` : rule.url ?? "";
  const options = [
    rule.position && `position ${rule.position}`,
    rule.relativeTo && `relative to ${rule.relativeTo}`,
    rule.closeOutside && "close outside",
    rule.backdrop && "backdrop",
    rule.preserveScroll && "preserve scroll",
    rule.delay !== undefined && `after ${rule.delay}ms`,
    rule.animation && `animation ${rule.animation}`,
  ].filter(Boolean);
  return `${rule.on} → ${rule.action}${to ? ` ${to}` : ""}${options.length ? ` · ${options.join(" · ")}` : ""}`;
}

// A paint, stroke, shadow or blur in the words a stylesheet uses.
function paintText(value) {
  if (!value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) return value.map(paintText).join(", ");
  if (value.type === "linear-gradient" || value.type === "radial-gradient") {
    // As CSS writes it: a direction, then each stop as #rrggbbaa at its place.
    const hex = (color, opacity) => `${color}${opacity !== undefined && opacity !== 1 ? Math.round(opacity * 255).toString(16).padStart(2, "0") : ""}`;
    const dx = (value.endX ?? 0.5) - (value.startX ?? 0.5), dy = (value.endY ?? 1) - (value.startY ?? 0);
    const direction = value.type === "radial-gradient" ? "circle"
      : Math.abs(dx) < 0.01 ? (dy >= 0 ? "to bottom" : "to top")
        : Math.abs(dy) < 0.01 ? (dx >= 0 ? "to right" : "to left")
          : `${Math.round(((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360)}deg`;
    return `${value.type}(${direction}, ${(value.stops ?? []).map((stop) => `${hex(stop.color, stop.opacity)} ${Math.round((stop.offset ?? 0) * 100)}%`).join(", ")})${alphaText(value.opacity)}`;
  }
  if (value.type === "image" || value.image) return `image${alphaText(value.opacity)}`;
  if (value.offsetX !== undefined || value["offset-x"] !== undefined || value.style === "drop-shadow" || value.style === "inner-shadow") {
    const color = typeof value.color === "object" ? value.color.color : value.color;
    const opacity = typeof value.color === "object" ? value.color.opacity : value.opacity;
    return `${value.inset || value.style === "inner-shadow" ? "inset " : ""}${value.offsetX ?? value["offset-x"] ?? 0} ${value.offsetY ?? value["offset-y"] ?? 0} ${value.blur ?? 0} ${value.spread ?? 0} ${color ?? ""}${alphaText(opacity)}${value.hidden ? " hidden" : ""}`;
  }
  if (value.type === "layer-blur" || value.type === "background-blur") return `${value.value ?? 0}px${value.hidden ? " hidden" : ""}`;
  if (value.color !== undefined && value.width !== undefined) {
    const sides = ["widthTop", "widthRight", "widthBottom", "widthLeft"].filter((side) => value[side] !== undefined);
    const width = sides.length ? `T/R/B/L ${["widthTop", "widthRight", "widthBottom", "widthLeft"].map((side) => value[side] ?? value.width).join("/")}px` : `${value.width}px`;
    return `${width} ${value.color}${alphaText(value.opacity)} ${value.alignment ?? "inner"}${value.style && value.style !== "solid" ? ` ${value.style}` : ""}${value.hidden ? " hidden" : ""}`;
  }
  if (value.color !== undefined) return `${value.color}${alphaText(value.opacity)}`;
  return undefined;
}

function fieldText(field) {
  const value =
    typeof field.value === "object"
      ? paintText(field.value) ?? plain(field.value)
      : String(field.value ?? "?");
  if (field.kind === "token") {
    const token = field.token;
    const source =
      token.chain?.length > 1
        ? token.chain
            .map((item) => `${item.package} / ${item.path}`)
            .join(" → ")
        : token.package;
    const aliases =
      token.aliases
        ?.slice(1)
        .map(
          (item) =>
            `${item.path} (${item.package}${item.set ? ` / ${item.set}` : ""})`,
        ) ?? [];
    return `${value} {${token.path}} ← ${source}${token.set ? ` / ${token.set}` : ""}${aliases.length ? ` → ${aliases.join(" → ")}` : ""}`;
  }
  return `${value} · ${field.kind}${field.kind === "unknown" ? ` (${field.reason})` : ""}`;
}

// One line of what an element looks like, for writing its code: every
// fill and stroke layer, radius, shadow, blur, opacity and text style, each
// with the Token it follows.
function styleLine(fields) {
  const token = (field) => (field.kind === "token" ? ` {${field.token.path}}` : "");
  const shown = (field) => `${typeof field.value === "object" ? paintText(field.value) ?? plain(field.value) : field.value}${token(field)}`;
  const parts = [];
  for (const [name, field] of Object.entries(fields)) {
    if (!/^(fill\d*|stroke\d*|shadow|blur|backgroundBlur|opacity)$/.test(name) || field.value === undefined) continue;
    if (name === "opacity" && field.value === 1) continue;
    parts.push(`${name.replace(/^backgroundBlur$/, "backdrop blur")} ${shown(field)}`);
  }
  const corners = ["radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft"].map((name) => fields[name]).filter(Boolean);
  if (corners.length === 4 && corners.some((field) => field.value)) {
    parts.push(corners.every((field) => field.value === corners[0].value && token(field) === token(corners[0]))
      ? `radius ${shown(corners[0])}`
      : `radius ${corners.map(shown).join(" / ")}`);
  }
  // Text style as the CSS font shorthand: 600 15px/1.2 "Source Sans Pro".
  const font = ["fontWeight", "fontSize", "lineHeight", "fontFamily"].filter((name) => fields[name]);
  if (font.length) {
    const value = (name) => fields[name]?.value;
    const size = Number(value("fontSize") ?? 14);
    const lineHeight = value("lineHeight") !== undefined ? `/${lineHeightText(Number(value("lineHeight")), size)}` : "";
    const shorthand = `${value("fontWeight") ?? 400} ${size}px${lineHeight} "${value("fontFamily") ?? "Source Sans Pro"}"`;
    const tokens = [...new Set(font.map((name) => token(fields[name])).filter(Boolean))];
    // Beside a type Token, the fields this text sets itself.
    const labels = { fontWeight: "weight", fontSize: "size", lineHeight: "line height", fontFamily: "font" };
    const own = tokens.length ? font.filter((name) => !token(fields[name])).map((name) => labels[name]) : [];
    parts.push(`font ${shorthand}${tokens.join("")}${own.length ? ` (own ${own.join(", ")})` : ""}`);
  }
  for (const name of ["letterSpacing", "textAlign", "textTransform", "textDecoration"])
    if (fields[name]?.value !== undefined) parts.push(`${name.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)} ${shown(fields[name])}`);
  return parts.join(" · ");
}

export function inspectionText(report, { details = false } = {}) {
  const { snapshot } = report;
  const lines = [
    `SPEC · px · coordinates: page; local coordinates: parent top-left (page axes)`,
    `Target: ${
      Object.entries(snapshot.target)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => `${key}=${value}`)
        .join(" · ") ||
      report.nodes[0]?.name ||
      "selected design"
    }`,
    `Theme: ${snapshot.selection.themes?.join(" + ") || "defaults"} · viewport ${size(snapshot.viewport)}`,
    `Geometry: ${snapshot.status} · renderer: ${snapshot.renderer} · revision: ${snapshot.revision}`,
    `Snapshot: ${snapshot.id}`,
    "Use constraints for implementation; PNG for appearance; wireframe for spatial orientation.",
  ];
  if (report.flowStarts?.length) lines.push(`Flow start: ${report.flowStarts.join(", ")} (data-flow on <body>)`);
  for (const node of report.nodes) {
    const bounds = node.geometry.bounds;
    const layout = node.geometry.layoutBox;
    const indent = "  ".repeat(node.depth);
    lines.push(
      `${indent}[${node.ref}] ${node.name}${node.source.kind === "component" && (node.source.role !== "definition" || node.depth === 0) ? ` → ${node.source.name}${node.source.variant.length ? ` (${node.source.variant.join("; ")})` : ""}` : ""}${node.visibility.value ? "" : " · hidden"}`,
    );
    lines.push(
      `${indent}  x=${number(bounds?.x)}, y=${number(bounds?.y)} · width=${node.constraints.width} → ${number(layout?.width)}px · height=${node.constraints.height} → ${number(layout?.height)}px${node.geometry.status === "partial" ? ` · partial (${node.geometry.reason})` : ""}`,
    );
    if (node.geometry.relativeToParent)
      lines.push(
        `${indent}  local: x=${number(node.geometry.relativeToParent.x)}, y=${number(node.geometry.relativeToParent.y)}`,
      );
    for (const axis of ["width", "height"])
      if (node.fields[axis]?.kind === "token")
        lines.push(
          `${indent}  ${axis} constraint: ${fieldText(node.fields[axis])}`,
        );
    const margins = Object.entries(node.fields).filter(
      ([key, value]) =>
        key.startsWith("margin") && (value.value || value.kind === "token"),
    );
    if (margins.length)
      lines.push(
        `${indent}  margin: ${margins.map(([key, value]) => `${key}=${fieldText(value)}`).join(" / ")}`,
      );
    if (node.fields.hideFillOnExport?.value)
      lines.push(
        `${indent}  export rule: hide fill; preview keeps the authored fill`,
      );
    if (node.gridCell) {
      const cell = node.gridCell;
      lines.push(
        `${indent}  cell: row ${cell.row} column ${cell.column}${cell.rowSpan > 1 || cell.columnSpan > 1 ? ` · spans ${cell.rowSpan} row(s) × ${cell.columnSpan} column(s)` : ""} · align ${cell.alignSelf} · justify ${cell.justifySelf}`,
      );
    }
    if (node.layout?.type === "grid") {
      const layout = node.layout;
      lines.push(
        `${indent}  layout: grid · columns ${layout.columns.join(" ") || "none"} · rows ${layout.rows.join(" ") || "none"} · flow ${layout.flow} · gap row ${node.fields.rowGap ? fieldText(node.fields.rowGap) : layout.rowGap} column ${node.fields.columnGap ? fieldText(node.fields.columnGap) : layout.columnGap} · justify-items=${layout.justifyItems} · align=${layout.align} · justify=${layout.justify}`,
      );
    } else if (node.layout) {
      lines.push(
        `${indent}  layout: ${node.layout.type === "flex" ? node.layout.direction : node.layout.type} · gap=${fieldText(node.fields.gap)} · justify=${node.layout.justify} · align=${node.layout.align} · ${node.layout.wrap}`,
      );
    }
    if (node.layout) {
      lines.push(
        paddingLine(indent, ["Top", "Right", "Bottom", "Left"].map((side) => node.fields[`padding${side}`])),
      );
      for (const space of node.layout.spaces)
        lines.push(
          `${indent}  ${space.from} ↔ ${space.to}: ${number(space.actual)}px · ${space.source}${space.reason ? ` · partial (${space.reason})` : ""}`,
        );
      if (node.layout.spacingUnknown)
        lines.push(
          `${indent}  actual inter-item spacing: ? · partial (${node.layout.spacingUnknown})`,
        );
    }
    if (!details) {
      const style = styleLine(node.fields);
      if (style) lines.push(`${indent}  style: ${style}`);
    }
    if (node.source.kind === "component") {
      lines.push(
        `${indent}  source: ${node.source.package} / ${node.source.name} / ${node.source.element}${node.source.role === "definition" ? " · shared definition" : ""}`,
      );
      if (node.source.status === "partial")
        lines.push(`${indent}  source chain: partial (${node.source.reason})`);
      lines.push(
        `${indent}  page overrides: ${node.source.overrides.length ? node.source.overrides.map((item) => `${item.element}.${item.field}=${item.field === "interactions" && Array.isArray(item.value) ? item.value.map(interactionLine).join(", ") : plain(item.value)}`).join("; ") : node.source.role === "definition" ? "not applicable (shared definition)" : node.source.overridesKnown ? "none" : "unknown (source chain unavailable)"}`,
      );
    }
    if (node.fields.visible.kind === "token" || !node.visibility.value)
      lines.push(
        `${indent}  visible constraint: ${fieldText(node.fields.visible)} → ${node.visibility.value ? "visible" : "hidden"}${node.visibility.reason ? ` (${node.visibility.reason})` : ""}`,
      );
    if (node.text) {
      const content =
        !details && node.text.value.length > 120
          ? `${node.text.value.slice(0, 120)}… (+${node.text.value.length - 120} chars; expand --element)`
          : node.text.value;
      lines.push(
        `${indent}  text: ${JSON.stringify(content)} · ${node.text.wrapping}`,
      );
    }
    if (node.interaction.status === "declared")
      for (const rule of node.interaction.readable) lines.push(`${indent}  link: ${interactionLine(rule)}`);
    if (details) {
      if (known(bounds))
        lines.push(
          `${indent}  axis-aligned bounds: ${size(bounds)} at ${number(bounds.x)},${number(bounds.y)}`,
        );
      if (node.text)
        lines.push(
          `${indent}  App primary faces: ${
            node.text.primaryFaces.length
              ? node.text.primaryFaces
                  .map((face) => `${face.family} ${face.weight} ${face.style}`)
                  .join(", ")
              : "? (native font plan unavailable)"
          } · per-glyph fallback: ? (${node.text.glyphFallback.reason})`,
        );
      for (const [name, value] of Object.entries(node.fields)) {
        if (/^(padding|gap$|visible$)/.test(name)) continue;
        lines.push(
          `${indent}  ${name}: ${fieldText(value)} · from ${value.source}`,
        );
      }

    }
    for (const issue of report.issues.filter((item) => item.ref === node.ref))
      lines.push(
        `${indent}  ! ${issue.code}${issue.where ? ` (${issue.where})` : ""}: ${issue.message}${issue.otherRef ? ` [${issue.otherRef}]` : ""}`,
      );
  }
  for (const issue of report.issues.filter((item) => !item.ref))
    lines.push(`! ${issue.code}: ${issue.message}`);
  lines.push(
    `Coverage: 1 selected combination · ${report.coverage.checks.join(", ")} · other sizes/states: not checked`,
  );
  for (const skipped of inspectionCoverage(report.coverage).skipped)
    lines.push(
      `Skipped: ${skipped.check} ×${skipped.count} · ${skipped.reason ?? skipped.code}`,
    );
  return lines.join("\n");
}
