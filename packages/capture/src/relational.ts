import { byteCompare } from "@qarth/core";
import { checkImages, columnValue, type RowChange } from "#src/row.ts";
import type { RelationalSpec } from "#src/vocabulary.ts";

/**
 * Relational predicates are derived from the change stream, not queried.
 *
 * The experimentation protocol settled this: an INSERT into a child table flips
 * the parent's existence predicate if it was the first row, and querying a
 * snapshot around every action was rejected as N queries that race anything
 * asynchronous. Deriving needs a starting count, so the counter is seeded from
 * a baseline taken when the slot is created and nothing is writing. A count
 * that goes negative means that baseline was wrong, and it says so.
 *
 * The move lands on the PARENT instance. A Recipient insert changes a fact about
 * an Envelope; an evaluator that only re-read the table that was written would
 * never notice, which is how a test that attaches recipients gets scored as
 * crossing no boundary.
 */

export type Cardinality = "zero" | "one" | "many";

export function cardinalityOf(count: number): Cardinality {
  if (count === 0) {
    return "zero";
  }
  return count === 1 ? "one" : "many";
}

export function existenceOf(count: number): "exists" | "not_exists" {
  return count > 0 ? "exists" : "not_exists";
}

export interface BaselineCount {
  readonly childTable: string;
  readonly childColumn: string;
  /** The referenced parent column's value, as text. */
  readonly parentValue: string;
  readonly count: number;
}

export interface CountMove {
  /** Always the `fk_cardinality` element; existence is derived from the same move. */
  readonly spec: RelationalSpec;
  readonly parentValue: string;
  readonly before: number;
  readonly after: number;
}

export class BaselineMismatchError extends Error {
  constructor(spec: RelationalSpec, parentValue: string) {
    super(
      `${spec.id} for parent ${parentValue} went below zero — the baseline was not taken while writers were quiet`,
    );
    this.name = "BaselineMismatchError";
  }
}

export class RelationalCounts {
  readonly #counts = new Map<string, Map<string, number>>();

  constructor(baseline: readonly BaselineCount[] = []) {
    for (const entry of baseline) {
      if (!Number.isInteger(entry.count) || entry.count < 0) {
        throw new Error(
          `baseline count for ${entry.childTable}.${entry.childColumn} is not a non-negative integer`,
        );
      }
      this.#bucket(entry.childTable, entry.childColumn).set(entry.parentValue, entry.count);
    }
  }

  count(childTable: string, childColumn: string, parentValue: string): number {
    return this.#counts.get(`${childTable}.${childColumn}`)?.get(parentValue) ?? 0;
  }

  apply(change: RowChange, relations: readonly RelationalSpec[]): CountMove[] {
    checkImages(change);
    const moves: CountMove[] = [];

    for (const spec of relations) {
      if (spec.subkind !== "fk_cardinality" || spec.childTable !== change.table) {
        continue;
      }
      const oldParent =
        change.before === null ? null : columnValue(change.before, change.table, spec.childColumn);
      const newParent =
        change.after === null ? null : columnValue(change.after, change.table, spec.childColumn);

      // Net per parent, so an update that leaves the foreign key alone moves nothing.
      const net = new Map<string, number>();
      if (oldParent !== null) {
        net.set(oldParent, (net.get(oldParent) ?? 0) - 1);
      }
      if (newParent !== null) {
        net.set(newParent, (net.get(newParent) ?? 0) + 1);
      }

      const bucket = this.#bucket(spec.childTable, spec.childColumn);
      for (const [parentValue, delta] of [...net].sort(([a], [b]) => byteCompare(a, b))) {
        if (delta === 0) {
          continue;
        }
        const before = bucket.get(parentValue) ?? 0;
        const after = before + delta;
        if (after < 0) {
          throw new BaselineMismatchError(spec, parentValue);
        }
        bucket.set(parentValue, after);
        moves.push({ spec, parentValue, before, after });
      }
    }
    return moves;
  }

  #bucket(childTable: string, childColumn: string): Map<string, number> {
    const key = `${childTable}.${childColumn}`;
    const existing = this.#counts.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created = new Map<string, number>();
    this.#counts.set(key, created);
    return created;
  }
}
