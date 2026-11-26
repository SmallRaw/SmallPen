import { canonicalJSON } from "../canonical.mjs";
import { fail } from "../errors.mjs";
import { isRecord } from "../internal.mjs";
import {
  BATCH_DEPENDENCIES,
  componentEntry,
  findComponentContext,
  findPresentationContext,
  insertionIndex,
  presentationNode,
  requireRecord,
  restoreEntryInverse,
  safeEntry,
} from "./common.mjs";
import { validateTokenLibrary } from "./validate-fields.mjs";

export function applyAddComponent(snapshot, operation, inverseOperations) {
  const component = requireRecord(
    structuredClone(operation.component),
    "invalid_component",
    "add-component component must contain an object",
  );
  const entry = operation.entry ?? componentEntry(component.id);
  safeEntry(entry);
  if (
    snapshot.manifest.entries.components.some(
      (candidate) =>
        candidate === entry || snapshot.entries[candidate].id === component.id,
    )
  ) {
    fail("duplicate_component_id", `Component already exists: ${component.id}`);
  }
  const { entry: screenEntry, presentation } = findPresentationContext(
    snapshot,
    {
      presentationId: component.presentationId,
      screenId: component.screenId,
    },
  );
  const main = presentationNode(presentation, component.mainNodeId);
  if (!isRecord(main)) {
    fail(
      "missing_component_main",
      `Component main node does not exist: ${component.mainNodeId}`,
    );
  }
  if (main.type !== "FRAME" || main.componentId !== undefined) {
    fail(
      "invalid_component_main",
      `Only an unbound FRAME can become a Component: ${component.mainNodeId}`,
    );
  }
  const index = insertionIndex(
    operation.index,
    snapshot.manifest.entries.components.length,
  );
  snapshot.manifest.entries.components.splice(index, 0, entry);
  snapshot.entries[entry] = component;
  main.type = "COMPONENT";
  main.componentId = component.id;
  inverseOperations.unshift({
    componentId: component.id,
    type: "delete-component",
  });
  return {
    affectedIds: [component.id, component.mainNodeId],
    entries: ["manifest.json", entry, screenEntry],
  };
}

export function applyDeleteComponent(snapshot, operation, inverseOperations) {
  const { component, entry, index } = findComponentContext(
    snapshot,
    operation.componentId,
  );
  for (const screenEntry of snapshot.manifest.entries.screens) {
    const screen = snapshot.entries[screenEntry];
    for (const presentation of screen.presentations) {
      if (
        Object.values(presentation.nodes).some(
          (node) =>
            node.type === "INSTANCE" && node.componentId === component.id,
        )
      ) {
        fail(
          "component_in_use",
          `Component still has instances: ${component.id}`,
        );
      }
    }
  }
  const { entry: screenEntry, presentation } = findPresentationContext(
    snapshot,
    {
      presentationId: component.presentationId,
      screenId: component.screenId,
    },
  );
  const main = presentationNode(presentation, component.mainNodeId);
  if (
    !isRecord(main) ||
    main.type !== "COMPONENT" ||
    main.componentId !== component.id
  ) {
    fail(
      "invalid_component_main",
      `Component main node is inconsistent: ${component.id}`,
    );
  }
  main.type = "FRAME";
  delete main.componentId;
  snapshot.manifest.entries.components.splice(index, 1);
  delete snapshot.entries[entry];
  inverseOperations.unshift({
    component: structuredClone(component),
    entry,
    index,
    type: "add-component",
  });
  return {
    affectedIds: [component.id, component.mainNodeId],
    deletedEntries: [entry],
    entries: ["manifest.json", screenEntry],
  };
}

export function applyUpdateComponent(snapshot, operation, inverseOperations) {
  const { component, entry } = findComponentContext(
    snapshot,
    operation.componentId,
  );
  const changes = requireRecord(
    operation.changes,
    "invalid_component_changes",
    "update-component changes must contain an object",
  );
  if (
    Object.keys(changes).length === 0 ||
    Object.keys(changes).some((field) => field !== "name" && field !== "path")
  ) {
    fail(
      "unsupported_component_change",
      `update-component changes accept only name and path, got: ${
        Object.keys(changes).join(", ") || "(none)"
      }`,
      { allowedFields: ["name", "path"] },
    );
  }
  const inverseChanges = {};
  for (const [field, value] of Object.entries(changes)) {
    if (typeof value !== "string" || (field === "name" && value.length === 0)) {
      fail(
        field === "name" ? "invalid_component_name" : "invalid_component_path",
        `Component ${field} is invalid`,
      );
    }
    inverseChanges[field] = component[field];
    component[field] = value;
  }
  inverseOperations.unshift({
    changes: inverseChanges,
    componentId: component.id,
    type: "update-component",
  });
  return { affectedIds: [component.id], entries: [entry] };
}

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
    entries: previousEntry ? [entry] : ["manifest.json", entry],
  };
}

function themePathOf(theme) {
  return `${theme.group}/${theme.name}`;
}

// The Foundation library a Product's batch can select themes from, when the
// caller loaded the Foundation (CLI writes do; see BATCH_DEPENDENCIES).
function batchFoundationLibrary(snapshot) {
  if (snapshot.manifest.role !== "product") return undefined;
  const dependency = snapshot.manifest.dependencies?.[0];
  const foundation = BATCH_DEPENDENCIES.get(snapshot)?.foundation;
  if (!dependency || foundation?.manifest?.packageId !== dependency.packageId) {
    return undefined;
  }
  const entry = penpotTokenLibraryEntry(foundation);
  return entry ? { dependency, library: foundation.entries[entry] } : undefined;
}

export function applySetActiveTokenThemes(snapshot, operation, inverseOperations) {
  const entry = penpotTokenLibraryEntry(snapshot);
  const library = entry ? snapshot.entries[entry] : undefined;
  const foundation = batchFoundationLibrary(snapshot);
  if (!library && !foundation) {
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
    (library?.themes ?? []).map((theme) => [themePathOf(theme), theme]),
  );
  const foundationByPath = new Map(
    (foundation?.library.themes ?? []).map((theme) => [themePathOf(theme), theme]),
  );
  const validThemes = [...new Set([...ownByPath.keys(), ...foundationByPath.keys()])];
  const missingPaths = operation.themePaths.filter(
    (path) => !ownByPath.has(path) && !foundationByPath.has(path),
  );
  if (missingPaths.length > 0) {
    const foundationUnloaded =
      snapshot.manifest.role === "product" && !foundation;
    fail(
      "missing_token_theme",
      `Token Theme does not exist: ${missingPaths[0]}. Themes: ${validThemes.join(", ") || "(none)"}` +
        (foundationUnloaded
          ? ". Foundation themes can be selected only when the write loads the Foundation"
          : ""),
      { paths: missingPaths, validThemes },
    );
  }
  const ambiguous = operation.themePaths.filter(
    (path) => ownByPath.has(path) && foundationByPath.has(path),
  );
  if (ambiguous.length > 0) {
    fail(
      "ambiguous_token_theme",
      `Token Theme ${ambiguous[0]} exists in the Product and in its Foundation; rename one of them`,
      { paths: ambiguous },
    );
  }
  const affectedIds = new Set();
  if (library) {
    restoreEntryInverse(snapshot, "tokens", entry, inverseOperations);
    for (const id of library.activeThemeIds) affectedIds.add(id);
    library.activeThemeIds = operation.themePaths
      .filter((path) => ownByPath.has(path))
      .map((path) => ownByPath.get(path).id);
    for (const id of library.activeThemeIds) affectedIds.add(id);
  }
  const entries = library ? [entry] : [];
  if (foundation) {
    const dependency = snapshot.manifest.dependencies[0];
    inverseOperations.unshift({
      dependency: structuredClone(dependency),
      type: "set-foundation-dependency",
    });
    for (const id of dependency.activeThemeIds ?? []) affectedIds.add(id);
    dependency.activeThemeIds = operation.themePaths
      .filter((path) => foundationByPath.has(path))
      .map((path) => foundationByPath.get(path).id);
    for (const id of dependency.activeThemeIds) affectedIds.add(id);
    entries.push("manifest.json");
  }
  return { affectedIds: [...affectedIds], entries };
}

function tokenLabel(token) {
  return `${token.name} (${token.id ?? "no id"}${token.set ? `, set ${token.set}` : `, ${token.filePath}`})`;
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
