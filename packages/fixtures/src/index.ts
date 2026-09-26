import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Fixtures are repositories on disk, not importable libraries, so they live at
 * the top level and this package only exposes their paths and expected values.
 *
 * They are load-bearing rather than convenient: without a known-decorative and a
 * known-effectful suite, "our tool is wrong" and "that repo is weird" are
 * indistinguishable on every gate in Plans/Tech/Bootstrap §07.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURES_ROOT = join(HERE, "..", "..", "..", "fixtures");

export interface Fixture {
  readonly name: string;
  /** Absolute path to the fixture's target repository. */
  readonly repo: string;
  readonly purpose: string;
}

/** Known-correct structural.json and alphabet.json. The determinism harness. */
export const goldenMinimal: Fixture = {
  name: "golden-minimal",
  repo: join(FIXTURES_ROOT, "golden-minimal", "repo"),
  purpose: "byte-identity of deterministic artifacts (M00, widened at M01)",
};

/** Expected canonical bytes, committed and diffable. */
export function goldenExpected(name: string, artifact: string): string {
  return join(FIXTURES_ROOT, name, "expected", artifact);
}

export const fixtures: readonly Fixture[] = [goldenMinimal];
