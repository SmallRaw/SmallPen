import { canonicalJSON, hashCanonicalFiles, stableRuntimeUuid } from "../canonical.mjs";
import { canvasLayout, validateCanvases } from "../canvases.mjs";
import { parseComponentEntries } from "../components-domain.mjs";
import { validateDesignReferences } from "../design-validation.mjs";
import { fail } from "../errors.mjs";
import { assertValueDepth } from "../internal.mjs";
import { parseTokenEntries } from "../tokens/domain.mjs";
import { ENTRY_KINDS } from "./common.mjs";
import {
  DTCG_RUNTIME_TOKEN_SET_ID,
  registerDesignSystemRuntime,
} from "./design-system-runtime.mjs";
import { validateManifest } from "./manifest.mjs";
import { validateAssetLibrary } from "./validate-assets.mjs";
import { validateComponent, validateTokenLibrary } from "./validate-fields.mjs";
import { validateVariantNodeAttributes } from "./validate-presentation.mjs";
import {
  validateAppliedTokenReferences,
  validateAssetReferences,
  validateBlobValues,
  validateComponentReferences,
  validateScreen,
} from "./validate-references.mjs";

function runtimeUuidFromStableId(stableValue, prefix) {
  const match = new RegExp(`^${prefix}([a-f0-9]{32})$`, "i").exec(stableValue);
  if (!match) return null;
  const hex = match[1].toLowerCase();
  const uuid = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    uuid,
  )
    ? uuid
    : null;
}

function runtimeUuidFromNodeId(nodeId) {
  return runtimeUuidFromStableId(nodeId, "node_");
}

function runtimeUuidFromPresentationId(presentationId) {
  return runtimeUuidFromNodeId(presentationId.replace(/^pres_/, "node_"));
}

async function createRuntime(manifest, entries, domain, locator, options = {}) {
  const runtime = {
    colors: {},
    components: {},
    componentNodes: {},
    componentsPage: await stableRuntimeUuid(
      manifest.packageId,
      "components-page",
      manifest.packageId,
    ),
    designSystemPage: await stableRuntimeUuid(
      manifest.packageId,
      "design-system-page",
      manifest.packageId,
    ),
    designSystem: {
      board: await stableRuntimeUuid(
        manifest.packageId,
        "design-system-board",
        manifest.packageId,
      ),
      tokenLabel: await stableRuntimeUuid(
        manifest.packageId,
        "design-system-token-label",
        manifest.packageId,
      ),
      tokensSection: await stableRuntimeUuid(
        manifest.packageId,
        "design-system-tokens-section",
        manifest.packageId,
      ),
      componentsSection: await stableRuntimeUuid(
        manifest.packageId,
        "design-system-components-section",
        manifest.packageId,
      ),
      pagesSection: await stableRuntimeUuid(
        manifest.packageId,
        "design-system-pages-section",
        manifest.packageId,
      ),
      tokensEmpty: await stableRuntimeUuid(
        manifest.packageId,
        "design-system-tokens-empty",
        manifest.packageId,
      ),
      componentsEmpty: await stableRuntimeUuid(
        manifest.packageId,
        "design-system-components-empty",
        manifest.packageId,
      ),
      pagesEmpty: await stableRuntimeUuid(
        manifest.packageId,
        "design-system-pages-empty",
        manifest.packageId,
      ),
    },
    fontFiles: {},
    fonts: {},
    fontVariants: {},
    file: await stableRuntimeUuid(manifest.packageId, "file", locator),
    media: {},
    mediaStorage: {},
    nodes: {},
    pages: {},
    project: await stableRuntimeUuid(
      manifest.packageId,
      "project",
      manifest.packageId,
    ),
    reverseNodes: {},
    reversePages: {},
    reverseDesignSystem: {},
    reverseComponents: {},
    reverseComponentNodes: {},
    reverseVariants: {},
    reverseColors: {},
    reverseFontFiles: {},
    reverseFonts: {},
    reverseFontVariants: {},
    reverseMedia: {},
    reverseTokenSets: {},
    reverseTokenThemes: {},
    reverseTokens: {},
    reverseTypographies: {},
    team: await stableRuntimeUuid(
      manifest.packageId,
      "team",
      manifest.packageId,
    ),
    tokenSets: {},
    tokenThemes: {},
    tokens: {},
    typographies: {},
    variants: {},
  };
  const runtimeOwners = new Map([
    [runtime.file, `file:${manifest.packageId}`],
    [runtime.project, `project:${manifest.packageId}`],
    [runtime.team, `team:${manifest.packageId}`],
    [runtime.componentsPage, `components-page:${manifest.packageId}`],
    [runtime.designSystemPage, `design-system-page:${manifest.packageId}`],
  ]);
  function registerRuntimeId(runtimeId, owner) {
    if (runtimeOwners.has(runtimeId)) {
      fail("runtime_id_collision", `Runtime UUID collision: ${owner}`, {
        existingOwner: runtimeOwners.get(runtimeId),
        owner,
        runtimeId,
      });
    }
    runtimeOwners.set(runtimeId, owner);
  }
  for (const entry of manifest.entries.assets) {
    const library = entries[entry];
    for (const color of library.colors) {
      const runtimeId =
        runtimeUuidFromStableId(color.id, "color_") ??
        (await stableRuntimeUuid(manifest.packageId, "color", color.id));
      registerRuntimeId(runtimeId, `color:${color.id}`);
      runtime.colors[color.id] = runtimeId;
      runtime.reverseColors[runtimeId] = { colorId: color.id };
    }
    for (const font of library.fonts) {
      const fontRuntimeId =
        runtimeUuidFromStableId(font.id, "font_") ??
        (await stableRuntimeUuid(manifest.packageId, "font", font.id));
      registerRuntimeId(fontRuntimeId, `font:${font.id}`);
      runtime.fonts[font.id] = fontRuntimeId;
      runtime.reverseFonts[fontRuntimeId] = { fontId: font.id };
      for (const variant of font.variants) {
        const variantRuntimeId =
          runtimeUuidFromStableId(variant.id, "fvar_") ??
          (await stableRuntimeUuid(
            manifest.packageId,
            "font-variant",
            `${font.id}\0${variant.id}`,
          ));
        registerRuntimeId(variantRuntimeId, `font-variant:${variant.id}`);
        runtime.fontVariants[variant.id] = variantRuntimeId;
        runtime.reverseFontVariants[variantRuntimeId] = {
          fontId: font.id,
          fontVariantId: variant.id,
        };
        runtime.fontFiles[variant.id] = {};
        // Runtime resources can be derived without adding blobs to the Package.
        // sfnt is the native renderer's TTF/OTF container; woff serves browser text.
        for (const format of [...new Set([...Object.keys(variant.files), "sfnt", "woff"])].sort()) {
          const fileRuntimeId = await stableRuntimeUuid(
            manifest.packageId,
            "font-file",
            `${font.id}\0${variant.id}\0${format}`,
          );
          registerRuntimeId(
            fileRuntimeId,
            `font-file:${font.id}/${variant.id}/${format}`,
          );
          runtime.fontFiles[variant.id][format] = fileRuntimeId;
          runtime.reverseFontFiles[fileRuntimeId] = {
            fontId: font.id,
            fontVariantId: variant.id,
            format,
          };
        }
      }
    }
    for (const typography of library.typographies) {
      const runtimeId =
        runtimeUuidFromStableId(typography.id, "typo_") ??
        (await stableRuntimeUuid(
          manifest.packageId,
          "typography",
          typography.id,
        ));
      registerRuntimeId(runtimeId, `typography:${typography.id}`);
      runtime.typographies[typography.id] = runtimeId;
      runtime.reverseTypographies[runtimeId] = {
        typographyId: typography.id,
      };
    }
    for (const media of library.media) {
      const runtimeId =
        runtimeUuidFromStableId(media.id, "media_") ??
        (await stableRuntimeUuid(manifest.packageId, "media", media.id));
      const storageRuntimeId = await stableRuntimeUuid(
        manifest.packageId,
        "media-storage",
        media.id,
      );
      registerRuntimeId(runtimeId, `media:${media.id}`);
      registerRuntimeId(storageRuntimeId, `media-storage:${media.id}`);
      runtime.media[media.id] = runtimeId;
      runtime.mediaStorage[media.id] = storageRuntimeId;
      runtime.reverseMedia[runtimeId] = { mediaId: media.id };
    }
  }
  for (const entry of manifest.entries.tokens) {
    const library = entries[entry];
    for (const tokenSet of library.sets ?? []) {
      const setRuntimeId =
        runtimeUuidFromStableId(tokenSet.id, "tset_") ??
        (await stableRuntimeUuid(manifest.packageId, "token-set", tokenSet.id));
      registerRuntimeId(setRuntimeId, `token-set:${tokenSet.id}`);
      runtime.tokenSets[tokenSet.id] = setRuntimeId;
      runtime.reverseTokenSets[setRuntimeId] = { tokenSetId: tokenSet.id };
      for (const token of tokenSet.tokens) {
        const tokenRuntimeId =
          runtimeUuidFromStableId(token.id, "tok_") ??
          (await stableRuntimeUuid(manifest.packageId, "token", token.id));
        registerRuntimeId(tokenRuntimeId, `token:${token.id}`);
        runtime.tokens[token.id] = tokenRuntimeId;
        runtime.reverseTokens[tokenRuntimeId] = {
          tokenId: token.id,
          tokenSetId: tokenSet.id,
        };
      }
    }
    for (const theme of library.themes ?? []) {
      const themeRuntimeId =
        runtimeUuidFromStableId(theme.id, "theme_") ??
        (await stableRuntimeUuid(manifest.packageId, "token-theme", theme.id));
      registerRuntimeId(themeRuntimeId, `token-theme:${theme.id}`);
      runtime.tokenThemes[theme.id] = themeRuntimeId;
      runtime.reverseTokenThemes[themeRuntimeId] = { tokenThemeId: theme.id };
    }
  }
  const unownedTokens = [...domain.tokens.values()].filter(
    (token) => !runtime.tokens[token.id],
  );
  if (unownedTokens.length > 0) {
    const tokenSetRuntimeId = await stableRuntimeUuid(
      manifest.packageId,
      "token-set",
      DTCG_RUNTIME_TOKEN_SET_ID,
    );
    registerRuntimeId(
      tokenSetRuntimeId,
      `token-set:${DTCG_RUNTIME_TOKEN_SET_ID}`,
    );
    runtime.dtcgTokenSet = tokenSetRuntimeId;
    runtime.tokenSets[DTCG_RUNTIME_TOKEN_SET_ID] = tokenSetRuntimeId;
    runtime.reverseTokenSets[tokenSetRuntimeId] = {
      tokenSetId: DTCG_RUNTIME_TOKEN_SET_ID,
    };
  }
  for (const token of unownedTokens) {
    const tokenRuntimeId =
      runtimeUuidFromStableId(token.id, "tok_") ??
      (await stableRuntimeUuid(manifest.packageId, "token", token.id));
    registerRuntimeId(tokenRuntimeId, `token:${token.id}`);
    runtime.tokens[token.id] = tokenRuntimeId;
    runtime.reverseTokens[tokenRuntimeId] = {
      tokenId: token.id,
      tokenSetId: DTCG_RUNTIME_TOKEN_SET_ID,
    };
  }
  for (const entry of manifest.entries.components) {
    const component = entries[entry];
    const componentValues = Array.isArray(component.componentSets)
      ? component.componentSets
      : [component];
    for (const componentValue of componentValues) {
      const runtimeId =
        runtimeUuidFromStableId(componentValue.id, "cmp_") ??
        (await stableRuntimeUuid(
          manifest.packageId,
          "component",
          componentValue.id,
        ));
      registerRuntimeId(runtimeId, `component:${componentValue.id}`);
      runtime.components[componentValue.id] = runtimeId;
      runtime.reverseComponents[runtimeId] = {
        componentId: componentValue.id,
      };
      if (!Array.isArray(componentValue.variants)) continue;
      // Penpot models every variant as its own component with its own main
      // instance shapes, so each variant and each of its nodes needs a runtime
      // UUID. Variant node ids repeat across variants, so the full
      // set/variant/node path is always used instead of the embedded form.
      runtime.variants[componentValue.id] = {};
      runtime.componentNodes[componentValue.id] = {};
      for (const variant of componentValue.variants) {
        const variantRuntimeId = await stableRuntimeUuid(
          manifest.packageId,
          "component-variant",
          `${componentValue.id}\0${variant.id}`,
        );
        registerRuntimeId(variantRuntimeId, `component-variant:${variant.id}`);
        runtime.variants[componentValue.id][variant.id] = variantRuntimeId;
        runtime.reverseVariants[variantRuntimeId] = {
          componentId: componentValue.id,
          variantId: variant.id,
        };
        runtime.componentNodes[componentValue.id][variant.id] = {};
        for (const nodeId of Object.keys(variant.nodes)) {
          const nodeRuntimeId = await stableRuntimeUuid(
            manifest.packageId,
            "component-node",
            `${componentValue.id}\0${variant.id}\0${nodeId}`,
          );
          registerRuntimeId(nodeRuntimeId, `component-node:${nodeId}`);
          runtime.componentNodes[componentValue.id][variant.id][nodeId] =
            nodeRuntimeId;
          runtime.reverseComponentNodes[nodeRuntimeId] = {
            componentId: componentValue.id,
            nodeId,
            variantId: variant.id,
          };
        }
      }
    }
  }
  for (const entry of manifest.entries.screens) {
    const screen = entries[entry];
    runtime.nodes[screen.id] = {};
    runtime.pages[screen.id] ??= {};
    for (const presentation of screen.presentations) {
      runtime.nodes[screen.id][presentation.id] = {};
      for (const nodeId of Object.keys(presentation.nodes)) {
        const runtimeId =
          runtimeUuidFromNodeId(nodeId) ??
          (await stableRuntimeUuid(
            manifest.packageId,
            "node",
            `${screen.id}\0${presentation.id}\0${nodeId}`,
          ));
        registerRuntimeId(runtimeId, `node:${nodeId}`);
        runtime.nodes[screen.id][presentation.id][nodeId] = runtimeId;
        runtime.reverseNodes[runtimeId] = {
          nodeId,
          presentationId: presentation.id,
          screenId: screen.id,
        };
      }
    }
  }
  // One Penpot page per canvas; every page version on it is a board there.
  // The default canvas keeps the page identity the default page's first
  // version always had, so an open App and a one-page package see the same
  // page as before canvases. A listed canvas has its own stable identity (a
  // page made in the App keeps its UUID).
  runtime.canvases = [];
  for (const canvas of canvasLayout(manifest, entries, runtime)) {
    const listed = (manifest.canvases ?? []).some(({ id }) => id === canvas.id);
    const anchor = listed
      ? undefined
      : (canvas.boards.find(({ screenId }) => screenId === manifest.defaultScreenId) ?? canvas.boards[0]);
    const pageRuntimeId =
      runtimeUuidFromNodeId(canvas.id.replace(/^cnv_/, "node_")) ??
      (anchor && runtimeUuidFromPresentationId(anchor.presentationId)) ??
      (anchor
        ? await stableRuntimeUuid(manifest.packageId, "presentation", `${anchor.screenId}\0${anchor.presentationId}`)
        : await stableRuntimeUuid(manifest.packageId, "canvas", canvas.id));
    const single = canvas.boards.length === 1 ? canvas.boards[0] : undefined;
    registerRuntimeId(pageRuntimeId, `canvas:${canvas.id}`);
    runtime.canvases.push({
      boards: canvas.boards.map(({ presentationId, screenId }) => ({ presentationId, screenId })),
      id: canvas.id,
      name: canvas.name,
      pageId: pageRuntimeId,
    });
    runtime.reversePages[pageRuntimeId] = {
      boards: canvas.boards.map(({ presentationId, screenId }) => ({ presentationId, screenId })),
      canvasId: canvas.id,
      canvasName: canvas.name,
      ...(single ? { presentationId: single.presentationId, screenId: single.screenId } : {}),
    };
    for (const board of canvas.boards) {
      runtime.pages[board.screenId] ??= {};
      runtime.pages[board.screenId][board.presentationId] = pageRuntimeId;
    }
  }
  await registerDesignSystemRuntime(runtime, registerRuntimeId, manifest, entries, domain, options);
  return runtime;
}

export function listPackageEntries(manifestValue) {
  assertValueDepth(manifestValue, "manifest.json");
  const manifest = validateManifest(structuredClone(manifestValue));
  return {
    entries: ENTRY_KINDS.flatMap((kind) => manifest.entries[kind]),
    manifest,
  };
}

// options.revision: the revision the reader computed from the package files;
// without it the revision hashes the canonical values.
export async function loadPackageFromValues(locator, values, options = {}) {
  if (!(values instanceof Map)) {
    fail("invalid_package_values", "Canonical Package values must be a Map");
  }
  if (!values.has("manifest.json")) {
    fail("missing_manifest", "Canonical Package is missing manifest.json");
  }
  const { manifest } = listPackageEntries(values.get("manifest.json"));
  const entries = {};
  const fileRevision = options.revision;
  const canonicalFiles = new Map(fileRevision ? [] : [["manifest.json", canonicalJSON(manifest)]]);
  const screenIds = new Set();
  if (manifest.entries.assets.length > 1) {
    fail(
      "unsupported_asset_library_count",
      "SmallPen currently supports at most one Asset Library entry",
    );
  }
  let penpotTokenLibraryCount = 0;
  for (const kind of ENTRY_KINDS) {
    for (const entry of manifest.entries[kind]) {
      if (!values.has(entry)) {
        fail("missing_entry", `Canonical Package entry is missing: ${entry}`, {
          entry,
        });
      }
      assertValueDepth(values.get(entry), entry);
      const value = structuredClone(values.get(entry));
      if (kind === "assets") {
        validateAssetLibrary(value, entry);
      } else if (kind === "screens") {
        const screen = validateScreen(value, entry);
        if (screenIds.has(screen.id)) {
          fail("duplicate_screen_id", `Duplicate Screen id: ${screen.id}`);
        }
        screenIds.add(screen.id);
      } else if (kind === "components") {
        validateComponent(value, entry);
      } else if (
        kind === "tokens" &&
        Array.isArray(value?.sets) &&
        Array.isArray(value?.themes)
      ) {
        penpotTokenLibraryCount += 1;
        if (penpotTokenLibraryCount > 1) {
          fail(
            "unsupported_token_library_count",
            "SmallPen supports at most one Penpot Token Library entry",
          );
        }
        validateTokenLibrary(value, entry);
      }
      entries[entry] = value;
      if (!fileRevision) canonicalFiles.set(entry, canonicalJSON(value));
    }
  }
  const components = parseComponentEntries(manifest, entries);
  for (const componentSet of components.componentSets.values()) {
    for (const variant of componentSet.variants) {
      for (const [nodeId, node] of Object.entries(variant.nodes)) {
        validateVariantNodeAttributes(
          node,
          nodeId,
          `${componentSet.id}.variants.${variant.id}.nodes.${nodeId}`,
        );
      }
    }
  }
  const domain = {
    componentSets: components.componentSets,
    contextAxes: new Map(),
    contextProfiles: new Map(),
    locatedComponents: components.locatedComponents,
    tokens: parseTokenEntries(manifest, entries),
  };
  validateComponentReferences(manifest, entries);
  validateDesignReferences(manifest, entries, domain);
  validateAppliedTokenReferences(manifest, entries, domain);
  validateAssetReferences(manifest, entries);
  const blobs = await validateBlobValues(manifest, entries, values, options.blobs);
  if (
    manifest.entries.screens.length > 0 &&
    (!manifest.defaultScreenId ||
      !manifest.entries.screens.some(
        (entry) => entries[entry].id === manifest.defaultScreenId,
      ))
  ) {
    fail(
      "invalid_default_screen",
      "defaultScreenId must reference one indexed Screen",
    );
  }
  validateCanvases(
    manifest.canvases,
    new Set(manifest.entries.screens.map((entry) => entries[entry].id)),
  );
  return {
    entries,
    blobs,
    domain,
    locator,
    manifest,
    revision: fileRevision ?? await hashCanonicalFiles(canonicalFiles),
    runtime: await createRuntime(manifest, entries, domain, locator),
  };
}

// The runtime of a Product as its workspace shows it: the generated Design
// System page includes the Foundation's token sets and themes. Rebuild it
// whenever the Foundation changes; runtime ids stay the same.
export async function createWorkspaceRuntime(product, options = {}) {
  const foundation = options.foundation;
  if (
    !foundation ||
    foundation === product ||
    !product.manifest.dependencies?.some(
      ({ packageId }) => packageId === foundation.manifest.packageId,
    )
  ) {
    return product.runtime;
  }
  return createRuntime(
    product.manifest,
    product.entries,
    product.domain,
    product.locator,
    { foundation },
  );
}
