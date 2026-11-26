import {
  listEffectiveTokens,
  listTokenThemes,
  locatedFamilySource,
  projectComponentVariant,
  selectTokenThemes,
  SmallPenError,
} from "@smallpen/core";
import { renderProjection } from "@smallpen/local-package";

function workspaceOf(description) {
  const {
    product = description.snapshot,
    foundation,
    libraries = [],
  } = description.workspace ?? {};
  return { product, foundation, libraries };
}

function sourcesOf({ product, foundation, libraries }) {
  return [product, foundation, ...libraries].filter(Boolean);
}

export function workbenchCatalog(description, themes) {
  const workspace = workspaceOf(description);
  const { product, foundation } = selectTokenThemes(workspace, themes);
  const components = sourcesOf(workspace)
    .flatMap((owner) => {
      const { packageId, name: packageName } = owner.manifest;
      const sets = [...owner.domain.componentSets.values()]
        .filter(
          (set) => owner === workspace.product || set.visibility === "public",
        )
        .map(
          ({
            id,
            name,
            category,
            description,
            axes,
            variants,
            deprecated,
          }) => ({
            id,
            name,
            category,
            description,
            axes,
            deprecated,
            packageId,
            packageName,
            variants: variants.map(({ id, selection }) => ({ id, selection })),
          }),
        );
      const located = [...owner.domain.locatedComponents.values()].map(
        ({ id, name, path }) => ({
          id,
          name,
          category: path,
          axes: [],
          variants: [],
          packageId,
          packageName,
        }),
      );
      return [...sets, ...located];
    })
    .sort((left, right) => left.name.localeCompare(right.name));
  const tokens = listEffectiveTokens(product, {
    foundation,
    libraries: workspace.libraries,
  })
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
    themes: listTokenThemes(product, foundation),
  };
}

export async function workbenchPreview(
  description,
  { themes, packageId, componentId, variantId },
) {
  const workspace = workspaceOf(description);
  const owner = sourcesOf(workspace).find(
    (source) => source.manifest.packageId === packageId,
  );
  const set = owner?.domain.componentSets.get(componentId);
  const located = owner?.domain.locatedComponents.get(componentId);
  const variant = set?.variants.find(({ id }) => id === variantId);
  if (
    (!variant && (!located || variantId)) ||
    (set && owner !== workspace.product && set.visibility !== "public")
  ) {
    throw new SmallPenError(
      "missing_component",
      "Component or variant is unavailable",
    );
  }
  const { product, foundation } = selectTokenThemes(workspace, themes);
  const options = { foundation, libraries: workspace.libraries };
  let projection;
  if (variant) {
    projection = {
      rootId: variant.rootId,
      nodes: projectComponentVariant(product, variant, {
        ...options,
        owner: owner === workspace.product ? undefined : owner,
      }),
    };
  } else {
    const source = owner === workspace.product ? product : owner;
    projection = locatedFamilySource(source, located, options);
  }
  const root = projection?.nodes[projection.rootId];
  if (!root)
    throw new SmallPenError(
      "missing_component",
      "Component preview is unavailable",
    );
  const padding = 24;
  const width = Math.max(1, root.width) + padding * 2;
  const height = Math.max(1, root.height) + padding * 2;
  const result = await renderProjection(product, projection, {
    ...options,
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
