import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { openWorkspace } from "@smallpen/local-package";

test("opening a non-Package path never creates a lock beside it", async () => {
  const root = await mkdtemp(join(tmpdir(), "smallpen-lock-litter-"));
  await mkdir(join(root, "private"));
  await writeFile(join(root, "private", "notes.txt"), "data");
  for (const path of [join(root, "private"), join(root, "private", "notes.txt")]) {
    await assert.rejects(
      openWorkspace(path),
      (error) => error?.code === "invalid_package_path",
    );
  }
  assert.deepEqual(await readdir(root), ["private"]);
  assert.deepEqual(await readdir(join(root, "private")), ["notes.txt"]);
});

