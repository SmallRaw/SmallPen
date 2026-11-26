import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

import { SmallPenError, SMALLPEN_FORMAT_CAPABILITIES, stableRuntimeUuid } from "@smallpen/core";
import { LocalWorkspaceSession } from "@smallpen/local-package";
import { LocalApplicationState } from "./application-state.mjs";
import { createWebLibrarySnapshot } from "./web-projection.mjs";
import { guardRequest, loopbackHost, originFor } from "./http-guard.mjs";
import { writeError, writeJson } from "./http-io.mjs";
import { handleCommitRoute } from "./routes/commits.mjs";
import { handleEventRoute, publishWorkspaceEvents } from "./routes/events.mjs";
import { handleMediaRoute } from "./routes/media.mjs";
import { handleSessionRoute } from "./routes/sessions.mjs";
import { handleWorkspaceRoute } from "./routes/workspace.mjs";

const CLOSE_GRACE_MS = 1000;

export async function serveLocalPackage({
  applicationStatePath,
  packagePath,
  host = "127.0.0.1",
  port = 43127,
}) {
  if (!loopbackHost(host)) {
    throw new SmallPenError(
      "invalid_background_host",
      "SmallPen Background must bind to a loopback host",
      { host },
    );
  }
  const application = await LocalApplicationState.open({
    statePath: applicationStatePath,
  });
  const libraryCacheRoot = applicationStatePath
    ? join(dirname(applicationStatePath), "library-cache")
    : undefined;
  const workspace = new LocalWorkspaceSession({
    libraryCacheRoot,
  });
  const opened = packagePath ? await workspace.open(packagePath) : undefined;
  if (opened) {
    await application.recordPackage({
      locator: opened.snapshot.locator,
      name: opened.snapshot.manifest.name,
      packageId: opened.snapshot.manifest.packageId,
      role: opened.snapshot.manifest.role,
    });
  }
  const initialBackend = opened?.backend;
  const packageIds = new Map();
  const locators = new Map();
  const eventStreams = new Set();
  const uploadSessions = new Map();
  // The generated page data per Package revision (and Foundation revision),
  // serialized once: /v1/workspace leaves it out, the page fetches it.
  const designSystemRefsMemo = [];
  const sessionPath = `/${randomUUID()}`;
  // Per package: Penpot runtime ids a commit gave canonical meaning
  // (compilePenpotChanges projectedRuntimeIds): copy children of new or
  // switched Instances until the page reloads, and Component Set items for
  // the whole session (web-projection.mjs applySessionRuntimeIds).
  const projectedRuntimeIds = new Map();
  let selectedPort;

  function packageSessionId(locator) {
    let id = packageIds.get(locator);
    if (!id) {
      id = randomUUID();
      packageIds.set(locator, id);
      locators.set(id, locator);
    }
    return id;
  }

  function packageSummary(item) {
    const { locator, ...summary } = item;
    return {
      ...summary,
      sessionId: packageSessionId(locator),
    };
  }

  function librarySnapshots(description) {
    const values = [
      description.workspace?.foundation,
      ...(description.workspace?.libraries ?? []),
    ].filter(Boolean);
    return values.map((value) => {
      const { blobs: _blobs, ...snapshot } = value;
      return {
        ...snapshot,
        formatCapabilities: SMALLPEN_FORMAT_CAPABILITIES,
        packageStatus: { readOnly: true, state: "ready" },
      };
    });
  }

  // The Libraries as the Web loads them as library files: their component
  // trees expanded (web-projection.mjs createWebLibrarySnapshot).
  async function webLibrarySnapshots(description) {
    return Promise.all(
      librarySnapshots(description).map((library) =>
        createWebLibrarySnapshot(library),
      ),
    );
  }

  async function packageByFileId(fileId) {
    const opened = workspace.packages.find((item) => item.fileId === fileId);
    if (opened) return workspace.describe(opened.locator);

    for (const recent of application.recentPackages) {
      const recentFileId = await stableRuntimeUuid(
        recent.packageId,
        "file",
        recent.locator,
      );
      if (recentFileId !== fileId) continue;
      let description;
      try {
        description = await workspace.open(recent.locator);
      } catch (error) {
        if (
          error?.code !== "invalid_package_path" &&
          error?.code !== "ENOENT" &&
          error?.cause?.code !== "ENOENT"
        ) {
          throw error;
        }
        throw new SmallPenError(
          "file_not_found",
          `SmallPen file is unavailable: ${fileId}`,
          {
            fileId,
            reason: error instanceof Error ? error.message : String(error),
          },
        );
      }
      if (description.snapshot.runtime.file !== fileId) {
        await workspace.close(description.locator);
        throw new SmallPenError(
          "file_identity_mismatch",
          "The Package at the recorded location no longer matches this file URL",
          {
            actualFileId: description.snapshot.runtime.file,
            fileId,
            locator: recent.locator,
          },
        );
      }
      await application.recordPackage({
        locator: description.snapshot.locator,
        name: description.snapshot.manifest.name,
        packageId: description.snapshot.manifest.packageId,
        role: description.snapshot.manifest.role,
      });
      for (const item of workspace.packages) packageSessionId(item.locator);
      return description;
    }
    throw new SmallPenError(
      "file_not_found",
      `SmallPen file is not registered: ${fileId}`,
      { fileId },
    );
  }

  async function selectedPackage(request, url) {
    const fileId =
      request.headers["x-smallpen-file"] ?? url.searchParams.get("file-id");
    if (fileId) return packageByFileId(String(fileId));

    const sessionId =
      request.headers["x-smallpen-package"] ?? url.searchParams.get("package");
    if (sessionId) {
      const locator = locators.get(String(sessionId));
      if (!locator) {
        throw new SmallPenError(
          "package_not_open",
          `Package session is not open: ${sessionId}`,
        );
      }
      return workspace.describe(locator);
    }

    if (!workspace.activeLocator) {
      throw new SmallPenError("package_not_open", "No Package session is open");
    }
    return workspace.describe(workspace.activeLocator);
  }

  for (const item of workspace.packages) packageSessionId(item.locator);

  const ctx = {
    application,
    applicationStatePath,
    designSystemRefsMemo,
    eventStreams,
    librarySnapshots,
    locators,
    packageIds,
    packageSessionId,
    packageSummary,
    projectedRuntimeIds,
    revisionNumber: 0,
    uploadSessions,
    webLibrarySnapshots,
    workspace,
  };
  const unsubscribe = publishWorkspaceEvents(ctx);

  const server = createServer(async (request, response) => {
    try {
      if (guardRequest(request, response, selectedPort)) return;

      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/health") {
        writeJson(response, 200, { status: "ok" });
        return;
      }
      if (!url.pathname.startsWith(sessionPath)) {
        writeJson(response, 404, {
          error: { code: "not_found", message: "Route not found" },
        });
        return;
      }
      const route = url.pathname.slice(sessionPath.length);
      if (await handleSessionRoute(ctx, request, response, url, route)) return;

      const description = await selectedPackage(request, url);
      if (await handleWorkspaceRoute(ctx, request, response, url, route, description)) return;
      if (await handleCommitRoute(ctx, request, response, url, route, description)) return;
      if (await handleMediaRoute(ctx, request, response, url, route, description)) return;
      if (await handleEventRoute(ctx, request, response, url, route, description)) return;
      writeJson(response, 404, {
        error: { code: "not_found", message: "Route not found" },
      });
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      writeError(response, error);
    }
  });
  server.on("clientError", (_error, socket) => {
    if (socket.writable) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    } else {
      socket.destroy();
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  selectedPort = typeof address === "object" && address ? address.port : port;

  return {
    backend: initialBackend,
    host,
    port: selectedPort,
    url: `${originFor(host, selectedPort)}${sessionPath}`,
    workspace,
    async close() {
      unsubscribe();
      for (const stream of eventStreams) stream.end();
      eventStreams.clear();
      // A client that stalls mid-request would otherwise hold close() open
      // until Node's request timeout. Commits already queued still finish:
      // workspace.closeAll() waits for each Package's commit queue.
      const force = setTimeout(
        () => server.closeAllConnections(),
        CLOSE_GRACE_MS,
      );
      try {
        await new Promise((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      } finally {
        clearTimeout(force);
      }
      await workspace.closeAll();
    },
  };
}
