import { byteCompare } from "@qarth/core";
import type { Column, Constraint, SchemaFacts, Unparsed } from "@qarth/schema";
import {
  basisPoints,
  type Census,
  type ColumnarElement,
  type InvariantElement,
  type RelationalElement,
} from "#src/elements.ts";

/**
 * The census — two metrics, kept apart on purpose.
 *
 * Metric 1 is a fraction over columns and the survival zones apply to it.
 * Metric 2 is a count of elements and the tractability zones apply to that,
 * read against the INDEPENDENT count rather than the total.
 */

const COMPARISON = /"?(\w+)"?\s*(>=|<=|<>|!=|>|<|=)\s*(-?\d+)/;

function isThreshold(constraint: Constraint): boolean {
  return COMPARISON.test(constraint.expression);
}

function count(columns: readonly Column[], predicate: (c: Column) => boolean): number {
  return columns.filter(predicate).length;
}

export interface CensusInput {
  readonly facts: SchemaFacts;
  readonly columnar: readonly ColumnarElement[];
  readonly relational: readonly RelationalElement[];
  readonly invariant: readonly InvariantElement[];
  readonly notes: readonly Unparsed[];
}

export function computeCensus(input: CensusInput): Census {
  const { facts, columnar, relational, invariant, notes } = input;

  // Every column counts in the denominator, arrays included — they are real
  // columns in the catalog. Only the numerator is selective.
  const all = facts.columns;
  const checks = facts.constraints.filter((c) => c.kind === "check");

  // METRIC 1: distinct COLUMNS represented, not elements produced. One enum
  // array yielding sixteen elements still survives as one column.
  const survivingColumns = new Set(columnar.map((e) => `${e.table}.${e.column}`)).size;

  const every = [...columnar, ...relational, ...invariant];

  return {
    tables: facts.tables.length,
    columns: all.length,
    enumTypes: facts.enums.length,
    enumColumns: count(all, (c) => c.kind === "enum" && !c.isList),
    booleanColumns: count(all, (c) => c.kind === "boolean"),
    foreignKeyColumns: count(all, (c) => c.foreignKey !== null),
    nullableForeignKeyColumns: count(all, (c) => c.foreignKey !== null && c.nullable),
    numericColumns: count(all, (c) => c.kind === "numeric"),
    listColumns: count(all, (c) => c.isList),
    numericWithDeclaredThreshold: columnar.filter((e) => e.subkind === "numeric").length,

    survivingColumns,
    survivingColumnRatio: basisPoints(survivingColumns, all.length),

    columnarElements: columnar.length,
    relationalElements: relational.length,
    invariantElements: invariant.length,
    totalElements: every.length,
    independentElements: every.filter((e) => e.derivedFrom === null).length,

    migrationsRead: facts.migrationsRead,
    checkConstraints: checks.length,
    checkConstraintsThatAreThresholds: checks.filter(isThreshold).length,
    unreadableNotes: notes.filter((n) => n.kind === "unreadable").length,
    observationNotes: notes.filter((n) => n.kind === "observation").length,
  };
}

/** Notes are sorted here so both producers agree on order. */
export function orderNotes(
  fromFacts: readonly Unparsed[],
  generated: readonly Unparsed[],
): Unparsed[] {
  return [...fromFacts, ...generated].sort(
    (a, b) => byteCompare(a.source, b.source) || a.line - b.line,
  );
}
