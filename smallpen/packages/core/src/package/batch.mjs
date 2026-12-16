import { canonicalJSON } from "../canonical.mjs";
import { resolveCanvases } from "../canvases.mjs";
import { staleInstanceDiagnostics } from "../design-validation.mjs";
import { fail, SmallPenError } from "../errors.mjs";
import { assertValueDepth, isRecord } from "../internal.mjs";
import { checkOperationShape } from "../operation-check.mjs";
import { checkOperationShadows } from "../shadows.mjs";
import {
  applyDeleteComponentSet,
  applyDeleteScreen,
  applyPutCanvases,
  applyPageComponent,
  applyCopySource,
  applyPutComponentSet,
  applyRestoreCanonicalEntry,
  applySetDefaultScreen,
  applySetTokenValue,
  applyUpdateComponentNode,
  compactInverseOperations,
} from "./apply-entries.mjs";
import {
  applyClearInstanceOverride,
  applyRepairReference,
  applySelectInstanceVariant,
  applySetInstanceOverride,
} from "./apply-instances.mjs";
import {
  applyReplaceAssetLibrary,
  applyReplaceTokenLibrary,
  applySetActiveTokenThemes,
} from "./apply-library.mjs";
import {
  applyAddPresentation,
  applyAddPresentationNode,
  applyDeletePresentation,
  applyDeletePresentationNode,
  applyMovePresentation,
  applyMovePresentationNodes,
  applyReorderPresentationChildren,
  applyUpdatePresentation,
  applyUpdatePresentationNode,
} from "./apply-presentation.mjs";
import { BATCH_DEPENDENCIES } from "./common.mjs";
import { loadPackageFromValues } from "./load.mjs";

// Pre-commit protection (SP-014): reject batches whose final component state
// contains an instance reference cycle. Existing packages that already carry a
// cycle still load so the returned inverse batch can repair them.
function validateComponentAcyclicity(snapshot) {
  const graph = new Map();
  for (const componentSet of snapshot.domain.componentSets.values()) {
    const references = new Set();
    for (const variant of componentSet.variants ?? []) {
      for (const node of Object.values(variant.nodes ?? {})) {
        const reference = node.instance?.component;
        if (!reference) continue;
        const assetId =
          typeof reference === "string" ? reference : reference.assetId;
        const packageId =
          typeof reference === "string"
            ? snapshot.manifest.packageId
            : reference.packageId ?? snapshot.manifest.packageId;
        if (packageId !== snapshot.manifest.packageId) continue;
        references.add(assetId);
      }
    }
    graph.set(componentSet.id, references);
  }
  const status = new Map();
  const visit = (componentId, path) => {
    const state = status.get(componentId);
    if (state === "done") return;
    if (state === "visiting") {
      fail(
        "component_cycle",
        `Component reference cycle: ${[...path, componentId].join(" -> ")}`,
        { cycle: [...path, componentId] },
      );
    }
    status.set(componentId, "visiting");
    for (const next of graph.get(componentId) ?? []) {
      if (graph.has(next)) visit(next, [...path, componentId]);
    }
    status.set(componentId, "done");
  };
  for (const componentId of graph.keys()) visit(componentId, []);
}

// Pre-commit protection: reject a batch that leaves an Instance selecting a
// variant its Component Set no longer has (a deleted variant, changed Axes).
// Instances that were already stale before the batch do not block it, so a
// Package can be repaired one Instance at a time.
// Pages, components and canvases are found by name, so a write may not
// give two of them one name. Names a package already repeats stay
// (validate reports them); only a new repeat is refused.
function repeatedNames(snapshot) {
  const repeated = new Map();
  const add = (kind, names) => {
    const seen = new Set();
    for (const name of names) {
      const key = `${kind}\0${String(name).trim().toLowerCase()}`;
      if (seen.has(key)) repeated.set(key, { kind, name });
      seen.add(key);
    }
  };
  add("page", snapshot.manifest.entries.screens.map((entry) => snapshot.entries[entry].name));
  add("component", [...snapshot.domain.componentSets.values()].map((set) => set.name));
  add("canvas", resolveCanvases(snapshot.manifest, snapshot.entries).map((canvas) => canvas.name));
  return repeated;
}

// The App names a copy the way a file manager does: a name already taken
// gets " 2", " 3", ... ("Card 2" copied is "Card 3"). Only objects that are
// new or renamed in this batch are numbered; names an older file repeats
// stay. Pages, components, canvases and sibling elements; the CLI instead
// refuses an explicit repeat. Returns what was renamed.
function numberNewRepeats(before, candidate, changedFiles) {
  const renamed = [];
  const key = (name) => String(name ?? "").trim().toLowerCase();
  const settle = (kind, items, where) => {
    const taken = new Set(items.filter((item) => !item.fresh).map((item) => key(item.name)));
    for (const item of items.filter((candidateItem) => candidateItem.fresh)) {
      if (taken.has(key(item.name))) {
        const base = String(item.name).trim().replace(/ \d+$/, "") || String(item.name);
        let number = 2;
        while (taken.has(key(`${base} ${number}`))) number += 1;
        const to = `${base} ${number}`;
        // requested: the name the edit asked for; to: the name it got.
        renamed.push({ kind, requested: item.name, to, ...(where ? { where } : {}) });
        item.rename(to);
        if (item.entry) changedFiles.add(item.entry);
        taken.add(key(to));
      } else taken.add(key(item.name));
    }
  };
  const beforeScreens = new Map(before.manifest.entries.screens.map((entry) => [before.entries[entry]?.id, before.entries[entry]]));
  const siblings = (nodes, oldNodes, entry, where) => {
    const oldParent = new Map();
    for (const [id, node] of Object.entries(oldNodes ?? {})) for (const child of node.children ?? []) oldParent.set(child, id);
    for (const [parentId, parent] of Object.entries(nodes ?? {})) {
      const items = (parent.children ?? []).filter((id) => nodes[id]).map((id) => ({
        name: nodes[id].name ?? "",
        fresh: !oldNodes?.[id] || oldNodes[id].name !== nodes[id].name || oldParent.get(id) !== parentId,
        entry,
        rename: (to) => { nodes[id].name = to; },
      }));
      if (items.some((item) => item.fresh)) settle("element", items, `${where} / ${parent.name ?? parentId}`);
    }
  };
  const screens = candidate.manifest.entries.screens.map((entry) => ({ entry, screen: candidate.entries[entry] })).filter(({ screen }) => screen);
  settle("page", screens.map(({ entry, screen }) => ({
    name: screen.name,
    fresh: beforeScreens.get(screen.id)?.name !== screen.name,
    entry,
    rename: (to) => {
      // Boards named after the page ("List · desktop") follow its number.
      const short = (name) => String(name).split(" / ").at(-1);
      for (const presentation of screen.presentations ?? []) {
        const root = presentation.nodes?.[presentation.rootId];
        const platform = presentation.platform ?? presentation.name;
        if (root?.name === `${short(screen.name)} · ${platform}`) root.name = `${short(to)} · ${platform}`;
      }
      screen.name = to;
    },
  })));
  for (const { entry, screen } of screens)
    for (const presentation of screen.presentations ?? []) {
      const old = beforeScreens.get(screen.id)?.presentations?.find(({ id }) => id === presentation.id);
      siblings(presentation.nodes, old?.nodes, entry, screen.name);
    }
  const beforeSets = new Map();
  for (const entry of before.manifest.entries.components ?? [])
    for (const set of before.entries[entry]?.componentSets ?? []) beforeSets.set(set.id, set);
  const sets = (candidate.manifest.entries.components ?? []).flatMap((entry) =>
    (candidate.entries[entry]?.componentSets ?? []).map((set) => ({ entry, set })));
  settle("component", sets.map(({ entry, set }) => ({
    name: set.name,
    fresh: beforeSets.get(set.id)?.name !== set.name,
    entry,
    rename: (to) => { set.name = to; },
  })));
  for (const { entry, set } of sets)
    for (const variant of set.variants ?? []) {
      const old = beforeSets.get(set.id)?.variants?.find(({ id }) => id === variant.id);
      const label = (set.axes ?? []).map((axis) => `${axis.name}: ${variant.selection?.[axis.id]}`).join("; ");
      siblings(variant.nodes, old?.nodes, entry, label ? `${set.name} (${label})` : set.name);
    }
  if (Array.isArray(candidate.manifest.canvases)) {
    const oldCanvases = new Map(resolveCanvases(before.manifest, before.entries).map((canvas) => [canvas.id, canvas.name]));
    settle("canvas", candidate.manifest.canvases.map((canvas) => ({
      name: canvas.name,
      fresh: oldCanvases.get(canvas.id) !== canvas.name,
      entry: "manifest.json",
      rename: (to) => { canvas.name = to; },
    })));
  }
  return renamed;
}

function validateNoNewDuplicateNames(before, after, operations) {
  if (operations.every((operation) => operation.type === "restore-canonical-entry")) return;
  const old = repeatedNames(before);
  for (const [key, { kind, name }] of repeatedNames(after))
    if (!old.has(key))
      fail("duplicate_name", `Another ${kind} is already named ${name}; names do not repeat`, { kind, name });
}

function validateNoNewStaleInstances(before, after, options) {
  const known = new Set(
    staleInstanceDiagnostics(before, options).map(({ path }) => path),
  );
  const stale = staleInstanceDiagnostics(after, options).filter(
    ({ path }) => !known.has(path),
  );
  if (stale.length === 0) return;
  fail(
    "stale_instance_variant",
    `This batch leaves ${stale.length} Instance(s) selecting a variant their Component Set does not have. ` +
      `${stale[0].message}. Fix: ${stale[0].fix}, or keep the variant`,
    { instances: stale.slice(0, 20), count: stale.length },
  );
}

// options.foundation and options.libraries let operations check what they
// reference in those Packages (an Instance override path, for example).
// Without them such references are taken as written.
export async function prepareOperationBatch(before, batch, options = {}) {
  if (
    !isRecord(batch) ||
    typeof batch.batchId !== "string" ||
    batch.batchId.length === 0 ||
    batch.batchId.length > 192 ||
    !/^[a-zA-Z0-9_.-]+$/.test(batch.batchId)
  ) {
    fail(
      "invalid_batch",
      "Operation Batch batchId must be a stable 1-192 character identity",
    );
  }
  assertValueDepth(batch.operations, "operations");
  if (batch.baseRevision !== before.revision) {
    fail(
      "stale_revision",
      "Operation Batch baseRevision is stale; read the current design before rebuilding the intent",
      {
        actualRevision: before.revision,
        baseRevision: batch.baseRevision,
        nextOperations: [
          {
            args: { locator: before.locator, revision: before.revision },
            operation: "smallpen.refresh",
          },
          {
            args: {
              baseRevision: before.revision,
              batchId: "<new-unique-batch-id>",
              operations: Array.isArray(batch.operations)
                ? structuredClone(batch.operations)
                : [],
            },
            operation: "smallpen.apply.replay-intent",
          },
        ],
      },
    );
  }
  if (!Array.isArray(batch.operations))
    fail("invalid_batch", "Operation Batch operations must be an array");

  // Operations change only the manifest and entries. Blobs are immutable and
  // domain is read-only here, so they are shared rather than cloned.
  const candidate = {
    ...before,
    entries: structuredClone(before.entries),
    manifest: structuredClone(before.manifest),
  };
  BATCH_DEPENDENCIES.set(candidate, {
    foundation: options.foundation,
    libraries: options.libraries ?? [],
  });
  const affectedIds = new Set();
  const changedFiles = new Set();
  const deletedFiles = new Set();
  const inverseOperations = [];
  for (const [operationIndex, operation] of batch.operations.entries()) {
    checkOperationShape(operation, operationIndex);
    // Inverse batches restore whole entries as they were, legacy shadows
    // included; every other write uses the canonical shadow shape.
    if (operation.type !== "restore-canonical-entry") {
      checkOperationShadows(operation, operationIndex, (tokenId, path) =>
        (typeof tokenId === "string"
          ? before.domain.tokens.get(tokenId)
          : [...before.domain.tokens.values()].find(
              (token) => token.path === path,
            ))?.type,
      );
    }
    let applied;
    try {
      switch (operation.type) {
        case "add-presentation":
          applied = applyAddPresentation(candidate, operation, inverseOperations);
          break;
        case "add-presentation-node":
          applied = applyAddPresentationNode(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "clear-instance-override":
          applied = applyClearInstanceOverride(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "delete-component-set":
          applied = applyDeleteComponentSet(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "delete-screen":
          applied = applyDeleteScreen(candidate, operation, inverseOperations);
          break;
        case "delete-presentation":
          applied = applyDeletePresentation(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "delete-presentation-node":
          applied = applyDeletePresentationNode(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "move-presentation":
          applied = applyMovePresentation(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "move-presentation-nodes":
          applied = applyMovePresentationNodes(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "put-component-set":
          applied = applyPutComponentSet(candidate, operation, inverseOperations);
          break;
        case "repair-reference":
          applied = applyRepairReference(candidate, operation, inverseOperations);
          break;
        case "restore-canonical-entry":
          applied = applyRestoreCanonicalEntry(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "update-presentation":
          applied = applyUpdatePresentation(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "reorder-presentation-children":
          applied = applyReorderPresentationChildren(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "replace-asset-library":
          applied = applyReplaceAssetLibrary(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "replace-token-library":
          applied = applyReplaceTokenLibrary(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "select-instance-variant":
          applied = applySelectInstanceVariant(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "set-copy-source":
          applied = applyCopySource(candidate, operation, inverseOperations);
          break;
        case "set-page-component":
          applied = applyPageComponent(candidate, operation, inverseOperations);
          break;
        case "put-canvases":
          applied = applyPutCanvases(candidate, operation, inverseOperations);
          break;
        case "set-base-font-size": {
          const { baseFontSize } = candidate.manifest;
          inverseOperations.unshift({ type: operation.type, ...(baseFontSize !== undefined && { baseFontSize }) });
          if (operation.baseFontSize === undefined) delete candidate.manifest.baseFontSize;
          else candidate.manifest.baseFontSize = operation.baseFontSize;
          applied = { affectedIds: ["baseFontSize"], entries: ["manifest.json"] };
          break;
        }
        case "set-default-screen":
          applied = applySetDefaultScreen(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "set-active-token-themes":
          applied = applySetActiveTokenThemes(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "set-instance-override":
          applied = applySetInstanceOverride(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "set-token-value":
          applied = applySetTokenValue(candidate, operation, inverseOperations);
          break;
        case "update-component-node":
          applied = applyUpdateComponentNode(
            candidate,
            operation,
            inverseOperations,
          );
          break;
        case "update-presentation-node":
          applied = {
            affectedIds: [operation.nodeId],
            entry: applyUpdatePresentationNode(
              candidate,
              operation,
              inverseOperations,
            ),
          };
          break;
        default:
          fail(
            "unsupported_operation",
            `Phase 0 cannot apply operation: ${String(operation?.type)}`,
          );
      }
    } catch (error) {
      if (error instanceof SmallPenError) {
        const changeField = isRecord(operation.changes) && Object.hasOwn(operation.changes, error.details.field);
        error.details = {
          operationIndex,
          operationType: operation.type,
          schemaCommand: `smallpen schema operation ${operation.type}`,
          ...error.details,
          ...(changeField && !error.details.path
            ? { path: `operations[${operationIndex}].changes.${error.details.field}` }
            : {}),
        };
      }
      throw error;
    }
    for (const entry of applied.entries ?? [applied.entry]) {
      changedFiles.add(entry);
      deletedFiles.delete(entry);
    }
    for (const entry of applied.deletedEntries ?? []) {
      changedFiles.delete(entry);
      deletedFiles.add(entry);
    }
    for (const nodeId of applied.affectedIds) affectedIds.add(nodeId);
  }

  const renamed = batch.repeatedNames === "number" ? numberNewRepeats(before, candidate, changedFiles) : [];
  const values = new Map([["manifest.json", candidate.manifest]]);
  for (const [entry, value] of Object.entries(candidate.entries)) {
    values.set(entry, value);
  }
  for (const [entry, value] of candidate.blobs) {
    values.set(entry, value);
  }
  const validated = await loadPackageFromValues(before.locator, values);
  validateComponentAcyclicity(validated);
  validateNoNewStaleInstances(before, validated, options);
  validateNoNewDuplicateNames(before, validated, batch.operations);
  // Operations report the files they touched. A receipt and an atomic
  // write need only files whose final canonical content actually changed.
  for (const entry of changedFiles) {
    const previous = entry === "manifest.json" ? before.manifest : before.entries[entry];
    const next = entry === "manifest.json" ? validated.manifest : validated.entries[entry];
    if (canonicalJSON(previous) === canonicalJSON(next)) changedFiles.delete(entry);
  }
  for (const entry of deletedFiles)
    if (!Object.hasOwn(before.entries, entry)) deletedFiles.delete(entry);

  if (changedFiles.size === 0 && deletedFiles.size === 0) {
    const inverseBatch = {
      baseRevision: before.revision,
      batchId: `${batch.batchId}_inverse`,
      operations: [],
    };
    return {
      result: {
        affectedIds: [],
        batchId: batch.batchId,
        changedFiles: [],
        deletedFiles: [],
        guidance: {
          refresh: {
            args: { affectedIds: [], revision: before.revision },
            operation: "smallpen.refresh-projection",
          },
          undo: {
            args: { batch: inverseBatch },
            operation: "smallpen.apply",
          },
        },
        inverseBatch,
        revision: before.revision,
      },
      snapshot: before,
    };
  }

  const normalizedAffectedIds = [...affectedIds].sort();
  const inverseBatch = {
    baseRevision: validated.revision,
    batchId: `${batch.batchId}_inverse`,
    operations: compactInverseOperations(inverseOperations),
  };
  return {
    result: {
      affectedIds: normalizedAffectedIds,
      batchId: batch.batchId,
      changedFiles: [...changedFiles].sort(),
      deletedFiles: [...deletedFiles].sort(),
      ...(renamed.length ? { renamed } : {}),
      guidance: {
        refresh: {
          args: {
            affectedIds: normalizedAffectedIds,
            revision: validated.revision,
          },
          operation: "smallpen.refresh-projection",
        },
        undo: {
          args: { batch: inverseBatch },
          operation: "smallpen.apply",
        },
      },
      inverseBatch,
      revision: validated.revision,
    },
    snapshot: validated,
  };
}
