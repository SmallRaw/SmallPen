import { fail } from "./errors.mjs";
import { tokenLibraryOf } from "./tokens/themes.mjs";

function tokenGroupSets(library, group) {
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
