import {
  CORNER_BINDINGS,
  fail,
  PENPOT_TOKEN_BINDINGS,
  SMALLPEN_FORMAT_CAPABILITIES,
} from "@smallpen/core";

import {
  isRecord,
  normalizeType,
  sameJsonValue,
  TOKEN_NAME_PATTERN,
} from "./compile-common.mjs";
import { PENPOT_STROKE_SIDE_FIELDS } from "./compile-paint.mjs";

const APPLIED_TOKEN_ATTRIBUTES = new Set(
  SMALLPEN_FORMAT_CAPABILITIES.webProjection.appliedTokenAttributes,
);

export function compileAppliedTokens(value) {
  if (!isRecord(value)) {
    fail("invalid_applied_tokens", "Penpot applied-tokens must be an object");
  }
  const applied = {};
  let entries = Object.entries(value);
  // A stroke width Token applies to every side at once; one Token on all
  // four sides is the stroke-width binding.
  const sides = entries.filter(([attribute]) =>
    PENPOT_STROKE_SIDE_FIELDS.includes(attribute),
  );
  const sideTokens = new Set(sides.map(([, tokenName]) => tokenName));
  if (
    sides.length === PENPOT_STROKE_SIDE_FIELDS.length &&
    sideTokens.size === 1 &&
    [undefined, ...sideTokens].includes(value["stroke-width"])
  ) {
    entries = entries.filter(
      ([attribute]) => !PENPOT_STROKE_SIDE_FIELDS.includes(attribute),
    );
    if (value["stroke-width"] === undefined) {
      entries.push(["stroke-width", [...sideTokens][0]]);
    }
  }
  for (const [rawAttribute, tokenName] of entries) {
    const attribute = normalizeType(rawAttribute);
    if (!APPLIED_TOKEN_ATTRIBUTES.has(attribute)) {
      fail(
        "unsupported_applied_token_attribute",
        `Penpot applied Token attribute is unsupported: ${attribute}`,
      );
    }
    if (typeof tokenName !== "string" || !TOKEN_NAME_PATTERN.test(tokenName)) {
      fail(
        "invalid_token_name",
        `Penpot applied Token name is invalid: ${tokenName}`,
      );
    }
    applied[attribute] = tokenName;
  }
  return applied;
}

// Applied Token attributes that are canonical Token bindings. The Web
// projection shows local bindings as applied Tokens
// (projection.cljs binding-applied-tokens),
// so applying one binds the field and removing it clears the binding.
// Every Token the App applies becomes a Canonical binding (core
// token-attributes.mjs); gaps and corners are grouped below.
const APPLIED_TOKEN_BINDINGS = new Map(PENPOT_TOKEN_BINDINGS);

// The Tokens the Web token library holds: the Form A sets (the active ones
// first, so a name shared by Light and Dark finds the applied one), then the
// DTCG token files.
function webLibraryTokens(snapshot) {
  const library = currentTokenLibrary(snapshot);
  const activeSetIds = new Set(
    library.activeThemeIds.length > 0
      ? library.themes
          .filter(({ id }) => library.activeThemeIds.includes(id))
          .flatMap(({ setIds }) => setIds)
      : library.activeSetIds,
  );
  const sets = [
    ...library.sets.filter(({ id }) => activeSetIds.has(id)),
    ...library.sets.filter(({ id }) => !activeSetIds.has(id)),
  ];
  const formA = new Set(sets.flatMap(({ tokens }) => tokens.map(({ id }) => id)));
  return [
    ...sets.flatMap(({ tokens }) => tokens.map(({ id, name }) => ({ id, name }))),
    ...[...(snapshot.domain?.tokens?.values() ?? [])]
      .filter(({ id }) => !formA.has(id))
      .map(({ id, path }) => ({ id, name: path })),
  ];
}

// Text and visibility bound to a string or boolean Token follow that Token.
// A person who edits them in the App sets their own value: the binding goes,
// as Penpot drops an applied Token when its attribute is edited by hand.
export function detachEditedValueBindings(operation, node) {
  for (const field of ["text", "visible"]) {
    if (!Object.hasOwn(operation.changes, field) || !node?.tokenBindings?.[field]) continue;
    if (sameJsonValue(operation.changes[field], node[field])) continue;
    const base =
      operation.changes.tokenBindings === undefined
        ? node.tokenBindings
        : (operation.changes.tokenBindings ?? {});
    const bindings = structuredClone(base);
    delete bindings[field];
    operation.changes.tokenBindings =
      Object.keys(bindings).length > 0 || node.instance ? bindings : null;
  }
}

export function compileAppliedTokenBindings(operation, applied, node, snapshot) {
  const packageId = snapshot.manifest.packageId;
  const current = node.tokenBindings ?? {};
  const bindings = structuredClone(current);
  let tokens;
  const libraryTokens = () => (tokens ??= webLibraryTokens(snapshot));
  const localToken = (reference) =>
    reference?.packageId === packageId
      ? libraryTokens().find(({ id }) => id === reference.assetId)
      : undefined;
  const tokenReference = (name, attribute) => {
    const token = libraryTokens().find((token) => token.name === name);
    if (!token) {
      fail("missing_applied_token", `Applied Token does not exist: ${name}`, {
        attribute,
        nodeId: node.id,
        tokenName: name,
      });
    }
    return { assetId: token.id, packageId };
  };
  // itemSpacing shows as two independently editable Penpot attributes.
  // Split it only when an axis changes; a repeated application stays a no-op.
  const gapBindings = {
    rowGap: current.rowGap ?? current.itemSpacing,
    columnGap: current.columnGap ?? current.itemSpacing,
  };
  const nextGapBindings = { ...gapBindings };
  let detachedGap = false;
  for (const [attribute, field] of [
    ["row-gap", "rowGap"],
    ["column-gap", "columnGap"],
  ]) {
    const name = applied[attribute];
    delete applied[attribute];
    const shown = localToken(gapBindings[field]);
    if (name === undefined) {
      if (shown) {
        delete nextGapBindings[field];
        detachedGap = true;
      }
    } else if (shown?.name !== name) {
      nextGapBindings[field] = tokenReference(name, attribute);
    }
  }
  if (!sameJsonValue(gapBindings, nextGapBindings)) {
    for (const field of ["itemSpacing", "rowGap", "columnGap"]) {
      delete bindings[field];
    }
    const { rowGap, columnGap } = nextGapBindings;
    if (rowGap && columnGap && sameJsonValue(rowGap, columnGap)) {
      bindings.itemSpacing = rowGap;
    } else {
      if (rowGap) bindings.rowGap = rowGap;
      if (columnGap) bindings.columnGap = columnGap;
    }
    // A detach keeps the number the editor showed, even when the stored
    // fallback predates the Token. A manual edit later in the commit wins.
    if (detachedGap) {
      operation.changes["layout-gap"] ??= structuredClone(node["layout-gap"]);
    }
  }
  // The four corners show as r1..r4; one Token on all four is cornerRadius.
  const cornerShown = Object.fromEntries(
    CORNER_BINDINGS.map(([attribute, field]) => [attribute, localToken(current[field] ?? current.cornerRadius)?.name]),
  );
  const cornerNext = Object.fromEntries(CORNER_BINDINGS.map(([attribute]) => [attribute, applied[attribute]]));
  for (const [attribute] of CORNER_BINDINGS) delete applied[attribute];
  if (!sameJsonValue(cornerShown, cornerNext)) {
    for (const field of ["cornerRadius", ...CORNER_BINDINGS.map(([, field]) => field)]) delete bindings[field];
    const names = CORNER_BINDINGS.map(([attribute]) => cornerNext[attribute]);
    if (names[0] !== undefined && names.every((name) => name === names[0])) {
      bindings.cornerRadius = tokenReference(names[0], "r1");
    } else {
      CORNER_BINDINGS.forEach(([attribute, field]) => {
        if (cornerNext[attribute] !== undefined) bindings[field] = tokenReference(cornerNext[attribute], attribute);
      });
    }
    // A detach keeps the radius the editor showed.
    if (names.some((name, index) => name === undefined && Object.values(cornerShown)[index] !== undefined))
      operation.changes.cornerRadius ??= structuredClone(node.cornerRadius);
  }
  for (const [attribute, fields] of APPLIED_TOKEN_BINDINGS) {
    const tokenName = applied[attribute];
    delete applied[attribute];
    const shown = fields.filter(
      (field) =>
        bindings[field]?.packageId === packageId &&
        libraryTokens().some(({ id }) => id === bindings[field].assetId),
    );
    const shownName = (field) =>
      libraryTokens().find(({ id }) => id === bindings[field].assetId).name;
    if (tokenName !== undefined && shown.some((field) => shownName(field) === tokenName)) {
      continue;
    }
    for (const field of shown) delete bindings[field];
    if (tokenName === undefined) {
      if (shown.length > 0 && attribute.startsWith("p")) {
        operation.changes["layout-padding"] ??= structuredClone(
          node["layout-padding"],
        );
      } else if (shown.length > 0 && node.instance) {
        const field = attribute === "stroke-color" ? "strokes" : "shadow";
        operation.changes[field] ??= structuredClone(node[field]);
      }
      continue;
    }
    bindings[fields[0]] = tokenReference(tokenName, attribute);
  }
  if (!sameJsonValue(bindings, current)) {
    operation.changes.tokenBindings =
      Object.keys(bindings).length > 0 || node.instance ? bindings : null;
  }
}

export function currentTokenLibrary(snapshot) {
  const entry = snapshot.manifest.entries.tokens.find((candidate) => {
    const value = snapshot.entries[candidate];
    return Array.isArray(value?.sets) && Array.isArray(value?.themes);
  });
  return entry
    ? structuredClone(snapshot.entries[entry])
    : {
        activeSetIds: [],
        activeThemeIds: [],
        id: "tlib_design",
        sets: [],
        themes: [],
      };
}
