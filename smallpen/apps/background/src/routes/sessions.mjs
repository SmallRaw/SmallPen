import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SmallPenError } from "@smallpen/core";
import { createBlankPackage } from "@smallpen/local-package";
import { defaultApplicationStatePath } from "../application-state.mjs";
import { importDirectoryUpload, MAX_DIRECTORY_UPLOAD_BYTES } from "../directory-upload.mjs";
import { readBytes, readJson, writeJson } from "../http-io.mjs";

export async function handleSessionRoute(ctx, request, response, url, route) {
  const { application, applicationStatePath, workspace, packageIds, locators, packageSessionId, packageSummary } = ctx;
  if (request.method === "GET" && route === "/v1/application") {
    writeJson(response, 200, application.snapshot);
    return true;
  }
  if (request.method === "POST" && route === "/v1/preferences") {
    writeJson(
      response,
      200,
      await application.updatePreferences(await readJson(request)),
    );
    return true;
  }
  if (request.method === "GET" && route === "/v1/packages") {
    writeJson(response, 200, {
      activeSessionId: workspace.activeLocator
        ? packageSessionId(workspace.activeLocator)
        : null,
      packages: workspace.packages.map(packageSummary),
    });
    return true;
  }
  if (request.method === "POST" && route === "/v1/packages/import") {
    const contentType = request.headers["content-type"] ?? "";
    if (!contentType.toLowerCase().startsWith("multipart/form-data;")) {
      throw new SmallPenError(
        "invalid_package_upload",
        "Expected a Package directory upload.",
      );
    }
    const bytes = await readBytes(
      request,
      MAX_DIRECTORY_UPLOAD_BYTES + 1024 * 1024,
      {
        label: "Package",
        emptyCode: "invalid_package_upload",
        tooLargeCode: "package_upload_too_large",
      },
    );
    let form;
    try {
      form = await new Response(bytes, {
        headers: { "content-type": contentType },
      }).formData();
    } catch {
      throw new SmallPenError(
        "invalid_package_upload",
        "The Package directory upload is not valid multipart data.",
      );
    }
    const imported = await importDirectoryUpload(
      join(
        dirname(applicationStatePath ?? defaultApplicationStatePath()),
        "imports",
      ),
      form,
    );
    let description;
    try {
      description = await workspace.open(imported.path);
      await application.recordPackage({
        locator: description.snapshot.locator,
        name: description.snapshot.manifest.name,
        packageId: description.snapshot.manifest.packageId,
        role: description.snapshot.manifest.role,
      });
    } catch (error) {
      if (description) await workspace.close(description.locator);
      await rm(imported.container, { recursive: true, force: true });
      throw error;
    }
    workspace.setActive(description.locator);
    for (const item of workspace.packages) packageSessionId(item.locator);
    writeJson(response, 201, {
      activeSessionId: packageSessionId(description.locator),
      packagePath: description.locator,
      packages: workspace.packages.map(packageSummary),
    });
    return true;
  }
  if (request.method === "POST" && route === "/v1/packages/create") {
    const params = await readJson(request);
    const locator = String(params.locator ?? "").trim();
    if (locator.length === 0 || locator.length > 4096) {
      throw new SmallPenError(
        "invalid_package_locator",
        "Package locator must contain 1 to 4096 characters",
      );
    }
    const created = await createBlankPackage(locator, {
      name: params.name,
    });
    const description = await workspace.open(created.packagePath);
    await application.recordPackage({
      locator: description.snapshot.locator,
      name: description.snapshot.manifest.name,
      packageId: description.snapshot.manifest.packageId,
      role: description.snapshot.manifest.role,
    });
    workspace.setActive(description.locator);
    for (const item of workspace.packages) packageSessionId(item.locator);
    writeJson(response, 201, {
      activeSessionId: packageSessionId(description.locator),
      packagePath: description.locator,
      packages: workspace.packages.map(packageSummary),
    });
    return true;
  }
  if (request.method === "POST" && route === "/v1/packages/open") {
    const params = await readJson(request);
    const locator = String(params.locator ?? "").trim();
    if (locator.length === 0 || locator.length > 4096) {
      throw new SmallPenError(
        "invalid_package_locator",
        "Package locator must contain 1 to 4096 characters",
      );
    }
    const description = await workspace.open(locator, params.viewState);
    await application.recordPackage({
      locator: description.snapshot.locator,
      name: description.snapshot.manifest.name,
      packageId: description.snapshot.manifest.packageId,
      role: description.snapshot.manifest.role,
    });
    workspace.setActive(description.locator);
    for (const item of workspace.packages) packageSessionId(item.locator);
    writeJson(response, 201, {
      activeSessionId: packageSessionId(description.locator),
      packages: workspace.packages.map(packageSummary),
    });
    return true;
  }
  const packageAction =
    request.method === "POST"
      ? /^\/v1\/packages\/([a-f0-9-]{36})\/(activate|close)$/.exec(route)
      : null;
  if (packageAction) {
    const [, id, action] = packageAction;
    const locator = locators.get(id);
    if (!locator) {
      throw new SmallPenError(
        "package_not_open",
        `Package session is not open: ${id}`,
      );
    }
    if (action === "activate") {
      workspace.setActive(locator);
    } else {
      const target = workspace.describe(locator);
      const dependent = workspace.packages.find((item) => {
        if (item.locator === locator) return false;
        return workspace
          .describe(item.locator)
          .snapshot.manifest.dependencies?.some(
            ({ packageId }) =>
              packageId === target.snapshot.manifest.packageId,
          );
      });
      if (dependent) {
        throw new SmallPenError(
          "package_dependency_in_use",
          "Foundation Package cannot close while an open Product depends on it",
          { dependentSessionId: packageSessionId(dependent.locator) },
        );
      }
      await workspace.close(locator);
      packageIds.delete(locator);
      locators.delete(id);
    }
    writeJson(response, 200, {
      activeSessionId: workspace.activeLocator
        ? packageSessionId(workspace.activeLocator)
        : null,
      packages: workspace.packages.map(packageSummary),
    });
    return true;
  }
  return false;
}
