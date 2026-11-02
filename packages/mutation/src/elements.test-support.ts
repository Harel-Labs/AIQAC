import type { ColumnarElement, RelationalElement } from "@qarth/alphabet";

export function columnar(
  overrides: Partial<ColumnarElement> & Pick<ColumnarElement, "subkind">,
): ColumnarElement {
  return {
    id: `col:${overrides.table ?? "Survey"}.${overrides.column ?? "status"}`,
    source: "schema.prisma",
    derivedFrom: null,
    kind: "columnar",
    table: "Survey",
    column: "status",
    values: ["draft", "inProgress", "paused"],
    thresholdProvenance: "none",
    thresholdRef: null,
    ...overrides,
  };
}

export function relational(overrides: Partial<RelationalElement> = {}): RelationalElement {
  return {
    id: "rel:Survey.id<-Response.surveyId:cardinality",
    source: "schema.prisma",
    derivedFrom: null,
    kind: "relational",
    subkind: "fk_cardinality",
    childTable: "Response",
    childColumn: "surveyId",
    parentTable: "Survey",
    parentColumn: "id",
    values: ["zero", "one", "many"],
    ...overrides,
  };
}
