import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * CLAUDE.md's "Not yet built" list may not name a package that has a directory.
 *
 * It named eight that did for weeks, because nothing compared it with the tree.
 * This is only the half that can be mechanical: a package that is planned,
 * unbuilt and simply missing from the list cannot be caught, since the planned
 * set exists only in the Bootstrap §03 table. That half rests on attention.
 *
 * Returns one message per problem; the caller owns reporting.
 */
export async function notYetBuiltProblems(
  root: string,
  packageDirs: ReadonlySet<string>,
): Promise<string[]> {
  const claude = await readFile(join(root, "CLAUDE.md"), "utf8");
  const section = /^## Not yet built\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(claude)?.[1];
  if (section === undefined) {
    return ['no "## Not yet built" section — the check has nothing to read'];
  }
  // Only the first paragraph is the list; later prose may mention packages.
  const listed = [...(section.trim().split("\n\n")[0] ?? "").matchAll(/`([a-z][a-z0-9-]*)`/g)];
  if (listed.length === 0) {
    return ["the list names no package in backticks"];
  }
  return listed
    .map((match) => match[1] ?? "")
    .filter((name) => packageDirs.has(name))
    .map((name) => `${name} is listed as not yet built but packages/${name} exists`);
}
