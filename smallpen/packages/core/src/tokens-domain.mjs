import { SMALLPEN_FORMAT_CAPABILITIES } from "./capabilities.mjs";
import { fail } from "./errors.mjs";
import { isRecord, isReservedKey } from "./internal.mjs";

const TOKEN_TYPES = new Set([
  ...SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.tokenTypes,
  "dimension",
]);
const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

// The $value each Token type accepts, as tokenValueMatchesType checks it.
// Errors and `smallpen schema token-types` print these; a test checks every
// example against tokenValueMatchesType.
export const TOKEN_VALUE_SHAPES = Object.freeze({
  boolean: { example: true, shape: "boolean" },
  "border-radius": { example: 8, shape: "number (px)" },
  color: {
    example: "#6750a4",
    shape: '"#rrggbb" or "#rrggbbaa", or {colorSpace:"srgb", components:[r,g,b] in 0..1, alpha?}',
  },
  dimensions: { example: 16, shape: "number (px)" },
  "font-family": {
    example: "Source Sans Pro",
    shape: "string; only Source Sans Pro is bundled; other families need a file in assets/fonts/ and an @font-face rule",
  },
  "font-size": { example: 16, shape: "number (px), not a string" },
  "font-weight": { example: 700, shape: "number or string" },
  "letter-spacing": { example: 0.5, shape: "number" },
  number: { example: 1.5, shape: "number" },
  opacity: { example: 0.6, shape: "number from 0 to 1" },
  other: { example: "any text", shape: "string" },
  rotation: { example: 45, shape: "number (degrees)" },
  shadow: {
    example: { blur: 8, color: "#00000033", offsetX: 0, offsetY: 2, spread: 0 },
    shape:
      "object {offsetX, offsetY, blur, spread, color} (px numbers; blur is the CSS blur radius) or an array of them",
  },
  sizing: { example: 48, shape: "number (px)" },
  spacing: { example: 16, shape: "number (px)" },
  string: { example: "Label", shape: "string" },
  "stroke-width": { example: 1, shape: "number (px)" },
  "text-case": { example: "uppercase", shape: "string" },
  "text-decoration": { example: "underline", shape: "string" },
  typography: {
    example: { fontFamily: "Source Sans Pro", fontSize: 24, fontWeight: 700, lineHeight: 1.3 },
    shape:
      "{fontFamily: string, fontSize: number (px), fontWeight: number, lineHeight?: multiplier of fontSize (1.3 = 130%, not px), letterSpacing?: number (px)}",
  },
});

function expectedValue(type) {
  const shape = TOKEN_VALUE_SHAPES[type];
  return shape
    ? { expected: shape.shape, example: structuredClone(shape.example) }
    : {};
}

function expectedValueText(type) {
  const shape = TOKEN_VALUE_SHAPES[type];
  return shape
    ? `; ${type} expects ${shape.shape}, for example ${JSON.stringify(shape.example)}`
    : "";
}

function assetReference(value, path) {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.assetId !== "string" ||
    value.assetId.length === 0 ||
    typeof value.packageId !== "string" ||
    !value.packageId.startsWith("pkg_") ||
    !ID_PATTERN.test(value.packageId)
  ) {
    fail("invalid_asset_reference", `${path} must contain Package and asset ids`, {
      path,
    });
  }
  return structuredClone(value);
}

function stringRecord(value, path) {
  if (!isRecord(value)) {
    fail("invalid_token_context_rule", `${path} must contain an object`, {
      path,
    });
  }
  for (const [field, child] of Object.entries(value)) {
    if (
      field.length === 0 ||
      isReservedKey(field) ||
      typeof child !== "string" ||
      child.length === 0
    ) {
      fail(
        "invalid_token_context_rule",
        `${path} must map Axis ids to value ids, for example {"axis_theme":"dark"}`,
        { path },
      );
    }
  }
  return structuredClone(value);
}

function extension(value, path) {
  const extensions = value.$extensions;
  const smallpen = isRecord(extensions) ? extensions.smallpen : undefined;
  if (!isRecord(smallpen)) {
    fail(
      "missing_token_id",
      `${path} requires $extensions.smallpen.id`,
      { path: `${path}.$extensions.smallpen.id` },
    );
  }
  const fields = new Set([
    "deprecated",
    "draft",
    "id",
    "overrideOf",
    "replacement",
    "visibility",
  ]);
  const unsupported = Object.keys(smallpen).filter((field) => !fields.has(field));
  if (unsupported.length > 0) {
    fail(
      "unsupported_token_extension",
      `${path} contains unsupported SmallPen extension field ${unsupported[0]}`,
      { fields: unsupported, path: `${path}.$extensions.smallpen` },
    );
  }
  if (
    typeof smallpen.id !== "string" ||
    !smallpen.id.startsWith("tok_") ||
    !ID_PATTERN.test(smallpen.id)
  ) {
    fail("invalid_token_id", `${path} requires a permanent tok_ id`, {
      path: `${path}.$extensions.smallpen.id`,
      value: smallpen.id,
    });
  }
  if (
    smallpen.visibility !== undefined &&
    smallpen.visibility !== "private" &&
    smallpen.visibility !== "public"
  ) {
    fail("invalid_token_visibility", `${path} visibility is invalid`, {
      path: `${path}.$extensions.smallpen.visibility`,
    });
  }
  for (const field of ["deprecated", "draft"]) {
    if (smallpen[field] !== undefined && typeof smallpen[field] !== "boolean") {
      fail("invalid_token_extension", `${path} ${field} must be boolean`, {
        path: `${path}.$extensions.smallpen.${field}`,
      });
    }
  }
  return {
    deprecated: smallpen.deprecated === true,
    draft: smallpen.draft === true,
    id: smallpen.id,
    overrideOf: assetReference(
      smallpen.overrideOf,
      `${path}.$extensions.smallpen.overrideOf`,
    ),
    replacement: assetReference(
      smallpen.replacement,
      `${path}.$extensions.smallpen.replacement`,
    ),
    visibility: smallpen.visibility === "private" ? "private" : "public",
  };
}

export function tokenAliasPath(value) {
  if (typeof value !== "string") return null;
  return /^\{([^{}]+)\}$/.exec(value)?.[1] ?? null;
}

export function tokenValueMatchesType(value, type) {
  if (type === "color") {
    return (
      (typeof value === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) ||
      (isRecord(value) &&
        String(value.colorSpace).toLowerCase() === "srgb" &&
        Array.isArray(value.components) &&
        value.components.length === 3 &&
        value.components.every(
          (component) =>
            typeof component === "number" &&
            Number.isFinite(component) &&
            component >= 0 &&
            component <= 1,
        ) &&
        (value.alpha === undefined ||
          (typeof value.alpha === "number" &&
            Number.isFinite(value.alpha) &&
            value.alpha >= 0 &&
            value.alpha <= 1)))
    );
  }
  if (
    new Set([
      "border-radius",
      "dimension",
      "dimensions",
      "font-size",
      "letter-spacing",
      "number",
      "rotation",
      "sizing",
      "spacing",
      "stroke-width",
    ]).has(type)
  ) {
    return typeof value === "number" && Number.isFinite(value);
  }
  if (type === "opacity") {
    return (
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= 1
    );
  }
  if (type === "boolean") return typeof value === "boolean";
  if (
    new Set([
      "font-family",
      "font-weight",
      "other",
      "string",
      "text-case",
      "text-decoration",
    ]).has(type)
  ) {
    return typeof value === "string" ||
      (type === "font-weight" && typeof value === "number");
  }
  if (type === "typography") {
    return (
      isRecord(value) &&
      typeof value.fontFamily === "string" &&
      typeof value.fontSize === "number" &&
      Number.isFinite(value.fontSize) &&
      typeof value.fontWeight === "number" &&
      Number.isFinite(value.fontWeight)
    );
  }
  if (type === "shadow") return isRecord(value) || Array.isArray(value);
  return value !== undefined;
}

function visitDtcgGroup(value, segments, inheritedType, filePath, state) {
  const declaredType =
    typeof value.$type === "string" ? value.$type : inheritedType;
  for (const [name, child] of Object.entries(value)) {
    if (name.startsWith("$")) continue;
    if (isReservedKey(name)) {
      fail(
        "invalid_token_path",
        `${filePath}:${[...segments, name].join(".")} uses a reserved name`,
        { path: `${filePath}:${[...segments, name].join(".")}` },
      );
    }
    if (!isRecord(child)) {
      fail(
        "invalid_token_group",
        `${filePath}:${[...segments, name].join(".")} must contain an object`,
      );
    }
    const pathSegments = [...segments, name];
    const tokenPath = pathSegments.join(".");
    const semanticPath = `${filePath}:${tokenPath}`;
    if (Object.hasOwn(child, "$value")) {
      const type = typeof child.$type === "string" ? child.$type : declaredType;
      if (!TOKEN_TYPES.has(type)) {
        fail(
          "invalid_token_type",
          `Unsupported token type ${JSON.stringify(type ?? null)} at ${semanticPath}. ` +
            `Set $type to one of: ${SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.tokenTypes.join(", ")}`,
          {
            allowedValues: [...SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.tokenTypes],
            path: `${semanticPath}.$type`,
            type,
          },
        );
      }
      const metadata = extension(child, semanticPath);
      if (state.tokens.has(metadata.id)) {
        fail("duplicate_token_id", `Duplicate Token id: ${metadata.id}`, {
          path: semanticPath,
          tokenId: metadata.id,
        });
      }
      if (state.byPath.has(tokenPath)) {
        fail("duplicate_token_path", `Duplicate Token path: ${tokenPath}`, {
          path: semanticPath,
        });
      }
      const token = {
        deprecated: metadata.deprecated,
        description:
          typeof child.$description === "string" ? child.$description : undefined,
        draft: metadata.draft,
        filePath,
        group: segments.join("."),
        id: metadata.id,
        overrideOf: metadata.overrideOf,
        path: tokenPath,
        rawValue: structuredClone(child.$value),
        replacement: metadata.replacement,
        type,
        visibility: metadata.visibility,
      };
      state.tokens.set(token.id, token);
      state.byPath.set(token.path, token);
      continue;
    }
    visitDtcgGroup(child, pathSegments, declaredType, filePath, state);
  }
}

function addPenpotLibraryTokens(library, filePath, state) {
  for (const tokenSet of library.sets) {
    for (const tokenValue of tokenSet.tokens) {
      const token = {
        deprecated: false,
        description: tokenValue.description,
        draft: false,
        filePath,
        group: tokenSet.name,
        id: tokenValue.id,
        overrideOf: undefined,
        path: tokenValue.name,
        rawValue: structuredClone(tokenValue.value),
        replacement: undefined,
        type: tokenValue.type,
        visibility: "public",
      };
      if (state.tokens.has(token.id)) {
        fail("duplicate_token_id", `Duplicate Token id: ${token.id}`, {
          path: filePath,
          tokenId: token.id,
        });
      }
      state.tokens.set(token.id, token);
      // Penpot libraries allow the same token name in several sets.
      claimTokenPath(state.byPath, token.path, token);
    }
  }
}

// Every Token name in a Package's token entries as {id, name, set?,
// filePath}. It reads the raw entries, so it also sees a DTCG Token nested
// inside another Token, which loading skips.
export function listTokenNames(manifest, entries) {
  const names = [];
  const visit = (value, segments, filePath) => {
    for (const [key, child] of Object.entries(value)) {
      if (key.startsWith("$") || !isRecord(child)) continue;
      const path = [...segments, key];
      if (Object.hasOwn(child, "$value")) {
        names.push({ filePath, id: child.$extensions?.smallpen?.id, name: path.join(".") });
      }
      visit(child, path, filePath);
    }
  };
  for (const filePath of manifest.entries.tokens) {
    const value = entries[filePath];
    if (!isRecord(value)) continue;
    if (Array.isArray(value.sets) && Array.isArray(value.themes)) {
      for (const tokenSet of value.sets) {
        for (const token of tokenSet?.tokens ?? []) {
          if (typeof token?.name !== "string") continue;
          names.push({ filePath, id: token.id, name: token.name, set: tokenSet.name });
        }
      }
    } else {
      visit(value, [], filePath);
    }
  }
  return names;
}

// Penpot nests Tokens by name, so a name is either a Token or a group of
// Tokens, never both: color.brand and color.brand.base cannot coexist
// (Penpot's token-name-path-exists?; StyleDictionary drops one of them when
// both are active). Returns the Tokens of `tokens` that collide with `name`.
export function tokenNameCollisions(name, tokens, exceptId) {
  return tokens.filter(
    (token) =>
      token.id !== exceptId &&
      (token.name.startsWith(`${name}.`) || name.startsWith(`${token.name}.`)),
  );
}

// Every colliding pair of a Package, for `smallpen check`.
export function packageTokenNameCollisions(manifest, entries) {
  const tokens = listTokenNames(manifest, entries);
  const byName = new Map();
  for (const token of tokens) {
    if (!byName.has(token.name)) byName.set(token.name, []);
    byName.get(token.name).push(token);
  }
  const pairs = [];
  for (const token of tokens) {
    const segments = token.name.split(".");
    for (let length = 1; length < segments.length; length += 1) {
      for (const group of byName.get(segments.slice(0, length).join(".")) ?? []) {
        pairs.push({ group, token });
      }
    }
  }
  return pairs;
}

// Alias targets resolve by path and the first declaration of a path wins:
// package entry order, then Token Set order. The Package loader and the token
// importer (pruneUnresolvableTokens) share this rule.
export function claimTokenPath(byPath, path, token) {
  if (!byPath.has(path)) byPath.set(path, token);
}

// Follows the alias chain with a loop, so a long chain fails validation
// instead of exhausting the stack.
function resolveBaseToken(token, byPath) {
  const chain = [];
  const visiting = new Set();
  let current = token;
  let value;
  for (;;) {
    if (current.resolvedValue !== undefined) {
      value = current.resolvedValue;
      break;
    }
    if (current.rawValue === undefined) {
      value = undefined;
      break;
    }
    if (visiting.has(current.id)) {
      fail("token_alias_cycle", `Token alias cycle includes ${current.path}`, {
        path: current.path,
        tokenId: current.id,
      });
    }
    visiting.add(current.id);
    chain.push(current);
    const alias = tokenAliasPath(current.rawValue);
    if (!alias) {
      value = current.rawValue;
      break;
    }
    const target = byPath.get(alias);
    if (!target) {
      fail("missing_token_alias", `Missing Token alias: ${alias}`, {
        path: current.path,
      });
    }
    if (target.type !== current.type) {
      fail(
        "token_alias_type_mismatch",
        `Token alias type does not match ${target.path}`,
        { path: current.path },
      );
    }
    current = target;
  }
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const link = chain[index];
    if (!tokenValueMatchesType(value, link.type)) {
      fail(
        "invalid_token_value",
        `Value ${JSON.stringify(value)} does not match Token type at ${link.path}` +
          expectedValueText(link.type),
        { path: link.path, tokenId: link.id, type: link.type, ...expectedValue(link.type) },
      );
    }
    link.resolvedValue = structuredClone(value);
    value = link.resolvedValue;
  }
  return value;
}

export function parseTokenEntries(manifest, entries) {
  const state = { byPath: new Map(), tokens: new Map() };
  for (const entry of manifest.entries.tokens) {
    const value = entries[entry];
    if (!isRecord(value)) {
      fail("invalid_token_file", `${entry} must contain an object`, { entry });
    }
    if (Array.isArray(value.sets) && Array.isArray(value.themes)) {
      addPenpotLibraryTokens(value, entry, state);
    } else {
      visitDtcgGroup(value, [], undefined, entry, state);
    }
  }
  for (const token of state.tokens.values()) {
    if (token.rawValue !== undefined) {
      resolveBaseToken(token, state.byPath);
    } else {
      fail(
        "missing_token_value",
        `Token ${token.path} requires a base value`,
        { path: token.path, tokenId: token.id },
      );
    }
  }
  return state.tokens;
}

export function packageFormatWarnings(snapshot) {
  const label = ({ filePath, id, name, set }) =>
    `${name} (${id ?? "no id"}${set ? `, set ${set}` : `, ${filePath}`})`;
  return packageTokenNameCollisions(snapshot.manifest, snapshot.entries).map(
    ({ group, token }) => ({
      code: "token_name_collision",
      message:
        `Token ${label(token)} sits inside Token ${label(group)} of ${snapshot.manifest.packageId}: a name is ` +
        "either a Token or a group of Tokens, never both (as in Penpot), so the inner Token does not resolve " +
        `where both are active. Rename one, for example ${token.name.slice(0, group.name.length)}-` +
        `${token.name.slice(group.name.length + 1).replaceAll(".", "-")} or ${group.name}.default.`,
      packageId: snapshot.manifest.packageId,
      tokenIds: [group.id, token.id].filter(Boolean),
      tokens: [group.name, token.name],
    }),
  );
}
