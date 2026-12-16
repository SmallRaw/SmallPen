#!/usr/bin/env node

import { SmallPenError } from "@smallpen/core";
import { withDraftScope } from "@smallpen/local-package";
import {
  COMMAND_CONTRACTS,
  commandContract,
  parameterExpectation,
  validateCommandArguments,
} from "./command-contract.mjs";
import { PUBLIC_COMMANDS, publicArgv, routeCommand } from "./command-tree.mjs";
import { COMMAND_NAMES, printHelp } from "./help.mjs";
import { beginArtifacts, releaseArtifacts } from "./result-files.mjs";
import { flag, isEntryPoint, normalizeHelp } from "./lib/args.mjs";
import { currentWriteState, printJson, resetWriteState } from "./lib/output.mjs";
import { changesCommand } from "./commands/changes.mjs";
import { checkCommand } from "./commands/check.mjs";
import { helpCommand, schemaCommand, versionCommand } from "./commands/discovery.mjs";
import { exportCommand } from "./commands/export.mjs";
import { initCommand } from "./commands/init.mjs";
import { tokenExportCommand, tokenListCommand } from "./commands/token.mjs";
import { viewCommand } from "./commands/view.mjs";

// Engines that take a package path and return the reply to print; a reply
// of undefined was printed already.
const ENGINES = {
  init: initCommand,
  view: viewCommand,
  export: exportCommand,
  changes: changesCommand,
  tokens: tokenListCommand,
  "token-export": tokenExportCommand,
};

async function main(args) {
  const routed = routeCommand(args);
  args = routed.args;
  const globalVersion = args[0] === "--version";
  if (args[0] === "--version") args = ["version", ...args.slice(1)];
  if (args[0] === "-h") args = ["--help", ...args.slice(1)];
  args = normalizeHelp(args);
  const command = args[0];
  beginArtifacts(
    Object.hasOwn(COMMAND_CONTRACTS, command) ? command : "help",
    args,
  );
  if (!command || command === "--help") {
    printHelp(args[1]?.startsWith("-") ? undefined : args[1], {
      full: flag(args, "--full"),
      args,
    });
    return;
  }
  if (command === "help") return helpCommand(args);
  if (command === "version") return versionCommand(args, { global: globalVersion });
  if (command === "schema") return schemaCommand(args);
  if (command === "check") return checkCommand(args);
  // Only grouped commands and the shared ones are public: an engine name
  // typed directly ("tokens") points to its grouped path.
  if (
    !routed.route &&
    COMMAND_NAMES.includes(command) &&
    !["init", "view", "changes", "export"].includes(command)
  ) {
    // validate became check --render.
    const path = command === "validate" ? ["check", "--render"] : publicArgv([command]);
    throw new SmallPenError(
      "unknown_command",
      `Unknown command: ${command}${path[0] !== command ? `; use smallpen ${path.join(" ")}` : ""}`,
      {
        ...(path[0] !== command ? { suggestion: path.join(" ") } : {}),
        validCommands: PUBLIC_COMMANDS.map(({ command: name }) => name),
      },
    );
  }
  if (!COMMAND_NAMES.includes(command)) {
    const path = publicArgv([command]);
    const suggestion = path[0] !== command ? path.join(" ") : undefined;
    throw new SmallPenError("unknown_command", `Unknown command: ${command}${suggestion ? `; use smallpen ${suggestion}` : ""}`, {
      validCommands: PUBLIC_COMMANDS.map(({ command }) => command),
      ...(suggestion ? { suggestion, nextOperations: [{ operation: "smallpen.help", argv: ["help", ...path, "--json"] }] } : {}),
    });
  }
  if (flag(args, "--help")) {
    printHelp(command, { full: flag(args, "--full"), args });
    return;
  }
  if (!routed.route) args = validateCommandArguments(command, args);
  executionArgs = args;
  const reply = await ENGINES[command](args[1], args);
  if (reply !== undefined) printJson(reply, args);
}

function errorDetails(error, args) {
  let details = error instanceof SmallPenError ? error.details : {};
  const parameters = Object.hasOwn(COMMAND_CONTRACTS, args[0])
    ? commandContract(args[0]).parameters
    : {};
  const parameterField = details.field ?? details.path;
  if (Object.hasOwn(parameters, parameterField)) {
    const parameter = parameters[parameterField];
    const position = args.indexOf(parameter.option);
    const value = position === -1 ? undefined : args[position + 1];
    details = {
      expected: parameterExpectation(parameter),
      expectedType: parameter.type,
      received: value === undefined || value.startsWith("--") ? null : value,
      field: parameterField,
      path: parameter.option,
      nextOperations: [
        {
          argv: ["schema", "command", args[0], "--json"],
          operation: "smallpen.schema",
        },
      ],
      ...details,
    };
  }
  if (details.schemaCommand && !details.nextOperations) {
    details = {
      ...details,
      nextOperations: [
        {
          argv: [...details.schemaCommand.split(" ").slice(1), "--json"],
          operation: "smallpen.schema",
        },
      ],
    };
  }
  if (!flag(args, "--full") && details.allowedFields?.length > 20) {
    const preferred = details.suggestion?.split(".")[0];
    details = {
      ...details,
      allowedFieldCount: details.allowedFields.length,
      allowedFields: [
        ...new Set([
          ...(preferred ? [preferred] : []),
          ...details.allowedFields,
        ]),
      ].slice(0, 5),
      allowedFieldsTruncated: true,
    };
  }
  if (error?.code === "unknown_option" && typeof details.command === "string") {
    return {
      ...details,
      nextOperations: [
        ...(details.nextOperations ?? []),
        { argv: [details.command, "--help"], operation: "smallpen.help" },
      ],
      recovery:
        "Read this command's parameter schema and correct the option before retrying. No operation was applied.",
    };
  }
  if (error?.code === "unknown_command") {
    return {
      ...details,
      nextOperations: [
        {
          argv: ["schema", "commands", "--json"],
          operation: "smallpen.schema",
        },
      ],
    };
  }
  return details;
}

let executionArgs = [];

export async function executeCli(args) {
  resetWriteState();
  process.exitCode = 0;
  executionArgs = args;
  try {
    await withDraftScope(() => main(args));
  } catch (error) {
    printJson({
      error: {
        code: error instanceof SmallPenError ? error.code : "internal_error",
        details: errorDetails(error, executionArgs),
        writeState: currentWriteState(),
        message: error instanceof Error ? error.message : String(error),
      },
    }, args);
    process.exitCode = 1;
  } finally {
    releaseArtifacts();
  }
  return process.exitCode ?? 0;
}

if (isEntryPoint(import.meta)) {
  await executeCli(process.argv.slice(2));
}
