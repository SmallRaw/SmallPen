import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdtemp,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  OPERATION_SCHEMAS,
  SMALLPEN_FORMAT_CAPABILITIES,
  TOKEN_VALUE_SHAPES,
  tokenValueMatchesType,
} from "@smallpen/core";

import * as cliSchema from "../apps/cli/bin/schema.mjs";

const { INIT_ANSWERS_EXAMPLE, INSTANCE_NODE_EXAMPLE, SCHEMA_TOPICS } =
  cliSchema;

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "apps", "cli", "bin", "smallpen.mjs");
const OPERATION_TYPES =
  SMALLPEN_FORMAT_CAPABILITIES.canonicalWrite.operationTypes;

function runCli(args, cwd) {
  // Schema and full-value checks opt into stdout; fixed-file transport is tested separately.
  if (
    (args[0] === "schema" || args.includes("--full")) &&
    !args.includes("--stdout")
  )
    args = [...args, "--stdout"];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd,
      env: { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "", LC_MESSAGES: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stderr, stdout }));
  });
}

async function scratch(context) {
  const root = await mkdtemp(join(tmpdir(), "smallpen-cli-schema-"));
  context.after(() => rm(root, { force: true, recursive: true }));
  return root;
}

// Operation examples in an order where each one's targets exist: create in
// the Foundation, build the Product, then delete what the earlier steps made.
const INSTANCE_STEP = {
  node: INSTANCE_NODE_EXAMPLE,
  parentId: "node_home_root",
  presentationId: "pres_home_mobile",
  screenId: "scr_home",
  type: "add-presentation-node",
};
const SEQUENCE = [
  "set-token-value",
  "put-component-set",
  "update-component-node",
  "set-default-screen",
  "put-canvases",
  "set-page-component",
  "set-copy-source",
  "set-base-font-size",
  "repair-reference",
  "add-presentation",
  "move-presentation",
  "update-presentation",
  "update-presentation-node",
  "add-presentation-node",
  { example: INSTANCE_STEP, name: "instance topic" },
  "set-instance-override",
  "select-instance-variant",
  "clear-instance-override",
  "move-presentation-nodes",
  "reorder-presentation-children",
  "restore-canonical-entry",
  "replace-token-library",
  "set-active-token-themes",
  "replace-asset-library",
  "delete-presentation-node",
  "delete-presentation",
  "delete-screen",
  "delete-component-set",
];

test("every operation type has a schema entry, and every schema entry is an operation type", () => {
  assert.deepEqual(
    Object.keys(OPERATION_SCHEMAS).sort(),
    [...OPERATION_TYPES].sort(),
  );
  for (const [type, schema] of Object.entries(OPERATION_SCHEMAS)) {
    assert.equal(schema.example.type, type, type);
    assert.ok(schema.purpose && schema.inverse, type);
    assert.ok(["any", "foundation", "product"].includes(schema.package), type);
  }
  const covered = SEQUENCE.map((step) =>
    typeof step === "string" ? step : step.name,
  );
  for (const type of OPERATION_TYPES)
    assert.ok(covered.includes(type), `${type} example is not tested`);
});

test("every Token type documents a value shape whose example validates", () => {
  for (const type of SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.tokenTypes) {
    const shape = TOKEN_VALUE_SHAPES[type];
    assert.ok(shape, `${type} has no documented value shape`);
    assert.equal(tokenValueMatchesType(shape.example, type), true, type);
  }
});

test("operation examples create a page component, detach a copy and set rem sizing", () => {
  const main = OPERATION_SCHEMAS["set-page-component"].example;
  const detach = OPERATION_SCHEMAS["set-copy-source"].example;
  const sizing = OPERATION_SCHEMAS["set-base-font-size"].example;
  assert.equal(main.component.mainNodeId, "node_card");
  assert.equal(detach.screenId, main.component.screenId);
  assert.equal(detach.presentationId, main.component.presentationId);
  assert.notEqual(detach.nodeId, main.component.mainNodeId);
  assert.equal(Object.hasOwn(detach, "sourceNodeId"), false);
  assert.equal(Object.hasOwn(detach, "componentId"), false);
  assert.equal(sizing.baseFontSize, "16px");
});
