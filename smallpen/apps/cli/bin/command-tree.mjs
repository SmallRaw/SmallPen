import { SmallPenError } from "@smallpen/core";
import {
  COMMAND_CONTRACTS,
  commandContract,
  validateCommandArguments,
} from "./command-contract.mjs";

// token is the only command group; every other public command is flat.
// Each action runs an engine contract under its public path, and every
// action is a read: designs change by editing the package's HTML files.
export const COMMAND_GROUPS = {
  token: {
    purpose: "Resolved Token values per theme, and Token exports for application code (edit tokens.css to change Tokens)",
    actions: {
      list: {
        engine: "tokens",
        purpose: "Read resolved Tokens and the theme options; --definitions reads each option block's stored values",
      },
      export: {
        engine: "token-export",
        purpose: "Export Token values for application code: --by GROUP writes one file per option (any group, e.g. --by color); --type limits the types; --format json|flat|css",
      },
    },
  },
};

for (const [group, { actions }] of Object.entries(COMMAND_GROUPS)) {
  for (const [name, route] of Object.entries(actions)) {
    route.name = `${group} ${name}`;
    Object.defineProperty(COMMAND_CONTRACTS, route.name, {
      value: { ...COMMAND_CONTRACTS[route.engine], purpose: route.purpose },
    });
  }
}

export const PUBLIC_COMMANDS = [
  ...["init", "check", "view", "export", "changes"].map((command) => ({ command, purpose: COMMAND_CONTRACTS[command].purpose })),
  ...Object.entries(COMMAND_GROUPS).map(([command, { purpose }]) => ({ command, purpose })),
  ...["help", "schema", "version"].map((command) => ({ command, purpose: COMMAND_CONTRACTS[command].purpose })),
];

export function groupRoute(group, actionName) {
  const actions = Object.hasOwn(COMMAND_GROUPS, group) ? COMMAND_GROUPS[group].actions : undefined;
  const route = actions && Object.hasOwn(actions, actionName) ? actions[actionName] : undefined;
  if (!route)
    throw new SmallPenError("unknown_action", `Unknown ${group} action: ${actionName}`, {
      nextOperations: [{ operation: "smallpen.help", argv: ["help", group, "--json"] }],
    });
  return route;
}

// A group has no subgroups: only the group itself has a definition.
export function groupDefinition(group, section = "") {
  return !section && Object.hasOwn(COMMAND_GROUPS, group) ? COMMAND_GROUPS[group] : undefined;
}

export function groupActions(group) {
  return Object.entries(COMMAND_GROUPS[group].actions).map(([action, { purpose }]) => ({ action, purpose }));
}

export function commandMatch(argv) {
  const group = argv[0];
  if (!Object.hasOwn(COMMAND_GROUPS, group)) return undefined;
  const actions = COMMAND_GROUPS[group].actions;
  let section = "";
  let length = 1;
  while (length < argv.length && !argv[length].startsWith("-")) {
    section = [section, argv[length]].filter(Boolean).join(" ");
    length += 1;
    if (Object.hasOwn(actions, section)) return { group, section, route: actions[section], length };
    if (section) return { group, section, length };
  }
  return { group, section, length };
}

export function actionContract(group, actionName) {
  const route = groupRoute(group, actionName);
  return {
    ...commandContract(route.name),
    next: ["schema", "command", ...route.name.split(" "), "--json"],
    nextOperations: [],
  };
}

export function routeCommand(argv) {
  if (!Object.hasOwn(COMMAND_GROUPS, argv[0])) return { args: argv };
  const group = COMMAND_GROUPS[argv[0]];
  const matched = commandMatch(argv);
  if (!matched.route && !matched.section)
    return {
      args: ["help", matched.group, ...argv.slice(matched.length).filter((a) => a !== "--help" && a !== "-h")],
    };
  // A package path after the group name is not an action.
  if (!group.actions[argv[1]] && (/[/.\\]/.test(argv[1]) || argv[1].includes("://"))) return { args: argv };
  const route = matched.route ?? groupRoute(matched.group, matched.section);
  const rest = argv.slice(matched.length);
  if (rest.includes("--help") || rest.includes("-h"))
    return {
      args: ["help", ...route.name.split(" "), ...rest.filter((a) => ["--json", "--full", "--stdout"].includes(a))],
    };
  const validated = validateCommandArguments(route.name, [route.name, ...rest]);
  return { route, args: [route.engine, ...validated.slice(1)] };
}

// The engine names that grouped actions replaced.
const ALIASES = {
  tokens: ["token", "list"],
  "token-export": ["token", "export"],
};

export function publicArgv(argv) {
  if (!Array.isArray(argv) || !argv.length) return argv;
  if (argv[0].includes(" ") && COMMAND_GROUPS[argv[0].split(" ")[0]])
    return [...argv[0].split(" "), ...argv.slice(1)];
  if (argv[0] === "schema" && argv[1] === "command" && argv[2]?.includes(" "))
    return [...argv.slice(0, 2), ...argv[2].split(" "), ...argv.slice(3)];
  if (COMMAND_GROUPS[argv[0]]?.actions[argv[1]]) return argv;
  if (
    argv[0] === "schema" &&
    argv[1] === "command" &&
    Object.hasOwn(COMMAND_GROUPS, argv[2]) &&
    Object.hasOwn(COMMAND_GROUPS[argv[2]].actions, argv[3])
  )
    return argv;
  if ((argv[0] === "help" && argv.length === 3) || (argv[0] === "schema" && argv[1] === "command")) {
    const index = argv[0] === "help" ? 1 : 2;
    const alias = ALIASES[argv[index]];
    if (alias) return [...argv.slice(0, index), ...alias, ...argv.slice(index + 1)];
  }
  const alias = ALIASES[argv[0]];
  return alias ? [...alias, ...argv.slice(1)] : argv;
}

// Rewrite only command guidance; design strings stay exact.
export function publicGuidance(value) {
  if (Array.isArray(value)) return value.map(publicGuidance);
  if (!value || typeof value !== "object" || value instanceof Map) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      if (key === "argv" && Array.isArray(child)) return [key, publicArgv(child)];
      if (key === "operation" && Array.isArray(value.argv)) {
        const argv = publicArgv(value.argv);
        return [key, `smallpen.${argv.slice(0, commandMatch(argv)?.length ?? 1).join(".")}`];
      }
      if (["nextOperations", "error", "details", "commands", "actions", "rules", "diagnostics"].includes(key))
        return [key, publicGuidance(child)];
      return [key, child];
    }),
  );
}
