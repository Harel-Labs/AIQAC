import { describe, expect, test } from "bun:test";
import { isTwoColumnExclusiveArc, readInvariant } from "#src/invariant.ts";
import { IncompleteImageError } from "#src/row.ts";
import type { InvariantSpec } from "#src/vocabulary.ts";

/** documenso's constraint, verbatim from its alphabet. */
const DOCUMENSO_ARC =
  '("templateId" IS NULL AND "documentId" IS NOT NULL) OR ("templateId" IS NOT NULL AND "documentId" IS NULL)';

const ARC: InvariantSpec = {
  kind: "invariant",
  id: "inv:Field.Field_templateId_documentId_check",
  subkind: "check_xor",
  table: "Field",
  columns: ["documentId", "templateId"],
  expression: DOCUMENSO_ARC,
  values: ["holds", "violated", "unknown"],
};

describe("isTwoColumnExclusiveArc", () => {
  test("recognises documenso's real constraint, and the same arc written the other way round", () => {
    expect(isTwoColumnExclusiveArc(DOCUMENSO_ARC, ARC.columns)).toBe(true);
    expect(
      isTwoColumnExclusiveArc(
        '("documentId" IS NULL AND "templateId" IS NOT NULL) OR ("templateId" IS NULL AND "documentId" IS NOT NULL)',
        ARC.columns,
      ),
    ).toBe(true);
  });

  // Carries every keyword the alphabet's classifier looks for, and means "both
  // or neither" — the opposite of an exclusive arc.
  test("rejects a keyword-identical expression that is not an exclusive arc", () => {
    const bothOrNeither =
      '("templateId" IS NULL AND "documentId" IS NULL) OR ("templateId" IS NOT NULL AND "documentId" IS NOT NULL)';
    expect(isTwoColumnExclusiveArc(bothOrNeither, ARC.columns)).toBe(false);
  });

  test("rejects an arc over columns other than the element's", () => {
    expect(isTwoColumnExclusiveArc(DOCUMENSO_ARC, ["documentId", "envelopeId"])).toBe(false);
  });
});

describe("readInvariant", () => {
  test("holds when exactly one column is set", () => {
    expect(readInvariant(ARC, { documentId: "d1", templateId: null })).toEqual({
      kind: "value",
      value: "holds",
    });
  });

  test("violated when both or neither are set", () => {
    expect(readInvariant(ARC, { documentId: null, templateId: null })).toEqual({
      kind: "value",
      value: "violated",
    });
    expect(readInvariant(ARC, { documentId: "d1", templateId: "t1" })).toEqual({
      kind: "value",
      value: "violated",
    });
  });

  test("a check_xor whose expression is not an arc reads unknown instead of guessing", () => {
    const misfiled: InvariantSpec = {
      ...ARC,
      expression:
        '("templateId" IS NULL AND "documentId" IS NULL) OR ("templateId" IS NOT NULL AND "documentId" IS NOT NULL)',
    };
    expect(readInvariant(misfiled, { documentId: "d1", templateId: null })).toEqual({
      kind: "value",
      value: "unknown",
    });
  });

  test("check_expr and partial_unique read unknown", () => {
    for (const subkind of ["check_expr", "partial_unique"] as const) {
      expect(readInvariant({ ...ARC, subkind }, { documentId: "d1", templateId: null })).toEqual({
        kind: "value",
        value: "unknown",
      });
    }
  });

  test("an image missing a column throws", () => {
    expect(() => readInvariant(ARC, { documentId: "d1" })).toThrow(IncompleteImageError);
  });
});
