import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  canvasLayout,
  createSemanticTree,
  findComponent,
  findPage,
  findPresentation,
  findVariant,
  listEffectiveTokens,
  projectScreen,
  SmallPenError,
  variantLabel,
} from "@smallpen/core";
import { openPackage } from "@smallpen/local-package";
import { themeSettings, variantDifferences } from "../design-output.mjs";
import { artifactPath } from "../result-files.mjs";
import { flag, lookPass, numberOption, option, options, withoutOptions } from "../lib/args.mjs";
import { designCommand, sheetDesign } from "../lib/design.mjs";
import { packageOwners, screensOf } from "../lib/design-helpers.mjs";
import { validateCommand } from "../lib/validate.mjs";
import {
  componentElementForRead,
  optionValuesFor,
  packageNameIssues,
  pageElementForRead,
  tokenUnder,
  tokenWorkspace,
} from "../lib/workspace.mjs";
import { draftArgs, withDraft } from "./check.mjs";

// Undefined when a draft failed its check (already printed).
export async function viewCommand(packagePath, args) {
  // --draft: a page kept outside the package, drawn for review.
  let draft;
  if (option(args, "--draft") !== undefined) {
    const prepared = await draftArgs(packagePath, args);
    if (prepared.stop) return undefined;
    ({ draft, args } = prepared);
  }
  const looked = await lookCommand(packagePath, args);
  // Every read reports the revision it saw, for changes --since.
  if (!draft && looked.revision === undefined) looked.revision = (await openPackage(packagePath)).revision;
  return withDraft(looked, draft);
}

// The same target read another way: the file options of this read
// (--output, --stdout) do not carry over.
function lookAgain(args, as) {
  const out = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--as" || args[index] === "--output") {
      index += 1;
      continue;
    }
    if (args[index] !== "--json" && args[index] !== "--stdout") out.push(args[index]);
  }
  return [{ argv: [...out, "--as", as, "--json"], operation: "smallpen.view" }];
}

// Every view reads the same way: what it shows is in text, whether an
// outline, a spec or a wireframe.
function lookResult(target, result, args, as) {
  const {
    nextOperations: _next,
    outline,
    wireframe,
    format: _format,
    ...rest
  } = result;
  return {
    target,
    as,
    ...(outline !== undefined ? { text: outline } : wireframe !== undefined ? { text: wireframe } : {}),
    ...rest,
    nextOperations: lookAgain(args, as === "issues" ? "text" : "issues"),
  };
}

async function lookAt(packagePath, args, ids, target) {
  const as = option(args, "--as") ?? "text";
  const pass = lookPass(args);
  if (as === "issues") {
    if (flag(args, "--full"))
      return lookResult(target, await validateCommand(packagePath, ["validate", packagePath, ...ids, ...pass]), args, as);
    return lookIssues(packagePath, args, [
      { ids, where: target.page ?? target.component ?? "design" },
    ], target);
  }
  const argv =
    as === "png"
      ? ["export", packagePath, ...ids, "--format", "png", ...pass]
      : ["view", packagePath, ...ids, "--format", as === "wireframe" || as === "spec" ? as : "outline", ...pass];
  return lookResult(target, await designCommand(packagePath, argv), args, as);
}

async function lookSheet(packagePath, args, workspace, part, target) {
  const as = option(args, "--as") ?? "text";
  const design = await sheetDesign(args, workspace, part, target);
  const argv =
    as === "png"
      ? ["export", packagePath, "--format", "png", ...lookPass(args)]
      : ["view", packagePath, "--format", "wireframe", ...lookPass(args)];
  const result = lookResult(target, await designCommand(packagePath, argv, design), args, as);
  const missing = design.projection.preview?.components.filter((component) => component.shownVariants < component.totalVariants) ?? [];
  const retained = ["--theme", "--locale", "--scale"].flatMap((name) =>
    options(args, name).flatMap((value) => [name, value]),
  );
  if (flag(args, "--full")) retained.push("--full");
  result.nextOperations = [...missing.map(({ component }) => ({
    operation: "smallpen.view",
    argv: ["view", packagePath, "--component", component, "--as", as, ...retained, "--json"],
  })), ...result.nextOperations];
  return result;
}

// Views keep the same check scope and receipt as validate. One workspace
// snapshot and one runner serve all targets, including compact replies.
async function lookIssues(packagePath, args, targets, target, extra = []) {
  const report = await validateCommand(
    packagePath,
    ["validate", packagePath, ...lookPass(args)],
    { targets, extraIssues: extra },
  );
  return {
    ...report,
    target,
    as: "issues",
    checked: targets.length,
    nextOperations: lookAgain(args, "text"),
  };
}

function lookComponentSets(workspace) {
  const sets = [];
  for (const owner of packageOwners(workspace))
    for (const set of owner.domain.componentSets.values())
      if (!sets.some((item) => item.set.id === set.id)) sets.push({ owner, set });
  return sets;
}

// Top-level element names of a Presentation, in reading order.
function topElements(presentation) {
  const root = presentation.nodes[presentation.rootId];
  const children = [...(root?.children ?? [])];
  if (root?.layout === "flex") children.reverse();
  return children.map((id) => presentation.nodes[id]?.name).filter(Boolean);
}

function componentLine({ set }) {
  const axes = set.axes.map((axis) => `${axis.name}: ${axis.domain.join("|")}`);
  return [set.name, ...axes, `${set.variants.length} variant${set.variants.length === 1 ? "" : "s"}`].join(" · ");
}

function pageLines(screen, presentations) {
  const versions = presentations.map((presentation) => {
    const root = presentation.nodes[presentation.rootId];
    return `${presentation.platform ?? presentation.name} ${Math.round(root?.width ?? 0)}×${Math.round(root?.height ?? 0)}`;
  });
  const base =
    presentations.find(({ id }) => id === screen.basePresentationId) ?? presentations[0];
  return [
    `${screen.name} — ${versions.join(", ")}`,
    ...(base ? [`  ${topElements(base).join(", ") || "(empty)"}`] : []),
  ];
}

function formatTokenValue(value) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

async function lookTokens(packagePath, args, workspace, prefix) {
  const as = option(args, "--as") ?? "text";
  const target = prefix ? { token: prefix } : { tokens: "all" };
  if (as === "issues")
    throw new SmallPenError(
      "issues_not_for_tokens",
      "Issues check the layout of pages and components; read Tokens with --as text, wireframe or png",
    );
  const { product, foundation, libraries } = workspace;
  const context = {};
  const items = listEffectiveTokens(product, { context, foundation, libraries })
    .filter((item) => !prefix || tokenUnder(item.token.path, prefix))
    .sort((left, right) =>
      left.token.path.localeCompare(right.token.path, "en", { numeric: true }),
    );
  if (prefix && items.length === 0)
    throw new SmallPenError("unknown_token", `No Token named ${prefix} or under it`, {
      prefixes: [
        ...new Set(
          listEffectiveTokens(product, { context, foundation, libraries }).map(
            (item) => item.token.path.split(/[.-]/)[0],
          ),
        ),
      ],
    });
  if (as !== "text")
    return lookSheet(packagePath, args, workspace, { only: "tokens", tokenPrefix: prefix }, target);
  const values = optionValuesFor(workspace, items, context);
  const byType = new Map();
  for (const item of items) {
    if (!byType.has(item.token.type)) byType.set(item.token.type, []);
    byType.get(item.token.type).push(item);
  }
  const width = Math.max(...items.map((item) => item.token.path.length));
  const lines = [];
  for (const [type, members] of byType) {
    lines.push(`${type} (${members.length})`);
    for (const item of members) {
      const others = Object.entries(values.get(item.token.path) ?? {}).map(
        ([option, value]) => `${option} ${formatTokenValue(value)}`,
      );
      lines.push(
        `  ${item.token.path.padEnd(width)}  ${formatTokenValue(item.value)}${others.length ? `   ${others.join(" · ")}` : ""}`,
      );
    }
  }
  return {
    target,
    as,
    selection: themeSettings(workspace).selection,
    tokenCount: items.length,
    revision: product.revision,
    text: lines.join("\n"),
    nextOperations: lookAgain(args, "png"),
  };
}

// A whole canvas: every board where the canvas layout puts it, as one tree.
async function lookCanvas(packagePath, args, workspace, name) {
  const as = option(args, "--as") ?? "text";
  const { product, foundation, libraries } = workspace;
  const layout = canvasLayout(product.manifest, product.entries, product.runtime);
  const canvas = layout.find((item) => item.name.toLowerCase() === String(name).trim().toLowerCase());
  if (!canvas)
    throw new SmallPenError("unknown_canvas", `No canvas ${name}`, { canvases: layout.map((item) => item.name) });
  const screens = new Map(product.manifest.entries.screens.map((entry) => [product.entries[entry].id, product.entries[entry]]));
  const target = { canvas: canvas.name, boards: canvas.boards.length };
  if (as === "issues")
    return lookIssues(packagePath, args, canvas.boards.map((board) => ({
      ids: ["--screen-id", board.screenId, "--presentation-id", board.presentationId],
      where: `${screens.get(board.screenId).name} (${board.platform})`,
    })), target);
  if (as === "text") {
    const flows = [];
    for (const board of canvas.boards) {
      let flow = flows.find((item) => item.name === board.flow);
      if (!flow) flows.push((flow = { name: board.flow, rows: new Map() }));
      if (!flow.rows.has(board.platform)) flow.rows.set(board.platform, []);
      flow.rows.get(board.platform).push(`${screens.get(board.screenId).name} ${Math.round(board.width)}×${Math.round(board.height)}`);
    }
    // Left to right; links between pages are flow list's.
    const lines = [`${canvas.name}`];
    for (const flow of flows) {
      lines.push(`  ${flow.name ? `${flow.name} row` : "Other pages"}`);
      for (const [platform, pages] of flow.rows) lines.push(`    ${platform}: ${pages.join(", ")}`);
    }
    return { target, as, text: lines.join("\n"), nextOperations: lookAgain(args, "png") };
  }
  const nodes = {};
  const roots = [];
  for (const board of canvas.boards) {
    const projected = projectScreen(product, board.screenId, {
      foundation,
      libraries,
      presentationId: board.presentationId,
    });
    const prefix = `${board.presentationId}::`;
    for (const [id, node] of Object.entries(projected.nodes))
      nodes[prefix + id] = { ...node, id: prefix + id, children: (node.children ?? []).map((child) => prefix + child) };
    const presentation = screens.get(board.screenId).presentations.find(({ id }) => id === board.presentationId);
    for (const root of Array.isArray(presentation.rootIds) ? presentation.rootIds : [presentation.rootId]) {
      const node = nodes[prefix + root];
      if (!node) continue;
      node.x = (node.x ?? 0) + board.dx;
      node.y = (node.y ?? 0) + board.dy;
      roots.push(prefix + root);
    }
  }
  const width = Math.max(1, ...roots.map((id) => nodes[id].x + nodes[id].width)) + 80;
  const height = Math.max(1, ...roots.map((id) => nodes[id].y + nodes[id].height)) + 80;
  for (const id of roots) Object.assign(nodes[id], { x: nodes[id].x + 40, y: nodes[id].y + 40 });
  nodes.canvas_root = {
    children: roots, fills: [{ color: "#e8e9ea", type: "solid" }], height, id: "canvas_root",
    name: canvas.name, type: "FRAME", visible: true, width, x: 0, y: 0,
  };
  const projection = { context: {}, diagnostics: [], nodes, rootId: "canvas_root" };
  const design = {
    projection,
    tree: createSemanticTree(product, projection),
    selection: { canvas: canvas.name, ...themeSettings(workspace).selection },
  };
  // A large canvas is scaled down to fit the renderer.
  const fit = Math.min(1, 8000 / Math.max(width, height));
  const scale = numberOption(args, "--scale") || fit;
  const argv =
    as === "png"
      ? ["export", packagePath, "--format", "png", "--scale", String(Math.min(scale, fit)), ...lookPass(args).filter((item, index, all) => item !== "--scale" && all[index - 1] !== "--scale")]
      : ["view", packagePath, "--format", "wireframe", ...lookPass(args)];
  return lookResult(target, await designCommand(packagePath, argv, design), args, as);
}

async function lookCommand(packagePath, args) {
  const as = option(args, "--as") ?? "text";
  const page = option(args, "--page");
  const component = option(args, "--component");
  const token = option(args, "--token");
  const canvasName = option(args, "--canvas");
  const targets =
    [page, component, token, canvasName].filter((value) => value !== undefined).length +
    ["--tokens", "--components", "--pages"].filter((name) => flag(args, name)).length;
  if (targets > 1)
    throw new SmallPenError(
      "too_many_view_targets",
      "Look at one thing per call: --page, --component, --token, --tokens, --components or --pages",
    );
  if (as === "spec" && page === undefined && component === undefined)
    throw new SmallPenError("missing_spec_target", "Choose one --page or --component for its specification; use --as text to navigate first");
  const needs = (name, parents, text) => {
    if (option(args, name) !== undefined && !parents.some((parent) => args.includes(parent)))
      throw new SmallPenError("incomplete_view_target", `${name} ${text}`);
  };
  needs("--variant", ["--component"], "needs --component");
  needs("--element", ["--page", "--component"], "needs --page or --component");
  needs("--platform", ["--page", "--pages"], "needs --page or --pages");
  const workspace = await tokenWorkspace(packagePath, args);
  const { product, foundation, libraries } = workspace;

  if (canvasName !== undefined) return lookCanvas(packagePath, args, workspace, canvasName);

  if (page !== undefined) {
    const screen = findPage(product, page);
    const presentation = findPresentation(screen, option(args, "--platform"));
    const element = option(args, "--element");
    const ids = ["--screen-id", screen.id, "--presentation-id", presentation.id];
    if (element !== undefined)
      ids.push("--node-id", pageElementForRead(workspace, screen, presentation, element));
    return lookAt(packagePath, args, ids, {
      page: screen.name,
      platform: presentation.platform ?? presentation.name,
      ...(element !== undefined ? { element } : {}),
    });
  }

  if (component !== undefined) {
    const { owner, set } = findComponent(product, component, { foundation, libraries });
    const owned = owner === product ? [] : ["--package-id", owner.manifest.packageId];
    const variantText = option(args, "--variant");
    const element = option(args, "--element");
    // Reuse limits travel with the name: a private or deprecated component
    // says so, with its replacement.
    const limits = {
      ...(set.visibility && set.visibility !== "public" ? { visibility: set.visibility } : {}),
      ...(set.deprecated ? { deprecated: set.deprecated } : {}),
    };
    // The whole component: every variant on one sheet, issues in all of them.
    if (variantText === undefined && element === undefined) {
      const target = { component: set.name, variants: set.variants.length, ...limits };
      if (as === "png" || as === "wireframe")
        return lookSheet(packagePath, args, workspace, {
          only: "components",
          componentSetIds: [set.id],
          allVariants: true,
        }, target);
      if (as === "issues")
        return lookIssues(packagePath, args, [{ ids: ["--component-id", set.id, ...owned, "--all"], where: set.name }], target);
    }
    const variant = findVariant(set, variantText);
    const label = variantLabel(set, variant);
    const ids = ["--component-id", set.id, ...owned, "--variant-id", variant.id];
    if (element !== undefined)
      ids.push("--node-id", componentElementForRead(workspace, owner, set, variant, element));
    const reply = await lookAt(packagePath, args, ids, {
      component: set.name,
      ...(variantText !== undefined || element !== undefined ? { variant: label } : { variants: set.variants.length }),
      ...(element !== undefined ? { element } : {}),
      ...limits,
    });
    // The whole component's spec: the main variant, then what each other
    // variant changes, with values and Tokens, for writing its code.
    if (as === "spec" && variantText === undefined && element === undefined && typeof reply.text === "string" && set.variants.length > 1)
      reply.text = `${reply.text}\n${variantDifferences(set, (reference) => [product, foundation, ...libraries].filter(Boolean).map((owner) => owner.domain.tokens.get(reference?.assetId)?.path).find(Boolean))}`;
    return reply;
  }

  if (token !== undefined || flag(args, "--tokens"))
    return lookTokens(packagePath, args, workspace, token);

  const sets = lookComponentSets(workspace);
  const screens = screensOf(product);

  if (flag(args, "--components")) {
    const target = { components: sets.length };
    if (as === "png" || as === "wireframe")
      return lookSheet(packagePath, args, workspace, {
        only: "components",
        componentSetIds: sets.map(({ set }) => set.id),
      }, target);
    if (as === "issues")
      return lookIssues(packagePath, args, sets.map(({ owner, set }) => ({
        ids: ["--component-id", set.id, ...(owner === product ? [] : ["--package-id", owner.manifest.packageId]), "--all"],
        where: set.name,
      })), target);
    return {
      target,
      as,
      text: sets.map(componentLine).join("\n") || "(no components)",
      nextOperations: lookAgain(args, "png"),
    };
  }

  if (flag(args, "--pages")) {
    const platform = option(args, "--platform");
    const versions = screens.flatMap((screen) => {
      if (platform === undefined) return [{ screen, presentation: findPresentation(screen) }];
      const presentation = screen.presentations.find((candidate) =>
        String(candidate.platform ?? candidate.name).toLowerCase() === platform.toLowerCase());
      return presentation ? [{ screen, presentation }] : [];
    });
    const target = { pages: versions.length };
    const idsOf = ({ screen, presentation }) => ["--screen-id", screen.id, "--presentation-id", presentation.id];
    const where = ({ screen, presentation }) => `${screen.name} (${presentation.platform ?? presentation.name})`;
    if (as === "issues")
      return lookIssues(packagePath, args, versions.map((version) => ({ ids: idsOf(version), where: where(version) })), target);
    if (as === "wireframe") {
      const parts = [];
      for (const version of versions) {
        const result = await designCommand(packagePath, ["view", packagePath, ...idsOf(version), "--format", "wireframe", ...lookPass(args)]);
        parts.push(`== ${where(version)} ==\n${result.wireframe}`);
      }
      const text = parts.join("\n\n");
      return { target, as, text, lineCount: text.split("\n").length, nextOperations: lookAgain(args, "issues") };
    }
    if (as === "png") {
      const output = option(args, "--output");
      const directory = output === undefined ? undefined : resolve(output);
      if (directory !== undefined) {
        try {
          await mkdir(directory, { recursive: true });
        } catch (error) {
          if (!["EEXIST", "ENOTDIR"].includes(error.code)) throw error;
          throw new SmallPenError("invalid_output_directory", "--pages --as png needs a directory for --output", { path: directory });
        }
      }
      const pass = withoutOptions(lookPass(args), [], ["--output"]);
      const items = [];
      for (const [index, version] of versions.entries()) {
        const file = directory === undefined
          ? artifactPath(`render-page-${index + 1}`, "png")
          : join(directory, `page-${String(index + 1).padStart(4, "0")}.png`);
        const result = await designCommand(packagePath, [
          "export", packagePath, ...idsOf(version), "--format", "png", "--output", file, ...pass,
        ], undefined, workspace);
        items.push({ page: where(version), output: result.output, width: result.width, height: result.height });
      }
      return { target, as, items, revision: product.revision, nextOperations: lookAgain(args, "issues") };
    }
    return {
      target,
      as,
      text: versions.flatMap(({ screen, presentation }) =>
        pageLines(screen, platform === undefined ? screen.presentations : [presentation])).join("\n") || "(no pages)",
      nextOperations: lookAgain(args, "wireframe"),
    };
  }

  // Nothing named: the whole package.
  const target = { package: product.manifest.name ?? product.manifest.packageId };
  if (as === "png" || as === "wireframe") return lookSheet(packagePath, args, workspace, undefined, target);
  if (as === "issues")
    return lookIssues(packagePath, args, [
      ...screens.map((screen) => ({ ids: ["--screen-id", screen.id, "--all"], where: screen.name })),
      ...sets.map(({ owner, set }) => ({
        ids: ["--component-id", set.id, ...(owner === product ? [] : ["--package-id", owner.manifest.packageId]), "--all"],
        where: set.name,
      })),
    ], target, packageNameIssues(workspace));
  const tokens = listEffectiveTokens(product, { foundation, libraries });
  const types = new Map();
  for (const item of tokens) types.set(item.token.type, (types.get(item.token.type) ?? 0) + 1);
  // Keep paths exactly as --theme accepts them. Offer one concrete alternate
  // alongside the default check without enumerating every combination.
  const { groups } = themeSettings(workspace);
  const themes = groups.map((group) =>
    group.options
      .map((name) => name === group.default ? `${name} (default)` : name)
      .join(", "));
  const alternate = groups.map((group) => {
    const path = group.options.find((name) => name !== group.default && name !== group.selected);
    // The same path can exist in both the product and its Foundation.
    return group.options.indexOf(path) === group.options.lastIndexOf(path) ? path : undefined;
  }).find(Boolean);
  const canvasLines = canvasLayout(product.manifest, product.entries, product.runtime).map((canvas) =>
    `${canvas.name} (${[...new Set(canvas.boards.map((board) => board.screenId))].length} pages, ${[...new Set(canvas.boards.map((board) => board.flow))].length} row${new Set(canvas.boards.map((board) => board.flow)).size === 1 ? "" : "s"})`);
  const lines = [
    `Themes: ${themes.join(" · ") || "none"}`,
    `Canvases: ${canvasLines.join(" · ") || "none"}`,
    `Tokens (${tokens.length}): ${[...types].map(([type, count]) => `${type} ${count}`).join(", ") || "none"}`,
    `Components (${sets.length}):`,
    ...sets.map((item) => `  ${componentLine(item)}`),
    `Pages (${screens.length}):`,
    ...screens.flatMap(screen => pageLines(screen, screen.presentations)).map((line) => `  ${line}`),
  ];
  return {
    target,
    as,
    text: lines.join("\n"),
    nextOperations: [
      { argv: ["view", packagePath, "--tokens", "--json"], operation: "smallpen.view" },
      { argv: ["view", packagePath, "--components", "--as", "png", "--json"], operation: "smallpen.view" },
      { argv: ["view", packagePath, "--pages", "--as", "issues", "--json"], operation: "smallpen.view" },
      ...(alternate && screens.length ? lookAgain([
        "view", packagePath, ...(screens.length === 1 ? ["--page", screens[0].name] : ["--pages"]), "--theme", alternate,
      ], "issues") : []),
    ],
  };
}
