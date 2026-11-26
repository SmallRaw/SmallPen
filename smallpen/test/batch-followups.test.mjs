// Instance overrides checked against Foundation components, structured font
// fallback diagnostics, and one inverse restore per written entry.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { renderProjection, openPackage } from "@smallpen/local-package";


const here = dirname(fileURLToPath(import.meta.url));

test("font fallback diagnostics name both fonts as structured details", async () => {
  const example = await openPackage(join(here, "..", "examples", "common-components.smallpen"));
  const render = await renderProjection(example, { rootId: "root", nodes: {
    root: { id: "root", type: "FRAME", name: "Font fallback", x: 0, y: 0,
      width: 200, height: 100, fills: [], children: ["text"] },
    text: { id: "text", type: "TEXT", name: "Unknown font", x: 0, y: 0,
      width: 100, height: 30, children: [], text: "Hello",
      textStyle: { fontId: "missing-fixture-sans", fontFamily: "Missing Fixture Sans", fontSize: 16 } },
  } });
  const fallback = render.diagnostics.find(({ code }) => code === "font_render_fallback");
  assert.deepEqual(fallback.details, {
    requestedFont: "Missing Fixture Sans",
    substituteFont: "Source Sans Pro",
  });
  assert.equal(fallback.message, "Renderer substituted Source Sans Pro for Missing Fixture Sans");
});

