import { findComponent, SmallPenError } from "@smallpen/core";
import { exportHtmlReview } from "@smallpen/local-package";
import { selectedDesign } from "../design-output.mjs";
import { renderHtmlReviewPage } from "../html-render.mjs";
import { flag, numberOption, option } from "../lib/args.mjs";
import { designCommand, sheetDesign } from "../lib/design.mjs";
import { terminalProgress } from "../lib/output.mjs";
import { findLocatedComponent, nameTargetArgs, storedNodesOf, tokenWorkspace } from "../lib/workspace.mjs";
import { draftArgs, withDraft } from "./check.mjs";

async function htmlExportCommand(packagePath, args) {
  const unsupported = ["--component", "--variant", "--element", "--design-system", "--base64", "--evidence", "--locale"]
    .filter(name => args.includes(name));
  if (unsupported.length)
    throw new SmallPenError("unsupported_html_export_option", "HTML exports whole page versions; remove incompatible selectors/output flags", { options: unsupported });
  const workspace = await tokenWorkspace(packagePath, args);
  const scale = numberOption(args, "--scale") ?? 1;
  return exportHtmlReview(workspace, {
    output: option(args, "--output"), page: option(args, "--page"),
    canvas: option(args, "--canvas"), platform: option(args, "--platform"), scale,
    progress: terminalProgress("exporting"),
  }, async target => {
    const design = selectedDesign(workspace, {
      screenId: target.screenId, presentationId: target.presentationId,
    });
    return renderHtmlReviewPage(workspace, design, {
      scale, stored: storedNodesOf(workspace, design.selection),
    });
  });
}

// export names its target as view does; the engines take the IDs those
// names stand for. Undefined when a draft failed its check (already printed).
export async function exportCommand(packagePath, args) {
  // --draft: a page kept outside the package, drawn for review.
  let draft;
  if (option(args, "--draft") !== undefined) {
    const prepared = await draftArgs(packagePath, args);
    if (prepared.stop) return undefined;
    ({ draft, args } = prepared);
  }
  if (option(args, "--format") === "html")
    return withDraft(await htmlExportCommand(packagePath, args), draft);
  if (args.includes("--canvas"))
    throw new SmallPenError("unsupported_canvas_export_format", "--canvas exports an HTML review; use --format html, or view --canvas for other canvas outputs");
  const namedTargets = await nameTargetArgs(packagePath, args);
  // A whole component has the same visual scope as view. Explicit variants,
  // elements and low-level ID targets keep their native definition exports.
  if (option(args, "--component") !== undefined &&
      option(args, "--variant") === undefined && option(args, "--element") === undefined &&
      ["png", "wireframe"].includes(option(args, "--format") ?? "wireframe")) {
    const workspace = await tokenWorkspace(packagePath, args);
    if (!findLocatedComponent(workspace, option(args, "--component"))) {
      const { set } = findComponent(workspace.product, option(args, "--component"), workspace);
      if (set.variants.length > 1) {
        const design = await sheetDesign(args, workspace, {
          only: "components", componentSetIds: [set.id], allVariants: true,
        }, {
          component: set.name, variants: set.variants.length,
          ...(set.visibility && set.visibility !== "public" ? { visibility: set.visibility } : {}),
          ...(set.deprecated ? { deprecated: set.deprecated } : {}),
        });
        if (flag(args, "--evidence") && option(args, "--format") !== "png")
          throw new SmallPenError("missing_png_format", "--evidence requires --format png");
        return designCommand(packagePath, args, design, workspace);
      }
    }
  }
  args = [...args, ...namedTargets];
  if (flag(args, "--evidence")) {
    if (option(args, "--format") !== "png")
      throw new SmallPenError("missing_png_format", "--evidence requires --format png");
    return withDraft(await designCommand(packagePath, args), draft);
  }
  if (option(args, "--format") !== "png" && flag(args, "--base64"))
    throw new SmallPenError("missing_png_format", "--base64 requires --format png");
  // Say what was exported, by the names the caller gave.
  const target = Object.fromEntries(
    [["page", "--page"], ["platform", "--platform"], ["component", "--component"], ["variant", "--variant"], ["element", "--element"]]
      .map(([key, name]) => [key, option(args, name)])
      .filter(([, value]) => value !== undefined),
  );
  if (flag(args, "--design-system")) target.designSystem = true;
  const exported = await designCommand(packagePath, args);
  return withDraft(Object.keys(target).length ? { target, ...exported } : exported, draft);
}
