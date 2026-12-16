// One definition drives command schemas, help, argument validation and errors.
import { SMALLPEN_FORMAT_CAPABILITIES, SmallPenError, suggestField } from "@smallpen/core";

const parameter = (option, type, description, extra = {}) => ({ option, type, description, required: false, repeatable: false, ...extra });
const flag = (option, description) => parameter(option, "boolean", description, { default: false });
const path = (option, description) => parameter(option, "path", description);
const integer = (option, description, extra = {}) => parameter(option, "integer", description, { minimum: 0, maximum: Number.MAX_SAFE_INTEGER, ...extra });
const schemaNext = (command) => [{ argv: ["schema", "command", command, "--json"], operation: "smallpen.schema" }];

const PARAMETERS = {
  targetTimeout: integer("--target-timeout", "Maximum milliseconds per validation target, including native layout; interruption returns partial coverage", { minimum: 1, maximum: 600_000, default: 30_000 }),
  stdout: flag("--stdout", "Print large results to stdout instead of saving a temporary result file"),
  base64: flag("--base64", "Include inline image bytes; disables the small reply budget"),
  evidence: flag("--evidence", "Export PNG, specification, wireframe and JSON evidence from one native layout; requires --format png"),
  unused: flag("--unused", "Only Tokens no page or component uses (they may still be meant for code)"),
  definitions: flag("--definitions", "Read stored Token definitions in all option Sets, without resolving a theme combination"),
  group: parameter("--group", "string", "Only Tokens that take values in this theme group (Brand); requires --definitions"),
  page: parameter("--page", "string", "Page name"),
  draft: parameter("--draft", "string", "A page file kept outside the package (- reads it from standard input), drawn with the package's Tokens and components for review; nothing is written to the package"),
  draftName: parameter("--draft-name", "string", "Unused page name for --draft - (stdin only). Default Draft. A file draft uses its file name"),
  by: parameter("--by", "string", "Theme group: one file per option, for example Language"),
  tokenFormat: parameter("--format", "string", "json (nested by name, numbers in px), flat (one key per Token name) or css (custom properties as tokens.css writes them: aliases as var(--name), units kept)", { values: ["json", "flat", "css"], errorCode: "unknown_token_format" }),
  since: parameter("--since", "string", "A revision you saw; every read and write reports one"),
  canvas: parameter("--canvas", "string", "Canvas name"),
  as: parameter("--as", "string", "Three design outputs: spec for implementation and sources; wireframe for structure; png for appearance. text (default) navigates; issues checks. Compare layout.hash", { values: ["text", "wireframe", "png", "issues", "spec"], errorCode: "unknown_view_as" }),
  component: parameter("--component", "string", "Component name"),
  variant: parameter("--variant", "string", 'One variant, as in props: "Style: secondary; Size: sm" (or just "secondary")'),
  element: parameter("--element", "string", 'Element name, or "Parent / Element" when the name repeats; view/export also accept the actual root name'),
  platform: parameter("--platform", "string", "Page version: desktop, mobile, ..."),
  token: parameter("--token", "string", "Token name or prefix, for example color or color.brand"),
  allTokens: flag("--tokens", "Every Token"),
  allComponents: flag("--components", "Every component"),
  allPages: flag("--pages", "Every page"),
  full: flag("--full", "Expand selected data; large results still use files. --stdout opts into large stdout. View nodes honor explicit pagination"),
  help: flag("--help", "Print this command's help"),
  json: flag("--json", "Machine-readable output with stable keys"),
  limit: integer("--limit", "Maximum items in this page", { default: 20, maximum: 100 }),
  locale: parameter("--locale", "string", "Label locale; stable JSON keys stay English", { defaultFrom: "LC_ALL, LC_MESSAGES, LANG, then English" }),
  name: parameter("--name", "string", "Display name"),
  offset: integer("--offset", "First item index in this page", { default: 0 }),
  output: path("--output", "Output artifact path; image commands otherwise return temporary file paths"),
  revert: flag("--revert", "Put the files check rejects back to the last accepted version (new files are removed)"),
  file: parameter("--file", "string", "With --revert: revert only this package file (repeatable), such as pages/Tasks/Board.html", { repeatable: true }),
  render: flag("--render", "Also lay out and draw the pages and components and check text fit, bounds, overlaps and contrast"),
  allThemes: flag("--all-themes", "With --render: check under every combination of theme options, not only the defaults"),
  scale: parameter("--scale", "number", "Raster scale within (0, 8]", { default: 1, exclusiveMinimum: 0, maximum: 8, errorCode: "invalid_render_scale" }),
  theme: parameter("--theme", "string", "Copy GROUP/NAME from view PACKAGE, e.g. --theme color/dark. Choose one option per group per call", { repeatable: true, defaultFrom: "project group defaults (data-GROUP on index.html's <html>); --theme overrides named groups for this call; independent of App active selection" }),
  type: parameter("--type", "string", "Token type filter", { values: SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.tokenTypes, errorCode: "invalid_token_type" }),
  artifactFormat: parameter("--format", "string", "spec implements and traces sources; wireframe shows structure; png reviews appearance; html exports an offline page review; text is a navigation outline", { default: "wireframe", values: ["text", "spec", "wireframe", "png", "html"], errorCode: "unknown_export_format" }),
};

const PAGE = ["limit", "offset"];
const VIEW = ["theme"];
const TARGET = ["page", "platform", "element", "component", "variant"];
const COMMON = ["json", "full", "stdout", "help"];
const command = (purpose, fields = [], extra = {}) => ({ purpose, fields, ...extra });

export const COMMAND_CONTRACTS = {
  help: command("Print command usage and options", [], {
    locator: false,
    arguments: [
      { name: "topic", type: "string", required: false },
      { name: "section", type: "string", required: false, when: "an action, subgroup or rules topic" },
      { name: "action", type: "string", required: false, when: "section is a command subgroup" },
    ],
  }),
  version: command("Print the CLI version", [], { locator: false }),
  validate: command("Render the selected pages and components and check text fit, bounds, overlaps and contrast", [...TARGET, ...VIEW, "limit", "offset", "targetTimeout"]),
  check: command("Check the package's HTML, tokens.css and rules: one line per problem with file:line:column; --render also checks text fit, bounds, overlaps and contrast", ["revert", "file", "render", "allThemes", ...TARGET, ...VIEW, "limit", "offset", "targetTimeout", "draft", "draftName"], { conflicts: { draft: ["revert", "file", "component", "variant"] } }),
  schema: command("Print the JSON shape and parameters of each command and write input", PAGE, {
    locator: false,
    arguments: [
      { name: "topic", type: "string", required: false },
      { name: "name", type: "string", required: false, when: "topic is command, operation, workflow or an intent action directory" },
      { name: "action", type: "string", required: false, when: "topic is command" },
      { name: "subaction", type: "string", required: false, when: "name and action identify a command subgroup" },
    ],
  }),
  init: command("Create a blank package (index.html and tokens.css)", ["name", "locale"], { locatorName: "workspace" }),
  "token-export": command("Export Token values as JSON or CSS custom properties; --by GROUP writes one file per option", ["type", "token", "by", "tokenFormat", "theme", "output"], { overrides: { output: { description: "Directory for the files; default a temporary directory" } } }),
  changes: command("What changed since a revision you saw, by name: themes, Tokens, components and pages, including edits made in the App", ["since", "limit"]),
  view: command("Look by name: spec for implementation, wireframe for structure, PNG for appearance; text navigates, issues checks", ["as", "canvas", "page", "platform", "component", "variant", "element", "token", "allTokens", "allComponents", "allPages", "scale", "output", ...VIEW, "locale", "draft", "draftName", ...PAGE], {
    overrides: { output: { description: "PNG file for a single preview, or a directory for --pages --as png. Omit for temporary images." } },
    conflicts: {
      draft: ["page", "component", "variant", "canvas", "token", "allTokens", "allComponents", "allPages"],
    },
  }),
  export: command("Export spec, wireframe or PNG; --format html --canvas NAME --output DIR saves an offline review with declared prototype navigation", [...TARGET, "canvas", ...VIEW, "artifactFormat", "locale", "scale", "output", "evidence", "base64", "draft", "draftName"], {
    conflicts: {
      draft: ["page", "component", "variant", "canvas"],
      canvas: ["page", "component", "element", "variant", "platform"],
    },
    requires: [
      { field: "artifactFormat", when: ["evidence", "base64"], code: "missing_png_format" },
      { field: "output", when: { artifactFormat: "html" }, code: "missing_review_output" },
    ],
    overrides: {
      output: { description: "Artifact path. With --evidence use a prefix or PNG file name. HTML requires a new/empty directory outside source Packages, with index written last" },
      component: { description: "Component name; PNG/wireframe show all variants as view does unless --variant or --element selects one; spec reads the main variant unless --variant selects another" },
      page: { description: "Page name; HTML exports all its versions unless --platform selects one" },
      canvas: { description: "HTML review canvas name; without --page/--canvas, exactly one canvas must exist" },
    },
  }),
  tokens: command("Read effective Tokens for these themes", ["definitions", "unused", "token", "group", "type", "locale", "theme", ...PAGE]),
};

export function commandContract(name) {
  const spec = Object.hasOwn(COMMAND_CONTRACTS, name) ? COMMAND_CONTRACTS[name] : undefined;
  if (!spec) {
    throw new SmallPenError("unknown_schema_command", `Unknown command: ${name ?? "(missing)"}`, {
      received: name ?? null,
      nextOperations: [{ argv: ["schema", "commands", "--json"], operation: "smallpen.schema" }],
    });
  }
  const parameters = Object.fromEntries(
    [...spec.fields, ...COMMON].map((field) => {
      const { errorCode: _code, ...definition } = { ...PARAMETERS[field], ...spec.overrides?.[field] };
      return [field, definition];
    }),
  );
  return {
    command: name,
    purpose: spec.purpose,
    arguments: spec.arguments ?? (spec.locator === false ? [] : [{ name: spec.locatorName ?? "package", type: "path", required: true }]),
    parameters,
    ...(spec.requires ? { requires: spec.requires } : {}),
    ...(spec.conflicts ? { conflicts: spec.conflicts } : {}),
    conflictsWith: [],
    next: ["schema", "command", name, "--json"],
  };
}

const conditionMatches = (when, seen) =>
  Array.isArray(when) ? when.every((f) => seen.has(f)) : Object.entries(when).every(([f, v]) => seen.get(f)?.includes(v));

const conditionText = (when, params) =>
  (Array.isArray(when) ? when.map((f) => params[f].option) : Object.entries(when).map(([f, v]) => `${params[f].option} ${v}`)).join(" and ");

export function commandHelp(name) {
  const spec = commandContract(name);
  const rules = [
    ...(spec.requires ?? []).map(({ field, when }) => `${spec.parameters[field].option} is required with ${conditionText(when, spec.parameters)}`),
    ...Object.entries(spec.conflicts ?? {}).map(([field, others]) => `${spec.parameters[field].option} conflicts with ${others.map((f) => spec.parameters[f].option).join(" or ")}`),
  ];
  const lines = Object.values(spec.parameters).map((p) => {
    const facts = [
      p.type, p.required ? "required" : "optional",
      ...(p.repeatable ? ["repeatable"] : []),
      ...(p.values ? [p.values.join("|")] : []),
      ...(p.minimum !== undefined ? [`min=${p.minimum}`] : []),
      ...(p.maximum !== undefined ? [`max=${p.maximum}`] : []),
      ...(p.exclusiveMinimum !== undefined ? [`>${p.exclusiveMinimum}`] : []),
      ...(p.default !== undefined ? [`default=${p.default}`] : []),
      ...(p.defaultFrom ? [`default: ${p.defaultFrom}`] : []),
    ];
    return `  ${p.option} (${facts.join("; ")})\n    ${p.description}`;
  });
  return `Options:\n${lines.join("\n")}${rules.length ? `\nConstraints:\n${rules.map((r) => `  ${r}`).join("\n")}` : ""}`;
}

export function parameterExpectation(spec) {
  const parts = [spec.type, spec.description];
  if (spec.values) parts.push(`one of: ${spec.values.join(" | ")}`);
  if (spec.minimum !== undefined) parts.push(`minimum ${spec.minimum}`);
  if (spec.maximum !== undefined) parts.push(`maximum ${spec.maximum}`);
  if (spec.exclusiveMinimum !== undefined) parts.push(`greater than ${spec.exclusiveMinimum}`);
  return parts.join("; ");
}

function facts(command, field, received = null) {
  const spec = commandContract(command).parameters[field];
  if (typeof received === "string" && received.length > 256) received = `${received.slice(0, 256)}…`;
  return {
    command, field, option: spec.option, path: spec.option,
    expected: parameterExpectation(spec), expectedType: spec.type, received,
    ...(spec.values ? { validValues: spec.values } : {}),
    nextOperations: schemaNext(command),
  };
}

export function validateCommandArguments(command, args) {
  const spec = commandContract(command);
  const argument = spec.arguments[0];
  if (argument?.required && (!args[1] || args[1].startsWith("-"))) {
    throw new SmallPenError(argument.name === "workspace" ? "missing_workspace" : "missing_package", `A ${argument.name} path is required`, {
      command, field: argument.name, path: "arguments[0]",
      expected: `a non-empty ${argument.name} path`, expectedType: argument.type, received: null,
      nextOperations: [{ argv: spec.next, operation: "smallpen.schema" }],
    });
  }
  const byOption = new Map(Object.entries(spec.parameters).map(([field, parameter]) => [parameter.option, { field, parameter }]));
  const seen = new Map();
  const hasValue = (field) => seen.get(field) === true || (seen.get(field) ?? []).some((v) => v !== "");
  for (let index = 2; index < args.length; index += 1) {
    const option = args[index];
    const match = byOption.get(option);
    if (!match) {
      const code = option.startsWith("-") ? "unknown_option" : "unexpected_argument";
      const validOptions = [...byOption.keys()].sort();
      const suggestion = command === "view" && option === "--format" ? "--as"
        : command === "export" && option === "--as" ? "--format"
        : suggestField(option, validOptions);
      const hint = suggestion ? `. Did you mean ${suggestion}?` : "";
      throw new SmallPenError(code, `${code === "unknown_option" ? "Unknown option" : "Unexpected positional argument"}: ${option}${hint}`, {
        command, option, validOptions, ...(suggestion ? { suggestion } : {}), nextOperations: schemaNext(command),
      });
    }
    const { field, parameter } = match;
    if (seen.has(field) && !parameter.repeatable) throw new SmallPenError("duplicate_option", `${parameter.option} may be given only once`, facts(command, field, option));
    if (parameter.type === "boolean") { seen.set(field, true); continue; }
    const value = args[++index];
    if (value === undefined || value.startsWith("--")) throw new SmallPenError("missing_option_value", `${parameter.option} requires a value`, facts(command, field));
    const { errorCode } = { ...PARAMETERS[field], ...COMMAND_CONTRACTS[command].overrides?.[field] };
    if (parameter.type === "integer" || parameter.type === "number") {
      const parsed = Number(value);
      if (value.trim() === "" || !Number.isFinite(parsed) || (parameter.type === "integer" && !Number.isSafeInteger(parsed)) ||
          (parameter.minimum !== undefined && parsed < parameter.minimum) || (parameter.maximum !== undefined && parsed > parameter.maximum) ||
          (parameter.exclusiveMinimum !== undefined && parsed <= parameter.exclusiveMinimum)) {
        throw new SmallPenError(errorCode ?? (parameter.type === "integer" ? "invalid_integer_option" : "invalid_number_option"), `${parameter.option} is outside its ${parameter.type} range`, facts(command, field, value));
      }
    }
    const enumValue = parameter.type === "integer" || parameter.type === "number" ? Number(value) : value;
    if (parameter.values && !parameter.values.includes(enumValue)) {
      throw new SmallPenError(errorCode ?? "invalid_option_value", `${parameter.option} must be one of: ${parameter.values.join(", ")}`, facts(command, field, value));
    }
    seen.set(field, [...(Array.isArray(seen.get(field)) ? seen.get(field) : []), value]);
  }
  for (const item of spec.requires ?? []) {
    if (conditionMatches(item.when, seen) && !hasValue(item.field)) {
      throw new SmallPenError(item.code, `${spec.parameters[item.field].option} is required with ${conditionText(item.when, spec.parameters)}`, {
        ...facts(command, item.field, seen.get(item.field)?.[0] ?? null),
        expected: `${parameterExpectation(spec.parameters[item.field])}; required with ${conditionText(item.when, spec.parameters)}`,
      });
    }
  }
  for (const [field, others] of Object.entries(spec.conflicts ?? {})) {
    if (seen.has(field) && others.some((other) => seen.has(other))) {
      throw new SmallPenError("conflicting_read_target", "Choose one Token, Component, or Screen/Presentation target", {
        ...facts(command, field, seen.get(field)[0]),
        fields: [field, ...others.filter((other) => seen.has(other))],
      });
    }
  }
  return args;
}

export function numericDefault(command, option) {
  const spec = Object.values(commandContract(command).parameters).find((p) => p.option === option);
  return spec.default ?? Number.POSITIVE_INFINITY;
}
