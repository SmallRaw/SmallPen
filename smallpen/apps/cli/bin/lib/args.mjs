import { existsSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { SmallPenError } from "@smallpen/core";
import {
  COMMAND_CONTRACTS,
  commandContract,
  numericDefault,
  validateCommandArguments,
} from "../command-contract.mjs";
import { commandMatch } from "../command-tree.mjs";

// Node 24.0 and 24.1 lack import.meta.main. A launcher path can include
// symlinks (including macOS's /var), while ESM resolves the module's real path.
export function isEntryPoint(meta) {
  const path = process.argv[1];
  return meta.main ?? Boolean(path && existsSync(path) && realpathSync(path) === meta.filename);
}

export function option(args, name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new SmallPenError(
      "missing_option_value",
      `${name} requires a value`,
      { option: name },
    );
  }
  return value;
}

export function options(args, name) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== name) continue;
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new SmallPenError(
        "missing_option_value",
        `${name} requires a value`,
        { option: name },
      );
    }
    values.push(value);
  }
  return values;
}

export function flag(args, name) {
  return args.includes(name);
}

// Types and ranges were checked at the command boundary.
export function integerOption(args, name) {
  const value = option(args, name);
  return value === undefined ? numericDefault(args[0], name) : Number(value);
}

export function numberOption(args, name) {
  return option(args, name) === undefined
    ? numericDefault(args[0], name)
    : Number(option(args, name));
}

export function pagination(args) {
  return {
    limit: integerOption(args, "--limit"),
    offset: integerOption(args, "--offset"),
  };
}

// args without some flags and some options with their values.
export function withoutOptions(args, flags, valued) {
  const out = [];
  for (let index = 0; index < args.length; index += 1) {
    if (flags.includes(args[index])) continue;
    if (valued.includes(args[index])) {
      index += 1;
      continue;
    }
    out.push(args[index]);
  }
  return out;
}

// --output without an extension gets the file's own, as --evidence's
// prefix does: shots/home -> shots/home.png.
export function withExtension(path, extension) {
  if (path === undefined) return undefined;
  return /\.[A-Za-z0-9]+$/.test(basename(path)) ? path : `${path}${extension}`;
}

export function designSelector(args) {
  return {
    ...(option(args, "--presentation-id")
      ? { presentationId: option(args, "--presentation-id") }
      : {}),
    ...(option(args, "--screen-id")
      ? { screenId: option(args, "--screen-id") }
      : {}),
  };
}

// Keep the same target and complete theme selection in follow-up commands.
export function designArgs(args) {
  // Names, as the caller gave them; the IDs they stand for stay internal.
  const names = new Set([
    "--page",
    "--platform",
    "--component",
    "--variant",
    "--element",
    "--theme",
  ]);
  const result = [];
  for (let index = 2; index < args.length; index++) {
    if (names.has(args[index])) result.push(args[index], args[++index]);
  }
  return [...result, "--json"];
}

// Options a delegated read keeps: the theme, locale, paging and PNG output.
export function lookPass(args) {
  const out = [];
  for (const name of [
    "--theme",
    "--locale",
    "--limit",
    "--offset",
    "--scale",
    "--output",
  ])
    for (const value of options(args, name)) out.push(name, value);
  for (const name of ["--full", "--stdout"]) if (flag(args, name)) out.push(name);
  return out;
}

// -h is --help wherever an option may stand, never an option's value.
export function normalizeHelp(args) {
  if (!Object.hasOwn(COMMAND_CONTRACTS, args[0])) return args;
  args = [...args];
  const definitions = Object.values(commandContract(args[0]).parameters);
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "-h") args[i] = "--help";
    const parameter = definitions.find(({ option }) => option === args[i]);
    if (parameter && parameter.type !== "boolean") i++;
  }
  return args;
}

// help and schema take topic words, then options.
export function discoveryArguments(command, args) {
  const positional = [],
    options = [];
  const definitions = Object.values(commandContract(command).parameters);
  for (let index = 1; index < args.length; index++) {
    const value = args[index];
    if (!value.startsWith("-")) {
      positional.push(value);
      continue;
    }
    options.push(value);
    const parameter = definitions.find(({ option }) => option === value);
    if (
      parameter &&
      parameter.type !== "boolean" &&
      args[index + 1] !== undefined
    )
      options.push(args[++index]);
  }
  validateCommandArguments(command, [command, "", ...options]);
  const commandOffset = command === "schema" && positional[0] === "command" ? 1 : 0;
  const matched = command === "help" || commandOffset ? commandMatch(positional.slice(commandOffset)) : undefined;
  const maximum = matched?.length ?? (commandOffset ? 3 : 2);
  const allowed = matched ? maximum + commandOffset : maximum;
  if (positional.length > allowed)
    throw new SmallPenError(
      "unexpected_argument",
      `Unexpected positional argument: ${positional[allowed]}`,
      {
        argument: positional[allowed],
        nextOperations: [
          { operation: `smallpen.${command}`, argv: [command, "--json"] },
        ],
      },
    );
  return matched
    ? [...positional.slice(0, commandOffset + 1), ...(positional.length > commandOffset + 1 ? [positional.slice(commandOffset + 1).join(" ")] : [])]
    : positional;
}
