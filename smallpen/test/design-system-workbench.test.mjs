import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { serveLocalPackage } from "@smallpen/background";
import { openPackage } from "@smallpen/local-package";
import { encodePackage } from "../packages/core/src/html-format/package-encode.mjs";

test("the workspace preview renders authored variants and themes without changing the project", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "smallpen-workbench-test-"));
  const packagePath = join(scratch, "demo.smallpen");
  await cp(
    new URL("../examples/common-components.smallpen", import.meta.url),
    packagePath,
    { recursive: true },
  );
  const buttonFile = join(packagePath, "components", "Button.html");
  await writeFile(
    buttonFile,
    (await readFile(buttonFile, "utf8")).replace(
      '<sp-component name="Button"',
      '<sp-component name="Button" category="Basic/Controls"',
    ),
  );
  const initial = await openPackage(packagePath);
  const encoded = encodePackage(initial);
  assert.match(
    encoded.files.get("components/Button.html"),
    /category="Basic\/Controls"/,
  );

  const background = await serveLocalPackage({
    packagePath,
    port: 0,
    applicationStatePath: join(scratch, "application.json"),
  });
  context.after(async () => {
    await background.close();
    await rm(scratch, { recursive: true, force: true });
  });
  const workspace = await (
    await fetch(background.url + "/v1/workspace")
  ).json();
  const endpoint = new URL(background.url + "/v1/ui/ds-workbench");
  endpoint.searchParams.set("file-id", workspace.runtime.file);
  const get = async (url) => {
    const response = await fetch(url);
    const body = await response.json();
    assert.equal(response.status, 200, body.error?.message);
    return body;
  };
  const catalog = await get(endpoint);
  const button = catalog.components.find(({ name }) => name === "Button");
  assert.equal(button.category, "Basic/Controls");
  assert.equal(button.variants.length, 48);
  assert.ok(catalog.components.some(({ name }) => name === "Dialog"));
  assert.ok(catalog.tokens.some(({ type }) => type === "color"));
  const dark = catalog.themes.find(({ name }) => name.toLowerCase() === "dark");
  assert.ok(dark);

  const preview = new URL(endpoint);
  preview.searchParams.set("owner", button.packageId);
  preview.searchParams.set("component", button.id);
  preview.searchParams.set("variant", button.variants[0].id);
  const lightImage = await get(preview);
  assert.deepEqual(
    Buffer.from(lightImage.base64, "base64").subarray(0, 8),
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  );
  preview.searchParams.append("theme", dark.path);
  assert.notEqual((await get(preview)).base64, lightImage.base64);
  preview.searchParams.set("variant", button.variants[1].id);
  assert.notEqual((await get(preview)).base64, lightImage.base64);

  preview.searchParams.set("variant", "missing");
  const missing = await fetch(preview);
  assert.equal((await missing.json()).error.code, "missing_component");
  assert.equal((await openPackage(packagePath)).revision, initial.revision);
});
