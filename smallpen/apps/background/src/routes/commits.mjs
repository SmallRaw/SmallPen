import { randomUUID } from "node:crypto";
import {
  importTokens,
  projectEffectiveSnapshot,
  withCanvasPositions,
  SmallPenError,
} from "@smallpen/core";
import { pasteFigmaClipboard } from "@smallpen/local-package";
import { compilePenpotChanges } from "@smallpen/penpot-adapter";
import { createWebWorkspaceSnapshot } from "../web-projection.mjs";
import { readClipboardHtml, readJson, writeJson } from "../http-io.mjs";
import { workspaceSnapshot } from "./workspace.mjs";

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
  if (request.method === "POST" && route === "/v1/figma/paste") {
    // Figma layers as plain layers for the App to paste: read only, the
    // App's paste commits them like any other edit.
    writeJson(response, 200, await pasteFigmaClipboard(locator, await readClipboardHtml(request)));
    return true;
  }
  if (request.method === "POST" && route === "/v1/tokens/import") {
    // Review-then-apply for the token import UI. Without apply this is a
    // pure dry run: the diff, warnings, and resulting library. With apply
    // the same selection is committed as one atomic Operation Batch.
    const params = await readJson(request);
    // Optional for older callers. When present, a review prepared against
    // an older revision must not be applied to newer Package content.
    if (params.baseRevision !== undefined) {
      if (
        typeof params.baseRevision !== "string" ||
        params.baseRevision.length === 0
      ) {
        throw new SmallPenError(
          "invalid_base_revision",
          "Token import baseRevision must be a non-empty string",
        );
      }
      if (params.baseRevision !== description.snapshot.revision) {
        throw new SmallPenError(
          "stale_revision",
          "Token import review is stale; reload the workspace before applying it",
          {
            actualRevision: description.snapshot.revision,
            baseRevision: params.baseRevision,
          },
        );
      }
    }
    const result = importTokens(description.snapshot, params.document, {
      selection: Array.isArray(params.selection)
        ? params.selection
        : undefined,
      setName:
        typeof params.setName === "string" ? params.setName : undefined,
    });
    const review = {
      diff: result.diff,
      library: result.library,
      previousLibraryId: result.previousLibraryId,
      warnings: result.warnings,
    };
    if (params.apply !== true) {
      writeJson(response, 200, { ...review, applied: false });
      return true;
    }
    const committed = await workspace.commit(locator, {
      baseRevision: description.snapshot.revision,
      batchId:
        typeof params.batchId === "string"
          ? params.batchId
          : `import_tokens_${randomUUID()}`,
      operations: result.operations,
    });
    ctx.revisionNumber += 1;
    writeJson(response, 200, { ...committed, ...review, applied: true });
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
    const foundation = description.workspace?.foundation;
    const libraries = description.workspace?.libraries ?? [];
    // Edits read against the same canvas layout the App drew.
    const effective = withCanvasPositions(projectEffectiveSnapshot(
      await workspaceSnapshot(backend.snapshot, foundation),
      { foundation, libraries },
    ));
    const sessionIds = projectedRuntimeIds.get(locator) ?? new Map();
    const projected = await createWebWorkspaceSnapshot(effective, {
      foundation,
      libraries,
      sessionRuntimeIds: sessionIds,
    });
    const added = new Map();
    const batch = compilePenpotChanges(
      { ...effective, runtime: projected.runtime },
      commit,
      {
        libraries: [foundation, ...libraries].filter(Boolean),
        projectedRuntimeIds: added,
      },
    );
    // A copy or rename in the App that repeats a name is numbered
    // ("Card 2"), as a file manager names a copied folder.
    const result = await workspace.commit(locator, { ...batch, repeatedNames: "number" });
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
