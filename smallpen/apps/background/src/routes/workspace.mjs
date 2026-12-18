import {
  projectEffectiveSnapshot,
  withCanvasPositions,
  SmallPenError,
  SMALLPEN_FORMAT_CAPABILITIES,
} from "@smallpen/core";
import { packageFiles } from "../package-files.mjs";
import { workbenchCatalog, workbenchPreview } from "../design-system-workbench.mjs";
import { createWebWorkspaceSnapshot, editorSnapshot } from "../web-projection.mjs";
import { readJson, writeJson } from "../http-io.mjs";

export async function handleWorkspaceRoute(ctx, request, response, url, route, description) {
  const { application, workspace, projectedRuntimeIds, packageSessionId } = ctx;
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
      libraries: [],
      warnings: description.status?.warnings ?? [],
    });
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
  if (request.method === "GET" && route === "/v1/workspace") {
    // Boards sit where the canvas layout puts them (core canvases.mjs).
    const effective = withCanvasPositions(projectEffectiveSnapshot(editorSnapshot(ctx, backend)));
    const projected = await createWebWorkspaceSnapshot(effective, {
      sessionRuntimeIds: projectedRuntimeIds.get(locator),
    });
    const { blobs: _blobs, ...snapshot } = projected;
    const projectionWarnings = projected.projectionErrors.map((error) => ({
      code: error.code,
      message: error.message,
      path: [error.screenId, error.presentationId, error.nodeId]
        .filter(Boolean)
        .join("/"),
    }));
    writeJson(response, 200, {
      ...snapshot,
      capabilities: backend.capabilities(),
      formatCapabilities: SMALLPEN_FORMAT_CAPABILITIES,
      libraries: [],
      librarySources: [],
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
