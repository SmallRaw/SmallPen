import { canonicalJSON, packageFormatWarnings, SmallPenError } from "@smallpen/core";
import { resolveWorkspace } from "@smallpen/local-package";
import { themeSettings } from "../design-output.mjs";
import { artifactPath } from "../result-files.mjs";
import { runValidationJobs } from "../validation-runner.mjs";
import { designSelector, flag, lookPass, option, pagination } from "./args.mjs";
import { designForCommand } from "./design.mjs";
import { pageItems, previewNote, terminalProgress, writeAtomic } from "./output.mjs";
import {
  nameTargetArgs,
  packageNameIssues,
  selectionNames,
  tokenWorkspace,
  validationLabel,
  workspaceRevisions,
  workspaceStaleInstances,
} from "./workspace.mjs";

async function validationJobs(workspace, args) {
  if (!flag(args, "--all")) {
    const design = await designForCommand(workspace, args);
    return [{ design, selection: design.selection }];
  }
  const componentId = option(args, "--component-id"),
    screenId = option(args, "--screen-id");
  if (!componentId && !screenId)
    throw new SmallPenError(
      "missing_check_target",
      "--all requires one --component-id or one --screen-id; it never checks the whole project",
    );
  if (componentId) {
    const first = await designForCommand(workspace, args);
    const owner = [
      workspace.product,
      workspace.foundation,
      ...(workspace.libraries ?? []),
    ].find(
      (snapshot) => snapshot?.manifest.packageId === first.selection.packageId,
    );
    return owner.domain.componentSets.get(componentId).variants.map((variant) =>
      ({ selector: designSelector(args),
        target: { componentId, packageId: first.selection.packageId, variantId: variant.id },
        selection: { componentId, packageId: first.selection.packageId, variantId: variant.id } }),
    );
  }
  const screen = workspace.product.manifest.entries.screens
    .map((entry) => workspace.product.entries[entry])
    .find((screen) => screen.id === screenId);
  if (!screen)
    throw new SmallPenError("missing_screen", `No Screen ${screenId}`);
  return screen.presentations.map((presentation) =>
    ({ selector: { ...designSelector(args), screenId, presentationId: presentation.id },
      selection: { screenId, presentationId: presentation.id } }),
  );
}

// The rendering checks (text fit, bounds, overlaps, contrast) of the
// selected pages and components, as check --render reports them. Targets are
// named the way view names them.
export async function renderReport(packagePath, args, { unpaged = false } = {}) {
  const targets = await nameTargetArgs(packagePath, args, { every: true });
  const validateArgs = [...args, ...targets];
  // A named page or component reads like the whole-package report;
  // --full keeps every stored check.
  const named = !flag(args, "--full") &&
    (option(args, "--page") !== undefined || option(args, "--component") !== undefined);
  const report = await validateCommand(packagePath, validateArgs, { named, unpaged });
  // Sizes the preview cannot compute: one note, not one issue each.
  const limits = (report.issues ?? []).filter((issue) => issue.code === "layout_projection_partial");
  if (limits.length && !flag(args, "--full")) {
    report.issues = report.issues.filter((issue) => issue.code !== "layout_projection_partial");
    report.issueCount = (report.issueCount ?? limits.length) - limits.length;
    if (!report.issueCount) report.visualStatus = "no-issues-found";
    report.previewNote = previewNote(limits.length);
  }
  return report;
}

// Nothing named: every page in every version and every component in every
// variant, as view --as issues checks them. A target that cannot be drawn
// (a broken reference) makes the package invalid and says where.
// The whole package, or one named page or component (`only`), in one short
// report by name.
async function validateWholePackage(packagePath, args, workspace, resolution, { only, extraIssues = [], unpaged = false } = {}) {
  const { product } = workspace;
  const pass = lookPass(args).filter((item) => item !== "--full");
  const targets = only ?? [
    ...product.manifest.entries.screens.map((entry) => product.entries[entry])
      .map((screen) => ({ ids: ["--screen-id", screen.id, "--all"], where: screen.name })),
    ...[...product.domain.componentSets.values()]
      .map((set) => ({ ids: ["--component-id", set.id, "--all"], where: set.name })),
  ];
  const targetLabel = (selection = {}) => validationLabel(workspace, selection);
  const issues = [], checked = [], skipped = [], hints = [];
  let unreadable = 0;
  const jobs = [];
  for (const target of targets) {
    try {
      jobs.push(...await validationJobs(workspace, ["validate", packagePath, ...target.ids, ...pass]));
    } catch (error) {
      unreadable += 1;
      issues.push({ target: target.where, code: error.code ?? "unreadable_target", severity: "error", check: "read", message: error.message });
    }
  }
  const outcome = await runChecks(workspace, jobs, args);
  for (const result of outcome.results) {
    const report = validationResult(result);
    for (const issue of report.issues ?? []) {
      const { target: _target, ...rest } = issue;
      issues.push({ target: validationLabel(workspace, report.selection), ...rest });
    }
    if (result.report) checked.push(report.selection);
    skipped.push(...(report.coverage?.skipped ?? []).map(skip => ({ ...skip, target: report.selection, label: validationLabel(workspace, report.selection) })));
    for (const hint of report.hints ?? [])
      if (!hints.some(other => JSON.stringify(other) === JSON.stringify(hint))) hints.push(hint);
  }
  // Layout limits belong to the tool, with full diagnostics kept separately
  // from design issues and every skipped layout check counted in coverage.
  const limits = issues.filter((issue) => issue.code === "layout_projection_partial");
  const notChecked = skipped.filter((skip) => skip.check !== "visual-intent");
  const full = flag(args, "--full");
  const found = [...extraIssues, ...(only ? [] : packageNameIssues(workspace)), ...issues.filter((issue) => issue.code !== "layout_projection_partial")];
  const design = full ? found : foldFontFallbacks(found).map(publicIssue);
  const page = pageItems(design, pagination(args));
  return {
    packageId: product.manifest.packageId,
    ...workspaceRevisions(product, workspace.foundation, workspace.libraries),
    status: outcome.interrupted ? "interrupted" : outcome.results.some(result => result.error) ? "partial" : unreadable ? "invalid" : "valid",
    dataStatus: unreadable ? "invalid" : "valid",
    visualStatus: design.length ? "issues" : outcome.interrupted ? "partial" : "no-issues-found",
    issueCount: design.length,
    issues: full || unpaged ? design : page.items,
    ...(full || unpaged ? {} : { page: page.page }),
    ...(limits.length
      ? { previewNote: previewNote(limits.length) }
      : {}),
    ...(full && limits.length ? { diagnostics: limits } : {}),
    // The theme options every target was checked under.
    selection: { themes: themeSettings(workspace).selection.themes },
    coverage: {
      // Every target drawn and every check run on it.
      complete: unreadable === 0 && notChecked.length === 0 && !outcome.interrupted,
      ...executionCoverage(outcome),
      targetCount: checked.length,
      // By name, short: "Home (desktop)", "Button (Style=primary)".
      // Pages by version; components as one line each unless --full.
      targets: full ? checked.map(targetLabel) : Object.entries(checked.reduce((groups, selection) => {
        const named = selectionNames(workspace, selection);
        const key = named.component && !named.element ? `component:${named.component}` : targetLabel(selection);
        (groups[key] ??= []).push(selection);
        return groups;
      }, {})).map(([key, list]) => key.startsWith("component:") && list.length > 1
        ? `${key.slice(10)} (${list.length} variants)` : targetLabel(list[0])),
      skippedCount: notChecked.length,
      // One line per kind of check the tool could not run, with where.
      skipped: Object.values(notChecked.reduce((groups, skip) => {
        const code = skip.code ?? skip.check ?? "skipped";
        const group = (groups[code] ??= { code, check: skip.check, count: 0, reason: skip.reason ?? skip.message, where: [], ...(full ? { details: [] } : {}) });
        group.count += 1;
        if (full) {
          const { label, target: _target, ...detail } = skip;
          group.details.push({ target: label, ...detail });
        }
        const where = skip.element ? `${skip.label} / ${skip.element}` : skip.label;
        if (!group.where.includes(where)) group.where.push(where);
        return groups;
      }, {})).map((group) => ({
        ...group,
        where: full ? group.where : group.where.slice(0, 3),
        ...(!full && group.where.length > 3 ? { moreWhere: group.where.length - 3 } : {}),
      })),
    },
    ...(hints.length ? { hints } : {}),
    // Checks prove geometry, text fit and contrast, not taste.
    note: "Automated checks cannot prove a design looks right; look at the PNG of the combinations that matter.",
    warnings: [
      ...(resolution.warnings ?? []),
      ...[resolution.workspace?.foundation, resolution.workspace?.product].filter(Boolean).flatMap(packageFormatWarnings),
    ],
  };
}

// A missing font or weight is one problem, not one per text: every text
// that asks for it is drawn and measured with what the App has instead.
function foldFontFallbacks(issues) {
  const fonts = new Map();
  const weights = new Map();
  const rest = [];
  for (const issue of issues) {
    if (issue.code === "font_weight_substituted") {
      const key = `${issue.family}\0${issue.requestedWeight}\0${issue.drawnWeight}`;
      const group = weights.get(key) ?? { issue, texts: 0, targets: new Set(), examples: [] };
      group.texts += 1;
      group.targets.add(issue.target);
      const example = [issue.target, issue.where].filter(Boolean).join(": ");
      if (group.examples.length < 3 && !group.examples.includes(example)) group.examples.push(example);
      weights.set(key, group);
      continue;
    }
    if (issue.code !== "font_render_fallback") {
      rest.push(issue);
      continue;
    }
    const font = issue.requestedFont ?? issue.details?.requestedFont ?? "A font";
    const group = fonts.get(font) ?? { texts: 0, targets: new Set(), examples: [], available: issue.availableFonts ?? ["Source Sans Pro (bundled)"] };
    group.texts += 1;
    group.targets.add(issue.target);
    const example = [issue.target, issue.where].filter(Boolean).join(": ");
    if (group.examples.length < 3 && !group.examples.includes(example)) group.examples.push(example);
    fonts.set(font, group);
  }
  const folded = [...fonts].map(([font, group]) => ({
    code: "font_render_fallback",
    severity: "warning",
    requestedFont: font,
    texts: group.texts,
    targets: group.targets.size,
    examples: group.examples,
    message: `${font} is not available, so ${group.texts} text${group.texts === 1 ? "" : "s"} in ${group.targets.size} page version${group.targets.size === 1 ? "" : "s"} and variant${group.targets.size === 1 ? "" : "s"} are drawn and measured with Source Sans Pro (text fit is checked with it). Put a ${font} TTF, OTF or WOFF file in assets/fonts/ and declare it with @font-face in tokens.css, or use an available font: ${group.available.join(", ")}.`,
    nextOperations: [{ operation: "smallpen.help", argv: ["help", "rules", "format"] }],
  }));
  const weightIssues = [...weights.values()].map(({ issue, texts, targets, examples }) => ({
    code: "font_weight_substituted",
    severity: "warning",
    family: issue.family,
    requestedWeight: issue.requestedWeight,
    drawnWeight: issue.drawnWeight,
    texts,
    targets: targets.size,
    examples,
    message: `${issue.family} has no ${issue.requestedWeight} weight, so ${texts} text${texts === 1 ? " is" : "s are"} drawn at ${issue.drawnWeight}; use a weight the font has, or add the ${issue.requestedWeight} file in assets/fonts/ with @font-face.`,
  }));
  return [...folded, ...weightIssues, ...rest];
}

// Issues read by name: element ids stay inside the tool.
function publicIssue(issue) {
  const { path: _path, nodeId: _nodeId, nodeIds: _nodeIds, ...rest } = issue;
  return rest;
}

async function runChecks(workspace, jobs, args) {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const outcome = await runValidationJobs(workspace, jobs.map(job => ({
      ...job, label: validationLabel(workspace, job.selection),
    })), {
      timeoutMs: Number(option(args, "--target-timeout") ?? 30_000),
      signal: controller.signal,
      progress: terminalProgress("checking"),
    });
    if (outcome.interrupted) process.exitCode = 130;
    return outcome;
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}

function executionCoverage(outcome) {
  return {
    totalTargetCount: outcome.total,
    completedTargetCount: outcome.results.length,
    failedTargetCount: outcome.results.filter(result => result.error).length,
    remainingCount: outcome.remaining.length,
    remaining: outcome.remaining,
    interrupted: outcome.interrupted,
  };
}

function validationResult({ job, report, error }) {
  return report ?? {
    selection: job.selection,
    issues: [{ ...error, severity: "error", check: "execution" }],
    coverage: { complete: false, nodeCount: 0, visibleNodeCount: 0, checks: [],
      skipped: [{ check: "native-layout", reason: error.message, code: error.code, target: job.selection }] },
  };
}

// Every check of the selected targets, untruncated.
async function validateTargets(workspace, args) {
  const outcome = await runChecks(workspace, await validationJobs(workspace, args), args);
  const reports = outcome.results.map(validationResult);
  const empty = { issues: [], coverage: { complete: false, checks: [], skipped: [], nodeCount: 0, visibleNodeCount: 0 } };
  const all = flag(args, "--all");
  const visual = {
    ...(reports[0] ?? empty),
    ...(outcome.interrupted ? { status: "interrupted", visualStatus: "partial" }
      : outcome.results.some(result => result.error) ? { status: "partial", visualStatus: "partial" } : {}),
    ...(reports.some((report) => report.hints?.length) ? { hints: reports.flatMap((report) => report.hints ?? []) } : {}),
    issues: reports.flatMap((report) =>
      report.issues.map((issue) =>
        all ? { ...issue, target: report.selection } : issue,
      ),
    ),
    coverage: {
      ...(reports[0]?.coverage ?? empty.coverage),
      ...executionCoverage(outcome),
      complete: !outcome.interrupted && reports.every(report => report.coverage.complete),
      targets: reports.map((report) => ({ ...selectionNames(workspace, report.selection), ...report.selection })),
      targetCount: reports.length,
      nodeCount: reports.reduce(
        (count, report) => count + report.coverage.nodeCount,
        0,
      ),
      visibleNodeCount: reports.reduce(
        (count, report) => count + report.coverage.visibleNodeCount,
        0,
      ),
      ...(reports.some(
        (report) => report.coverage.connectionCount !== undefined,
      )
        ? {
            connectionCount: reports.reduce(
              (count, report) =>
                count + (report.coverage.connectionCount ?? 0),
              0,
            ),
          }
        : {}),
      skipped: reports.flatMap((report) =>
        report.coverage.skipped.map((skip) =>
          all ? { ...skip, target: report.selection } : skip,
        ),
      ),
    },
  };
  visual.issueCount = visual.issues.length;
  visual.interactionIssueCount = visual.issues.filter(
    (issue) => issue.check === "prototype-connections",
  ).length;
  visual.interactionStatus = !visual.coverage.checks.includes(
    "prototype-connections",
  )
    ? "not-checked"
    : visual.interactionIssueCount
      ? "issues"
      : "no-issues-found";
  if (all) {
    visual.selection = {
      ...themeSettings(workspace).selection,
      all: true,
      ...(option(args, "--component-id")
        ? {
            componentId: option(args, "--component-id"),
            packageId: reports[0]?.selection.packageId,
          }
        : { screenId: option(args, "--screen-id") }),
    };
  }
  return visual;
}

export async function validateCommand(packagePath, args, { named = false, targets, extraIssues, unpaged = false } = {}) {
  if (
    flag(args, "--all") &&
    !option(args, "--component-id") &&
    !option(args, "--screen-id")
  )
    throw new SmallPenError(
      "missing_check_target",
      "--all requires one --component-id or one --screen-id",
    );
  const resolution = await resolveWorkspace(packagePath);
  const staleInstances = workspaceStaleInstances(resolution);
  if (resolution.status === "repair") {
    throw new SmallPenError(
      "repair_required",
      "SmallPen workspace requires Repair",
      {
        conflicts: resolution.conflicts,
        ...(staleInstances.length > 0 ? { staleInstances } : {}),
        nextOperations: [
          { args: { packagePath }, operation: "smallpen.repair" },
        ],
      },
    );
  }
  if (staleInstances.length > 0) {
    throw new SmallPenError(
      "stale_instance_variant",
      `${staleInstances.length} Instance(s) select a variant their Component Set no longer has. ` +
        `${staleInstances[0].message}. Fix: ${staleInstances[0].fix}`,
      { instances: staleInstances },
    );
  }
  const workspace = await tokenWorkspace(packagePath, args);
  if (targets) return validateWholePackage(packagePath, args, workspace, resolution, { only: targets, extraIssues, unpaged });
  const targeted = [
    "--screen-id",
    "--presentation-id",
    "--component-id",
    "--node-id",
  ].some((arg) => flag(args, arg));
  if (!targeted) return validateWholePackage(packagePath, args, workspace, resolution, { unpaged });
  if (named) {
    const ids = ["--screen-id", "--presentation-id", "--component-id", "--package-id", "--variant-id", "--node-id"]
      .flatMap((name) => (option(args, name) !== undefined ? [name, option(args, name)] : []));
    const where = option(args, "--page") ?? option(args, "--component");
    return validateWholePackage(packagePath, args, workspace, resolution, {
      only: [{ ids: [...ids, ...(flag(args, "--all") ? ["--all"] : [])], where }],
      unpaged,
    });
  }
  let visual = await validateTargets(workspace, args);
  const report = {
    packageId: workspace.product.manifest.packageId,
    ...workspaceRevisions(
      workspace.product,
      workspace.foundation,
      workspace.libraries,
    ),
    ...visual,
  };
  if (!unpaged && (
    visual.issues.length > 20 ||
    visual.coverage.skipped.length > 10 ||
    visual.coverage.targets.length > 20
  )) {
    const json = canonicalJSON(report);
    visual.reportPath = await writeAtomic(
      artifactPath("validation", "json"),
      json,
    );
  }
  visual.coverage = {
    ...visual.coverage,
    targets: unpaged ? visual.coverage.targets : visual.coverage.targets.slice(0, 20),
    skippedCount: visual.coverage.skipped.length,
    skipped: unpaged ? visual.coverage.skipped : visual.coverage.skipped.slice(0, 10),
  };
  const page = pageItems(visual.issues, pagination(args));
  visual = {
    ...visual,
    issues: unpaged || flag(args, "--full") ? visual.issues : page.items,
    page: page.page,
  };
  return {
    foundationRevision: resolution.workspace.foundation?.revision,
    packageId: resolution.workspace.product.manifest.packageId,
    revision: resolution.workspace.product.revision,
    status: "valid",
    dataStatus: "valid",
    visualStatus: visual.issueCount ? "issues" : "no-issues-found",
    interactionStatus: visual.interactionStatus ?? "not-checked",
    ...visual,
    warnings: [
      ...(resolution.warnings ?? []),
      ...[resolution.workspace.foundation, resolution.workspace.product]
        .filter(Boolean)
        .flatMap(packageFormatWarnings),
    ],
  };
}
