import { appendFileSync } from "node:fs";
import { connect, parseConnectionUrl, type Connection } from "./wire.ts";

/**
 * The emitter side of E3's R2: a boundary written into the WAL, in the same
 * ordered stream as the writes it bounds.
 *
 * The grammar is `<kind>:<span>:<testId>` under the prefix `qarth`, and
 * `@qarth/capture`'s `parseMarker` is its only reader. Two implementations of
 * one grammar is the point — `markers.test.ts` renders here and parses there,
 * so a change to either side has to face the other.
 *
 * Every emit is awaited before the test proceeds. That is what makes the
 * ordering a fact rather than a race: the marker's commit LSN precedes the
 * first write of the span it opens, because the statement returned before that
 * write was issued.
 */

export const MARKER_PREFIX = "qarth";

export type Span = "setup" | "body" | "teardown";
export type MarkerKind = "begin" | "end";

export class MarkerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarkerError";
  }
}

export function renderMarker(kind: MarkerKind, span: Span, testId: string): string {
  if (testId === "" || testId.includes("\0")) {
    throw new MarkerError(
      `test id is not usable as a marker: ${JSON.stringify(testId.slice(0, 40))}`,
    );
  }
  return `${kind}:${span}:${testId}`;
}

/** Doubling is the whole escape: the literal reaches the server byte for byte otherwise. */
export function quoteLiteral(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

export function emitSql(content: string): string {
  return `SELECT pg_logical_emit_message(true, ${quoteLiteral(MARKER_PREFIX)}, ${quoteLiteral(content)})`;
}

export interface EmittedMarker {
  readonly lsn: string;
  readonly kind: MarkerKind;
  readonly span: Span;
  readonly testId: string;
  /** The human name of the test, kept out of the WAL and here instead. */
  readonly name?: string;
}

export interface EmitterOptions {
  readonly url: string;
  /**
   * Where to append one JSON object per emitted marker.
   *
   * The log is not a convenience. It is the independent record the decoded
   * stream is checked against: a marker that was emitted and never decoded is a
   * lost boundary, and without this file that loss looks exactly like a test
   * that wrote nothing.
   */
  readonly logPath?: string;
  readonly timeoutMs?: number;
}

export interface MarkerEmitter {
  emit(kind: MarkerKind, span: Span, testId: string, name?: string): Promise<EmittedMarker>;
  close(): Promise<void>;
}

/**
 * One connection, opened on the first marker.
 *
 * It is a second session, not the suite's own: the suite's pool is its
 * business, and borrowing a connection from it would put a marker inside
 * whatever transaction that connection was in the middle of.
 */
export function openEmitter(options: EmitterOptions): MarkerEmitter {
  const target = parseConnectionUrl(options.url);
  let connection: Connection | null = null;
  let opening: Promise<Connection> | null = null;

  const session = async (): Promise<Connection> => {
    if (connection !== null) {
      return connection;
    }
    opening ??= connect(
      target,
      options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs },
    );
    connection = await opening;
    return connection;
  };

  return {
    emit: async (kind, span, testId, name) => {
      const content = renderMarker(kind, span, testId);
      const rows = await (await session()).query(emitSql(content));
      const lsn = rows[0]?.[0];
      if (lsn === null || lsn === undefined) {
        throw new MarkerError(`emitting ${content} returned no LSN`);
      }
      const emitted: EmittedMarker =
        name === undefined ? { lsn, kind, span, testId } : { lsn, kind, span, testId, name };
      if (options.logPath !== undefined) {
        // Synchronous: the log's order is the emit order, and a crash mid-suite
        // leaves every marker that had already been emitted.
        appendFileSync(options.logPath, `${JSON.stringify(emitted)}\n`, "utf8");
      }
      return emitted;
    },
    close: async () => {
      const open = connection;
      connection = null;
      opening = null;
      if (open !== null) {
        await open.end();
      }
    },
  };
}
