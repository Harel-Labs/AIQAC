import { byteCompare, sha256 } from "@qarth/core";
import { definePrompt, type PromptDefinition } from "@qarth/model";
import { naiveBodySchema, statesBodySchema, type ElementView } from "#src/schema.ts";
import { applyRenaming, type RenamingMap } from "#src/rename.ts";

/**
 * Both arms, as registered prompts.
 *
 * They live here because `@qarth/states` already carries `@qarth/model` in its
 * allowlist and the protocol's own package table assigns it the selection
 * prompt. The layering question raised in the addendum is about Phase A's
 * detection arm, not this package — which was correctly tiered from the start.
 */

export interface SelectionInput {
  /** Elements plus decoys, already merged. Rendered id-ordered. */
  readonly elements: readonly ElementView[];
  /** Applied to the rendered text when present. The memorisation control. */
  readonly renaming: RenamingMap | null;
}

/**
 * Merge decoys into the real vocabulary, id-ordered.
 *
 * Ordering by id rather than by kind or count is deliberate: presenting elements
 * grouped by table surfaces enum-array inflation as apparent importance, and
 * ordering by size would reintroduce exactly that. A decoy indistinguishable in
 * position is the only kind worth planting.
 */
export function buildSelectionPayload(
  elements: readonly ElementView[],
  decoys: readonly ElementView[],
): ElementView[] {
  return [...elements, ...decoys].sort((a, b) => byteCompare(a.id, b.id));
}

const SELECTION_TEMPLATE = [
  "You are given a fixed vocabulary of state elements from a database schema.",
  "Each element has an id and a closed set of legal values.",
  "",
  "Select the states this system moves through, and name each one.",
  "A state is a partial assignment of values to elements.",
  "",
  "RULES",
  "- Use only element ids from the list. Do not invent one.",
  "- Use only values listed for that element.",
  "- Every state must assign at least one element.",
  "- Every col: element in one state names the same table. Describe a related table only through a rel: element anchored on that table.",
  "- Name states as a domain expert would; do not number them.",
  "",
  'Return JSON: {"states":[{"name":"...","rationale":"...","valuations":[{"element":"...","value":"..."}]}]}',
].join("\n");

function renderElements(elements: readonly ElementView[]): string {
  return elements.map((e) => `${e.id}  [${e.values.join(", ")}]`).join("\n");
}

/**
 * The guided arm.
 *
 * The payload is stripped: `source`, `thresholdRef`, `thresholdProvenance` and
 * `expression` never reach the model. They are provenance for us, and each one
 * is a hint about which elements we consider important — a payload that leaks
 * our own weighting measures the hint rather than the selector.
 *
 * Version 2 adds the single-table rule. Seed 1 answered version 1 and produced
 * three states the grounding gate now rejects; the rule is stated up front
 * rather than only enforced afterwards, which changes the prompt hash and makes
 * seed 1 a v1 pilot rather than a seed comparable with anything v2 produces.
 */
export const SELECTION_PROMPT: PromptDefinition<SelectionInput, unknown> = definePrompt({
  id: "states.select",
  version: 2,
  template: SELECTION_TEMPLATE,
  render: (input: SelectionInput): string => {
    const body = `${SELECTION_TEMPLATE}\n\nELEMENTS\n${renderElements(input.elements)}`;
    return input.renaming === null ? body : applyRenaming(body, input.renaming);
  },
  output: statesBodySchema,
});

export interface NaiveInput {
  /** Repository tree to a capped depth, one entry per line. */
  readonly tree: readonly string[];
  /** The schema file verbatim. */
  readonly schema: string;
  /** The README's product-description section, not the whole file. */
  readonly description: string;
  /** Route listing, if one could be extracted. */
  readonly routes: readonly string[];
  readonly renaming: RenamingMap | null;
}

const NAIVE_TEMPLATE = [
  "You are given a slice of a repository: its file tree, its database schema,",
  "a product description, and its routes.",
  "",
  "Name the states this system moves through, as a domain expert would.",
  "Describe each in one sentence.",
  "",
  'Return JSON: {"states":[{"name":"...","description":"..."}]}',
].join("\n");

/**
 * The naive control.
 *
 * No alphabet, no decoys, and an output contract that names no real elements.
 * Its purpose is to answer the question the guided arm cannot: how much of a
 * good result comes from the vocabulary, and how much from the model already
 * knowing what a document-signing product does.
 *
 * Grounding for this arm is post-hoc and heuristic — see `posthoc.ts`.
 */
export const NAIVE_PROMPT: PromptDefinition<NaiveInput, unknown> = definePrompt({
  id: "states.naive",
  version: 1,
  template: NAIVE_TEMPLATE,
  render: (input: NaiveInput): string => {
    const body = [
      NAIVE_TEMPLATE,
      "",
      "TREE",
      input.tree.join("\n"),
      "",
      "SCHEMA",
      input.schema,
      "",
      "DESCRIPTION",
      input.description,
      "",
      "ROUTES",
      input.routes.join("\n"),
    ].join("\n");
    return input.renaming === null ? body : applyRenaming(body, input.renaming);
  },
  output: naiveBodySchema,
});

/** The slice is content-hashed, so a changed repo slice is a changed input. */
export function naiveInputHash(input: NaiveInput): string {
  return sha256(
    [input.tree.join("\n"), input.schema, input.description, input.routes.join("\n")].join(
      "\n--\n",
    ),
  );
}
