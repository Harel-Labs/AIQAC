import type { Reading } from "#src/columnar.ts";
import { columnValue, type Row } from "#src/row.ts";
import type { InvariantSpec } from "#src/vocabulary.ts";

/**
 * Invariants, evaluated only where the expression is known to mean what the
 * subkind claims.
 *
 * `@qarth/alphabet` labels a CHECK `check_xor` by keyword presence — `IS NULL`,
 * `IS NOT NULL`, `AND`, `OR`. That is right for documenso's two exclusive-arc
 * constraints, and it also admits expressions that are not exclusive arcs at
 * all ("both or neither" has every one of those keywords). Evaluating every
 * `check_xor` as "exactly one column set" would turn the heuristic's false
 * positives into observed facts. So the expression is parsed first, only the
 * literal two-column exclusive-arc shape is evaluated, and everything else
 * reads `unknown` — a declared value of every invariant element.
 *
 * Note what this can and cannot see. Postgres refuses a write that breaks a
 * CHECK, so a committed row never reads `violated`; the observable transitions
 * are a row appearing (nothing → holds) and disappearing (holds → nothing).
 */

interface Atom {
  readonly column: string;
  readonly isNull: boolean;
}

function parseConjunction(disjunct: string): Atom[] | null {
  const atoms: Atom[] = [];
  for (const part of disjunct.replace(/^\(\s*|\s*\)$/g, "").split(/\s+AND\s+/)) {
    const match = /^(\w+)\s+IS\s+(NOT\s+)?NULL$/.exec(part.trim());
    const column = match?.[1];
    if (match === null || column === undefined) {
      return null;
    }
    atoms.push({ column, isNull: match[2] === undefined });
  }
  return atoms;
}

/** `(a IS NULL AND b IS NOT NULL) OR (a IS NOT NULL AND b IS NULL)`, in any order. */
export function isTwoColumnExclusiveArc(expression: string, columns: readonly string[]): boolean {
  if (columns.length !== 2) {
    return false;
  }
  const wanted = new Set(columns.map((column) => column.toUpperCase()));
  const normalised = expression.replace(/"/g, "").replace(/\s+/g, " ").trim().toUpperCase();
  const disjuncts = normalised.split(/\s+OR\s+/);
  if (disjuncts.length !== 2) {
    return false;
  }

  const setColumns: string[] = [];
  for (const disjunct of disjuncts) {
    const atoms = parseConjunction(disjunct);
    if (atoms?.length !== 2) {
      return false;
    }
    const named = new Set(atoms.map((atom) => atom.column));
    if (named.size !== 2 || ![...named].every((column) => wanted.has(column))) {
      return false;
    }
    const set = atoms.filter((atom) => !atom.isNull);
    const only = set[0];
    if (set.length !== 1 || only === undefined) {
      return false;
    }
    setColumns.push(only.column);
  }
  return setColumns[0] !== setColumns[1];
}

export function readInvariant(spec: InvariantSpec, image: Row): Reading {
  if (spec.subkind !== "check_xor" || !isTwoColumnExclusiveArc(spec.expression, spec.columns)) {
    return { kind: "value", value: "unknown" };
  }
  const set = spec.columns.filter(
    (column) => columnValue(image, spec.table, column) !== null,
  ).length;
  return { kind: "value", value: set === 1 ? "holds" : "violated" };
}
