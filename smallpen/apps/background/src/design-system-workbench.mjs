import {
  listEffectiveTokens,
  listTokenThemes,
  projectComponentVariant,
  selectTokenThemes,
  SmallPenError,
} from "@smallpen/core";
import { renderProjection } from "@smallpen/local-package";

export function workbenchCatalog(description, themes) {
  const { product } = selectTokenThemes({ product: description.snapshot }, themes);
  const { packageId, name: packageName } = product.manifest;
  const components = [...product.domain.componentSets.values()]
    .map(
      ({ id, name, category, description: summary, axes, variants, deprecated }) => ({
        id,
        name,
        category,
        description: summary,
        axes,
        deprecated,
        packageId,
        packageName,
        variants: variants.map(({ id: variantId, selection }) => ({ id: variantId, selection })),
      }),
    )
    .sort((left, right) => left.name.localeCompare(right.name));
  const tokens = listEffectiveTokens(product)
    .map(({ token, target, value, sourcePackageId }) => ({
      path: token.path,
      type: token.type,
      value,
      packageId: sourcePackageId,
      id: target.assetId,
      targetPackageId: target.packageId,
    }))
    .sort((left, right) => left.path.localeCompare(right.path));
  return {
    name: product.manifest.name,
    components,
    tokens,
    themes: listTokenThemes(product),
  };
}

export async function workbenchPreview(
  description,
  { themes, packageId, componentId, variantId },
) {
  const snapshot = description.snapshot;
  const set =
    snapshot.manifest.packageId === packageId
      ? snapshot.domain.componentSets.get(componentId)
      : undefined;
  const variant = set?.variants.find(({ id }) => id === variantId);
  if (!variant) {
    throw new SmallPenError(
      "missing_component",
      "Component or variant is unavailable",
    );
  }
  const { product } = selectTokenThemes({ product: snapshot }, themes);
  const projection = {
    rootId: variant.rootId,
    nodes: projectComponentVariant(product, variant),
  };
  const root = projection.nodes[projection.rootId];
  if (!root)
    throw new SmallPenError(
      "missing_component",
      "Component preview is unavailable",
    );
  const padding = 24;
  const width = Math.max(1, root.width) + padding * 2;
  const height = Math.max(1, root.height) + padding * 2;
  const result = await renderProjection(product, projection, {
    crop: { x: -padding, y: -padding, width, height },
    scale: Math.min(2, 4096 / Math.max(width, height)),
  });
  return {
    base64: Buffer.from(result.bytes).toString("base64"),
    width,
    height,
    componentWidth: root.width,
    componentHeight: root.height,
  };
}
