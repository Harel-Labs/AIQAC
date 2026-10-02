import { byteCompare } from "@qarth/core";
import { columnValue, IncompleteImageError, type Row } from "#src/row.ts";

/**
 * The vocabulary capture evaluates against, declared structurally.
 *
 * `@qarth/capture` is I/O tier and allowlisted to `@qarth/core` only, so it
 * cannot import `@qarth/alphabet`'s element types. These shapes mirror the
 * fields capture actually reads, and the CLI — which holds the wildcard —
 * adapts. The same arrangement as `ElementView` in `@qarth/states`.
 *
 * Table and column names are physical: `@qarth/schema` resolves `@map` and
 * `@@map` before the alphabet is built, so they match what the WAL reports.
 */

export interface ColumnarSpec {
  readonly kind: "columnar";
  readonly id: string;
  readonly subkind: "enum" | "boolean" | "nullable_fk" | "numeric" | "enum_set";
  readonly table: string;
  readonly column: string;
  readonly values: readonly string[];
}

export interface RelationalSpec {
  readonly kind: "relational";
  readonly id: string;
  readonly subkind: "fk_existence" | "fk_cardinality";
  readonly parentTable: string;
  readonly parentColumn: string;
  readonly childTable: string;
  readonly childColumn: string;
  /** `fk_existence` points at its `fk_cardinality`; evaluated from the same count. */
  readonly derivedFrom: string | null;
  readonly values: readonly string[];
}

export interface InvariantSpec {
  readonly kind: "invariant";
  readonly id: string;
  readonly subkind: "check_xor" | "check_expr" | "partial_unique";
  readonly table: string;
  readonly columns: readonly string[];
  /** The CHECK verbatim. `check_xor` is keyword-classified, so this is re-parsed before evaluating. */
  readonly expression: string;
  readonly values: readonly string[];
}

export type CaptureElement = ColumnarSpec | RelationalSpec | InvariantSpec;

export interface Vocabulary {
  readonly elements: readonly CaptureElement[];
  /**
   * Primary-key columns per physical table. The alphabet does not carry them;
   * at runtime they come from the catalog, in tests from fixtures.
   */
  readonly primaryKeys: ReadonlyMap<string, readonly string[]>;
}

export class MissingPrimaryKeyError extends Error {
  readonly table: string;

  constructor(table: string) {
    super(
      `no primary key known for ${table} — a row change cannot be folded onto an instance without one`,
    );
    this.name = "MissingPrimaryKeyError";
    this.table = table;
  }
}

export function primaryKeyOf(vocabulary: Vocabulary, table: string): readonly string[] {
  const key = vocabulary.primaryKeys.get(table);
  if (key === undefined || key.length === 0) {
    throw new MissingPrimaryKeyError(table);
  }
  return key;
}

/**
 * A stable instance identity: `[["id","1"]]`.
 *
 * Columns sort byte-wise so a composite key renders one way. A parent reached
 * through a foreign key renders the same way when the referenced column is the
 * whole primary key, which is what lets a relational delta and a row delta on
 * the same instance land in one transition.
 */
export function instanceKeyOf(image: Row, table: string, columns: readonly string[]): string {
  const pairs = [...columns].sort(byteCompare).map((column) => {
    const value = columnValue(image, table, column);
    if (value === null) {
      throw new IncompleteImageError(table, column);
    }
    return [column, value];
  });
  return JSON.stringify(pairs);
}

/** `col:User.roles[ADMIN]` → `ADMIN`. */
export function enumSetMember(elementId: string): string | null {
  return /\[([^\]]+)\]$/.exec(elementId)?.[1] ?? null;
}
