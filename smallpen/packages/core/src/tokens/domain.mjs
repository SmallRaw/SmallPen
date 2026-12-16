import { fail } from "../errors.mjs";
import { isRecord } from "../internal.mjs";
import {
  expectedValue,
  expectedValueText,
  tokenAliasPath,
  tokenValueMatchesType,
} from "./schema.mjs";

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

export function listTokenNames(manifest, entries) {
  const names = [];
  for (const filePath of manifest.entries.tokens) {
    const value = entries[filePath];
    if (!isRecord(value) || !Array.isArray(value.sets)) continue;
    for (const tokenSet of value.sets) {
      for (const token of tokenSet?.tokens ?? []) {
        if (typeof token?.name !== "string") continue;
        names.push({ filePath, id: token.id, name: token.name, set: tokenSet.name });
      }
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
    if (!isRecord(value) || !Array.isArray(value.sets) || !Array.isArray(value.themes)) {
      fail("invalid_token_file", `${entry} must contain a Token Library object`, { entry });
    }
    addPenpotLibraryTokens(value, entry, state);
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
