import { fail } from "./errors.mjs";

export const ASSET_KINDS = Object.freeze([
  "colors",
  "fonts",
  "media",
  "typographies",
]);
export function listAssets(snapshot, { kind, assetId } = {}) {
  if (kind && !ASSET_KINDS.includes(kind))
    fail("invalid_asset_kind", "Use colors, fonts, media or typographies");
  return snapshot.manifest.entries.assets.flatMap((entry) =>
    (kind ? [kind] : ASSET_KINDS).flatMap((k) =>
      snapshot.entries[entry][k]
        .filter((asset) => !assetId || asset.id === assetId)
        .map((asset) => ({
          packageId: snapshot.manifest.packageId,
          entry,
          kind: k,
          asset: structuredClone(asset),
        })),
    ),
  );
}
