import { resolve } from "node:path";
import { SmallPenError } from "@smallpen/core";
import { LocalPackageBackend } from "./local-package-backend.mjs";

function collectStableIds(value, result) {
  if (Array.isArray(value)) { for (const child of value) collectStableIds(child, result); return; }
  if (!value || typeof value !== "object") return;
  if (typeof value.id === "string") result.add(value.id);
  for (const child of Object.values(value)) collectStableIds(child, result);
}

function screenById(snapshot, screenId) {
  const entry = snapshot.manifest.entries.screens.find((c) => snapshot.entries[c].id === screenId);
  return entry ? snapshot.entries[entry] : undefined;
}

function defaultTokenLibrary() {
  return {
    activeSetIds: [],
    activeThemeIds: ["theme_default"],
    id: "tlib_default",
    sets: [{ description: "", id: "tset_theme_default", name: "Theme/Default", tokens: [] }],
    themes: [{ description: "", externalId: "", group: "Theme", id: "theme_default", isSource: false, name: "Default", setIds: ["tset_theme_default"] }],
  };
}

export function reconcilePackageViewState(snapshot, value = {}) {
  const firstScreenEntry = snapshot.manifest.entries.screens[0];
  const defaultScreen =
    screenById(snapshot, snapshot.manifest.defaultScreenId) ??
    (firstScreenEntry ? snapshot.entries[firstScreenEntry] : undefined);
  const selectedScreen = screenById(snapshot, value.screenId) ?? defaultScreen;
  const presentation =
    selectedScreen?.presentations.find(({ id }) => id === value.presentationId) ??
    selectedScreen?.presentations.find(({ id }) => id === selectedScreen.basePresentationId);
  const stableIds = new Set();
  collectStableIds(snapshot.manifest, stableIds);
  collectStableIds(snapshot.entries, stableIds);
  return {
    presentationId: presentation?.id,
    screenId: selectedScreen?.id,
    selectedIds: (value.selectedIds ?? []).filter((id) => stableIds.has(id)),
    viewport: { x: value.viewport?.x ?? 0, y: value.viewport?.y ?? 0, zoom: value.viewport?.zoom ?? 1 },
  };
}

export class LocalWorkspaceSession {
  #listeners = new Set();
  #opening = new Set();
  #packages = new Map();
  activeLocator;

  constructor() {}

  get packages() {
    return [...this.#packages.values()].map((session) => ({
      active: session.locator === this.activeLocator,
      changes: structuredClone(session.backend.changes),
      draft: session.backend.snapshot.manifest.draft !== undefined,
      locator: session.locator,
      fileId: session.backend.snapshot.runtime.file,
      name: session.backend.snapshot.manifest.name,
      packageId: session.backend.snapshot.manifest.packageId,
      revision: session.backend.snapshot.revision,
      role: session.backend.snapshot.manifest.role,
      status: structuredClone(session.workspaceStatus),
      viewState: structuredClone(session.viewState),
    }));
  }

  open(locator, viewState = {}) {
    const opening = this.#open(locator, viewState);
    this.#opening.add(opening);
    const settled = () => this.#opening.delete(opening);
    opening.then(settled, settled);
    return opening;
  }

  async #open(locator, viewState) {
    const requested = resolve(locator);
    const existing = this.#find(requested);
    if (existing) {
      this.activeLocator = existing.locator;
      return this.describe(existing.locator);
    }
    const backend = new LocalPackageBackend({ defaultTokenLibrary: defaultTokenLibrary() });
    let session, opened;
    try {
      const snapshot = await backend.open(requested);
      opened = this.#packages.get(snapshot.locator);
      if (!opened) {
        const duplicate = [...this.#packages.values()].find(
          (c) => c.backend.snapshot.runtime.file === snapshot.runtime.file,
        );
        if (duplicate) {
          throw new SmallPenError("duplicate_file_id", "Another open Package has the same persistent file identity", {
            fileId: snapshot.runtime.file, locator: snapshot.locator, openLocator: duplicate.locator, packageId: snapshot.manifest.packageId,
          });
        }
        session = {
          backend, locator: snapshot.locator, unsubscribe: undefined,
          viewState: reconcilePackageViewState(snapshot, viewState),
          workspaceStatus: structuredClone(backend.status),
        };
      }
    } finally {
      if (!session) await backend.close();
    }
    if (opened) {
      this.activeLocator = opened.locator;
      return this.describe(opened.locator);
    }
    const { snapshot } = backend;
    session.unsubscribe = backend.subscribe((event) => {
      if (event.snapshot) session.viewState = reconcilePackageViewState(event.snapshot, session.viewState);
      this.#syncStatus(session);
      this.#emit({ ...event, locator: session.locator });
    });
    this.#packages.set(session.locator, session);
    this.activeLocator ??= session.locator;
    this.#syncStatus(session);
    this.#emit({ locator: session.locator, snapshot, type: "package-opened" });
    return this.describe(session.locator);
  }

  describe(locator) {
    const session = this.#required(locator);
    return {
      backend: session.backend,
      locator: session.locator,
      snapshot: session.backend.snapshot,
      status: structuredClone(session.workspaceStatus),
      viewState: structuredClone(session.viewState),
      workspace: cloneWorkspace(session.lastValidWorkspace),
    };
  }

  setActive(locator) {
    const session = this.#required(locator);
    this.activeLocator = session.locator;
    this.#emit({ locator: session.locator, type: "active-package-changed" });
    return this.describe(session.locator);
  }

  async refresh(locator) {
    const session = this.#required(locator);
    await session.backend.refresh();
    this.#syncStatus(session);
    return this.describe(session.locator);
  }

  updateViewState(locator, changes) {
    const session = this.#required(locator);
    session.viewState = reconcilePackageViewState(session.backend.snapshot, {
      ...session.viewState,
      ...structuredClone(changes),
      viewport: { ...session.viewState.viewport, ...(changes.viewport ?? {}) },
    });
    this.#emit({ locator: session.locator, type: "package-view-state-changed", viewState: structuredClone(session.viewState) });
    return structuredClone(session.viewState);
  }

  commit(locator, batch) {
    return this.#mutate(locator, "package-committed", (backend) => backend.commit(batch), true);
  }
  undo(locator) { return this.#mutate(locator, "package-undone", (backend) => backend.undo(), false); }
  redo(locator) { return this.#mutate(locator, "package-redone", (backend) => backend.redo(), false); }

  async save(locator) {
    const session = this.#required(locator);
    this.#assertWritable(session);
    const result = await session.backend.save();
    this.#syncStatus(session);
    return result;
  }

  importMedia(locator, media) { return this.#write(locator, "package-media-imported", (b) => b.importMedia(media)); }
  importFontVariant(locator, font) { return this.#write(locator, "package-font-variant-imported", (b) => b.importFontVariant(font)); }
  updateFontFamily(locator, fontId, family) { return this.#write(locator, "package-font-updated", (b) => b.updateFontFamily(fontId, family)); }
  deleteFontFamily(locator, fontId) { return this.#write(locator, "package-font-deleted", (b) => b.deleteFontFamily(fontId)); }
  deleteFontVariant(locator, fontVariantId) { return this.#write(locator, "package-font-variant-deleted", (b) => b.deleteFontVariant(fontVariantId)); }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async close(locator) {
    const session = this.#required(locator);
    session.unsubscribe?.();
    await session.backend.close();
    this.#packages.delete(session.locator);
    if (this.activeLocator === session.locator) this.activeLocator = this.#packages.keys().next().value;
    this.#emit({ locator: session.locator, type: "package-closed" });
  }

  async closeAll() {
    while (this.#packages.size > 0 || this.#opening.size > 0) {
      for (const locator of [...this.#packages.keys()]) await this.close(locator);
      await Promise.allSettled([...this.#opening]);
    }
  }

  #find(locator) {
    return this.#packages.get(locator) ?? [...this.#packages.values()].find((s) => resolve(s.locator) === resolve(locator));
  }

  #required(locator) {
    const session = this.#find(locator);
    if (!session) throw new SmallPenError("package_not_open", `Package is not open: ${locator}`);
    return session;
  }

  #syncStatus(session) {
    const backendStatus = session.backend.status;
    if (backendStatus.state === "ready") {
      session.lastValidWorkspace = { libraries: [], librarySources: [], product: session.backend.snapshot };
      session.workspaceStatus = { lastValidRevision: session.backend.snapshot.revision, readOnly: false, state: "ready", warnings: [] };
    } else {
      session.workspaceStatus = {
        error: backendStatus.error ?? { code: "invalid_workspace_state", details: {}, message: "Package state is invalid" },
        lastValidRevision: session.lastValidWorkspace?.product?.revision ?? session.backend.snapshot.revision,
        readOnly: true,
        state: "repair",
      };
    }
    this.#emit({ locator: session.locator, status: structuredClone(session.workspaceStatus), type: "package-workspace-status" });
    return session.workspaceStatus;
  }

  async #mutate(locator, type, operation, includeChange) {
    const session = this.#required(locator);
    this.#assertWritable(session);
    const result = await operation(session.backend);
    this.#syncStatus(session);
    session.viewState = reconcilePackageViewState(session.backend.snapshot, session.viewState);
    this.#emit({ ...(includeChange ? { change: session.backend.changes.at(-1) } : {}), locator: session.locator, result, type });
    return result;
  }

  async #write(locator, type, operation) {
    const session = this.#required(locator);
    this.#assertWritable(session);
    const value = await operation(session.backend);
    this.#syncStatus(session);
    session.viewState = reconcilePackageViewState(session.backend.snapshot, session.viewState);
    this.#emit({ change: session.backend.changes.at(-1), locator: session.locator, type, value });
    return value;
  }

  #assertWritable(session) {
    if (session.workspaceStatus?.readOnly) {
      throw new SmallPenError("workspace_repair_read_only", "Product Workspace is read-only until Package or Foundation Repair succeeds", {
        status: session.workspaceStatus,
      });
    }
  }

  #emit(event) {
    for (const listener of this.#listeners) listener(event);
  }
}

function cloneWorkspace(workspace) {
  if (!workspace?.product) return workspace;
  const blobs = workspace.product.blobs;
  workspace.product.blobs = undefined;
  let copy;
  try {
    copy = structuredClone(workspace);
  } finally {
    workspace.product.blobs = blobs;
  }
  if (copy.product && blobs) copy.product.blobs = blobs;
  return copy;
}
