import type { Row, RowChange } from "#src/row.ts";
import {
  parseTestDecodingLine,
  type ChangeLine,
  type DecodedColumn,
  type MessageLine,
  type QualifiedTable,
} from "#src/test-decoding.ts";

/**
 * Decoded lines → transactions → `RowChange`s.
 *
 * Two facts about `test_decoding` shape the images, both measured on
 * postgres:15 and both in the fixture:
 *
 * - A prior-row image omits NULL columns. The plugin prints old tuples with
 *   `skip_nulls`, under REPLICA IDENTITY FULL as much as under DEFAULT. So for a
 *   FULL table an absent column in a prior row *is* NULL, and is filled as one.
 *   For any other table the prior row is the key alone, and absent means unknown
 *   — nothing is filled, and capture refuses to read a column that is not there.
 * - An unchanged, out-of-line TOASTed value arrives in the new tuple as
 *   `unchanged-toast-datum`. Under FULL the prior row carries it detoasted, so it
 *   is copied across. Without one it stays absent, and is reported.
 *
 * Only `public` is read: that is what the catalog, the alphabet and replica
 * identity cover.
 */

export interface DecodingTable {
  /** Every column, from the catalog of the database being decoded. */
  readonly columns: readonly string[];
  readonly replicaFull: boolean;
}

/** Keyed by table name in `public`. */
export type DecodingCatalog = ReadonlyMap<string, DecodingTable>;

/** One row from `pg_logical_slot_*_changes`, structurally. */
export interface SlotRow {
  readonly xid: string;
  readonly data: string;
}

export type FramedLine =
  | ChangeLine
  | MessageLine
  | { readonly kind: "truncate"; readonly tables: readonly QualifiedTable[] };

export interface FramedTransaction {
  readonly xid: string;
  readonly lines: readonly FramedLine[];
}

export interface ToastNote {
  readonly table: string;
  readonly column: string;
  /** False: no prior image carried the value, so the column is absent from the new row. */
  readonly resolved: boolean;
}

export interface DecodedTransaction {
  readonly xid: string;
  readonly changes: readonly RowChange[];
  readonly toast: readonly ToastNote[];
  /** Markers a test runner emitted, in stream order. */
  readonly messages: readonly MessageLine[];
  /**
   * Tables this transaction emptied.
   *
   * TRUNCATE carries no row-level changes, so nothing here can be folded into a
   * transition — but it is not an error either: a suite that resets fixtures
   * between tests truncates constantly. Recorded so a caller knows the mirror
   * and the counts for these tables no longer describe the database.
   */
  readonly truncated: readonly string[];
}

export class DecodingFramingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecodingFramingError";
  }
}

export class UnsupportedDecodingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedDecodingError";
  }
}

export function frameTransactions(rows: readonly SlotRow[]): FramedTransaction[] {
  const transactions: FramedTransaction[] = [];
  let open: { xid: string; lines: FramedLine[] } | null = null;
  for (const row of rows) {
    const line = parseTestDecodingLine(row.data);
    if (line.kind === "begin") {
      if (open !== null) {
        throw new DecodingFramingError(`BEGIN ${line.xid} inside open transaction ${open.xid}`);
      }
      open = { xid: line.xid, lines: [] };
    } else if (open === null && line.kind === "message") {
      // A message arrives unframed, and that is normal rather than broken:
      // `skip-empty-xacts` suppresses the BEGIN/COMMIT of a transaction that
      // carries no row change, and test_decoding's message callback does not
      // force them back. Observed on postgres:15 — scripts/e3-marker-smoke.ts.
      //
      // The row still carries its xid, and a transactional message is decoded
      // at its transaction's commit, so this is one transaction whose only
      // content is the marker. A non-transactional one is decoded where it was
      // written instead; that is not a framing question, and `attributeSpans`
      // records it as the protocol break it is.
      transactions.push({ xid: row.xid, lines: [line] });
      continue;
    } else if (open === null) {
      throw new DecodingFramingError(`${line.kind} outside any transaction (slot xid ${row.xid})`);
    } else if (line.kind === "commit") {
      if (line.xid !== open.xid) {
        throw new DecodingFramingError(`COMMIT ${line.xid} closes open transaction ${open.xid}`);
      }
      transactions.push(open);
      open = null;
    } else {
      open.lines.push(line);
    }
    if (open !== null && row.xid !== open.xid) {
      throw new DecodingFramingError(`slot row xid ${row.xid} inside transaction ${open.xid}`);
    }
  }
  if (open !== null) {
    throw new DecodingFramingError(`transaction ${open.xid} has no COMMIT`);
  }
  return transactions;
}

function present(columns: readonly DecodedColumn[]): Map<string, string | null> {
  const values = new Map<string, string | null>();
  for (const column of columns) {
    if (column.value.kind !== "unchanged-toast") {
      values.set(column.name, column.value.kind === "null" ? null : column.value.text);
    }
  }
  return values;
}

function priorImage(columns: readonly DecodedColumn[], table: DecodingTable): Row {
  const values = present(columns);
  if (table.replicaFull) {
    for (const column of table.columns) {
      if (!values.has(column)) {
        values.set(column, null);
      }
    }
  }
  return Object.fromEntries(values);
}

export function decodeTransaction(
  transaction: FramedTransaction,
  catalog: DecodingCatalog,
): DecodedTransaction {
  const changes: RowChange[] = [];
  const toast: ToastNote[] = [];
  const messages: MessageLine[] = [];
  const truncated: string[] = [];
  for (const line of transaction.lines) {
    if (line.kind === "message") {
      messages.push(line);
      continue;
    }
    if (line.kind === "truncate") {
      truncated.push(...line.tables.filter((t) => t.schema === "public").map((t) => t.table));
      continue;
    }
    const table = line.schema === "public" ? catalog.get(line.table) : undefined;
    if (table === undefined) {
      throw new UnsupportedDecodingError(
        `${line.schema}.${line.table} is not a catalogued public table`,
      );
    }

    const before = line.old === null ? null : priorImage(line.old, table);
    let after: Row | null = null;
    if (line.new !== null) {
      const values = present(line.new);
      for (const column of line.new) {
        if (column.value.kind === "unchanged-toast") {
          const carried =
            before !== null && Object.hasOwn(before, column.name) ? before[column.name] : undefined;
          if (carried !== undefined && carried !== null) {
            values.set(column.name, carried);
          }
          toast.push({ table: line.table, column: column.name, resolved: values.has(column.name) });
        }
      }
      after = Object.fromEntries(values);
    }
    changes.push({ txId: transaction.xid, table: line.table, op: line.op, before, after });
  }
  return { xid: transaction.xid, changes, toast, messages, truncated };
}
