import {
  projectEffectiveSnapshot,
  withCanvasPositions,
  SmallPenError,
} from "@smallpen/core";
import { compilePenpotChanges } from "@smallpen/penpot-adapter";
import { createWebWorkspaceSnapshot, editorSnapshot } from "../web-projection.mjs";
import { readJson, writeJson } from "../http-io.mjs";

export async function handleCommitRoute(ctx, request, response, url, route, description) {
  const { workspace, projectedRuntimeIds } = ctx;
  const { backend, locator } = description;
  if (request.method === "POST" && route === "/v1/history/undo") {
    const result = await workspace.undo(locator);
    ctx.revisionNumber += 1;
    writeJson(response, 200, {
      ...result,
      lagged: [],
      revn: ctx.revisionNumber,
    });
    return true;
  }
  if (request.method === "POST" && route === "/v1/history/redo") {
    const result = await workspace.redo(locator);
    ctx.revisionNumber += 1;
    writeJson(response, 200, {
      ...result,
      lagged: [],
      revn: ctx.revisionNumber,
    });
    return true;
  }
  if (request.method === "POST" && route === "/v1/save") {
    writeJson(response, 200, await workspace.save(locator));
    return true;
  }
  if (request.method === "POST" && route === "/v1/operations") {
    const result = await workspace.commit(locator, await readJson(request));
    ctx.revisionNumber += 1;
    writeJson(response, 200, {
      ...result,
      lagged: [],
      revn: ctx.revisionNumber,
    });
    return true;
  }
  if (request.method === "POST" && route === "/v1/penpot/commit") {
    const commit = await readJson(request);
    if (
      typeof commit.baseRevision !== "string" ||
      commit.baseRevision.length === 0
    ) {
      throw new SmallPenError(
        "missing_base_revision",
        "Penpot commit must contain the projected baseRevision",
      );
    }
    if (commit.baseRevision !== backend.snapshot.revision) {
      throw new SmallPenError(
        "stale_revision",
        "Penpot projection is stale; reload the workspace before replaying the edit",
        {
          actualRevision: backend.snapshot.revision,
          baseRevision: commit.baseRevision,
        },
      );
    }
    // Edits read against the same canvas layout the App drew.
    const effective = withCanvasPositions(projectEffectiveSnapshot(editorSnapshot(ctx, backend)));
    const sessionIds = projectedRuntimeIds.get(locator) ?? new Map();
    const projected = await createWebWorkspaceSnapshot(effective, {
      sessionRuntimeIds: sessionIds,
    });
    const added = new Map();
    const batch = compilePenpotChanges(
      { ...effective, runtime: projected.runtime },
      commit,
      { projectedRuntimeIds: added },
    );
    // A copy or rename in the App that repeats a name is numbered
    // ("Card 2"), as a file manager names a copied folder.
    const result = await workspace.commit(locator, { ...batch, repeatedNames: "number" });
    if (effective.entries["tokens.css"]) {
      for (const operation of batch.operations) {
        if (operation.type === "replace-token-library") {
          ctx.editorThemes.set(backend, operation.library?.activeThemeIds ?? []);
        }
      }
    }
    for (const [runtimeId, descriptor] of added) {
      // The latest meaning of an id wins when the projection applies them.
      sessionIds.delete(runtimeId);
      sessionIds.set(runtimeId, descriptor);
    }
    projectedRuntimeIds.set(locator, sessionIds);
    ctx.revisionNumber += 1;
    writeJson(response, 200, {
      ...result,
      // DSE-R26: the frontend re-derives the generated page when a
      // token-touching batch lands, so every bound specimen (other
      // combination columns, alias displays, component and page
      // occurrences) resyncs with the new Cell values.
      operationTypes: batch.operations.map((operation) => operation.type),
      lagged: [],
      revn: ctx.revisionNumber,
    });
    return true;
  }
  return false;
}
