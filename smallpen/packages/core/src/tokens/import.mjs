import { canonicalJSON } from "../canonical.mjs";
import { fail } from "../errors.mjs";
import { assertValueDepth, compareStrings, isRecord } from "../internal.mjs";
import {
  buildTokenLibrary,
  claimUnique,
  parseTokenDocument,
  pruneUnresolvableTokens,
  slugId,
  themePath,
} from "./codec.mjs";
import { tokenLibraryOf } from "./themes.mjs";

function tokenView(setName, token) {
  return {
    description: token.description,
    name: token.name,
    set: setName,
    type: token.type,
    value: structuredClone(token.value),
  };
}

// The Package stores values with sorted keys, so compare canonically: an
// object value whose keys arrive in another order is not a change.
function sameJson(left, right) {
  return canonicalJSON(left) === canonicalJSON(right);
}

function sameToken(left, right) {
  return (
    left.type === right.type &&
    left.description === right.description &&
    sameJson(left.value, right.value)
  );
}

function indexTokens(library) {
  const index = new Map();
  for (const set of library?.sets ?? []) {
    for (const token of set.tokens) {
      index.set(`${set.name}\0${token.name}`, tokenView(set.name, token));
    }
  }
  return index;
}

function themeView(theme) {
  return {
    description: theme.description,
    externalId: theme.externalId,
    group: theme.group,
    isSource: theme.isSource,
    name: theme.name,
    path: themePath(theme.group, theme.name),
    setIds: [...theme.setIds],
  };
}

// The review payload: every token, set, and theme that the import would add,
// remove, or change, with the real before/after values.
export function diffTokenLibraries(before, after) {
  const beforeTokens = indexTokens(before);
  const afterTokens = indexTokens(after);
  const tokens = { added: [], changed: [], removed: [] };
  for (const [key, token] of afterTokens) {
    const previous = beforeTokens.get(key);
    if (!previous) tokens.added.push(token);
    else if (!sameToken(previous, token)) {
      // Name the fields that differ so a reviewer can tell a value change
      // from a description- or type-only change at a glance.
      const fields = [];
      if (!sameJson(previous.value, token.value)) fields.push("value");
      if (previous.type !== token.type) fields.push("type");
      if (previous.description !== token.description) fields.push("description");
      tokens.changed.push({
        after: token,
        before: previous,
        fields,
        name: token.name,
        set: token.set,
      });
    }
  }
  for (const [key, token] of beforeTokens) {
    if (!afterTokens.has(key)) tokens.removed.push(token);
  }
  const beforeSets = new Set((before?.sets ?? []).map((set) => set.name));
  const afterSets = new Set((after?.sets ?? []).map((set) => set.name));
  const sets = {
    added: [...afterSets].filter((name) => !beforeSets.has(name)),
    removed: [...beforeSets].filter((name) => !afterSets.has(name)),
  };
  const beforeThemes = new Map(
    (before?.themes ?? []).map((theme) => [
      themePath(theme.group, theme.name),
      theme,
    ]),
  );
  const afterThemes = new Map(
    (after?.themes ?? []).map((theme) => [
      themePath(theme.group, theme.name),
      theme,
    ]),
  );
  const themes = { added: [], changed: [], removed: [] };
  for (const [path, theme] of afterThemes) {
    const previous = beforeThemes.get(path);
    if (!previous) themes.added.push(themeView(theme));
    else if (!sameJson(themeView(previous), themeView(theme))) {
      themes.changed.push({
        after: themeView(theme),
        before: themeView(previous),
        path,
      });
    }
  }
  for (const [path, theme] of beforeThemes) {
    if (!afterThemes.has(path)) themes.removed.push(themeView(theme));
  }
  const byKey = (items, key) =>
    items.sort((left, right) => compareStrings(key(left), key(right)));
  byKey(tokens.added, (token) => `${token.set}/${token.name}`);
  byKey(tokens.changed, (token) => `${token.set}/${token.name}`);
  byKey(tokens.removed, (token) => `${token.set}/${token.name}`);
  return {
    sets,
    summary: {
      themesAdded: themes.added.length,
      themesChanged: themes.changed.length,
      themesRemoved: themes.removed.length,
      tokensAdded: tokens.added.length,
      tokensChanged: tokens.changed.length,
      tokensRemoved: tokens.removed.length,
    },
    themes,
    tokens,
  };
}

function selectionKey(item) {
  if (typeof item === "string") return item;
  if (
    isRecord(item) &&
    typeof item.set === "string" &&
    typeof item.name === "string"
  ) {
    return `${item.set}/${item.name}`;
  }
  fail(
    "invalid_token_selection",
    'Token selection entries must be "set/name" or {set, name}',
  );
}

// Keep only the selected token rows of a diff: an unselected change keeps its
// previous value, an unselected addition is dropped, an unselected removal is
// kept. Sets and themes always follow the imported document.
// options.reservedTokenIds: ids owned outside the library (other token files).
export function applyTokenSelection(
  before,
  after,
  diff,
  selection,
  options = {},
) {
  const selected = new Set(selection.map(selectionKey));
  const beforeSets = new Map((before?.sets ?? []).map((set) => [set.name, set]));
  const library = structuredClone(after);
  const setsByName = new Map(library.sets.map((set) => [set.name, set]));
  const ensureSet = (name) => {
    let set = setsByName.get(name);
    if (!set) {
      const prior = beforeSets.get(name);
      set = {
        description: prior?.description ?? "",
        id: prior?.id ?? slugId("tset_", name),
        name,
        tokens: [],
      };
      library.sets.push(set);
      setsByName.set(name, set);
    }
    return set;
  };
  const priorToken = (setName, tokenName) =>
    beforeSets.get(setName)?.tokens.find((token) => token.name === tokenName);
  for (const change of diff.tokens.changed) {
    if (selected.has(`${change.set}/${change.name}`)) continue;
    const set = setsByName.get(change.set);
    const index = set.tokens.findIndex((token) => token.name === change.name);
    set.tokens[index] = structuredClone(priorToken(change.set, change.name));
  }
  for (const added of diff.tokens.added) {
    if (selected.has(`${added.set}/${added.name}`)) continue;
    const set = setsByName.get(added.set);
    set.tokens = set.tokens.filter((token) => token.name !== added.name);
  }
  const restored = [];
  for (const removed of diff.tokens.removed) {
    if (selected.has(`${removed.set}/${removed.name}`)) continue;
    const token = structuredClone(priorToken(removed.set, removed.name));
    ensureSet(removed.set).tokens.push(token);
    restored.push(token);
  }
  // A kept row owns its prior id. A moved copy that inherited the id (see
  // buildTokenLibrary) takes a fresh one instead.
  const usedIds = new Set([
    ...(options.reservedTokenIds ?? []),
    ...(before?.sets ?? []).flatMap((set) => set.tokens.map(({ id }) => id)),
    ...library.sets.flatMap((set) => set.tokens.map(({ id }) => id)),
  ]);
  const restoredTokens = new Set(restored);
  const restoredIds = new Set(restored.map(({ id }) => id));
  for (const set of library.sets) {
    for (const other of set.tokens) {
      if (restoredIds.has(other.id) && !restoredTokens.has(other)) {
        other.id = claimUnique(slugId("tok_", other.name), usedIds);
      }
    }
  }
  return library;
}

export function findTokenLibrary(snapshot) {
  return tokenLibraryOf(snapshot) ?? null;
}

// One call for the CLI and the review UI: parse, build, diff, optionally
// narrow to a selection, and hand back the Operation Batch that applies it.
export function importTokens(snapshot, documentValue, options = {}) {
  const previous = findTokenLibrary(snapshot);
  const parsed = parseTokenDocument(documentValue, { setName: options.setName });
  // Other DTCG entries remain in the package when the Form A library is replaced.
  // Their identities belong to existing bindings and cannot be reused by imports.
  const previousIds = new Set(
    (previous?.sets ?? []).flatMap((set) => set.tokens.map((token) => token.id)),
  );
  const reservedTokenIds = [...snapshot.domain.tokens.keys()].filter(
    (id) => !previousIds.has(id),
  );
  // The replaced library keeps its entry; a new one is appended.
  const libraryEntry = snapshot.manifest.entries.tokens.find(
    (entry) => snapshot.entries[entry] === previous,
  );
  const tokenEntries = snapshot.manifest.entries.tokens;
  const libraryIndex = libraryEntry
    ? tokenEntries.indexOf(libraryEntry)
    : tokenEntries.length;
  const externalTokens = [...snapshot.domain.tokens.values()]
    .filter((token) => token.filePath !== libraryEntry)
    .map((token) => ({
      name: token.path,
      precedesLibrary: tokenEntries.indexOf(token.filePath) < libraryIndex,
      type: token.type,
      value: structuredClone(token.resolvedValue),
    }));
  const built = pruneUnresolvableTokens(
    buildTokenLibrary(parsed, previous, { reservedTokenIds }),
    { externalTokens },
  );
  let library = built.library;
  // Fail the review exactly as the apply would.
  assertValueDepth([{ library }], "operations");
  let diff = diffTokenLibraries(previous, library);
  if (Array.isArray(options.selection)) {
    library = applyTokenSelection(previous, library, diff, options.selection, {
      reservedTokenIds,
    });
    diff = diffTokenLibraries(previous, library);
  }
  return {
    diff,
    library,
    operations: [{ library, type: "replace-token-library" }],
    previousLibraryId: previous?.id ?? null,
    warnings: [...parsed.warnings, ...built.warnings],
  };
}
