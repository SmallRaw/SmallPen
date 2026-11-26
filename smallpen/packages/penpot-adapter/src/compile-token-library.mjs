import {
  activeTokenSetIds,
  defaultTokenThemeIds,
  fail,
  listTokenThemes,
  tokenLibraryOf,
} from "@smallpen/core";

import {
  isRecord,
  normalizeType,
  stableRuntimeReference,
  TOKEN_NAME_PATTERN,
} from "./compile-common.mjs";
import { currentTokenLibrary } from "./compile-tokens.mjs";

const HIDDEN_TOKEN_THEME_PATH = "/__PENPOT__HIDDEN__TOKEN__THEME__";

function tokenCompilerState(snapshot) {
  return {
    library: currentTokenLibrary(snapshot),
    runtimeSets: new Map(
      Object.entries(snapshot.runtime.reverseTokenSets ?? {}).map(
        ([runtimeId, { tokenSetId }]) => [runtimeId, tokenSetId],
      ),
    ),
    runtimeThemes: new Map(
      Object.entries(snapshot.runtime.reverseTokenThemes ?? {}).map(
        ([runtimeId, { tokenThemeId }]) => [runtimeId, tokenThemeId],
      ),
    ),
    runtimeTokens: new Map(
      Object.entries(snapshot.runtime.reverseTokens ?? {}).map(
        ([runtimeId, { tokenId }]) => [runtimeId, tokenId],
      ),
    ),
  };
}

function tokenSetById(state, setId) {
  const tokenSet = state.library.sets.find(({ id }) => id === setId);
  if (!tokenSet)
    fail("missing_token_set", `Token Set does not exist: ${setId}`);
  return tokenSet;
}

function tokenSetIdByName(state, name) {
  const tokenSet = state.library.sets.find(
    (candidate) => candidate.name === name,
  );
  if (!tokenSet) fail("missing_token_set", `Token Set does not exist: ${name}`);
  return tokenSet.id;
}

function tokenThemePath(theme) {
  return theme.group ? `${theme.group}/${theme.name}` : `/${theme.name}`;
}

function listValue(value, code, message) {
  const result = value instanceof Set ? [...value] : value;
  if (!Array.isArray(result)) fail(code, message);
  return result;
}

function compileTokenRecord(state, runtimeId, attrs, previous = {}) {
  const id = stableRuntimeReference(
    state.runtimeTokens,
    runtimeId,
    "tok_",
    "invalid_runtime_token",
  );
  if (attrs.id !== undefined && String(attrs.id) !== String(runtimeId)) {
    fail("token_id_mismatch", "Penpot Token attrs id does not match token-id");
  }
  const name = attrs.name ?? previous.name;
  const type = normalizeType(attrs.type ?? previous.type);
  const description = attrs.description ?? previous.description ?? "";
  const value = Object.hasOwn(attrs, "value")
    ? type === "shadow" ? canonicalShadowTokenValue(attrs.value) : attrs.value
    : previous.value;
  if (
    typeof name !== "string" ||
    !TOKEN_NAME_PATTERN.test(name) ||
    typeof type !== "string" ||
    typeof description !== "string" ||
    value === undefined
  ) {
    fail("invalid_token", "Penpot Token attrs are incomplete or invalid");
  }
  return { description, id, name, type, value };
}

// Penpot holds a shadow Token as a list of shadows with kebab-case keys and
// string lengths (projection.cljs penpot-token-value); the Package keeps
// DTCG shadow objects, one object for a single shadow.
function canonicalShadowTokenValue(value) {
  const shadows = Array.isArray(value) ? value : [value];
  if (!shadows.every((shadow) => isRecord(shadow) && Object.hasOwn(shadow, "offset-x"))) {
    return value;
  }
  const length = (raw) => {
    const number = Number(raw);
    return typeof raw === "string" && raw.trim() !== "" && Number.isFinite(number)
      ? number
      : raw;
  };
  const canonical = shadows.map((shadow) => ({
    blur: length(shadow.blur ?? 0),
    color: shadow.color,
    ...(shadow.inset === true ? { inset: true } : {}),
    offsetX: length(shadow["offset-x"]),
    offsetY: length(shadow["offset-y"] ?? 0),
    spread: length(shadow.spread ?? 0),
  }));
  return canonical.length === 1 ? canonical[0] : canonical;
}

function compileTokenSetTokens(state, value, previousTokens = []) {
  if (value === undefined) return structuredClone(previousTokens);
  if (!isRecord(value) && !Array.isArray(value)) {
    fail(
      "invalid_tokens",
      "Penpot Token Set tokens must be an object or array",
    );
  }
  const records = Array.isArray(value) ? value : Object.values(value);
  return records.map((attrs) => {
    if (!isRecord(attrs) || attrs.id === undefined) {
      fail("invalid_token", "Penpot Token Set contains an invalid Token");
    }
    const previous = previousTokens.find(
      (token) =>
        token.id === state.runtimeTokens.get(String(attrs.id)) ||
        token.name === attrs.name,
    );
    return compileTokenRecord(state, attrs.id, attrs, previous);
  });
}

function applySetToken(state, change) {
  const setId = stableRuntimeReference(
    state.runtimeSets,
    change["set-id"],
    "tset_",
    "invalid_runtime_token_set",
  );
  const tokenSet = tokenSetById(state, setId);
  const tokenId = stableRuntimeReference(
    state.runtimeTokens,
    change["token-id"],
    "tok_",
    "invalid_runtime_token",
  );
  const index = tokenSet.tokens.findIndex(({ id }) => id === tokenId);
  if (change.attrs === null || change.attrs === undefined) {
    if (index < 0) fail("missing_token", `Token does not exist: ${tokenId}`);
    tokenSet.tokens.splice(index, 1);
    return;
  }
  if (!isRecord(change.attrs))
    fail("invalid_token", "Penpot Token attrs are invalid");
  const token = compileTokenRecord(
    state,
    change["token-id"],
    change.attrs,
    index < 0 ? {} : tokenSet.tokens[index],
  );
  if (index < 0) tokenSet.tokens.push(token);
  else tokenSet.tokens[index] = token;
}

function applySetTokenSet(state, change) {
  const setId = stableRuntimeReference(
    state.runtimeSets,
    change.id,
    "tset_",
    "invalid_runtime_token_set",
  );
  const index = state.library.sets.findIndex(({ id }) => id === setId);
  if (change.attrs === null || change.attrs === undefined) {
    if (index < 0)
      fail("missing_token_set", `Token Set does not exist: ${setId}`);
    state.library.sets.splice(index, 1);
    state.library.activeSetIds = state.library.activeSetIds.filter(
      (id) => id !== setId,
    );
    for (const theme of state.library.themes) {
      theme.setIds = theme.setIds.filter((id) => id !== setId);
    }
    return;
  }
  if (!isRecord(change.attrs)) {
    fail("invalid_token_set", "Penpot Token Set attrs are invalid");
  }
  if (
    change.attrs.id !== undefined &&
    String(change.attrs.id) !== String(change.id)
  ) {
    fail(
      "token_set_id_mismatch",
      "Penpot Token Set attrs id does not match id",
    );
  }
  const previous = index < 0 ? {} : state.library.sets[index];
  const name = change.attrs.name ?? previous.name;
  const description = change.attrs.description ?? previous.description ?? "";
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    typeof description !== "string"
  ) {
    fail(
      "invalid_token_set",
      "Penpot Token Set attrs are incomplete or invalid",
    );
  }
  const tokenSet = {
    description,
    id: setId,
    name,
    tokens: compileTokenSetTokens(state, change.attrs.tokens, previous.tokens),
  };
  if (index < 0) state.library.sets.push(tokenSet);
  else state.library.sets[index] = tokenSet;
}

function applySetTokenTheme(state, change) {
  const runtimeId = String(change.id);
  if (runtimeId === "00000000-0000-0000-0000-000000000000") {
    if (!isRecord(change.attrs)) {
      fail(
        "invalid_hidden_token_theme",
        "Hidden Token Theme cannot be deleted",
      );
    }
    const names = listValue(
      change.attrs.sets ?? [],
      "invalid_token_theme_sets",
      "Hidden Token Theme sets must be an array",
    );
    state.library.activeSetIds = names.map((name) =>
      tokenSetIdByName(state, name),
    );
    return;
  }
  const themeId = stableRuntimeReference(
    state.runtimeThemes,
    change.id,
    "theme_",
    "invalid_runtime_token_theme",
  );
  const index = state.library.themes.findIndex(({ id }) => id === themeId);
  if (change.attrs === null || change.attrs === undefined) {
    if (index < 0)
      fail("missing_token_theme", `Token Theme does not exist: ${themeId}`);
    state.library.themes.splice(index, 1);
    state.library.activeThemeIds = state.library.activeThemeIds.filter(
      (id) => id !== themeId,
    );
    return;
  }
  if (!isRecord(change.attrs)) {
    fail("invalid_token_theme", "Penpot Token Theme attrs are invalid");
  }
  const previous = index < 0 ? {} : state.library.themes[index];
  const name = change.attrs.name ?? previous.name;
  const group = change.attrs.group ?? previous.group ?? "";
  const description = change.attrs.description ?? previous.description ?? "";
  const externalId =
    change.attrs["external-id"] ?? previous.externalId ?? String(change.id);
  const isSource = change.attrs["is-source"] ?? previous.isSource ?? false;
  const setNames = listValue(
    change.attrs.sets ??
      (previous.setIds ?? []).map((id) => tokenSetById(state, id).name),
    "invalid_token_theme_sets",
    "Penpot Token Theme sets must be an array",
  );
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    typeof group !== "string" ||
    typeof description !== "string" ||
    typeof externalId !== "string" ||
    typeof isSource !== "boolean"
  ) {
    fail(
      "invalid_token_theme",
      "Penpot Token Theme attrs are incomplete or invalid",
    );
  }
  const theme = {
    description,
    externalId,
    group,
    id: themeId,
    isSource,
    name,
    setIds: setNames.map((setName) => tokenSetIdByName(state, setName)),
  };
  if (index < 0) state.library.themes.push(theme);
  else state.library.themes[index] = theme;
}

function applyActiveTokenThemes(state, change) {
  const paths = listValue(
    change["theme-paths"],
    "invalid_active_token_themes",
    "Penpot active Token Theme paths must be an array",
  );
  if (paths.length === 1 && paths[0] === HIDDEN_TOKEN_THEME_PATH) {
    state.library.activeThemeIds = [];
    return;
  }
  state.library.activeThemeIds = paths.map((path) => {
    const theme = state.library.themes.find(
      (candidate) => tokenThemePath(candidate) === path,
    );
    if (!theme)
      fail("missing_token_theme", `Token Theme path does not exist: ${path}`);
    return theme.id;
  });
}

function pathValue(value, field) {
  return listValue(
    value,
    "invalid_token_set_path",
    `Penpot ${field} must be an array`,
  ).join("/");
}

function insertTokenSets(state, moving, beforePath, beforeGroup) {
  if (beforePath === null || beforePath === undefined) {
    state.library.sets.push(...moving);
    return;
  }
  const beforeName = pathValue(beforePath, "before-path");
  const index = state.library.sets.findIndex(({ name }) =>
    beforeGroup
      ? name === beforeName || name.startsWith(`${beforeName}/`)
      : name === beforeName,
  );
  if (index < 0) {
    fail(
      "missing_token_set_destination",
      `Token Set destination does not exist: ${beforeName}`,
    );
  }
  state.library.sets.splice(index, 0, ...moving);
}

function applyMoveTokenSet(state, change) {
  const fromName = pathValue(change["from-path"], "from-path");
  const toName = pathValue(change["to-path"], "to-path");
  const index = state.library.sets.findIndex(({ name }) => name === fromName);
  if (index < 0)
    fail("missing_token_set", `Token Set does not exist: ${fromName}`);
  const [moving] = state.library.sets.splice(index, 1);
  moving.name = toName;
  insertTokenSets(
    state,
    [moving],
    change["before-path"],
    change["before-group"],
  );
}

function applyMoveTokenSetGroup(state, change) {
  const fromName = pathValue(change["from-path"], "from-path");
  const toName = pathValue(change["to-path"], "to-path");
  const moving = state.library.sets.filter(
    ({ name }) => name === fromName || name.startsWith(`${fromName}/`),
  );
  if (moving.length === 0) {
    fail(
      "missing_token_set_group",
      `Token Set group does not exist: ${fromName}`,
    );
  }
  state.library.sets = state.library.sets.filter(
    (tokenSet) => !moving.includes(tokenSet),
  );
  for (const tokenSet of moving) {
    tokenSet.name = `${toName}${tokenSet.name.slice(fromName.length)}`;
  }
  insertTokenSets(state, moving, change["before-path"], change["before-group"]);
}

function applyRenameTokenSetGroup(state, change) {
  const path = listValue(
    change["set-group-path"],
    "invalid_token_set_path",
    "Penpot Token Set group path must be an array",
  );
  if (path.length === 0 || typeof change["set-group-fname"] !== "string") {
    fail("invalid_token_set_group", "Penpot Token Set group rename is invalid");
  }
  const fromName = path.join("/");
  const toName = [...path.slice(0, -1), change["set-group-fname"]].join("/");
  let changed = false;
  for (const tokenSet of state.library.sets) {
    if (tokenSet.name.startsWith(`${fromName}/`)) {
      tokenSet.name = `${toName}${tokenSet.name.slice(fromName.length)}`;
      changed = true;
    }
  }
  if (!changed) {
    fail(
      "missing_token_set_group",
      `Token Set group does not exist: ${fromName}`,
    );
  }
}

export function compileTokenLibraryChanges(snapshot, changes) {
  const state = tokenCompilerState(snapshot);
  for (const change of changes) {
    const type = normalizeType(change.type);
    if (type === "set-token") applySetToken(state, change);
    else if (type === "set-token-set") applySetTokenSet(state, change);
    else if (type === "set-token-theme") applySetTokenTheme(state, change);
    else if (type === "set-active-token-themes")
      applyActiveTokenThemes(state, change);
    else if (type === "set-tokens-status") {
      const resolveIds = (field, map, entries, code) =>
        listValue(change[field], code, `${field} must be an array`).map(
          (id) => {
            const stableId = map.get(String(id));
            if (!stableId || !entries.some((entry) => entry.id === stableId))
              fail(code, `Unknown Token identity: ${id}`);
            return stableId;
          },
        );
      const themeIds = resolveIds(
        "theme-ids",
        state.runtimeThemes,
        state.library.themes,
        "missing_token_theme",
      );
      const setIds = resolveIds(
        "set-ids",
        state.runtimeSets,
        state.library.sets,
        "missing_token_set",
      );
      // TokensStatus includes sets derived from its themes. Selecting the
      // current combination must not store those as a new explicit selection.
      const sameIds = (ids, current) => ids.length === current.size &&
        new Set(ids).size === ids.length && ids.every((id) => current.has(id));
      if (sameIds(themeIds, new Set(state.library.activeThemeIds)) &&
          sameIds(setIds, activeTokenSetIds(state.library))) continue;
      state.library.activeThemeIds = themeIds;
      state.library.activeSetIds = setIds;
    }
    else if (type === "move-token-set") applyMoveTokenSet(state, change);
    else if (type === "move-token-set-group")
      applyMoveTokenSetGroup(state, change);
    else if (type === "rename-token-set-group")
      applyRenameTokenSetGroup(state, change);
  }
  if (state.library.defaultThemeIds) {
    state.library.defaultThemeIds = state.library.defaultThemeIds.filter((id) =>
      state.library.themes.some((theme) => theme.id === id));
    state.library.defaultThemeIds = defaultTokenThemeIds(state.library);
  }
  if (state.library.defaultSetIds) state.library.defaultSetIds = state.library.defaultSetIds.filter((id) => state.library.sets.some((set) => set.id === id));
  return { library: state.library, type: "replace-token-library" };
}

const TOKEN_STATUS_CHANGE_TYPES = new Set([
  "set-active-token-themes",
  "set-tokens-status",
]);

// The Foundation whose Form A library a Product's Web token manager shows
// beside its own (projection.cljs project-token-parts), or undefined.
export function productTokenFoundation(snapshot) {
  for (const dependency of snapshot.manifest.dependencies ?? []) {
    const foundation = snapshot.libraries.find(
      (library) => library.manifest.packageId === dependency.packageId,
    );
    if (foundation && tokenLibraryOf(foundation)) return foundation;
  }
  return undefined;
}

// A Product's token manager holds its Foundation's sets and themes, which
// belong to the Foundation: editing them from the Product fails. Its theme
// selection, the Foundation's themes included, is one
// set-active-token-themes with every active path (docs/TOKEN-THEMES.md 3.5).
export function compileProductTokenChanges(snapshot, foundation, changes) {
  const runtime = foundation.runtime ?? {};
  const foundationIds = new Set([
    ...Object.keys(runtime.reverseTokenSets ?? {}),
    ...Object.keys(runtime.reverseTokenThemes ?? {}),
    ...Object.keys(runtime.reverseTokens ?? {}),
  ]);
  const foundationSetNames = new Set(
    tokenLibraryOf(foundation).sets.map(({ name }) => name),
  );
  const pathNames = (change) =>
    ["from-path", "to-path", "before-path", "set-group-path"]
      .filter((field) => Array.isArray(change[field]))
      .map((field) => change[field].join("/"));
  const edits = [];
  let status;
  for (const change of changes) {
    const type = normalizeType(change.type);
    if (TOKEN_STATUS_CHANGE_TYPES.has(type)) {
      status = change;
      continue;
    }
    const names = pathNames(change);
    if (
      ["id", "set-id", "token-id"].some((field) =>
        foundationIds.has(String(change[field] ?? "")),
      ) ||
      names.some(
        (name) =>
          foundationSetNames.has(name) ||
          [...foundationSetNames].some((setName) => setName.startsWith(`${name}/`)),
      )
    ) {
      fail(
        "foundation_tokens_read_only",
        `Token sets and themes of the Foundation ${foundation.manifest.name} are read-only in this Product; edit them in the Foundation`,
        { changeType: type, foundationPackageId: foundation.manifest.packageId },
      );
    }
    edits.push(change);
  }
  const operations =
    edits.length > 0 ? [compileTokenLibraryChanges(snapshot, edits)] : [];
  if (status) {
    const selection = productThemeSelection(snapshot, foundation, status);
    if (selection) operations.push(selection);
  }
  return operations;
}

// The set-active-token-themes a Product's status change asks for, or null
// when it keeps the current selection.
function productThemeSelection(snapshot, foundation, change) {
  const themes = listTokenThemes(snapshot, foundation);
  const ownRuntime = snapshot.runtime.reverseTokenThemes ?? {};
  const foundationRuntime = foundation.runtime?.reverseTokenThemes ?? {};
  const themeOf = (runtimeId) => {
    const own = ownRuntime[runtimeId];
    const inFoundation = foundationRuntime[runtimeId];
    const match = own
      ? themes.find((theme) => theme.owner === "package" && theme.id === own.tokenThemeId)
      : inFoundation
        ? themes.find((theme) => theme.owner === "foundation" && theme.id === inFoundation.tokenThemeId)
        : undefined;
    if (!match) fail("missing_token_theme", `Unknown Token Theme identity: ${runtimeId}`);
    return match;
  };
  let selected;
  if (normalizeType(change.type) === "set-tokens-status") {
    selected = listValue(
      change["theme-ids"],
      "invalid_active_token_themes",
      "theme-ids must be an array",
    )
      .map(String)
      .filter((id) => id !== "00000000-0000-0000-0000-000000000000")
      .map(themeOf);
  } else {
    selected = listValue(
      change["theme-paths"],
      "invalid_active_token_themes",
      "Penpot active Token Theme paths must be an array",
    )
      .filter((path) => path !== HIDDEN_TOKEN_THEME_PATH)
      .map((path) => {
        const match = themes.find((theme) => theme.path === path);
        if (!match) fail("missing_token_theme", `Token Theme path does not exist: ${path}`);
        return match;
      });
  }
  const setSelectionFails = () =>
    fail(
      "token_set_selection_unsupported",
      "A Product selects token themes; choose a theme instead of switching token sets",
    );
  if (selected.length === 0) setSelectionFails();
  if (Array.isArray(change["set-ids"])) {
    // The sets a status may name: those of the chosen themes, plus the
    // activeSetIds of a library none of whose themes is chosen.
    const allowed = new Set();
    for (const [owner, source] of [["package", snapshot], ["foundation", foundation]]) {
      const library = tokenLibraryOf(source);
      if (!library) continue;
      const chosen = selected.filter((theme) => theme.owner === owner);
      const setIds = chosen.length > 0
        ? chosen.flatMap((theme) => theme.setIds)
        : library.activeSetIds;
      for (const id of setIds) {
        const runtimeId = source.runtime?.tokenSets?.[id];
        if (runtimeId) allowed.add(String(runtimeId));
      }
    }
    if (change["set-ids"].some((id) => !allowed.has(String(id)))) setSelectionFails();
  }
  const key = ({ owner, id }) => `${owner}\0${id}`;
  const current = new Set(themes.filter(({ active }) => active).map(key));
  const next = new Set(selected.map(key));
  if (current.size === next.size && [...next].every((item) => current.has(item))) {
    return null;
  }
  return {
    themePaths: [...new Set(selected.map(({ path }) => path))],
    type: "set-active-token-themes",
  };
}
