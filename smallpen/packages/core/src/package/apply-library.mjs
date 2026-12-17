import { canonicalJSON } from "../canonical.mjs";
import { fail } from "../errors.mjs";
import {
  insertionIndex,
  requireRecord,
  restoreEntryInverse,
  safeEntry,
} from "./common.mjs";
import { validateTokenLibrary } from "./validate-fields.mjs";

function tokenLibraryAffectedIds(library) {
  if (!library) return [];
  return [
    library.id,
    ...library.sets.flatMap((tokenSet) => [
      tokenSet.id,
      ...tokenSet.tokens.map((token) => token.id),
    ]),
    ...library.themes.map((theme) => theme.id),
  ];
}

function penpotTokenLibraryEntry(snapshot) {
  return snapshot.manifest.entries.tokens.find((entry) => {
    const value = snapshot.entries[entry];
    return Array.isArray(value?.sets) && Array.isArray(value?.themes);
  });
}

// HTML bindings name a variable, but the in-memory reference points to
// one definition. Clearing that cell must keep the other definitions bound.
function rebindRemovedDefinitions(snapshot, previous, library, inverseOperations) {
  validateTokenLibrary(library, "tokens.css");
  const remaining = library.sets.flatMap((set) => set.tokens);
  const ids = new Set(remaining.map((token) => token.id));
  const key = (token) => token.type + "/" + token.name;
  const byName = new Map(remaining.map((token) => [key(token), token]));
  const replacements = new Map();
  for (const token of previous.sets.flatMap((set) => set.tokens)) {
    if (ids.has(token.id)) continue;
    const next = byName.get(key(token));
    if (next) replacements.set(token.id, next.id);
  }
  if (!replacements.size) return [];
  const touched = [];
  for (const kind of ["screens", "components"]) {
    for (const entry of snapshot.manifest.entries[kind]) {
      const refs = new Set();
      const visit = (value) => {
        if (!value || typeof value !== "object") return;
        if (value.packageId === snapshot.manifest.packageId && replacements.has(value.assetId)) {
          refs.add(value);
          return;
        }
        for (const child of Object.values(value)) visit(child);
      };
      visit(snapshot.entries[entry]);
      if (!refs.size) continue;
      restoreEntryInverse(snapshot, kind, entry, inverseOperations);
      for (const ref of refs) ref.assetId = replacements.get(ref.assetId);
      touched.push(entry);
    }
  }
  return touched;
}

export function applyReplaceTokenLibrary(snapshot, operation, inverseOperations) {
  const previousEntry = penpotTokenLibraryEntry(snapshot);
  const previous = previousEntry
    ? structuredClone(snapshot.entries[previousEntry])
    : null;
  const library =
    operation.library === null
      ? null
      : requireRecord(
          structuredClone(operation.library),
          "invalid_token_library",
          "replace-token-library library must contain an object or null",
        );
  const entry = previousEntry ?? operation.entry ?? "tokens/tokens.json";
  safeEntry(entry);
  if (previousEntry && canonicalJSON(previous) === canonicalJSON(library)) {
    // Keep validation strict even when canonical serialization omits undefineds.
    validateTokenLibrary(library, entry);
    return { affectedIds: [], entries: [] };
  }
  if (library === null) {
    if (!previousEntry) {
      fail("missing_token_library", "Token Library does not exist");
    }
    const index = snapshot.manifest.entries.tokens.indexOf(previousEntry);
    snapshot.manifest.entries.tokens.splice(index, 1);
    delete snapshot.entries[previousEntry];
    // Token entry order decides which declaration of a path wins, so the
    // inverse puts the library back at its index.
    inverseOperations.unshift({
      entry: previousEntry,
      index,
      library: previous,
      type: "replace-token-library",
    });
    return {
      affectedIds: tokenLibraryAffectedIds(previous),
      deletedEntries: [previousEntry],
      entries: ["manifest.json"],
    };
  }
  if (!previousEntry) {
    snapshot.manifest.entries.tokens.splice(
      insertionIndex(operation.index, snapshot.manifest.entries.tokens.length),
      0,
      entry,
    );
  }
  const rebound = previous && entry === "tokens.css"
    ? rebindRemovedDefinitions(snapshot, previous, library, inverseOperations) : [];
  snapshot.entries[entry] = library;
  inverseOperations.unshift({
    ...(previousEntry ? {} : { entry }),
    library: previous,
    type: "replace-token-library",
  });
  return {
    affectedIds: [
      ...tokenLibraryAffectedIds(previous),
      ...tokenLibraryAffectedIds(library),
    ],
    entries: previousEntry ? [entry, ...rebound] : ["manifest.json", entry],
  };
}

function themePathOf(theme) {
  return `${theme.group}/${theme.name}`;
}

export function applySetActiveTokenThemes(snapshot, operation, inverseOperations) {
  const entry = penpotTokenLibraryEntry(snapshot);
  const library = entry ? snapshot.entries[entry] : undefined;
  if (!library) {
    fail(
      "missing_token_library",
      "Token Library does not exist; create one with replace-token-library",
    );
  }
  if (
    !Array.isArray(operation.themePaths) ||
    operation.themePaths.some(
      (path) => typeof path !== "string" || path.length === 0,
    ) ||
    new Set(operation.themePaths).size !== operation.themePaths.length
  ) {
    fail(
      "invalid_active_token_themes",
      "set-active-token-themes themePaths must be unique non-empty strings",
    );
  }
  const ownByPath = new Map(
    (library.themes ?? []).map((theme) => [themePathOf(theme), theme]),
  );
  const validThemes = [...ownByPath.keys()];
  const missingPaths = operation.themePaths.filter((path) => !ownByPath.has(path));
  if (missingPaths.length > 0) {
    fail(
      "missing_token_theme",
      `Token Theme does not exist: ${missingPaths[0]}. Themes: ${validThemes.join(", ") || "(none)"}`,
      { paths: missingPaths, validThemes },
    );
  }
  const affectedIds = new Set();
  restoreEntryInverse(snapshot, "tokens", entry, inverseOperations);
  for (const id of library.activeThemeIds) affectedIds.add(id);
  library.activeThemeIds = operation.themePaths.map((path) => ownByPath.get(path).id);
  for (const id of library.activeThemeIds) affectedIds.add(id);
  return { affectedIds: [...affectedIds], entries: [entry] };
}

function assetLibraryAffectedIds(library) {
  if (!library) return [];
  return [
    library.id,
    ...library.colors.map((color) => color.id),
    ...library.fonts.flatMap((font) => [
      font.id,
      ...font.variants.map((variant) => variant.id),
    ]),
    ...library.media.map((media) => media.id),
    ...library.typographies.map((typography) => typography.id),
  ];
}

export function applyReplaceAssetLibrary(snapshot, operation, inverseOperations) {
  const previousEntry = snapshot.manifest.entries.assets[0];
  const previous = previousEntry
    ? structuredClone(snapshot.entries[previousEntry])
    : null;
  const library =
    operation.library === null
      ? null
      : requireRecord(
          structuredClone(operation.library),
          "invalid_asset_library",
          "replace-asset-library library must contain an object or null",
        );
  const entry = previousEntry ?? operation.entry ?? "assets/assets.json";
  safeEntry(entry);
  if (library === null) {
    if (!previousEntry) {
      fail("missing_asset_library", "Asset Library does not exist");
    }
    snapshot.manifest.entries.assets = [];
    delete snapshot.entries[previousEntry];
    inverseOperations.unshift({
      entry: previousEntry,
      library: previous,
      type: "replace-asset-library",
    });
    return {
      affectedIds: assetLibraryAffectedIds(previous),
      deletedEntries: [previousEntry],
      entries: ["manifest.json"],
    };
  }
  if (!previousEntry) snapshot.manifest.entries.assets = [entry];
  snapshot.entries[entry] = library;
  inverseOperations.unshift({
    ...(previousEntry ? {} : { entry }),
    library: previous,
    type: "replace-asset-library",
  });
  return {
    affectedIds: [
      ...assetLibraryAffectedIds(previous),
      ...assetLibraryAffectedIds(library),
    ],
    entries: previousEntry ? [entry] : ["manifest.json", entry],
  };
}
