import { createHash } from "node:crypto";
import {
  buildDesignSystemPage,
  canonicalJSON,
  createSemanticTree,
  createWorkspaceRuntime,
  designSystemPageOptions,
  elementPath,
  expandDesignSystemPage,
  findComponent,
  locatedFamilySource,
  variantLabel,
} from "@smallpen/core";
import {
  componentLookup,
  componentSummaryText,
  localWireframe,
  outlineTree,
  platformHints,
  resolveDesignLayout,
  selectedDesign,
  themeSettings,
  validateDesign,
} from "../design-output.mjs";
import { inspectionCoverage, inspectionReport, inspectionText } from "../inspection-output.mjs";
import { artifactPath } from "../result-files.mjs";
import { designArgs, designSelector, flag, integerOption, numberOption, option, withExtension } from "./args.mjs";
import { previewNote, writeAtomic } from "./output.mjs";
import { storedNodesOf, tokenUnder, tokenWorkspace, workspaceRevisions } from "./workspace.mjs";

// Diagnostics say where by element name, so they read without node IDs.
// Sizes the preview cannot compute become one note, and a font fallback
// one entry per missing family.
function nameDiagnostics(diagnostics = [], projection) {
  const nodes = projection?.nodes ?? {};
  const name = (id) => (Object.hasOwn(nodes, id) ? elementPath(nodes, projection.rootId, id) || nodes[id].name : undefined);
  const limits = diagnostics.filter((diagnostic) => diagnostic.code === "layout_projection_partial");
  const fallbacks = new Map();
  const rest = [];
  for (const diagnostic of diagnostics) {
    if (diagnostic.code === "layout_projection_partial") continue;
    if (diagnostic.code === "font_render_fallback" && !Array.isArray(diagnostic.nodeIds)) {
      const family = diagnostic.details?.requestedFont ?? diagnostic.message;
      const entry = fallbacks.get(family);
      if (entry) {
        entry.count += 1;
        if (diagnostic.nodeId !== undefined) entry.nodeIds.push(diagnostic.nodeId);
        continue;
      }
      const first = { ...diagnostic, count: 1, nodeIds: diagnostic.nodeId !== undefined ? [diagnostic.nodeId] : [] };
      delete first.nodeId;
      fallbacks.set(family, first);
      rest.push(first);
      continue;
    }
    rest.push(diagnostic);
  }
  if (limits.length)
    rest.push({
      code: "layout_projection_partial",
      count: limits.length,
      message: previewNote(limits.length),
    });
  return rest.map((diagnostic) => {
    const at = diagnostic.nodeId ?? diagnostic.instanceId;
    const element = at !== undefined ? name(at) : undefined;
    const elements = Array.isArray(diagnostic.nodeIds) ? diagnostic.nodeIds.map(name).filter(Boolean) : undefined;
    // The stored path spells node IDs; the element name replaces it.
    const { path: _path, ...rest } = element ? diagnostic : { path: undefined, ...diagnostic };
    // A font missing from every text is one fact, not a list of texts.
    const listed = elements?.length > 3 ? { elements: elements.slice(0, 3), moreElements: elements.length - 3 } : elements?.length ? { elements } : {};
    return { ...rest, ...(element ? { element } : {}), ...listed };
  });
}

async function designSystemProjection(workspace, args, part) {
  const { foundation, libraries, product } = workspace;
  const runtime = await createWorkspaceRuntime(product, { foundation });
  const refs = { ...(runtime.designSystemRefs ?? {}) };
  const locale = option(args, "--locale") ?? "en";
  const sources = { foundation, libraries, locale };
  if (part?.tokenPrefix)
    refs.specimens = Object.fromEntries(
      Object.entries(refs.specimens ?? {}).filter(([, specimen]) =>
        tokenUnder(specimen.path, part.tokenPrefix),
      ),
    );
  if (part?.only === "tokens") {
    refs.componentSamples = [];
    refs.families = [];
  }
  if (part?.componentSetIds) {
    refs.componentSamples = (refs.componentSamples ?? []).filter((sample) =>
      part.componentSetIds.includes(sample.componentSetId),
    );
    refs.families = [];
  }
  const page = buildDesignSystemPage(refs, runtime.designSystem ?? {}, {
    ...designSystemPageOptions(product, sources),
    transparentComponents: part?.only !== "tokens",
    ...(part
      ? {
          only: part.only,
          minWidth: part.only === "tokens" ? 1400 : 0,
          minColumns: 1,
          ...(part.allVariants
            ? { allVariantsOf: new Set(part.componentSetIds) }
            : {}),
        }
      : {}),
  });
  const tree = expandDesignSystemPage(page, refs, {
    locatedNodes: (family) => locatedFamilySource(product, family, sources),
  });
  return tree;
}

export async function designForCommand(workspace, args) {
  if (flag(args, "--design-system")) {
    const projection = await designSystemProjection(workspace, args);
    return {
      projection,
      tree: createSemanticTree(workspace.product, projection),
      selection: {
        designSystem: true,
        locale: option(args, "--locale") ?? "en",
        ...themeSettings(workspace).selection,
      },
    };
  }
  return selectedDesign(workspace, designSelector(args), {
    componentId: option(args, "--component-id"),
    packageId: option(args, "--package-id"),
    variantId: option(args, "--variant-id"),
    nodeId: option(args, "--node-id"),
  });
}

export async function designCommand(packagePath, args, override, suppliedWorkspace) {
  const workspace = suppliedWorkspace ?? await tokenWorkspace(packagePath, args);
  let design = override ?? (await designForCommand(workspace, args));
  const format =
    option(args, "--format") ?? (args[0] === "view" ? "outline" : "wireframe");
  // The outline reads sizes from the same native layout as spec and PNG,
  // not from the file's estimate.
  if (["spec", "wireframe", "png", "outline"].includes(format))
    design = await resolveDesignLayout(workspace, design, {
      raster: format === "png", scale: numberOption(args, "--scale"),
      forExport: flag(args, "--evidence"),
    });
  let report;
  if (design.layoutSnapshot) {
    design.validation = await validateDesign(workspace, design);
    report = inspectionReport(workspace, design, {
      components: componentLookup(workspace), stored: storedNodesOf(workspace, design.selection),
      full: flag(args, "--full"),
    });
  }
  const receipt = {
    packageId: workspace.product.manifest.packageId,
    ...(design.projection.preview ? { preview: design.projection.preview } : {}),
    ...workspaceRevisions(
      workspace.product,
      workspace.foundation,
      workspace.libraries,
    ),
    selection: design.selection,
    // Path and resolved value say what the selection resolves to; --full
    // adds each binding's reference and source. A PNG says it in pixels,
    // and a wireframe shows structure only.
    ...((format === "png" || format === "wireframe") && !flag(args, "--full") ? {} : {
      tokenSources: flag(args, "--full")
        ? design.tokenSources
        : design.tokenSources?.map(({ path, value }) => ({ path, value })),
    }),
    diagnostics: nameDiagnostics(design.projection.diagnostics ?? [], design.projection),
    ...(report ? {
      layout: { ...report.snapshot, diagnostics: undefined, diagnosticCount: report.snapshot.diagnostics.length,
        ...(report.snapshot.libraries?.length ? {} : { libraries: undefined }) },
      coverage: flag(args, "--full") ? report.coverage : inspectionCoverage(report.coverage),
      // A spec lists its issues; a picture or wireframe leaves the count to
      // --as issues, which folds repeats the same way check --render does.
      ...(format === "spec" ? { issueCount: report.issues.length } : {}),
      ...(flag(args, "--full") ? { inspection: report } : {}),
    } : {}),
  };
  if (flag(args, "--evidence")) {
    const prefix = option(args, "--output");
    if (flag(args, "--base64") && !prefix) return {
      ...receipt, renderHash: design.render.renderHash, semanticTree: design.tree,
      specification: inspectionText(report), wireframe: localWireframe(design),
      image: { imageBase64: Buffer.from(design.render.bytes).toString("base64"),
        ...workspaceRevisions(workspace.product, workspace.foundation, workspace.libraries),
        width: design.render.width, height: design.render.height,
        mimeType: "image/png", renderHash: design.render.renderHash },
    };
    const path = (kind, extension) => prefix ? `${prefix}${kind ? `.${kind}` : ""}.${extension}` : artifactPath(kind || "render", extension);
    const imagePath = await writeAtomic(path("", "png"), design.render.bytes);
    const specPath = await writeAtomic(path("spec", "txt"), inspectionText(report));
    const wireframePath = await writeAtomic(path("wireframe", "txt"), localWireframe(design));
    const regions = [];
    const viewport = design.layoutSnapshot.viewport;
    const scale = numberOption(args, "--scale") ?? 1;
    const regionsOf = node => {
      if (node.bounds) {
        const left = Math.max(0, Math.min(design.render.width, (node.bounds.x - viewport.x) * scale));
        const top = Math.max(0, Math.min(design.render.height, (node.bounds.y - viewport.y) * scale));
        const right = Math.max(0, Math.min(design.render.width, (node.bounds.x + node.bounds.width - viewport.x) * scale));
        const bottom = Math.max(0, Math.min(design.render.height, (node.bounds.y + node.bounds.height - viewport.y) * scale));
        regions.push({ nodeId: node.id, x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) });
      }
      node.children.forEach(regionsOf);
    };
    regionsOf(design.tree.root);
    const evidencePath = await writeAtomic(prefix ? `${prefix}.json` : artifactPath("evidence", "json"), canonicalJSON({
      ...report, semanticTree: { ...design.tree, selection: design.selection }, renderHash: design.render.renderHash,
      ...(design.projection.preview ? { preview: design.projection.preview } : {}),
      packageId: workspace.product.manifest.packageId,
      packageHash: workspace.foundation
        ? createHash("sha256").update(`${workspace.product.revision}\0${workspace.foundation.revision}`).digest("hex")
        : workspace.product.revision,
      ...workspaceRevisions(workspace.product, workspace.foundation, workspace.libraries),
      renderer: design.layoutSnapshot.renderer, kernelHash: design.layoutSnapshot.kernelHash,
      selector: design.selection,
      snapshotId: design.layoutSnapshot.id, nodeRegions: regions,
      viewport: { width: design.render.width, height: design.render.height, scale },
    }));
    return { ...receipt, imagePath, specPath, wireframePath, evidencePath,
      renderHash: design.render.renderHash, width: design.render.width, height: design.render.height,
      ...(flag(args, "--base64") ? { imageBase64: Buffer.from(design.render.bytes).toString("base64") } : {}),
    };
  }
  const hints = platformHints(workspace, design);
  if (hints.length) receipt.hints = hints;
  const textLayout = {
    lineEnding: "LF",
    monospace: true,
    preserveSpaces: true,
    wrap: false,
    reading:
      "Decode the JSON string before displaying; preserve newlines and alignment spaces in a monospace block. Text artifacts contain actual LF characters.",
  };
  const components = componentLookup(workspace);
  const structure = outlineTree(design.tree, design.projection, {
    components,
    full: flag(args, "--full"),
  });
  // A component reads as its properties and what each changes, then the
  // main variant's structure.
  // A chosen variant or element says so instead of "main variant".
  const chosen = design.selection?.componentId
    ? components({
        assetId: design.selection.componentId,
        packageId: design.selection.packageId,
      })?.variants.find(({ id }) => id === design.selection.variantId)
    : undefined;
  const chosenSet = chosen
    ? components({
        assetId: design.selection.componentId,
        packageId: design.selection.packageId,
      })
    : undefined;
  const heading = option(args, "--node-id")
    ? `Element in ${chosenSet ? variantLabel(chosenSet, chosen) : "the main variant"}:`
    : chosen && chosen.id !== chosenSet?.variants[0]?.id
      ? `Structure of ${variantLabel(chosenSet, chosen)}:`
      : undefined;
  const outline = design.component
    ? `${componentSummaryText(design.component, components, heading)}\n${structure}`
    : structure;
  if (args[0] === "view") {
    const text =
      format === "wireframe"
        ? localWireframe(design, { full: flag(args, "--full") })
        : format === "spec"
          ? inspectionText(report, { details: flag(args, "--full") || Boolean(design.selection.nodeId) })
          : outline;
    const lines = text.split("\n");
    // A page outline reads whole; long ones page at 80 lines.
    const offset = integerOption(args, "--offset"),
      limit =
        flag(args, "--full") && !args.includes("--limit")
          ? lines.length
          : args.includes("--limit") ? integerOption(args, "--limit") : 80;
    const rest = lines.length - offset - limit;
    return {
      ...receipt,
      format,
      ...(design.component ? { component: design.component } : {}),
      [format === "wireframe" ? "wireframe" : "outline"]:
        format === "wireframe"
          ? text
          : [...lines.slice(offset, offset + limit),
              ...(rest > 0 ? [`… ${rest} more line${rest === 1 ? "" : "s"}: add --offset ${offset + limit}`] : [])].join("\n"),
      ...(format === "outline" || format === "spec"
        ? {
            page: {
              unit: "lines",
              offset,
              limit,
              total: lines.length,
              hasMore: offset + limit < lines.length,
            },
          }
        : { lineCount: lines.length, textLayout }),
      contentBytes: Buffer.byteLength(text),
      nextOperations: [
        {
          argv: ["check", packagePath, "--render", ...designArgs(args)],
          operation: "smallpen.check",
        },
      ],
    };
  }
  if (format === "png") {
    const render = design.render;
    const output = await writeAtomic(
      withExtension(option(args, "--output"), ".png") ?? artifactPath("render", "png"),
      render.bytes,
    );
    const relevant = new Set([
      ...Object.keys(design.projection.nodes),
      ...(design.ancestors ?? []).map((node) => node.id),
    ]);
    return {
      ...receipt,
      output,
      bytes: render.bytes.length,
      width: render.width,
      height: render.height,
      mimeType: render.mimeType,
      renderHash: render.renderHash,
      ...(flag(args, "--base64")
        ? { imageBase64: Buffer.from(render.bytes).toString("base64") }
        : {}),
      diagnostics: nameDiagnostics(
        design.layoutSnapshot.diagnostics.filter(
          (diagnostic) =>
            diagnostic.code !== "layout_projection_partial" ||
            relevant.has(diagnostic.nodeId),
        ),
        design.renderProjection ?? design.projection,
      ),
    };
  }
  const text = format === "spec" ? `${inspectionText(report, { details: flag(args, "--full") || Boolean(design.selection.nodeId) })}\n`
    : `${JSON.stringify(receipt)}\n\n${format === "wireframe" ? localWireframe(design) : outline}\n`;
  const output = await writeAtomic(
    withExtension(option(args, "--output"), ".txt") ?? artifactPath(format, "txt"),
    text,
  );
  return {
    ...receipt,
    output,
    bytes: Buffer.byteLength(text),
    mimeType: "text/plain",
    textLayout,
    artifactHash: createHash("sha256").update(text).digest("hex"),
  };
}


// A design-system style sheet (Tokens, components, variants) as a
// wireframe or PNG.
export async function sheetDesign(args, workspace, part, target) {
  let projection;
  if (part?.allVariants) {
    // Named component previews use the same owner, themes and context as
    // individual definition reads, including unused dependency components.
    const { owner, set } = findComponent(workspace.product, option(args, "--component") ?? target.component, workspace);
    const selector = designSelector(args);
    const classification = set.variants.some((variant) => Object.values(variant.nodes).some((node) => node.instance))
      ? "Composite" : "Primitive";
    let context;
    const componentSamples = set.variants.map((variant, variantIndex) => {
      const design = selectedDesign(workspace, selector, {
        componentId: set.id, packageId: owner.manifest.packageId, variantId: variant.id,
      });
      context ??= design.projection.context;
      return {
        componentSetId: set.id, familyName: set.name, axes: set.axes, classification,
        variantId: variant.id, variantIndex, selection: variant.selection,
        rootId: design.projection.rootId, nodes: design.projection.nodes,
        combinationIndex: 0,
      };
    });
    const refs = { componentSamples };
    const page = buildDesignSystemPage(refs, {}, {
      locale: option(args, "--locale") ?? "en", only: "components", minColumns: 1,
      transparentComponents: true,
      allVariantsOf: new Set([set.id]),
    });
    projection = { ...expandDesignSystemPage(page, refs), context };
  } else projection = await designSystemProjection(workspace, args, part);
  return {
    projection,
    tree: createSemanticTree(workspace.product, projection),
    selection: { ...target, ...themeSettings(workspace).selection, ...(projection.context ? { context: projection.context } : {}) },
  };
}
