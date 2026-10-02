import type { DecodedTransaction, Row, RowChange } from "@qarth/capture";

export function insert(table: string, after: Row, txId = "0"): RowChange {
  return { txId, table, op: "insert", before: null, after };
}

export function update(table: string, before: Row | null, after: Row, txId = "0"): RowChange {
  return { txId, table, op: "update", before, after };
}

export function remove(table: string, before: Row | null, txId = "0"): RowChange {
  return { txId, table, op: "delete", before, after: null };
}

export function tx(xid: string, ...changes: RowChange[]): DecodedTransaction {
  return {
    xid,
    changes: changes.map((c) => ({ ...c, txId: xid })),
    toast: [],
    messages: [],
    truncated: [],
  };
}
