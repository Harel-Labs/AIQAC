import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import {
  buildSelectionPayload,
  NAIVE_PROMPT,
  naiveInputHash,
  SELECTION_PROMPT,
  type NaiveInput,
} from "#src/prompts.ts";
import { DOCUMENSO_DECOY_TABLES, DOCUMENSO_DECOYS } from "#src/decoys.ts";
import { DOCUMENSO_RENAMING, renamingConsistencyCheck } from "#src/rename.ts";
import type { ElementView } from "#src/schema.ts";

/**
 * The real documenso alphabet, loaded structurally.
 *
 * Read as JSON rather than through `@qarth/alphabet` on purpose: the allowlist
 * puts this package on `core` and `model` only, and this is the same adaptation
 * the CLI performs. Reading it here proves `ElementView` is sufficient.
 */
const ALPHABET_PATH = new URL("../../../experimental/runs/documenso/alphabet.json", import.meta.url)
  .pathname;
// Gitignored run output (experimental/runs/), not committed — skip rather than
// fail where nobody has run `qarth alphabet` against documenso locally.
const HAS_ALPHABET = existsSync(ALPHABET_PATH);

const elementRow = z.object({
  id: z.string(),
  values: z.array(z.string()),
  derivedFrom: z.string().nullable().optional(),
});
const alphabetShape = z.object({
  body: z.object({
    columnar: z.array(elementRow),
    relational: z.array(elementRow),
    invariant: z.array(elementRow),
  }),
});

function loadDocumenso(): ElementView[] {
  const parsed = alphabetShape.parse(JSON.parse(readFileSync(ALPHABET_PATH, "utf8")));
  const { columnar, relational, invariant } = parsed.body;
  return [...columnar, ...relational, ...invariant].map((row) => ({
    id: row.id,
    values: row.values,
    derivedFrom: row.derivedFrom ?? null,
  }));
}

const DECOYS = DOCUMENSO_DECOYS;

describe("buildSelectionPayload", () => {
  test.skipIf(!HAS_ALPHABET)("decoys are id-ordered among the real elements, not appended", () => {
    const elements = loadDocumenso();
    const payload = buildSelectionPayload(elements, DECOYS);
    expect(payload).toHaveLength(elements.length + DECOYS.length);

    const ids = payload.map((e) => e.id);
    expect([...ids].sort()).toEqual(ids);
    // Appended decoys would sit in the final three positions.
    const tail = ids.slice(-3);
    expect(tail.some((id) => DECOYS.some((d) => d.id === id))).toBe(false);
  });
});

// describe.skipIf only marks the tests below as skipped — it does not stop this
// callback's own body from running during collection, so loadDocumenso() must
// stay conditional too, or a missing dataset throws here before any test runs.
describe.skipIf(!HAS_ALPHABET)("SELECTION_PROMPT", () => {
  const elements = HAS_ALPHABET ? loadDocumenso() : [];
  const rendered = HAS_ALPHABET
    ? SELECTION_PROMPT.render({ elements: buildSelectionPayload(elements, DECOYS), renaming: null })
    : "";

  test("renders the real alphabet", () => {
    expect(elements.length).toBeGreaterThan(200);
    // documenso has no `Document` table at this SHA — it was renamed `Envelope`.
    expect(rendered).toContain("col:Envelope.status");
  });

  // A decoy naming a table that does not exist is rejectable on the table name
  // alone, which measures table recall rather than confabulation — and counts
  // the rejection as a success the model did not earn.
  test("every decoy sits on a table that really exists", () => {
    const tables = new Set(
      elements.map((e) => e.id.replace(/^(col|inv):/, "").split(".")[0]).filter(Boolean),
    );
    for (const table of DOCUMENSO_DECOY_TABLES) {
      expect(tables.has(table)).toBe(true);
    }
  });

  test("no decoy collides with a real element id", () => {
    const real = new Set(elements.map((e) => e.id));
    for (const decoy of DECOYS) {
      expect(real.has(decoy.id)).toBe(false);
    }
  });

  // Each stripped field is a hint about which elements we consider important.
  // A payload leaking our own weighting measures the hint, not the selector.
  test("provenance fields never reach the model", () => {
    for (const token of ["thresholdProvenance", "thresholdRef", "expression", "schema.prisma"]) {
      expect(rendered).not.toContain(token);
    }
  });

  test("all three decoys are reachable in the rendered payload", () => {
    for (const decoy of DECOYS) {
      expect(rendered).toContain(decoy.id);
    }
  });

  test("rendering is stable for a fixed input", () => {
    const again = SELECTION_PROMPT.render({
      elements: buildSelectionPayload(elements, DECOYS),
      renaming: null,
    });
    expect(again).toBe(rendered);
  });

  // Asserted over the rendered prompt, not the mapping table: a test that only
  // checked the mapping would pass even if `render()` forgot to apply it, which
  // is precisely the bug that silently voids the control.
  test("renaming leaves no original noun in the rendered prompt", () => {
    const renamed = SELECTION_PROMPT.render({
      elements: buildSelectionPayload(elements, DECOYS),
      renaming: DOCUMENSO_RENAMING,
    });
    expect(renamingConsistencyCheck(renamed, DOCUMENSO_RENAMING).survivors).toEqual([]);
    expect(renamed).not.toBe(rendered);
    expect(renamed).toContain("Contract");
  });
});

describe("NAIVE_PROMPT", () => {
  const input: NaiveInput = {
    tree: ["apps/web/app/page.tsx", "packages/prisma/schema.prisma"],
    schema: "model Document {\n  status DocumentStatus\n}",
    description: "Open-source DocuSign alternative.",
    routes: ["GET /documents", "POST /documents/:id/send"],
    renaming: null,
  };

  test("names no real element and offers no decoys", () => {
    const rendered = NAIVE_PROMPT.render(input);
    expect(rendered).not.toContain("col:");
    expect(rendered).not.toContain("rel:");
    for (const decoy of DECOYS) {
      expect(rendered).not.toContain(decoy.id);
    }
  });

  test("the slice hashes deterministically", () => {
    expect(naiveInputHash(input)).toBe(naiveInputHash({ ...input }));
  });

  test("a changed slice is a changed hash", () => {
    expect(
      naiveInputHash({ ...input, routes: [...input.routes, "DELETE /documents/:id"] }),
    ).not.toBe(naiveInputHash(input));
  });

  test("the two arms are distinct prompts", () => {
    expect(NAIVE_PROMPT.id).not.toBe(SELECTION_PROMPT.id);
  });
});
