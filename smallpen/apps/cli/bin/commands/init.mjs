import { acceptPackageFiles, initializeBlankWorkspace, openPackage, withPackageWriteLock } from "@smallpen/local-package";
import { option } from "../lib/args.mjs";
import { trackedWrite } from "../lib/output.mjs";

export async function initCommand(workspacePath, args) {
  // A blank package has no pages yet: the agent writes the first page file.
  const initialized = await trackedWrite(() =>
    initializeBlankWorkspace(workspacePath, {
      layout: "single",
      name: option(args, "--name"),
      page: false,
    }),
  );
  // A new package is the first accepted version: an agent's first broken
  // edit can be reverted.
  await withPackageWriteLock(initialized.packagePath, acceptPackageFiles);
  const snapshot = await openPackage(initialized.packagePath);
  return {
    ...initialized,
    packages: { package: { name: snapshot.manifest.name, path: snapshot.locator, revision: snapshot.revision } },
    next: "Write Tokens in tokens.css, components in components/, pages in pages/, then run smallpen check (smallpen help rules format)",
  };
}
