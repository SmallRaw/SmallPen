import { fail } from "./errors.mjs";
import { tokenLibraryOf } from "./tokens/themes.mjs";

// Both the App and CLI call these planners. IDs and value representation belong
// to their transport layers; set selection and copy/update semantics live here.
export function createTokenRow(sets, setIds, template, newTokenId) {
  const targets = [...new Set(setIds)]
    .map((id) => sets.find((set) => set.id === id))
    .filter(Boolean);
  for (const set of targets) {
    const existing = set.tokens.find((token) => token.name === template.name);
    if (existing)
      fail(
        "duplicate_token_name",
        `Token set ${set.name} already has ${template.name}`,
        {
          setId: set.id,
          tokenId: existing.id,
          name: template.name,
        },
      );
  }
  const { id, modifiedAt, "modified-at": modified, ...fields } = template;
  return targets.map((set) => ({
    setId: set.id,
    token: { ...structuredClone(fields), id: newTokenId() },
  }));
}

export function writeTokenCell(sets, setId, template, value, newTokenId) {
  const set = sets.find((candidate) => candidate.id === setId);
  if (!set) fail("unknown_token_set", `Token Set does not exist: ${setId}`);
  const existing = set.tokens.find((token) => token.name === template.name);
  return {
    setId,
    created: !existing,
    token: existing
      ? { ...structuredClone(existing), value: structuredClone(value) }
      : {
          id: newTokenId(),
          name: template.name,
          type: template.type,
          description: template.description ?? "",
          value: structuredClone(value),
        },
  };
}

// App matrix columns come from the native Set paths, not a theme's dependency
// Sets. In particular, creating a Brand row must never write a shared base Set.
export function tokenGroupSets(library, group) {
  const sets = (library?.sets ?? []).filter((set) => set.name.includes("/"));
  const exact = sets.filter((set) => set.name.split("/")[0] === group);
  if (exact.length) return exact;
  const matching = sets.filter(
    (set) => set.name.split("/")[0].toLowerCase() === group.toLowerCase(),
  );
  if (new Set(matching.map((set) => set.name.split("/")[0])).size > 1)
    fail(
      "ambiguous_token_theme_group",
      `Multiple native Token groups match ${group}; use the exact name`,
      {
        validGroups: [
          ...new Set(matching.map((set) => set.name.split("/")[0])),
        ],
      },
    );
  return matching;
}

export function listTokenDefinitions(snapshot, { group } = {}) {
  const library = tokenLibraryOf(snapshot);
  const sets =
    group === undefined
      ? (library?.sets ?? [])
      : tokenGroupSets(library, group);
  return sets.flatMap((set) => {
    const parts = set.name.split("/");
    return set.tokens.map((token) => ({
      packageId: snapshot.manifest.packageId,
      setId: set.id,
      setName: set.name,
      group: parts.length >= 2 ? parts[0] : null,
      option: parts.length >= 2 ? parts.slice(1).join("/") : null,
      token: structuredClone(token),
    }));
  });
}
