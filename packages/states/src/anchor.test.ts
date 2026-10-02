import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { anchorTableOf } from "#src/anchor.ts";

const ALPHABET_PATH = new URL("../../../experimental/runs/documenso/alphabet.json", import.meta.url)
  .pathname;
// Gitignored run output (experimental/runs/), not committed — skip rather than
// fail where nobody has run `qarth alphabet` against documenso locally.
const HAS_ALPHABET = existsSync(ALPHABET_PATH);

const alphabetShape = z.object({
  body: z.object({
    columnar: z.array(z.object({ id: z.string(), table: z.string() })),
    relational: z.array(z.object({ id: z.string(), parentTable: z.string() })),
    invariant: z.array(z.object({ id: z.string(), table: z.string() })),
  }),
});

describe("anchorTableOf", () => {
  // Checked against the table each element's own record names, not against a
  // second parse of the id — a parser agreeing with itself proves nothing.
  test.skipIf(!HAS_ALPHABET)(
    "every documenso element anchors to the table its record declares",
    () => {
      const { body } = alphabetShape.parse(JSON.parse(readFileSync(ALPHABET_PATH, "utf8")));
      const rows: (readonly [string, string])[] = [
        ...body.columnar.map((e) => [e.id, e.table] as const),
        ...body.relational.map((e) => [e.id, e.parentTable] as const),
        ...body.invariant.map((e) => [e.id, e.table] as const),
      ];
      expect(rows.length).toBeGreaterThan(200);
      for (const [id, table] of rows) {
        expect(anchorTableOf(id)).toBe(table);
      }
    },
  );

  test("columnar, enum-set, invariant and relational ids", () => {
    expect(anchorTableOf("col:Envelope.status")).toBe("Envelope");
    expect(anchorTableOf("col:User.roles[ADMIN]")).toBe("User");
    expect(anchorTableOf("inv:Field.Field_templateId_documentId_check")).toBe("Field");
    expect(anchorTableOf("rel:Envelope.id<-Recipient.envelopeId:cardinality")).toBe("Envelope");
  });

  test("a malformed id anchors nowhere rather than somewhere plausible", () => {
    for (const id of ["", "col:NoColumn", "rel:Envelope.id:cardinality", "val:Envelope.status"]) {
      expect(anchorTableOf(id)).toBeNull();
    }
  });
});
