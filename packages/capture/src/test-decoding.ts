import type { RowOp } from "#src/row.ts";

/**
 * One line of `test_decoding` output, parsed.
 *
 * The grammar is the plugin's source, `contrib/test_decoding/test_decoding.c`,
 * checked against real output from postgres:15 (the fixture beside this file):
 *
 *   BEGIN <xid> · COMMIT <xid>                          include-xids on
 *   table <schema>.<table>: INSERT: <columns>
 *   table <schema>.<table>: UPDATE: [old-key: <columns> new-tuple:] <columns>
 *   table <schema>.<table>: DELETE: <columns>
 *   table <a>, <b>: TRUNCATE: <flags>
 *
 * Every column is preceded by one space: ` name[type]:value`. Names are
 * `quote_identifier`ed. Types come from `format_type_be` and may nest brackets
 * (`tags[text[]]`), so a type ends at the first `]:`. Values are `null`,
 * `unchanged-toast-datum`, a bare token for numeric and boolean types, `B'…'`
 * for bit strings, and a `'…'` literal with `''` escaping for everything else —
 * a literal may hold spaces, newlines, and the text `new-tuple:`.
 *
 * `test_decoding` is an example plugin and its format is not a stable interface
 * (E4 protocol §11). This parser is E4's reader, not a promise about capture's.
 */

export type DecodedValue =
  | { readonly kind: "null" }
  | { readonly kind: "unchanged-toast" }
  | { readonly kind: "text"; readonly text: string };

export interface DecodedColumn {
  readonly name: string;
  readonly type: string;
  readonly value: DecodedValue;
}

export interface QualifiedTable {
  readonly schema: string;
  readonly table: string;
}

export interface ChangeLine extends QualifiedTable {
  readonly kind: "change";
  readonly op: RowOp;
  /** Null when the line carried no prior image. */
  readonly old: readonly DecodedColumn[] | null;
  /** Null for a delete, or `(no-tuple-data)`. */
  readonly new: readonly DecodedColumn[] | null;
}

/**
 * A logical-decoding message — `pg_logical_emit_message`.
 *
 * This is how a test run marks its own boundaries in the same ordered stream as
 * the writes, so attribution reads spans out of the WAL rather than correlating
 * wall-clock times (E3 R2).
 */
export interface MessageLine {
  readonly kind: "message";
  readonly transactional: boolean;
  readonly prefix: string;
  readonly content: string;
}

export type DecodedLine =
  | { readonly kind: "begin"; readonly xid: string }
  | { readonly kind: "commit"; readonly xid: string }
  | ChangeLine
  | MessageLine
  | { readonly kind: "truncate"; readonly tables: readonly QualifiedTable[] };

export class DecodingParseError extends Error {
  readonly at: number;

  constructor(message: string, data: string, at: number) {
    super(
      `${message} at ${String(at)}: ${JSON.stringify(data.slice(Math.max(0, at - 30), at + 30))}`,
    );
    this.name = "DecodingParseError";
    this.at = at;
  }
}

const NO_TUPLE = " (no-tuple-data)";

class Cursor {
  at = 0;
  readonly data: string;

  constructor(data: string) {
    this.data = data;
  }

  get done(): boolean {
    return this.at >= this.data.length;
  }

  sees(text: string): boolean {
    return this.data.startsWith(text, this.at);
  }

  expect(text: string): void {
    if (!this.sees(text)) {
      this.fail(`expected ${JSON.stringify(text)}`);
    }
    this.at += text.length;
  }

  fail(message: string): never {
    throw new DecodingParseError(message, this.data, this.at);
  }

  /** A `quote_identifier` result: quoted with `""` escaping, or bare up to one of `stops`. */
  identifier(stops: string): string {
    if (this.sees('"')) {
      return this.quoted('"');
    }
    const start = this.at;
    while (!this.done && !stops.includes(this.data[this.at] ?? "")) {
      this.at += 1;
    }
    if (this.at === start) {
      this.fail("expected an identifier");
    }
    return this.data.slice(start, this.at);
  }

  quoted(quote: string): string {
    this.expect(quote);
    let text = "";
    for (;;) {
      const end = this.data.indexOf(quote, this.at);
      if (end < 0) {
        this.fail("unterminated quoted text");
      }
      text += this.data.slice(this.at, end);
      this.at = end + 1;
      if (!this.sees(quote)) {
        return text;
      }
      text += quote;
      this.at += 1;
    }
  }

  /** A keyword value only when a column boundary follows it. */
  keyword(word: string): boolean {
    const next = this.data[this.at + word.length];
    if (this.sees(word) && (next === undefined || next === " ")) {
      this.at += word.length;
      return true;
    }
    return false;
  }

  value(): DecodedValue {
    if (this.keyword("null")) {
      return { kind: "null" };
    }
    if (this.keyword("unchanged-toast-datum")) {
      return { kind: "unchanged-toast" };
    }
    if (this.sees("'")) {
      return { kind: "text", text: this.quoted("'") };
    }
    if (this.sees("B'")) {
      this.at += 1;
      return { kind: "text", text: this.quoted("'") };
    }
    const end = this.data.indexOf(" ", this.at);
    const stop = end < 0 ? this.data.length : end;
    if (stop === this.at) {
      this.fail("expected a value");
    }
    const text = this.data.slice(this.at, stop);
    this.at = stop;
    return { kind: "text", text };
  }

  /** Columns until the end, or until ` new-tuple:` when reading an old key. */
  columns(untilNewTuple: boolean): DecodedColumn[] {
    const columns: DecodedColumn[] = [];
    while (!this.done) {
      if (untilNewTuple && this.sees(" new-tuple:")) {
        return columns;
      }
      this.expect(" ");
      const name = this.identifier("[");
      this.expect("[");
      const end = this.data.indexOf("]:", this.at);
      if (end < 0) {
        this.fail("unterminated type");
      }
      const type = this.data.slice(this.at, end);
      this.at = end + 2;
      columns.push({ name, type, value: this.value() });
      if (!this.done && !this.sees(" ")) {
        this.fail("expected a column boundary");
      }
    }
    if (untilNewTuple) {
      this.fail("old-key without new-tuple");
    }
    return columns;
  }

  tuple(untilNewTuple: boolean): DecodedColumn[] | null {
    if (this.sees(NO_TUPLE) && (untilNewTuple || this.at + NO_TUPLE.length === this.data.length)) {
      this.at += NO_TUPLE.length;
      return null;
    }
    return this.columns(untilNewTuple);
  }
}

const OPS: Readonly<Record<string, RowOp>> = {
  INSERT: "insert",
  UPDATE: "update",
  DELETE: "delete",
};

export function parseTestDecodingLine(data: string): DecodedLine {
  const frame = /^(BEGIN|COMMIT)(?: (\d+))?$/.exec(data);
  if (frame !== null) {
    const xid = frame[2];
    if (xid === undefined) {
      throw new DecodingParseError(
        "transaction frame without an xid — include-xids is off",
        data,
        0,
      );
    }
    return frame[1] === "BEGIN" ? { kind: "begin", xid } : { kind: "commit", xid };
  }

  // `message: transactional: 1 prefix: qarth, sz: 12 content:begin:body:t1`
  const message = /^message: transactional: ([01]) prefix: (.*?), sz: (\d+) content:(.*)$/s.exec(
    data,
  );
  if (message !== null) {
    return {
      kind: "message",
      transactional: message[1] === "1",
      prefix: message[2] ?? "",
      content: message[4] ?? "",
    };
  }

  const cursor = new Cursor(data);
  cursor.expect("table ");
  const tables: QualifiedTable[] = [];
  for (;;) {
    const schema = cursor.identifier(".");
    cursor.expect(".");
    tables.push({ schema, table: cursor.identifier(":,") });
    if (!cursor.sees(", ")) {
      break;
    }
    cursor.expect(", ");
  }
  cursor.expect(": ");
  const word = cursor.identifier(":");
  cursor.expect(":");

  if (word === "TRUNCATE") {
    return { kind: "truncate", tables };
  }
  const op = OPS[word];
  const target = tables[0];
  if (op === undefined || target === undefined || tables.length !== 1) {
    return cursor.fail(`unsupported change ${JSON.stringify(word)}`);
  }

  if (op === "insert") {
    return { kind: "change", ...target, op, old: null, new: cursor.tuple(false) };
  }
  if (op === "delete") {
    return { kind: "change", ...target, op, old: cursor.tuple(false), new: null };
  }
  if (cursor.sees(" old-key:")) {
    cursor.expect(" old-key:");
    const old = cursor.columns(true);
    cursor.expect(" new-tuple:");
    return { kind: "change", ...target, op, old, new: cursor.tuple(false) };
  }
  return { kind: "change", ...target, op, old: null, new: cursor.tuple(false) };
}
