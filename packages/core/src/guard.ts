import { sep } from "node:path";

/**
 * A measurement must not write into its own input.
 *
 * Writing `.qarth/` into a target is correct product behaviour — the design
 * puts reviewable state in the customer's repository. It is wrong for a
 * corpus clone, which is a pinned, read-only input to a reproducible
 * measurement: a run that writes into one has corrupted the thing it was
 * measuring.
 *
 * This kept happening by accident, because `--out` defaults to `<repo>/.qarth`
 * and the corpus is full of repos. Remembering the flag is not a mechanism —
 * every command that takes an output path under a repo checks this the same
 * way.
 */
const CORPUS_DIR = "dataset";

export function corpusViolation(out: string): string | null {
  if (!out.split(sep).includes(CORPUS_DIR)) {
    return null;
  }
  return (
    `refusing to write under ${CORPUS_DIR}/: ${out}\n` +
    `  corpus clones are pinned read-only inputs — a run that writes into one\n` +
    `  has modified the thing it was measuring.\n` +
    `  pass --out somewhere outside the corpus.`
  );
}
