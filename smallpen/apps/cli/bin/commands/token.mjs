import { isAbsolute, join, resolve } from "node:path";
import {
  listEffectiveTokens,
  listTokenDefinitions,
  listTokenThemes,
  SmallPenError,
  tokenCssDeclaration,
  tokenTypeOfName,
  tokenUseCounts,
} from "@smallpen/core";
import { isPackagePath } from "@smallpen/local-package";
import { themeSettings } from "../design-output.mjs";
import { relativeDestination, tokenArtifactDirectory } from "../result-files.mjs";
import { flag, option, options, pagination } from "../lib/args.mjs";
import { packageOwners } from "../lib/design-helpers.mjs";
import { pageItems, writeAtomic } from "../lib/output.mjs";
import {
  optionValuesFor,
  readableWorkspace,
  tokenUnder,
  tokenWorkspace,
  workspaceRevisions,
} from "../lib/workspace.mjs";

// Localized labels follow the environment unless --locale is given: any
// zh* locale selects the Chinese labels, everything else English.
function defaultLocale() {
  const source =
    process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "";
  return /^zh/i.test(source) ? "zh-TW" : "en";
}

function tokenLabels(locale) {
  return /^zh/i.test(locale)
    ? { context: "設計狀態", items: "有效設計變數" }
    : { context: "Design Context", items: "Effective Tokens" };
}

// The token themes a read can select with --theme, and which are active.
function themeSummary(product, foundation) {
  return listTokenThemes(product, foundation).map(
    ({ active, id, owner, packageId, path }) => ({
      active,
      id,
      owner,
      packageId,
      path,
    }),
  );
}

// token export: resolved values as JSON, one file per option of a theme
// group, or one file under the call's selected options and project defaults.
// Nested JSON groups tokens.css names by their type prefix
// (color-on-brand -> color: { "on-brand": ... }); other names nest by dots.
function nestTokens(items) {
  const root = {};
  for (const { token, value } of items) {
    const typed = tokenTypeOfName(token.path);
    const parts = typed ? [typed.prefix.slice(0, -1), typed.rest] : token.path.split(".");
    let at = root;
    for (const part of parts.slice(0, -1)) at = at[part] ??= {};
    at[parts.at(-1)] = value;
  }
  return root;
}

export async function tokenExportCommand(packagePath, args) {
  const type = option(args, "--type");
  const prefix = option(args, "--token");
  const by = option(args, "--by");
  const format = option(args, "--format") ?? "json";
  const base = await tokenWorkspace(packagePath, args);
  // Without --by, one file of the values under the call's theme options.
  let versions = [{ name: "tokens", themes: [] }];
  if (by !== undefined) {
    const groups = themeSettings(base).groups;
    const group = groups.find(({ name }) => name.toLowerCase() === by.toLowerCase());
    if (!group)
      throw new SmallPenError("unknown_token_theme_group", `No theme group ${by}`, {
        groups: groups.map(({ name }) => name),
      });
    versions = group.options.map((path) => ({ name: path.slice(group.name.length + 1), themes: [path] }));
  }
  // Other groups keep the call's --theme choices or their defaults.
  const kept = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--theme") {
      const value = args[index + 1];
      index += 1;
      if (by !== undefined && value.split("/")[0].toLowerCase() === by.toLowerCase()) continue;
      kept.push("--theme", value);
    }
  }
  const output = option(args, "--output");
  const directory = output === undefined ? tokenArtifactDirectory() : resolve(output);
  const targets = versions.map(version => ({
    ...version,
    file: join(directory, `${version.name.replace(/[^\w.-]+/g, "-")}.${format === "css" ? "css" : "json"}`),
  }));
  if (output !== undefined) {
    const sources = packageOwners(base).map(owner => owner.locator).filter(path => path && isAbsolute(path));
    for (const { file } of targets) {
      if (sources.some(source => isPackagePath(relativeDestination(source, file) ?? "")))
        throw new SmallPenError("token_output_inside_package", "Token export would write a source package file. Choose a different output directory.", { file });
    }
  }
  const files = [];
  for (const version of targets) {
    const workspace = await tokenWorkspace(packagePath, [
      args[0],
      packagePath,
      ...kept,
      ...version.themes.flatMap((theme) => ["--theme", theme]),
    ]);
    const items = listEffectiveTokens(workspace.product, {
      foundation: workspace.foundation,
      libraries: workspace.libraries,
    })
      .filter((item) => !type || item.token.type === type)
      .filter((item) => !prefix || tokenUnder(item.token.path, prefix))
      .sort((left, right) => left.token.path.localeCompare(right.token.path, "en", { numeric: true }));
    let text;
    if (format === "css") {
      // As tokens.css defines them under these options: :root's value, then
      // each selected option's; an alias stays var(--name).
      const selected = new Set(themeSettings(workspace).selection.themes);
      const written = new Map();
      for (const definition of listTokenDefinitions(workspace.product))
        if (!definition.group || selected.has(`${definition.group}/${definition.option}`))
          written.set(definition.token.name, definition.token);
      const kept = new Set(items.map((item) => item.token.path));
      const lines = [...written.values()].filter((token) => kept.has(token.name)).map((token) => tokenCssDeclaration(token.name, token.type, token.value));
      text = `:root {\n${lines.join("\n")}\n}\n`;
    } else text = `${JSON.stringify(format === "flat" ? Object.fromEntries(items.map((item) => [item.token.path, item.value])) : nestTokens(items), null, 2)}\n`;
    const file = await writeAtomic(version.file, text, { preserveMode: output !== undefined });
    files.push({ ...(version.themes[0] ? { option: version.themes[0] } : {}), file, tokens: items.length });
  }
  return {
    format,
    ...(by !== undefined ? { by } : {}),
    // The other groups' options every file was resolved under; --by's
    // group has one file per option.
    themes: themeSettings(base).selection.themes.filter((theme) => by === undefined || theme.split("/")[0].toLowerCase() !== by.toLowerCase()),
    directory,
    files,
    revision: base.product.revision,
  };
}

// A Token by name, or every Token under a name: --token radius matches
// radius-base as tokens.css names it (--radius-base).
function tokenNamed(path, wanted) {
  if (wanted === undefined) return true;
  const name = String(wanted).trim().replace(/^\{|\}$/g, "").replace(/^var\(--|\)$/g, "").replace(/^--/, "");
  return tokenUnder(String(path), name);
}

export async function tokenListCommand(packagePath, args) {
  if (flag(args, "--definitions")) {
    if (options(args, "--theme").length) {
      throw new SmallPenError(
        "conflicting_token_read_options",
        "--definitions reads stored values in all options; use --theme with effective tokens instead",
      );
    }
    const { product, foundation, libraries } =
      await readableWorkspace(packagePath);
    const snapshots = [foundation, ...libraries, product].filter(
      (item, index, all) =>
        item &&
        all.findIndex(
          (other) => other?.manifest.packageId === item.manifest.packageId,
        ) === index,
    );
    const group = option(args, "--group");
    const all = snapshots.flatMap((snapshot) =>
      listTokenDefinitions(snapshot, { group }),
    ).filter((item) => tokenNamed(item.token?.path ?? item.token?.name, option(args, "--token")));
    // Each definition as tokens.css writes it: its block and its value,
    // an alias as var(--name).
    const asWritten = (item) => {
      const { description, name, type, value } = item.token ?? {};
      const alias = typeof value === "string" ? /^\{([^}]+)\}$/.exec(value) : null;
      return {
        block: item.group ? `:root[data-${item.group}="${item.option}"]` : ":root",
        token: { name, type, value: alias ? `var(--${alias[1]})` : value, ...(description ? { description } : {}) },
      };
    };
    const page = pageItems(all.map(asWritten), pagination(args));
    return {
      mode: "definitions",
      items:
        flag(args, "--full") &&
        !args.includes("--limit") &&
        !args.includes("--offset")
          ? all.map(asWritten)
          : page.items,
      page: page.page,
      packageId: product.manifest.packageId,
      ...workspaceRevisions(product, foundation, libraries),
      // Tokens change in tokens.css; the classes that use them are listed here.
      nextOperations: [
        {
          operation: "smallpen.help",
          argv: ["help", "rules", "classes", "--json"],
        },
      ],
    };
  }
  if (option(args, "--group") !== undefined)
    throw new SmallPenError(
      "conflicting_token_read_options",
      "--group requires --definitions; effective token reads use --theme",
    );
  const workspace = await tokenWorkspace(packagePath, args);
  const { foundation, libraries, product } = workspace;
  const context = {};
  const requestedType = option(args, "--type");
  // How often pages and components use each Token, by name.
  const uses = tokenUseCounts(Object.values(product.entries));
  const all = listEffectiveTokens(product, {
    context,
    foundation,
    libraries,
  }).filter((item) => (!requestedType || item.token.type === requestedType) && tokenNamed(item.token.path, option(args, "--token")) &&
    (!flag(args, "--unused") || (uses.get(item.token.path) ?? 0) === 0));
  const page = pageItems(all, pagination(args));
  const paginated =
    !flag(args, "--full") ||
    args.includes("--limit") ||
    args.includes("--offset");
  // Each row also lists the values it takes under other theme options,
  // so one read shows the whole matrix.
  const optionValues = optionValuesFor(workspace, page.items, context);
  return {
    context,
    items: flag(args, "--full")
      ? paginated
        ? page.items
        : all
      : page.items.map((item) => ({
          ...(Object.keys(item.target ?? {}).length ? { target: item.target } : {}),
          token: {
            id: item.token.id,
            path: item.token.path,
            type: item.token.type,
          },
          value: item.value,
          ...(optionValues.has(item.token.path)
            ? { values: optionValues.get(item.token.path) }
            : {}),
          uses: uses.get(item.token.path) ?? 0,
        })),
    ...(paginated ? { page: page.page } : {}),
    labels: tokenLabels(option(args, "--locale") ?? defaultLocale()),
    packageId: product.manifest.packageId,
    themes: themeSummary(product, foundation),
    ...workspaceRevisions(product, foundation, libraries),
  };
}
