import { printText } from "./result-files.mjs";
import { SmallPenError, vocabularyReference } from "@smallpen/core";
import { commandContract } from "./command-contract.mjs";
import { CLI_RULES } from "./workflow.mjs";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMMAND_GROUPS,
  PUBLIC_COMMANDS,
  actionContract,
  groupRoute,
  groupDefinition,
  groupActions,
} from "./command-tree.mjs";

export const nextQuery = (argv) => ({ operation: `smallpen.${argv[0]}`, argv });
const query = (...argv) => nextQuery([...argv, "--json"]);
const rules = {
  start: [
    "Edit, check, look, ask what changed",
    () => CLI_RULES.start,
  ],
  project: [
    "Blank packages",
    () => [CLI_RULES.modelling.packages],
  ],
  flows: [
    "Prototype triggers and destinations",
    () => [CLI_RULES.actions.flows],
  ],
  validate: [
    "Check scope, problems and coverage",
    () => [CLI_RULES.actions.validate],
  ],
  themes: [
    "Temporary theme combinations and defaults",
    () =>
      Object.values(CLI_RULES.selection).filter(
        (value) => typeof value === "string",
      ),
  ],
  tokens: [
    "Token layers, rows and option values",
    () => [CLI_RULES.modelling.tokenLayers, CLI_RULES.modelling.tokenWrites],
  ],
  components: [
    "Component variants and generated design system",
    () => [
      CLI_RULES.modelling.componentVariants,
      CLI_RULES.modelling.designSystem,
    ],
  ],
  platforms: [
    "Desktop, mobile and other platforms",
    () => [CLI_RULES.modelling.platforms],
  ],
  targets: [
    "Packages, pages and page versions",
    () => [CLI_RULES.modelling.packages, CLI_RULES.modelling.presentations],
  ],
  output: [
    "Spec, wireframe and PNG output",
    () =>
      Object.values(CLI_RULES.output)
        .filter((value) => typeof value === "string")
        .slice(0, 3),
  ],
  writes: [
    "Editing files, App saves and changes",
    () => [CLI_RULES.actions.settings, CLI_RULES.output.writes],
  ],
  format: [
    "Files, elements, attributes, sizing",
    () => formatReference(),
  ],
  classes: [
    "Token variables and classes",
    () => classReference(),
  ],
};

// The HTML format, from the same vocabulary check and the reader use.
function formatReference() {
  return [
    "Files: index.html (<title> name, <meta name=\"smallpen:package-id\">, theme defaults as data-GROUP on <html>, optional <meta name=\"smallpen:default-page\" content=\"Module/Page\">, <meta name=\"smallpen:canvas\" content=\"Name\"> for a canvas with no page yet); tokens.css; components/<Name>.html (only <sp-component> elements; one file may hold several); pages/[<Module>/]<Page>[.mobile|.tablet].html (a full HTML document; <head> holds meta, title and the tokens.css link); assets/ for images, assets/fonts/ for TTF/OTF/WOFF.",
    "Elements: <body> page root (desktop 1440x900, mobile 390x844, tablet 834x1194 unless w-/h- set); <div> container; <div data-shape=\"rectangle|ellipse|group|mask\"> (a mask's first child masks the rest and gives its size); <p> text with <span> runs and <br>; <img src>; <svg viewBox><path d></svg> (svg, ellipse, group and mask are page-only); <sp-use component props> a component copy whose children override named parts; <sp-component name props> with one shared element then <sp-variant when class> rules.",
    "Attributes: data-name (unique among siblings), data-text (string Token without --string-), data-visible (boolean Token without --flag-), data-flow and data-canvas on <body>. No style, <style> or <script>.",
    "Prototype: one attribute per trigger: data-click, data-press, data-hover, data-mouse-enter, data-mouse-leave, data-after-delay (boards only). Value: Module/Page, back, overlay:PAGE, toggle-overlay:PAGE, close-overlay[:PAGE] or an https/mailto/tel URL, then options after ;: delay: 1500ms; animation: dissolve|slide in|out left|right|up|down|push left 300ms ease-out [offset]; position: center|top-left|top-center|top-right|bottom-left|bottom-center|bottom-right|manual 20px 40px; relative-to: self (the element; on a copy's part, the copy)|page|an enclosing board or copy's name; close-outside; backdrop; preserve-scroll.",
    "Sizing and position mean what CSS means: w-[240px] or a size Token is fixed, w-fit hugs (flex and grid containers, copies, text), w-full or flex-1 fills a flex parent's room or a grid cell; min/max apply to a filling axis. Flex and grid stretch a child with no size across them (align-items defaults to stretch) unless the parent hugs that way. A copy without w-/h- is as big as its component. Without flex or grid, and for absolute children, left/top/right/bottom/inset place children in the board: right alone pins the right edge, left with right stretches with the parent. Text hugs until it has a width or is stretched, then wraps; spaces fold as in HTML (whitespace-pre-wrap keeps them). Text without type-/font- is Source Sans Pro 14px; other fonts need @font-face in tokens.css and a file in assets/fonts/.",
    "Classes and Token variables: smallpen help rules classes.",
  ];
}

function classReference() {
  const vocabulary = vocabularyReference();
  return [
    "Write Tailwind v4 classes; they mean what Tailwind and CSS mean. A value is one of three kinds. A design decision is a Token named for its role (p-card, bg-surface, rounded-control, type-title): the normal way. A one-off is a bracket literal (p-[13px], bg-[#2563eb]). Tailwind's default scale (p-4 is 16px, rounded-lg 8px, text-sm 14px/20px, font-bold, shadow-md, leading-6) reads as the same raw values, never as Tokens; a package Token of that name wins. check names a raw value that recurs: if the places are one decision, give it a Token.",
    `Token variables: ${vocabulary.tokenPrefixes.map(({ variable, type }) => `${variable} ${type}`).join("; ")}. Values: px lengths, #hex colors, CSS box-shadow, font shorthand "600 14px/1.4 \"Family\"", quoted strings, true/false, var(--alias). A class names a Token without its type prefix: --color-surface is bg-surface.`,
    "Beyond CSS, from the App: type-<Token> (a leading-, text-, font- or tracking- class on the same text replaces that field and warns); pin-x-center|scale, pin-y-center|scale; border-inside|center|outside, border-mixed; hidden keeps a layer but does not draw it, shown draws it, and _hidden does so for one shadow, blur or stroke; viewer-hidden; fixed-scroll keeps a layer in place while scrolling, scroll-normal resets it; flip-x|y; text-ltr|rtl; fill-*/stroke-* on svg; linear-gradient(from_x_y_to_x_y,…) for points CSS cannot say.",
    "Fills and strokes, top first as in CSS: bg-[url(../assets/a.png)_0.8,linear-gradient(to_bottom,#000,#fff),var(--color-brand)]; border-[1px_#e5e7eb,2px_dashed_var(--color-brand)_outside] (width, color, optional style and inside|center|outside). Grid: grid-cols-3 or grid-cols-[240px_1fr_auto_25%], children in written order, col-start/col-span/row-start/row-span to place one.",
    "Not in the App, so named by check: percent sizes (w-1/2), w-auto, Tailwind's color palette and font stacks (use a Token, [#hex] or font-[Family]), text ellipsis (truncate, line-clamp), whitespace-nowrap on text with a width. <!-- smallpen-ignore CODE --> before an element mutes that warning on it.",
  ];
}

const inputs = {
  init: "init",
};
const themeNote = "Copy a path from view PACKAGE, e.g. --theme color/dark. Use one option per group. Compare light and dark in separate calls.";
const draftNote = "Use a new page name for drafts. --draft FILE uses the file name. Only --draft - accepts --draft-name NAME.";
const notes = {
  view: [
    "Start with --as text. Choose --page, --component, --token, --canvas or the whole package. Inspect a page with --as spec. Read --as issues for a read-only check.",
    themeNote,
    draftNote,
    "Component catalogs show representative samples; preview.components reports shownVariants, totalVariants and omittedVariants for each component. view PACKAGE --component NAME --as png shows all its variants. Component regions keep authored alpha without added backgrounds; component notes use larger bold text on transparent space, with no background or frame and clear separation from samples.",
  ],
  export: [
    "Use --format spec for implementation, wireframe for structure or png for appearance. Compare layout.hash. Inspect images only if you can see them.",
    "--format png --evidence --output Review.png saves all three from one layout. Read issues in the JSON at evidencePath.",
    themeNote,
    draftNote,
    "Whole-component PNG/wireframe exports show every variant, matching view. --variant or --element selects one definition target. Whole-component sheet evidence describes a catalog layout; select a variant for its authored geometry and sources.",
    "--format html --canvas NAME --output DIR writes an offline page/state review with grouping, search, native PNG hotspots and local spec/evidence links. --page exports every version unless --platform selects one. No selector requires exactly one canvas. One theme combination is exported; unsupported prototype actions and unknown/hidden geometry stay unresolved. Existing output files and source Packages are never replaced.",
    "HTML renders each page in an isolated native worker and reports progress to stderr. The included project default page opens first; prototype starts are the fallback.",
  ],
  check: [
    "check accepts valid edits for rollback. For a read-only review use view PACKAGE --as issues.",
    "--render checks every version of a page or variant of a component unless narrowed by --platform or --variant. Read render.issues and render.coverage even on exit 0. Add --all-themes for every combination.",
    themeNote,
    draftNote,
  ],
};

export function commandOverview(name) {
  const contract = commandContract(name);
  const positional = contract.arguments.map(({ name, required }) =>
    required ? `<${name}>` : `[${name}]`,
  );
  const required = Object.values(contract.parameters)
    .filter((parameter) => parameter.required)
    .map(
      ({ option, type }) => `${option}${type === "boolean" ? "" : " <value>"}`,
    );
  return {
    command: name,
    purpose: contract.purpose,
    usage: ["smallpen", name, ...positional, ...required, "[options]"].join(
      " ",
    ),
    options: Object.values(contract.parameters).map(({ option }) => option),
    ...(notes[name] ? { notes: notes[name] } : {}),
    nextOperations: [
      query("schema", "command", name),
      ...(inputs[name] ? [query("schema", inputs[name])] : []),
    ],
  };
}

function unknown(topic, section) {
  throw new SmallPenError(
    "unknown_help_topic",
    `Unknown help topic: ${[topic, section].filter(Boolean).join(" ")}`,
    {
      nextOperations: [
        query(
          "help",
          ...(["workflow", "rules"].includes(topic) ? [topic] : []),
        ),
      ],
    },
  );
}

export function helpTopic(topic, section, { full = false } = {}) {
  if (!topic) {
    if (section) return unknown(topic, section);
    return {
      purpose: "Manage local SmallPen design packages",
      usage: "smallpen COMMAND [arguments] [options]",
      notes: [
        "Inspect with view PACKAGE --page NAME --as spec. Save with export PACKAGE --page NAME --format spec --output FILE. For read-only checks use view PACKAGE --as issues.",
        themeNote,
        "For a diff after someone edits a package use changes PACKAGE --since REVISION.",
        "Design by editing the package's HTML files directly (help rules format, help rules classes); read and search them as files. After every edit run check: it accepts the files that pass and rejects the ones with errors, and check --revert puts those back. check --render and view draw the design. Common rules: help rules.",
        "Scene guidance for complete designs and component/content previews: help skills.",
        "One .smallpen directory is one Canonical Package. Each call is independent; there is no current selection, current page, or cross-call session state.",
        "Reads start small. --full expands data; large results use a temporary resultFile with SHA-256. --stdout explicitly allows large stdout. Random names share one temporary folder; files older than 30 minutes are cleaned each invocation. --output retains exports.",
      ],
      commands: PUBLIC_COMMANDS,
      nextOperations: [query("help", "rules", "start")],
    };
  }
  if (Object.hasOwn(COMMAND_GROUPS, topic)) {
    const definition = groupDefinition(topic, section);
    if (definition)
      return {
        command: [topic, section].filter(Boolean).join(" "),
        purpose: definition.purpose,
        usage: `smallpen ${[topic, section].filter(Boolean).join(" ")} ACTION [arguments] [options]`,
        options: ["--help", "--json"],
        actions: groupActions(topic),
        nextOperations: [
          query("schema", "command", topic, ...(section?.split(" ") ?? [])),
        ],
      };
    const route = groupRoute(topic, section);
    const contract = actionContract(topic, section);
    const engineNotes = notes[route.engine];
    const required = Object.values(contract.parameters)
      .filter((p) => p.required)
      .map((p) => `${p.option} <value>`);
    return {
      command: route.name,
      purpose: route.purpose,
      usage: [
        "smallpen",
        route.name,
        ...contract.arguments.map((a) =>
          a.required ? `<${a.name}>` : `[${a.name}]`,
        ),
        ...required,
        "[options]",
      ].join(" "),
      options: Object.values(contract.parameters).map((p) => p.option),
      ...(engineNotes ? { notes: engineNotes } : {}),
      nextOperations: [query("schema", "command", ...route.name.split(" "))],
      ...(full ? { parameters: contract.parameters } : {}),
    };
  }
  if (topic === "skills") {
    if (section) return unknown(topic, section);
    const locations = [
      new URL("../../../skills/smallpen-ui-design/SKILL.md", import.meta.url),
      new URL("../skills/smallpen-ui-design/SKILL.md", import.meta.url),
    ];
    const path = fileURLToPath(locations.find(existsSync) ?? locations[1]);
    return {
      topic,
      purpose: "Skill guidance for complete screens and flows, reusable UI systems and content previews",
      skills: [{ name: "smallpen-ui-design", path, directory: dirname(path), available: existsSync(path) }],
      notes: [
        `Read ${path}, or install its directory with your AI host's Skill installer.`,
        "Load the Skill for the task; bundled files alone do not mean the AI loaded them. The Skill reads project specifications and uses CLI checks and native previews.",
      ],
    };
  }
  if (topic === "workflow") return helpTopic("rules", section, { full });
  if (topic === "rules") {
    if (full && !section) return CLI_RULES;
    if (section) {
      if (!Object.hasOwn(rules, section)) return unknown(topic, section);
      const [title, read] = rules[section];
      return { topic, id: section, title, notes: read() };
    }
    return {
      topic,
      rules: Object.entries(rules).map(([id, [title]]) => ({
        id,
        title,
        nextOperations: [query("help", "rules", id)],
      })),
    };
  }
  if (section) return unknown(topic, section);
  return commandOverview(topic);
}

export function printBriefHelp(topic, section, options) {
  const value = options?.value ?? helpTopic(topic, section, options);
  if (["rules", "workflow"].includes(topic) && options?.full && !section) {
    printText(JSON.stringify(value, null, 2) + "\n", options.args);
    return;
  }
  const lines = [
    topic && topic !== "help"
      ? `SmallPen ${topic}${section ? ` ${section}` : ""}`
      : "SmallPen CLI",
    value.purpose ?? value.title ?? "",
    value.usage ? `Usage: ${value.usage}` : "",
  ];
  if (value.options) lines.push(`Options: ${value.options.join(" ")}`);
  lines.push(...(value.notes ?? []));
  if (value.guidance) lines.push(value.guidance);
  for (const entry of value.rules ?? [])
    lines.push(
      `${entry.id}: ${entry.title}`,
      `  smallpen ${entry.nextOperations[0].argv.join(" ")}`,
    );
  for (const { command, purpose } of value.commands ?? [])
    lines.push(`  ${command.padEnd(20)} ${purpose}`);
  for (const { action, purpose } of value.actions ?? [])
    lines.push(`  ${action.padEnd(20)} ${purpose}`);
  if (value.input) lines.push("Input details and example:", JSON.stringify(value.input, null, 2));
  for (const { argv, optional } of value.nextOperations ?? [])
    lines.push(`${optional ? "Details (optional)" : "Next"}: smallpen ${argv.join(" ")}`);
  printText(lines.filter(Boolean).join("\n") + "\n", options?.args);
}
