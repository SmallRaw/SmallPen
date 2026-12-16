import { designChanges, designChangesText, listTokenThemes, SmallPenError } from "@smallpen/core";
import { BATCH_HISTORY_LIMITS, openRevisionSnapshot, readBatchHistory } from "@smallpen/local-package";
import { flag, integerOption, option } from "../lib/args.mjs";
import { readableWorkspace } from "../lib/workspace.mjs";

// changes: what changed since a revision the agent saw, by name. Every
// revision a read or write reported is remembered with its files, so the
// earlier state is opened and compared; nothing is stored for the agent.
function idNames(snapshots, ids) {
  const names = new Set();
  for (const id of ids) {
    let name;
    for (const snapshot of snapshots) {
      if (!snapshot) continue;
      name =
        snapshot.domain.tokens.get(id)?.path ??
        snapshot.domain.componentSets.get(id)?.name ??
        snapshot.manifest.entries.screens
          .map((entry) => snapshot.entries[entry])
          .find((screen) => screen.id === id)?.name ??
        listTokenThemes(snapshot).find((theme) => theme.id === id)?.path;
      if (name) break;
    }
    if (name) names.add(name);
  }
  return [...names];
}

// What each recent App or CLI write changed, by name, keyed by the write's
// revision: the files before and
// after it are remembered revisions, so edits made to the files in between
// (an agent editing HTML) do not hide what the write itself did.
async function recentDesignChanges(snapshot, history, limit) {
  const result = new Map();
  const entries = [...history].sort((left, right) => String(right.committedAt).localeCompare(String(left.committedAt))).slice(0, limit);
  for (const entry of entries) {
    try {
      const [older, newer] = await Promise.all([
        openRevisionSnapshot(snapshot, entry.baseRevision),
        entry.revision === snapshot.revision ? snapshot : openRevisionSnapshot(snapshot, entry.revision),
      ]);
      if (!older || !newer) continue;
      result.set(entry.revision, designChanges(older, newer).map((change) =>
        [change.name, change.element].filter(Boolean).join(" / ")));
    } catch {
      // An unreadable revision leaves this write's ids as its description.
    }
  }
  return result;
}

export async function changesCommand(packagePath, args) {
  const since = option(args, "--since");
  const workspace = await readableWorkspace(packagePath);
  const { product } = workspace;
  const foundation =
    workspace.foundation && workspace.foundation !== product ? workspace.foundation : undefined;
  const packages = [product, foundation].filter(Boolean);
  const histories = await Promise.all(
    packages.map((snapshot) => readBatchHistory(snapshot.locator ?? packagePath)),
  );
  const revisions = {
    revision: product.revision,
    ...(foundation ? { foundationRevision: foundation.revision } : {}),
    historyWindow: packages.map((snapshot, index) => ({
      packageId: snapshot.manifest.packageId,
      ...BATCH_HISTORY_LIMITS,
      retainedBatches: histories[index].length,
      incompleteBatches: histories[index].filter((entry) => entry.history?.status === "partial").length,
      oldestRevision: histories[index][0]?.baseRevision,
      newestRevision: histories[index].at(-1)?.revision,
    })),
  };
  if (since === undefined) {
    const limit = integerOption(args, "--limit") || 10;
    // A write that only touched bookkeeping (the App's active theme, a
    // text's measured width) changed nothing in the design: it lists none.
    const designed = await recentDesignChanges(product, histories[0], limit);
    const recent = histories
      .flat()
      .sort((left, right) => String(right.committedAt).localeCompare(String(left.committedAt)))
      .slice(0, limit)
      .map((entry) => ({
        at: entry.committedAt,
        by: entry.source,
        changed: (designed.get(entry.revision) ?? idNames(packages, entry.affectedIds)).slice(0, 8),
        before: entry.baseRevision,
      }));
    return {
      ...revisions,
      recent,
      note: "Pass a revision you saw (any read or write reports one) as --since to get what changed after it.",
    };
  }
  if (since === product.revision || since === foundation?.revision)
    return { ...revisions, since, changeCount: 0, text: "No design changes." };
  // Every revision a read or write reported is remembered with its files;
  // compare that state with the current one, however the files changed.
  const productThen = await openRevisionSnapshot(product, since);
  if (!productThen)
    throw new SmallPenError(
      "unknown_revision",
      "This revision is not in the local history; read the current design with view instead",
      {
        historyWindow: revisions.historyWindow,
        nextOperations: [
          { argv: ["view", packagePath, "--as", "text", "--json"], operation: "smallpen.view" },
        ],
      },
    );
  const changes = designChanges(productThen, product);
  // Direct file edits produce snapshots but no batch record. Only attribute
  // saves when the retained ledger contains a boundary for this baseline.
  const history = histories[0];
  const boundary = history.findLastIndex((entry) => entry.baseRevision === since || entry.revision === since);
  const later = boundary < 0 ? [] : history.slice(history[boundary].revision === since ? boundary + 1 : boundary);
  const appSaves = later.filter((entry) => entry.source === "app").length;
  const firstPage = changes.find((change) => change.kind === "page" && change.change !== "removed");
  const firstComponent = changes.find((change) => change.kind === "component" && change.change !== "removed");
  return {
    ...revisions,
    since,
    // How many of these changes people saved in the App (the rest are file
    // edits).
    ...(appSaves ? { appSaves } : {}),
    changeCount: changes.length,
    text: designChangesText(changes),
    ...(flag(args, "--full") ? { changes } : {}),
    nextOperations: [
      ...(firstPage
        ? [{ argv: ["view", packagePath, "--page", firstPage.name.replace(/ \([^)]*\)$/, ""), "--as", "png", "--json"], operation: "smallpen.view" }]
        : []),
      ...(firstComponent
        ? [{ argv: ["view", packagePath, "--component", firstComponent.name.replace(/ \([^)]*\)$/, ""), "--as", "png", "--json"], operation: "smallpen.view" }]
        : []),
    ],
  };
}
