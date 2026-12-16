import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { canonicalJSON, SMALLPEN_FORMAT_CAPABILITIES, SmallPenError } from "@smallpen/core";
import { COMMAND_CONTRACTS, commandContract, validateCommandArguments } from "../command-contract.mjs";
import { COMMAND_GROUPS, groupDefinition, groupRoute, publicArgv } from "../command-tree.mjs";
import { commandGuidance, helpWithInput, printHelp } from "../help.mjs";
import { printBriefHelp } from "../help-topics.mjs";
import { schemaTopic } from "../schema.mjs";
import { CLI_RULES } from "../workflow.mjs";
import { discoveryArguments, flag, integerOption } from "../lib/args.mjs";
import { printJson } from "../lib/output.mjs";

const source = (path) => readFile(new URL(path, import.meta.url), "utf8");

async function packageVersion() {
  return JSON.parse(await source("../../package.json"));
}

export function helpCommand(args) {
  if (flag(args, "--help")) {
    printHelp("help", { full: flag(args, "--full"), args });
    return;
  }
  let [topic, section] = discoveryArguments("help", args);
  // An old flat name ("help tokens") shows its grouped path's help.
  if (topic && section === undefined && !COMMAND_GROUPS[topic] && Object.hasOwn(COMMAND_CONTRACTS, topic)) {
    const path = publicArgv([topic]);
    if (path.length >= 2 && COMMAND_GROUPS[path[0]]) [topic, section] = [path[0], path.slice(1).join(" ")];
  }
  const full = flag(args, "--full");
  const value = helpWithInput(topic, section, { full });
  // A grouped action's full help is its engine's text, under its path.
  const route = topic && section && COMMAND_GROUPS[topic] && !groupDefinition(topic, section) ? groupRoute(topic, section) : undefined;
  const fullTopic = route ? route.engine : !COMMAND_GROUPS[topic] && !["workflow", "rules", "skills"].includes(topic) ? topic : undefined;
  if (flag(args, "--json"))
    printJson(
      full && fullTopic
        ? { ...commandContract(route ? route.name : fullTopic), guidance: commandGuidance(fullTopic), ...(value.input ? { input: value.input } : {}) }
        : value,
      args,
    );
  else if (full && fullTopic) printHelp(fullTopic, { full, route, input: value.input, args });
  else printBriefHelp(topic, section, { full, value, args });
}

export async function versionCommand(args, { global = false } = {}) {
  if (flag(args, "--help")) {
    printHelp("version", { full: flag(args, "--full"), args });
    return;
  }
  validateCommandArguments("version", ["version", "", ...args.slice(1)]);
  const { name, version } = await packageVersion();
  if (global && !flag(args, "--json"))
    process.stdout.write(`${name} ${version}\n`);
  else printJson({ name, version }, args);
}

// Changes with any file that shapes the published contract.
async function contractRevision() {
  const cli = [await source("../smallpen.mjs")];
  for (const directory of ["../commands/", "../lib/"]) {
    const url = new URL(directory, import.meta.url);
    for (const file of (await readdir(url)).filter((name) => name.endsWith(".mjs")).sort())
      cli.push(await readFile(new URL(file, url), "utf8"));
  }
  return createHash("sha256")
    .update(
      canonicalJSON({
        capabilities: SMALLPEN_FORMAT_CAPABILITIES,
        schema: await source("../schema.mjs"),
        cli: cli.join("\n"),
        help: await source("../help.mjs"),
        helpTopics: await source("../help-topics.mjs"),
        windowsArtifacts: await source("../windows-artifacts.mjs"),
        resultFiles: await source("../result-files.mjs"),
        commands: COMMAND_CONTRACTS,
        commandTree: await source("../command-tree.mjs"),
        parameters: await source("../command-contract.mjs"),
        workflow: CLI_RULES,
        designOutput: await source("../design-output.mjs"),
        designText: await source("../design-text.mjs"),
      }),
    )
    .digest("hex");
}

export async function schemaCommand(args) {
  if (flag(args, "--help")) {
    printHelp("schema", { full: flag(args, "--full"), args });
    return;
  }
  const positional = discoveryArguments("schema", args);
  if ((args.includes("--limit") || args.includes("--offset")) && !["commands", "operations"].includes(positional[0]))
    throw new SmallPenError(
      "invalid_schema_pagination",
      "Pagination applies only to schema commands or operations",
      {
        nextOperations: [
          {
            operation: "smallpen.schema",
            argv: ["schema", "commands", "--json"],
          },
        ],
      },
    );
  const { version: cliVersion } = await packageVersion();
  printJson({
    ...schemaTopic(positional[0], positional[1], {
      action: positional[2],
      full: flag(args, "--full"),
      limit: args.includes("--limit")
        ? integerOption(args, "--limit")
        : undefined,
      offset: integerOption(args, "--offset"),
    }),
    cliVersion,
    contractRevision: await contractRevision(),
  }, args);
}
