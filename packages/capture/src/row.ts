/**
 * One decoded row change — the only input capture's evaluators accept.
 *
 * Decoder-agnostic on purpose. Which logical-decoding plugin produces these
 * (`test_decoding`, `pgoutput`, `wal2json`) is E4's question and is not
 * answered yet, so the evaluators are written against this shape and that
 * choice cannot leak into them. Values are the decoder's text form with quoting
 * removed: `'PENDING'` arrives as `PENDING`, SQL NULL as `null`.
 */

export type Row = Readonly<Record<string, string | null>>;

export const ROW_OPS = ["insert", "update", "delete"] as const;
export type RowOp = (typeof ROW_OPS)[number];

export interface RowChange {
  /** The transaction the change committed in. One transition per tx, not per write. */
  readonly txId: string;
  /** Physical table name — what the WAL and the catalog report. */
  readonly table: string;
  readonly op: RowOp;
  /** Null for an insert; required for update and delete. */
  readonly before: Row | null;
  /** Null for a delete; required for insert and update. */
  readonly after: Row | null;
}

/**
 * An update or delete that arrived without its before-image.
 *
 * This is what a table without REPLICA IDENTITY FULL produces. Evaluating it
 * anyway would compare a predicate against a row that is not there and report
 * no change — "could not see it" filed as "nothing happened". So it throws.
 */
export class MissingBeforeImageError extends Error {
  readonly table: string;
  readonly txId: string;

  constructor(change: RowChange) {
    super(
      `${change.op} on ${change.table} in tx ${change.txId} has no before-image — ` +
        "the table is not REPLICA IDENTITY FULL, so its prior state is unknowable",
    );
    this.name = "MissingBeforeImageError";
    this.table = change.table;
    this.txId = change.txId;
  }
}

/** An image that is present but does not carry a column something needs. */
export class IncompleteImageError extends Error {
  readonly table: string;
  readonly column: string;

  constructor(table: string, column: string) {
    super(
      `image for ${table} does not carry ${column} — a partial image is not evidence of a value`,
    );
    this.name = "IncompleteImageError";
    this.table = table;
    this.column = column;
  }
}

export class MalformedChangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MalformedChangeError";
  }
}

/** Each op carries exactly the images it should. */
export function checkImages(change: RowChange): void {
  if (change.op !== "insert" && change.before === null) {
    throw new MissingBeforeImageError(change);
  }
  if (change.op !== "delete" && change.after === null) {
    throw new MalformedChangeError(
      `${change.op} on ${change.table} in tx ${change.txId} has no after-image`,
    );
  }
  if (change.op === "insert" && change.before !== null) {
    throw new MalformedChangeError(
      `insert on ${change.table} in tx ${change.txId} carries a before-image`,
    );
  }
  if (change.op === "delete" && change.after !== null) {
    throw new MalformedChangeError(
      `delete on ${change.table} in tx ${change.txId} carries an after-image`,
    );
  }
}

/** A column's value, refusing to read an absent key as NULL. */
export function columnValue(image: Row, table: string, column: string): string | null {
  if (!Object.hasOwn(image, column)) {
    throw new IncompleteImageError(table, column);
  }
  return image[column] ?? null;
}
