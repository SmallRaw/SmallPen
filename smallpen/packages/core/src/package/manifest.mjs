import { fail } from "../errors.mjs";
import { isRecord, stableId } from "../internal.mjs";
import {
  ENTRY_KINDS,
  portableEntryKey,
  requireRecord,
  safeEntry,
  SHA256_PATTERN,
} from "./common.mjs";

function validateDraftMetadata(value) {
  const draft = requireRecord(
    value,
    "invalid_draft_metadata",
    "manifest.json.draft must contain an object",
  );
  if (
    Object.keys(draft).length !== 2 ||
    !Array.isArray(draft.losses) ||
    !isRecord(draft.provenance)
  ) {
    fail(
      "invalid_draft_metadata",
      "manifest.json.draft requires losses and provenance",
    );
  }
  if (draft.losses.length > 10000) {
    fail("invalid_draft_losses", "Draft Loss Report is too large");
  }
  for (const [index, lossValue] of draft.losses.entries()) {
    const loss = requireRecord(
      lossValue,
      "invalid_draft_loss",
      `manifest.json.draft.losses[${index}] must contain an object`,
    );
    const fields = new Set(["code", "message", "nodeId", "severity"]);
    if (
      Object.keys(loss).some((field) => !fields.has(field)) ||
      typeof loss.code !== "string" ||
      loss.code.length === 0 ||
      typeof loss.message !== "string" ||
      loss.message.length === 0 ||
      !new Set(["info", "warning"]).has(loss.severity)
    ) {
      fail(
        "invalid_draft_loss",
        `manifest.json.draft.losses[${index}] is invalid`,
      );
    }
    if (loss.nodeId !== undefined) {
      stableId(
        loss.nodeId,
        "node_",
        "invalid_node_id",
        `manifest.json.draft.losses[${index}].nodeId`,
      );
    }
  }
  const provenance = draft.provenance;
  const provenanceFields = new Set([
    "dataType",
    "importedAt",
    "inputHash",
    "sourceFileId",
    "sourceKind",
    "sourcePasteId",
  ]);
  if (
    Object.keys(provenance).some((field) => !provenanceFields.has(field)) ||
    typeof provenance.importedAt !== "string" ||
    !Number.isFinite(Date.parse(provenance.importedAt)) ||
    typeof provenance.inputHash !== "string" ||
    !SHA256_PATTERN.test(provenance.inputHash) ||
    !new Set(["figma-structured", "png", "svg"]).has(provenance.sourceKind)
  ) {
    fail(
      "invalid_draft_provenance",
      "manifest.json.draft.provenance is invalid",
    );
  }
  for (const field of ["dataType", "sourceFileId"]) {
    if (
      provenance[field] !== undefined &&
      (typeof provenance[field] !== "string" || provenance[field].length === 0)
    ) {
      fail(
        "invalid_draft_provenance",
        `manifest.json.draft.provenance.${field} is invalid`,
      );
    }
  }
  if (
    provenance.sourcePasteId !== undefined &&
    !Number.isSafeInteger(provenance.sourcePasteId)
  ) {
    fail(
      "invalid_draft_provenance",
      "manifest.json.draft.provenance.sourcePasteId is invalid",
    );
  }
  return draft;
}

export function validateManifest(value) {
  const manifest = requireRecord(
    value,
    "invalid_manifest",
    "manifest.json must contain an object",
  );
  if (manifest.baseFontSize !== undefined &&
      (typeof manifest.baseFontSize !== "string" || !/^\d+(?:\.\d+)?(?:px)?$/.test(manifest.baseFontSize) ||
       !(parseFloat(manifest.baseFontSize) > 0) || !Number.isFinite(parseFloat(manifest.baseFontSize)))) {
    fail("invalid_base_font_size", "Base font size must be a positive pixel value");
  }
  if (manifest.formatVersion !== 1) {
    fail(
      "unsupported_format_version",
      "Only SmallPen formatVersion 1 is supported",
      {
        formatVersion: manifest.formatVersion,
      },
    );
  }
  if (manifest.role !== "foundation" && manifest.role !== "product") {
    fail(
      "invalid_manifest_role",
      "Manifest role must be foundation or product",
    );
  }
  if (manifest.draft !== undefined) {
    validateDraftMetadata(manifest.draft);
    if (manifest.role !== "foundation") {
      fail(
        "invalid_draft_role",
        "Imported Draft Packages must use the foundation role",
      );
    }
  }
  const dependencies = manifest.dependencies ?? [];
  if (!Array.isArray(dependencies)) {
    fail("invalid_dependencies", "Manifest dependencies must be an array");
  }
  for (const [index, dependency] of dependencies.entries()) {
    const path = `manifest.json.dependencies[${index}]`;
    if (
      !isRecord(dependency) ||
      Object.keys(dependency).some(
        (field) => !["activeThemeIds", "packageId", "path"].includes(field),
      ) ||
      typeof dependency.packageId !== "string" ||
      typeof dependency.path !== "string" ||
      dependency.path.length === 0 ||
      dependency.path.startsWith("/") ||
      dependency.path.includes("\\") ||
      /^[a-zA-Z]:[\\/]/.test(dependency.path) ||
      dependency.path
        .split("/")
        .some(
          (segment) =>
            segment.length === 0 || segment === "." || segment === "..",
        )
    ) {
      fail(
        "invalid_dependency",
        `${path} requires a Package id and safe relative workspace path`,
      );
    }
    stableId(
      dependency.packageId,
      "pkg_",
      "invalid_package_id",
      `${path}.packageId`,
    );
    // The Product's selection of Foundation token themes (theme ids of the
    // Foundation library); absent means the Foundation's own selection.
    if (dependency.activeThemeIds !== undefined) {
      if (
        !Array.isArray(dependency.activeThemeIds) ||
        new Set(dependency.activeThemeIds).size !==
          dependency.activeThemeIds.length
      ) {
        fail(
          "invalid_dependency_themes",
          `${path}.activeThemeIds must be an array of unique Foundation theme ids`,
        );
      }
      for (const [themeIndex, themeId] of dependency.activeThemeIds.entries()) {
        stableId(
          themeId,
          "theme_",
          "invalid_dependency_themes",
          `${path}.activeThemeIds[${themeIndex}]`,
        );
      }
    }
  }
  if (manifest.role === "foundation" && dependencies.length !== 0) {
    fail(
      "foundation_dependency_forbidden",
      "Foundation Packages cannot declare dependencies",
    );
  }
  if (manifest.role === "product" && dependencies.length !== 1) {
    fail(
      "product_dependency_count",
      "Product Packages must declare exactly one Foundation dependency",
    );
  }
  const libraries = manifest.libraries ?? [];
  if (!Array.isArray(libraries)) {
    fail("invalid_libraries", "Manifest libraries must be an array");
  }
  const libraryPackageIds = new Set(
    dependencies.map(({ packageId }) => packageId),
  );
  for (const [index, library] of libraries.entries()) {
    const path = `manifest.json.libraries[${index}]`;
    if (
      !isRecord(library) ||
      Object.keys(library).length !== 2 ||
      typeof library.packageId !== "string" ||
      !isRecord(library.source)
    ) {
      fail("invalid_library", `${path} requires packageId and source`, {
        path,
      });
    }
    stableId(
      library.packageId,
      "pkg_",
      "invalid_package_id",
      `${path}.packageId`,
    );
    if (
      library.packageId === manifest.packageId ||
      libraryPackageIds.has(library.packageId)
    ) {
      fail(
        "duplicate_library",
        `${path}.packageId must identify one unique external Library`,
        { packageId: library.packageId, path },
      );
    }
    libraryPackageIds.add(library.packageId);
    const sourceFields = Object.keys(library.source);
    if (library.source.type === "local") {
      if (
        sourceFields.length !== 2 ||
        typeof library.source.path !== "string" ||
        library.source.path.length === 0 ||
        library.source.path.includes("\0")
      ) {
        fail(
          "invalid_library_source",
          `${path}.source requires type local and a Package path`,
          { path: `${path}.source` },
        );
      }
    } else if (library.source.type === "url") {
      let parsed;
      try {
        parsed = new URL(library.source.url);
      } catch {
        parsed = undefined;
      }
      if (
        sourceFields.length !== 2 ||
        typeof library.source.url !== "string" ||
        !parsed ||
        (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      ) {
        fail(
          "invalid_library_source",
          `${path}.source requires type url and an HTTP(S) URL`,
          { path: `${path}.source` },
        );
      }
    } else {
      fail(
        "invalid_library_source",
        `${path}.source type must be local or url`,
        { path: `${path}.source` },
      );
    }
  }
  stableId(
    manifest.packageId,
    "pkg_",
    "invalid_package_id",
    "manifest.json.packageId",
  );
  if (typeof manifest.name !== "string" || manifest.name.length === 0) {
    fail("invalid_package_name", "Manifest name must be a non-empty string");
  }
  const entries = requireRecord(
    manifest.entries,
    "invalid_manifest_entries",
    "Manifest entries must contain an object",
  );
  const seen = new Set();
  const portable = new Map();
  for (const kind of ENTRY_KINDS) {
    if (!Array.isArray(entries[kind])) {
      fail(
        "invalid_manifest_entries",
        `Manifest entries.${kind} must be an array`,
      );
    }
    for (const entry of entries[kind]) {
      safeEntry(entry);
      if (seen.has(entry))
        fail("duplicate_entry", `Canonical entry is indexed twice: ${entry}`);
      seen.add(entry);
      const key = portableEntryKey(entry);
      if (portable.has(key)) {
        fail(
          "entry_case_collision",
          `Canonical entries differ only by case: ${portable.get(key)} and ${entry}`,
          { entries: [portable.get(key), entry] },
        );
      }
      portable.set(key, entry);
    }
  }
  return manifest;
}
