import {
  buildDesignSystemPage,
  createWorkspaceRuntime,
  designSystemPageOptions,
  projectEffectiveSnapshot,
  withCanvasPositions,
  SmallPenError,
  SMALLPEN_FORMAT_CAPABILITIES,
} from "@smallpen/core";
import { createEvidence } from "@smallpen/local-package";
import { packageFiles } from "../package-files.mjs";
import { workbenchCatalog, workbenchPreview } from "../design-system-workbench.mjs";
import {
  compactDesignSystemRefs,
  createWebWorkspaceSnapshot,
  webDesignSystemRefs,
} from "../web-projection.mjs";
import {
  createCompareWorkspace,
  createDesignWorkspace,
  createRepairWorkspace,
  createTokenWorkspace,
  createWorkspaceOverview,
} from "../workspace-view.mjs";
import { designSelector, readJson, writeCachedJson, writeJson } from "../http-io.mjs";

// A Product's generated Design System page shows its Foundation's token
// sets and themes; the runtime is rebuilt from the current Foundation on
// every read, so a Foundation change shows without reopening the Product.
export async function workspaceSnapshot(snapshot, foundation) {
  let runtime;
  try {
    runtime = await createWorkspaceRuntime(snapshot, { foundation });
  } catch (error) {
    if (!(error instanceof SmallPenError)) throw error;
    // The page then shows the Product's own Cells and says why.
    const refs = snapshot.runtime.designSystemRefs ?? {};
    return {
      ...snapshot,
      runtime: {
        ...snapshot.runtime,
        designSystemRefs: {
          ...refs,
          diagnostics: [
            ...(refs.diagnostics ?? []),
            {
              code: "design_system_foundation_unavailable",
              details: error.details,
              message: `Foundation token sets are not shown: ${error.message}`,
            },
          ],
        },
      },
    };
  }
  return runtime === snapshot.runtime ? snapshot : { ...snapshot, runtime };
}

// The generated Design System page data of one combination: its Cells and
// samples, and those shown for every combination.
function designSystemRefsForCombination(refs, combinationId) {
  if (!(refs.combinations ?? []).some(({ id }) => id === combinationId)) {
    throw new SmallPenError(
      "unknown_design_system_combination",
      `Design System combination does not exist: ${combinationId}`,
      {
        combinationId,
        combinationIds: (refs.combinations ?? []).map(({ id }) => id),
      },
    );
  }
  const shown = (item) =>
    item.combinationId === combinationId || item.combinationId === null;
  const specimens = Object.fromEntries(
    Object.entries(refs.specimens ?? {}).filter(([, ref]) => shown(ref)),
  );
  const specimenKeysByToken = {};
  for (const [key, ref] of Object.entries(specimens)) {
    (specimenKeysByToken[ref.tokenId] ??= []).push(key);
  }
  return {
    ...refs,
    componentSamples: refs.componentSamples?.filter(shown),
    specimenKeysByToken,
    specimens,
  };
}

function librarySummary(snapshot) {
  const variantCount = Object.keys(
    snapshot.runtime.reverseVariants ?? {},
  ).length;
  const locatedCount = Object.keys(snapshot.runtime.components ?? {}).filter(
    (componentId) => !snapshot.runtime.variants?.[componentId],
  ).length;
  return {
    colors: Object.keys(snapshot.runtime.reverseColors ?? {}).length,
    components: locatedCount + variantCount,
    graphics: Object.keys(snapshot.runtime.reverseMedia ?? {}).length,
    tokens: Object.keys(snapshot.runtime.reverseTokens ?? {}).length,
    typographies: Object.keys(snapshot.runtime.reverseTypographies ?? {})
      .length,
  };
}

export async function handleWorkspaceRoute(ctx, request, response, url, route, description) {
  const { application, workspace, designSystemRefsMemo, projectedRuntimeIds, packageSessionId, librarySnapshots, webLibrarySnapshots } = ctx;
  const { backend, locator } = description;
  if (request.method === "GET" && route === "/v1/package-files") {
    const snapshot = description.snapshot;
    const revision = url.searchParams.get("revision");
    if (revision && revision !== snapshot.revision)
      throw new SmallPenError(
        "stale_revision",
        "Package changed while reading files.",
      );
    const exported = packageFiles(snapshot);
    const path = url.searchParams.get("path");
    if (path === null) {
      writeJson(response, 200, {
        revision: snapshot.revision,
        files: exported.files,
      });
    } else {
      const bytes = exported.bytes.get(path);
      if (!bytes)
        throw new SmallPenError(
          "invalid_entry_path",
          "Not a canonical Package file.",
        );
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": "application/octet-stream",
        "content-length": bytes.length,
        "x-content-type-options": "nosniff",
      });
      response.end(bytes);
    }
    return true;
  }
  // A package stands alone: the App's library actions are refused with
  // a reason instead of a missing route.
  if (
    request.method === "POST" &&
    ["/v1/libraries/link", "/v1/libraries/unlink", "/v1/libraries/refresh", "/v1/libraries/import-local"].includes(route)
  ) {
    writeJson(response, 422, {
      error: {
        code: "libraries_not_supported",
        message: "A SmallPen package stands alone; copy the components and Tokens you need into its files",
      },
    });
    return true;
  }
  if (request.method === "GET" && route === "/v1/libraries") {
    writeJson(response, 200, {
      libraries: librarySnapshots(description).map((snapshot) => ({
        fileId: snapshot.runtime.file,
        name: snapshot.manifest.name,
        packageId: snapshot.manifest.packageId,
        revision: snapshot.revision,
        role: snapshot.manifest.role,
        summary: librarySummary(snapshot),
        source:
          description.workspace?.librarySources?.find(
            ({ packageId }) => packageId === snapshot.manifest.packageId,
          )?.source ??
          (snapshot.manifest.packageId ===
          description.workspace?.foundation?.manifest.packageId
            ? {
                path: backend.snapshot.manifest.dependencies?.[0]?.path,
                type: "foundation",
              }
            : undefined),
      })),
      warnings: description.status?.warnings ?? [],
    });
    return true;
  }
  if (request.method === "GET" && route === "/v1/ui/overview") {
    writeJson(response, 200, createWorkspaceOverview(description));
    return true;
  }
  if (request.method === "GET" && route === "/v1/ui/design") {
    writeJson(
      response,
      200,
      createDesignWorkspace(description, designSelector(url)),
    );
    return true;
  }
  if (request.method === "POST" && route === "/v1/ui/compare") {
    const params = await readJson(request);
    writeJson(
      response,
      200,
      createCompareWorkspace(description, params.selectors),
    );
    return true;
  }
  if (request.method === "GET" && route === "/v1/ui/tokens") {
    writeJson(response, 200, createTokenWorkspace(description));
    return true;
  }
  if (request.method === "GET" && route === "/v1/ui/ds-workbench") {
    const themes = url.searchParams.getAll("theme");
    const componentId = url.searchParams.get("component");
    const packageId = url.searchParams.get("owner");
    const variantId = url.searchParams.get("variant");
    if (themes.length > 32 || themes.some((value) => value.length > 512) ||
        [componentId, packageId, variantId].some((value) => value?.length > 256) ||
        (componentId === null) !== (packageId === null) ||
        (variantId !== null && componentId === null)) {
      throw new SmallPenError("invalid_workbench_request", "Invalid preview selection");
    }
    const result = componentId === null
      ? workbenchCatalog(description, themes)
      : await workbenchPreview(description, { themes, packageId, componentId, variantId });
    writeJson(response, 200, result);
    return true;
  }
  if (request.method === "GET" && route === "/v1/ui/repair") {
    writeJson(response, 200, createRepairWorkspace(description));
    return true;
  }
  if (request.method === "GET" && route === "/v1/ui/evidence") {
    const product = description.workspace?.product ?? backend.snapshot;
    const foundation = description.workspace?.foundation;
    const bundle = await createEvidence(product, {
      foundation,
      libraries: description.workspace?.libraries ?? [],
      scale: 1,
      selector: designSelector(url),
    });
    writeJson(response, 200, {
      evidence: bundle.evidence,
      image: {
        base64: Buffer.from(bundle.render.bytes).toString("base64"),
        mimeType: bundle.render.mimeType,
      },
    });
    return true;
  }
  if (request.method === "GET" && route === "/v1/design-system-refs") {
    const requested = url.searchParams.get("revision");
    if (requested !== null && requested !== backend.snapshot.revision) {
      throw new SmallPenError(
        "stale_revision",
        "Design System page data was requested for an older revision; reload the workspace",
        {
          actualRevision: backend.snapshot.revision,
          baseRevision: requested,
        },
      );
    }
    const foundation = description.workspace?.foundation;
    const combinationId = url.searchParams.get("combination");
    // The page labels follow the Web's UI language.
    const locale = url.searchParams.get("locale") ?? "en";
    const memoKey = [
      locator,
      backend.snapshot.revision,
      foundation?.revision ?? "",
      combinationId ?? "",
      locale,
    ].join("\0");
    let cached = designSystemRefsMemo.find((item) => item.key === memoKey);
    if (!cached) {
      const current = await workspaceSnapshot(backend.snapshot, foundation);
      const full = webDesignSystemRefs(
        current.runtime.designSystemRefs ?? {},
        current,
      );
      // The page indexes samples of the refs it is sent with.
      const selected =
        combinationId === null
          ? full
          : designSystemRefsForCombination(full, combinationId);
      cached = {
        body: JSON.stringify({
          combinationId,
          designSystemPage: buildDesignSystemPage(
            selected,
            current.runtime.designSystem ?? {},
            designSystemPageOptions(current, { foundation, locale }),
          ),
          designSystemRefs: compactDesignSystemRefs(selected),
          foundationRevision: foundation?.revision ?? null,
          revision: backend.snapshot.revision,
        }),
        key: memoKey,
      };
      designSystemRefsMemo.push(cached);
      designSystemRefsMemo.splice(0, designSystemRefsMemo.length - 4);
    }
    await writeCachedJson(response, 200, cached);
    return true;
  }
  if (request.method === "GET" && route === "/v1/workspace") {
    // Boards sit where the canvas layout puts them (core canvases.mjs).
    const effective = withCanvasPositions(projectEffectiveSnapshot(
      await workspaceSnapshot(
        backend.snapshot,
        description.workspace?.foundation,
      ),
      {
        foundation: description.workspace?.foundation,
        libraries: description.workspace?.libraries ?? [],
      },
    ));
    const projected = await createWebWorkspaceSnapshot(effective, {
      foundation: description.workspace?.foundation,
      libraries: description.workspace?.libraries ?? [],
      sessionRuntimeIds: projectedRuntimeIds.get(locator),
    });
    const {
      blobs: _blobs,
      runtime: {
        designSystemRefs: _refs,
        reverseDesignSystem: _reverse,
        ...runtime
      },
      ...snapshot
    } = projected;
    const projectionWarnings = projected.projectionErrors.map((error) => ({
      code: error.code,
      message: error.message,
      path: [error.screenId, error.presentationId, error.nodeId]
        .filter(Boolean)
        .join("/"),
    }));
    writeJson(response, 200, {
      ...snapshot,
      // The generated Design System page data is served on its own,
      // when the page opens: GET /v1/design-system-refs.
      runtime: { ...runtime, designSystemRefsDeferred: true },
      capabilities: backend.capabilities(),
      formatCapabilities: SMALLPEN_FORMAT_CAPABILITIES,
      libraries: await webLibrarySnapshots(description),
      librarySources: description.workspace?.librarySources ?? [],
      packageSessionId: packageSessionId(locator),
      packageStatus: {
        ...description.status,
        readOnly:
          description.status.readOnly || projectionWarnings.length > 0,
        warnings: [
          ...(description.status.warnings ?? []),
          ...projectionWarnings,
        ],
      },
      preferences: application.preferences,
      viewState: description.viewState,
    });
    return true;
  }
  if (request.method === "POST" && route === "/v1/view-state") {
    const viewState = workspace.updateViewState(
      locator,
      await readJson(request),
    );
    writeJson(response, 200, { viewState });
    return true;
  }
  return false;
}
