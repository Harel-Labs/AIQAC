import { byteCompare } from "@qarth/core";
import type { Constraint, SchemaFacts, Unparsed } from "@qarth/schema";
import {
  type AlphabetBody,
  type ColumnarElement,
  type InvariantElement,
  type RelationalElement,
} from "#src/elements.ts";

/**
 * SchemaFacts -> alphabet. Deterministic, no model, no judgement beyond the
 * membership rule.
 */

/** `("a" IS NULL AND "b" IS NOT NULL) OR ("a" IS NOT NULL AND "b" IS NULL)` */
function isExclusiveArc(expression: string): boolean {
  const upper = expression.toUpperCase();
  return (
    upper.includes("IS NULL") &&
    upper.includes("IS NOT NULL") &&
    upper.includes(" OR ") &&
    upper.includes(" AND ")
  );
}

const COMPARISON = /"?(\w+)"?\s*(>=|<=|<>|!=|>|<|=)\s*(-?\d+)/;

/** A CHECK that bounds a numeric column — the declared, free threshold source. */
function numericThreshold(constraint: Constraint): { column: string; ref: string } | null {
  const m = COMPARISON.exec(constraint.expression);
  const column = m?.[1];
  if (m === null || column === undefined) {
    return null;
  }
  return { column, ref: `${constraint.source} ${constraint.name}: ${m[0]}` };
}

/**
 * An element that cannot vary is not in a state alphabet.
 *
 * documenso declares `ApiToken.algorithm` as an enum with exactly one member,
 * SHA512. It passes the membership rule — a human wrote it in a migration — and
 * it still distinguishes nothing. A symbol with one value carries zero bits.
 *
 * Excluded rather than dropped silently: the note records that it was seen.
 */
const MIN_VALUES = 2;

function buildColumnar(facts: SchemaFacts, notes: Unparsed[]): ColumnarElement[] {
  const enumValues = new Map(facts.enums.map((e) => [e.name, e.values]));
  const thresholds = new Map<string, string>();
  for (const constraint of facts.constraints) {
    if (constraint.kind !== "check") {
      continue;
    }
    const threshold = numericThreshold(constraint);
    if (threshold !== null) {
      thresholds.set(`${constraint.table}.${threshold.column}`, threshold.ref);
    }
  }

  const out: ColumnarElement[] = [];
  for (const column of facts.columns) {
    const id = `col:${column.table}.${column.name}`;

    // An array column over a DECLARED member space decomposes into one
    // membership predicate per member — "is this user an admin" is the useful
    // question, and it is membership of one member rather than a valuation over
    // a set. `String[]` has no declared members, so it yields nothing: the
    // membership rule producing the right exclusion without being told about
    // arrays.
    //
    // Order and multiplicity are discarded, and that is a choice rather than a
    // fact. Harmless for a role set; wrong for a priority list where position
    // IS the state. Recorded here so it is a declared property of the element
    // type and not a silent property of the implementation.
    if (column.isList) {
      const members = column.enumRef === null ? [] : (enumValues.get(column.enumRef) ?? []);
      for (const member of members) {
        out.push({
          id: `${id}[${member}]`,
          source: column.source,
          table: column.table,
          column: column.name,
          kind: "columnar",
          subkind: "enum_set",
          values: ["absent", "present"],
          derivedFrom: null,
          thresholdProvenance: "none",
          thresholdRef: null,
        });
      }
      continue;
    }

    const common = {
      id,
      source: column.source,
      table: column.table,
      column: column.name,
      derivedFrom: null,
    } as const;

    if (column.kind === "enum" && column.enumRef !== null) {
      out.push({
        ...common,
        kind: "columnar",
        subkind: "enum",
        values: enumValues.get(column.enumRef) ?? [],
        thresholdProvenance: "none",
        thresholdRef: null,
      });
      continue;
    }
    if (column.kind === "boolean") {
      out.push({
        ...common,
        kind: "columnar",
        subkind: "boolean",
        values: ["false", "true"],
        thresholdProvenance: "none",
        thresholdRef: null,
      });
      continue;
    }
    if (column.foreignKey !== null && column.nullable) {
      out.push({
        ...common,
        kind: "columnar",
        subkind: "nullable_fk",
        values: ["absent", "present"],
        thresholdProvenance: "none",
        thresholdRef: null,
      });
      continue;
    }
    if (column.kind === "numeric") {
      // A numeric enters ONLY with a declared boundary. Without one there is no
      // abstract domain, and inventing buckets would be the model choosing the
      // abstraction — exactly what the membership rule exists to prevent.
      const ref = thresholds.get(`${column.table}.${column.name}`);
      if (ref === undefined) {
        continue;
      }
      out.push({
        ...common,
        kind: "columnar",
        subkind: "numeric",
        values: ["below", "at", "above"],
        thresholdProvenance: "check-constraint",
        thresholdRef: ref,
      });
    }
  }
  const varying: ColumnarElement[] = [];
  for (const element of out) {
    if (element.values.length >= MIN_VALUES) {
      varying.push(element);
      continue;
    }
    notes.push({
      kind: "observation",
      source: element.source,
      line: 0,
      text: element.id,
      reason: `single declared value (${element.values.join(",")}) — cannot vary, so not an element`,
    });
  }
  return varying.sort((a, b) => byteCompare(a.id, b.id));
}

/**
 * Relational elements are parent-side.
 *
 * "Does this cart have items" is `count(cart_items WHERE cart_id = X) > 0` — a
 * row, not a flag, and a column-only alphabet would miss most of a normalised
 * schema's real state machine. Existence is the zero/non-zero coarsening of
 * cardinality; both are kept because existence is what a state usually cares
 * about and cardinality catches the one-to-many transition existence cannot see.
 *
 * One hop is the bound. A single action writes one or two related tables, not a
 * chain of five, and two hops was measured at 5x the element count.
 */
function buildRelational(facts: SchemaFacts): RelationalElement[] {
  const out: RelationalElement[] = [];
  for (const column of facts.columns) {
    const fk = column.foreignKey;
    if (fk === null) {
      continue;
    }
    const arc = `${fk.table}.${fk.column}<-${column.table}.${column.name}`;
    const common = {
      source: column.source,
      childTable: column.table,
      childColumn: column.name,
      parentTable: fk.table,
      parentColumn: fk.column,
    } as const;
    const cardinalityId = `rel:${arc}:cardinality`;
    out.push({
      ...common,
      id: `rel:${arc}:existence`,
      kind: "relational",
      subkind: "fk_existence",
      values: ["not_exists", "exists"],
      // existence == (cardinality != zero). Kept because it is the predicate a
      // state usually names, marked because it adds nothing to the vocabulary.
      derivedFrom: cardinalityId,
    });
    out.push({
      ...common,
      id: cardinalityId,
      kind: "relational",
      subkind: "fk_cardinality",
      values: ["zero", "one", "many"],
      derivedFrom: null,
    });
  }
  return out.sort((a, b) => byteCompare(a.id, b.id));
}

function buildInvariant(facts: SchemaFacts): InvariantElement[] {
  const out: InvariantElement[] = [];
  for (const constraint of facts.constraints) {
    if (constraint.kind === "unique") {
      continue;
    }
    out.push({
      id: `inv:${constraint.table}.${constraint.name}`,
      source: constraint.source,
      derivedFrom: null,
      kind: "invariant",
      subkind:
        constraint.kind === "partial_unique"
          ? "partial_unique"
          : isExclusiveArc(constraint.expression)
            ? "check_xor"
            : "check_expr",
      table: constraint.table,
      columns: constraint.columns,
      expression: constraint.expression,
      values: ["holds", "violated", "unknown"],
    });
  }
  return out.sort((a, b) => byteCompare(a.id, b.id));
}

import { computeCensus, orderNotes } from "#src/census.ts";

export function buildAlphabet(facts: SchemaFacts): AlphabetBody {
  const generated: Unparsed[] = [];
  const columnar = buildColumnar(facts, generated);
  const relational = buildRelational(facts);
  const invariant = buildInvariant(facts);
  const notes = orderNotes(facts.unparsed, generated);

  return {
    fidelity: facts.fidelity,
    columnar,
    relational,
    invariant,
    notes,
    census: computeCensus({ facts, columnar, relational, invariant, notes }),
  };
}
