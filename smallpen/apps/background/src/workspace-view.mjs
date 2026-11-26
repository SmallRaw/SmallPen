import { createCompareView, readDesignView } from "@smallpen/core";

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function screenSummaries(snapshot) {
  return snapshot.manifest.entries.screens.map((entry) => {
    const screen = snapshot.entries[entry];
    return {
      basePresentationId: screen.basePresentationId,
      id: screen.id,
      name: screen.name,
      presentations: screen.presentations.map(
        ({ id, name, platform, viewport }) => ({
          id,
          name,
          platform,
          viewport: clone(viewport),
        }),
      ),
    };
  });
}

function ownerAsset(owner, value, readOnly) {
  return {
    ...clone(value),
    owner: {
      name: owner.manifest.name,
      packageId: owner.manifest.packageId,
      role: owner.manifest.role,
    },
    readOnly,
  };
}

function contextValues(snapshot, readOnly) {
  return {
    axes: [...snapshot.domain.contextAxes.values()].map((value) =>
      ownerAsset(snapshot, value, readOnly),
    ),
    profiles: [...snapshot.domain.contextProfiles.values()].map((value) =>
      ownerAsset(snapshot, value, readOnly),
    ),
  };
}

function tokenValues(snapshot, readOnly) {
  return [...snapshot.domain.tokens.values()]
    .map((value) => ownerAsset(snapshot, value, readOnly))
    .sort((left, right) => left.path.localeCompare(right.path));
}

function composite(description) {
  return {
    foundation: description.workspace?.foundation,
    libraries: description.workspace?.libraries ?? [],
    product: description.workspace?.product ?? description.snapshot,
  };
}

export function createWorkspaceOverview(description) {
  const { foundation, product } = composite(description);
  const counts = {
    components: product.domain.componentSets.size,
    contexts:
      product.domain.contextAxes.size + product.domain.contextProfiles.size,
    screens: product.manifest.entries.screens.length,
    tokens: product.domain.tokens.size,
  };
  return {
    counts,
    dependency: foundation
      ? {
          name: foundation.manifest.name,
          packageId: foundation.manifest.packageId,
          revision: foundation.revision,
          role: foundation.manifest.role,
        }
      : undefined,
    draft: product.manifest.draft
      ? clone(product.manifest.draft)
      : undefined,
    package: {
      formatVersion: product.manifest.formatVersion,
      name: product.manifest.name,
      packageId: product.manifest.packageId,
      revision: product.revision,
      role: product.manifest.role,
    },
    screens: screenSummaries(product),
    status: clone(description.status),
  };
}

export function createDesignWorkspace(description, selector = {}) {
  const { foundation, libraries, product } = composite(description);
  const read = readDesignView(product, {
    foundation,
    libraries,
    locale: "zh-TW",
    selector: { ...selector, viewFormat: "structure" },
  });
  const contexts = contextValues(product, false);
  if (foundation) {
    const inherited = contextValues(foundation, true);
    contexts.axes.push(...inherited.axes);
    contexts.profiles.push(...inherited.profiles);
  }
  return {
    discovery: read.discovery,
    projection: read.result,
    selection: read.selection,
    selectorOptions: {
      contextAxes: contexts.axes,
      contextProfiles: contexts.profiles,
      screens: screenSummaries(product),
    },
    status: clone(description.status),
  };
}

export function createCompareWorkspace(description, selectors) {
  const { foundation, libraries, product } = composite(description);
  return {
    ...createCompareView(product, selectors, { foundation, libraries }),
    status: clone(description.status),
  };
}

// The package's Token values as loaded (raw and alias-resolved), with the
// revision they were read at.
export function createTokenWorkspace(description) {
  const { foundation, product } = composite(description);
  return {
    revision: product.revision,
    tokens: [
      ...tokenValues(product, false),
      ...(foundation ? tokenValues(foundation, true) : []),
    ],
  };
}

export function createRepairWorkspace(description) {
  return {
    changes: clone(description.backend.changes),
    readOnly: description.status.readOnly,
    status: clone(description.status),
  };
}
