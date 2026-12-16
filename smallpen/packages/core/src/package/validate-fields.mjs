import { SMALLPEN_FORMAT_CAPABILITIES } from "../capabilities.mjs";
import { fail } from "../errors.mjs";
import { isTokenName, stableId } from "../internal.mjs";
import {
  APPLIED_TOKEN_ATTRIBUTES,
  BINDABLE_FIELDS,
  COMPONENT_TOUCHED_GROUPS,
  INDEXED_TOKEN_BINDING_FIELD,
  requireRecord,
  TOKEN_BINDING_FIELDS,
  TOKEN_TYPES,
} from "./common.mjs";

// What a write sent, for error messages: JSON drops undefined, so a
// missing value would otherwise show nothing.
export function received(value) {
  if (value === undefined) return "received nothing (the field is missing or undefined)";
  if (typeof value === "number" && !Number.isFinite(value)) return `received ${value}`;
  let text = JSON.stringify(value);
  if (text.length > 80) text = `${text.slice(0, 77)}...`;
  return `received ${text} (${Array.isArray(value) ? "array" : value === null ? "null" : typeof value})`;
}

export function failEnum(code, path, value, allowedValues) {
  fail(
    code,
    `${path} must be one of ${allowedValues.join(", ")}; ${received(value)}`,
    { allowedValues: [...allowedValues], path, value },
  );
}

export function finiteNumber(value, path) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail("invalid_node_number", `${path} must be a finite number; ${received(value)}`, {
      path,
      value,
    });
  }
}

export function validateNodeName(value, path) {
  if (typeof value !== "string") {
    fail("invalid_node_name", `${path} must be a string`, { path, value });
  }
}

export function validateNodeVisibility(value, path) {
  if (typeof value !== "boolean") {
    fail("invalid_node_visibility", `${path} must be a boolean`, {
      path,
      value,
    });
  }
}

export function validateTouched(value, path) {
  if (!Array.isArray(value) || new Set(value).size !== value.length) {
    fail("invalid_component_touched", `${path} must be a unique array`);
  }
  for (const group of value) {
    if (!COMPONENT_TOUCHED_GROUPS.has(group)) {
      fail(
        "unsupported_component_touched_group",
        `${path} contains an unsupported touched group: ${String(group)}`,
      );
    }
  }
}

export function validateAppliedTokens(value, path) {
  const applied = requireRecord(
    value,
    "invalid_applied_tokens",
    `${path} must contain an object`,
  );
  for (const [attribute, tokenName] of Object.entries(applied)) {
    if (!APPLIED_TOKEN_ATTRIBUTES.has(attribute)) {
      fail(
        "unsupported_applied_token_attribute",
        `${path}.${attribute} is unsupported`,
      );
    }
    if (!isTokenName(tokenName)) {
      fail("invalid_token_name", `${path}.${attribute} is not a token name`);
    }
  }
}

export function validateAssetReference(value, path, prefix) {
  const reference = requireRecord(
    value,
    "invalid_asset_reference",
    `${path} must contain an object`,
  );
  if (
    Object.keys(reference).length !== 2 ||
    typeof reference.packageId !== "string" ||
    typeof reference.assetId !== "string"
  ) {
    fail(
      "invalid_asset_reference",
      `${path} must contain only packageId and assetId`,
      { path },
    );
  }
  stableId(
    reference.packageId,
    "pkg_",
    "invalid_package_id",
    `${path}.packageId`,
  );
  stableId(reference.assetId, prefix, "invalid_asset_id", `${path}.assetId`);
}

export function validateTokenBindings(value, path) {
  const bindings = requireRecord(
    value,
    "invalid_token_bindings",
    `${path} must contain an object`,
  );
  for (const [field, reference] of Object.entries(bindings)) {
    if (!TOKEN_BINDING_FIELDS.has(field) && !INDEXED_TOKEN_BINDING_FIELD.test(field)) {
      fail(
        "unsupported_token_binding",
        `${path}.${field} is unsupported. Bindable fields: ${BINDABLE_FIELDS}`,
        {
          allowedFields: [...SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.tokenBindingFields],
          field,
          path: `${path}.${field}`,
        },
      );
    }
    validateAssetReference(reference, `${path}.${field}`, "tok_");
  }
}

export function validateTokenLibrary(value, entry) {
  const library = requireRecord(
    value,
    "invalid_token_library",
    `Token entry must contain an object: ${entry}`,
  );
  const libraryFields = new Set([
    "activeSetIds",
    "activeThemeIds",
    "defaultThemeIds",
    "defaultSetIds",
    "id",
    "sets",
    "themes",
  ]);
  for (const field of Object.keys(library)) {
    if (!libraryFields.has(field)) {
      fail(
        "unsupported_token_library_field",
        `${entry}.${field} is unsupported`,
      );
    }
  }
  stableId(library.id, "tlib_", "invalid_token_library_id", `${entry}.id`);
  if (!Array.isArray(library.sets) || !Array.isArray(library.themes)) {
    fail("invalid_token_library", `${entry}.sets and themes must be arrays`);
  }
  const setIds = new Set();
  const setNames = new Set();
  const tokenIds = new Set();
  for (const [setIndex, setValue] of library.sets.entries()) {
    const setPath = `${entry}.sets[${setIndex}]`;
    const tokenSet = requireRecord(
      setValue,
      "invalid_token_set",
      `${setPath} must contain an object`,
    );
    for (const field of Object.keys(tokenSet)) {
      if (!new Set(["description", "id", "name", "tokens"]).has(field)) {
        fail(
          "unsupported_token_set_field",
          `${setPath}.${field} is unsupported`,
        );
      }
    }
    stableId(tokenSet.id, "tset_", "invalid_token_set_id", `${setPath}.id`);
    if (setIds.has(tokenSet.id)) {
      fail("duplicate_token_set_id", `Duplicate Token Set id: ${tokenSet.id}`);
    }
    if (
      typeof tokenSet.name !== "string" ||
      tokenSet.name.length === 0 ||
      tokenSet.name.trim() !== tokenSet.name
    ) {
      fail("invalid_token_set_name", `${setPath}.name is invalid`);
    }
    if (setNames.has(tokenSet.name)) {
      fail(
        "duplicate_token_set_name",
        `Duplicate Token Set name: ${tokenSet.name}`,
      );
    }
    if (typeof tokenSet.description !== "string") {
      fail(
        "invalid_token_set_description",
        `${setPath}.description must be a string`,
      );
    }
    if (!Array.isArray(tokenSet.tokens)) {
      fail("invalid_tokens", `${setPath}.tokens must be an array`);
    }
    const names = new Set();
    for (const [tokenIndex, tokenValue] of tokenSet.tokens.entries()) {
      const tokenPath = `${setPath}.tokens[${tokenIndex}]`;
      const token = requireRecord(
        tokenValue,
        "invalid_token",
        `${tokenPath} must contain an object`,
      );
      for (const field of Object.keys(token)) {
        if (
          !new Set(["description", "id", "name", "type", "value"]).has(field)
        ) {
          fail(
            "unsupported_token_field",
            `${tokenPath}.${field} is unsupported`,
          );
        }
      }
      stableId(token.id, "tok_", "invalid_token_id", `${tokenPath}.id`);
      if (tokenIds.has(token.id)) {
        fail("duplicate_token_id", `Duplicate Token id: ${token.id}`);
      }
      if (!isTokenName(token.name)) {
        fail("invalid_token_name", `${tokenPath}.name is invalid`);
      }
      if (names.has(token.name)) {
        fail("duplicate_token_name", `Duplicate Token name: ${token.name}`);
      }
      if (!TOKEN_TYPES.has(token.type)) {
        fail("unsupported_token_type", `${tokenPath}.type is unsupported`);
      }
      if (typeof token.description !== "string") {
        fail(
          "invalid_token_description",
          `${tokenPath}.description must be a string`,
        );
      }
      if (token.value === undefined) {
        fail("invalid_token_value", `${tokenPath}.value is required`);
      }
      tokenIds.add(token.id);
      names.add(token.name);
    }
    setIds.add(tokenSet.id);
    setNames.add(tokenSet.name);
  }
  const themeIds = new Set();
  const themePaths = new Set();
  for (const [themeIndex, themeValue] of library.themes.entries()) {
    const themePath = `${entry}.themes[${themeIndex}]`;
    const theme = requireRecord(
      themeValue,
      "invalid_token_theme",
      `${themePath} must contain an object`,
    );
    for (const field of Object.keys(theme)) {
      if (
        !new Set([
          "description",
          "externalId",
          "group",
          "id",
          "isSource",
          "name",
          "setIds",
        ]).has(field)
      ) {
        fail(
          "unsupported_token_theme_field",
          `${themePath}.${field} is unsupported`,
        );
      }
    }
    stableId(theme.id, "theme_", "invalid_token_theme_id", `${themePath}.id`);
    if (
      typeof theme.name !== "string" ||
      theme.name.length === 0 ||
      typeof theme.group !== "string" ||
      typeof theme.description !== "string" ||
      typeof theme.externalId !== "string" ||
      typeof theme.isSource !== "boolean" ||
      !Array.isArray(theme.setIds)
    ) {
      fail("invalid_token_theme", `${themePath} is invalid`);
    }
    const path = `${theme.group}/${theme.name}`;
    if (themeIds.has(theme.id) || themePaths.has(path)) {
      fail("duplicate_token_theme", `Duplicate Token Theme: ${theme.id}`);
    }
    if (
      new Set(theme.setIds).size !== theme.setIds.length ||
      theme.setIds.some((id) => !setIds.has(id))
    ) {
      fail("invalid_token_theme_sets", `${themePath}.setIds are invalid`);
    }
    themeIds.add(theme.id);
    themePaths.add(path);
  }
  for (const [field, ids, known] of [
    ["activeSetIds", library.activeSetIds, setIds],
    ["activeThemeIds", library.activeThemeIds, themeIds],
  ]) {
    if (
      !Array.isArray(ids) ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !known.has(id))
    ) {
      fail("invalid_token_activation", `${entry}.${field} is invalid`);
    }
  }
  if (library.defaultThemeIds !== undefined) {
    const defaults = library.defaultThemeIds;
    if (!Array.isArray(defaults) || new Set(defaults).size !== defaults.length ||
        defaults.some((id) => !themeIds.has(id)) ||
        new Set(defaults.map((id) => library.themes.find((theme) => theme.id === id).group)).size !== defaults.length) {
      fail("invalid_token_defaults", `${entry}.defaultThemeIds must select at most one valid theme per group`);
    }
  }
  if (library.defaultSetIds !== undefined && (!Array.isArray(library.defaultSetIds) || new Set(library.defaultSetIds).size !== library.defaultSetIds.length || library.defaultSetIds.some((id) => !setIds.has(id)))) {
    fail("invalid_token_defaults", `${entry}.defaultSetIds must contain valid unique Token Set ids`);
  }
  return library;
}

export function validateComponent(value, entry) {
  const component = requireRecord(
    value,
    "invalid_component",
    `Component entry must contain an object: ${entry}`,
  );
  if (Array.isArray(component.componentSets)) return component;
  const fields = new Set([
    "id",
    "mainNodeId",
    "annotation",
    "name",
    "path",
    "presentationId",
    "screenId",
  ]);
  for (const field of Object.keys(component)) {
    if (!fields.has(field)) {
      fail("unsupported_component_field", `${entry}.${field} is unsupported`);
    }
  }
  stableId(component.id, "cmp_", "invalid_component_id", `${entry}.id`);
  stableId(
    component.mainNodeId,
    "node_",
    "invalid_node_id",
    `${entry}.mainNodeId`,
  );
  stableId(
    component.presentationId,
    "pres_",
    "invalid_presentation_id",
    `${entry}.presentationId`,
  );
  stableId(
    component.screenId,
    "scr_",
    "invalid_screen_id",
    `${entry}.screenId`,
  );
  if (typeof component.name !== "string" || component.name.length === 0) {
    fail("invalid_component_name", `${entry}.name must be non-empty`);
  }
  if (component.annotation != null && typeof component.annotation !== "string") fail("invalid_component_annotation", "Expected a text annotation");
  if (typeof component.path !== "string") {
    fail("invalid_component_path", `${entry}.path must be a string`);
  }
  return component;
}
