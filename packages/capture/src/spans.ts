import { byteCompare } from "@qarth/core";
import type { DecodedTransaction } from "#src/decoded.ts";
import { spanSchema, type Attribution, type Span } from "#src/transitions.ts";

/**
 * Which test a transaction belongs to, read out of the same stream as the writes.
 *
 * A test runner emits `pg_logical_emit_message` before and after each span, so
 * the boundary and the writes are ordered by the same LSN (E3 R2). Wall-clock
 * correlation would make attribution a heuristic, and a heuristic mints
 * `inferred` provenance, which `@qarth/core` rules out of every headline. So
 * nothing here mints anything but `bounded`: a write is between two markers or
 * it has no owner.
 *
 * A transaction outside every span is unattributable and is counted as such.
 * Background jobs and pool reuse produce real writes with no honest owner, and
 * the one thing that must never happen is silently assigning them to whichever
 * test was running at the time (E3 requirements §, the fifth bucket).
 */

export const MARKER_PREFIX = "qarth";

export interface Marker {
  readonly kind: "begin" | "end";
  readonly span: Span;
  readonly testId: string;
}

/** `begin:body:<testId>` — the test id may contain colons, so it is the remainder. */
export function parseMarker(content: string): Marker | null {
  const match = /^(begin|end):([a-z]+):(.+)$/s.exec(content);
  const kind = match?.[1];
  const span = spanSchema.safeParse(match?.[2]);
  const testId = match?.[3];
  if (kind === undefined || !span.success || testId === undefined) {
    return null;
  }
  return { kind: kind === "begin" ? "begin" : "end", span: span.data, testId };
}

/** Shaped so `withAttribution` can take the pair straight through. */
export interface AttributedTransaction {
  readonly transaction: DecodedTransaction;
  readonly attribution: Attribution;
  readonly span: Span;
}

export interface AttributedStream {
  /** sort key: stream order. */
  readonly attributed: readonly AttributedTransaction[];
  /** Transactions outside any span — never assigned to a test. sort key: stream order. */
  readonly unattributable: readonly DecodedTransaction[];
  /** Test ids seen, in the order their first marker appeared. */
  readonly tests: readonly string[];
  /**
   * Every protocol violation, in stream order. A non-empty list makes the run
   * uninterpretable rather than merely noisy: the fix is the harness, never the
   * threshold. Kept as text because the caller reports it and does not branch
   * on it.
   */
  readonly brokenMarkers: readonly string[];
  /**
   * Every message that is not a boundary, with the span open where it sat.
   *
   * Kept because a message can be the evidence rather than bookkeeping: a
   * mutation trigger reports that it fired with one, in a transaction that
   * otherwise wrote nothing and would be skipped as nobody's work. The span is
   * the one open at the message's own position, not at its transaction's end.
   * sort key: stream order.
   */
  readonly messages: readonly SpannedMessage[];
}

export interface SpannedMessage {
  readonly prefix: string;
  readonly content: string;
  /** Null outside every span. */
  readonly testId: string | null;
  readonly span: Span | null;
}

function place(marker: Marker): string {
  return `${marker.span}:${marker.testId}`;
}

/**
 * Walks the stream in order, holding at most one open span.
 *
 * A transaction that wrote nothing is never attributed and never counted as
 * unattributable: the runner's marker transaction is bookkeeping, not work.
 * A transaction that both marks a boundary and writes is attributed to the span
 * its own markers leave open — `messages` preserves stream order among markers
 * but not against the changes, so opening first is the only reading that serves
 * a runner wrapping each test in one transaction. When its markers leave
 * nothing open, its writes are unattributable like any other.
 */
export function attributeSpans(transactions: readonly DecodedTransaction[]): AttributedStream {
  const attributed: AttributedTransaction[] = [];
  const unattributable: DecodedTransaction[] = [];
  const tests: string[] = [];
  const brokenMarkers: string[] = [];
  const messages: SpannedMessage[] = [];
  let open: Marker | null = null;

  for (const transaction of transactions) {
    for (const message of transaction.messages) {
      if (message.prefix !== MARKER_PREFIX) {
        messages.push({
          prefix: message.prefix,
          content: message.content,
          testId: open?.testId ?? null,
          span: open?.span ?? null,
        });
        continue;
      }
      const marker = parseMarker(message.content);
      if (marker === null) {
        brokenMarkers.push(
          `unreadable marker ${JSON.stringify(message.content)} in ${transaction.xid}`,
        );
        continue;
      }
      if (!message.transactional) {
        // Decoded when emitted rather than when committed, so it is applied where
        // it sits — but its order against the writes is no longer the WAL's.
        brokenMarkers.push(`non-transactional marker ${place(marker)} in ${transaction.xid}`);
      }
      if (!tests.includes(marker.testId)) {
        tests.push(marker.testId);
      }
      if (marker.kind === "begin") {
        if (open !== null) {
          brokenMarkers.push(`begin ${place(marker)} inside ${place(open)}`);
        }
        open = marker;
      } else if (open === null || open.testId !== marker.testId || open.span !== marker.span) {
        brokenMarkers.push(
          `end ${place(marker)} closes ${open === null ? "nothing" : place(open)}`,
        );
        open = null;
      } else {
        open = null;
      }
    }
    // A transaction that wrote nothing is nobody's work — the runner's own
    // bookkeeping transaction is the common case, and counting it as an
    // unattributable write would invent a fifth-bucket entry out of a marker.
    if (transaction.changes.length === 0 && transaction.truncated.length === 0) {
      continue;
    }
    if (open === null) {
      unattributable.push(transaction);
    } else {
      attributed.push({
        transaction,
        attribution: { testId: open.testId, provenance: "bounded" },
        span: open.span,
      });
    }
  }
  return { attributed, unattributable, tests, brokenMarkers, messages };
}

export interface TestWrites {
  readonly testId: string;
  /** Tables, not elements: the stream carries tables and columns. sort key: byte-wise. */
  readonly tables: readonly string[];
  readonly bodyTransactions: number;
  readonly bodyRows: number;
  /** Rows written in setup or teardown. Excluded from every headline by R7. */
  readonly fixtureRows: number;
  /** Whether any span of this test emptied a table, which no row change records. */
  readonly truncated: boolean;
}

interface Accumulator {
  readonly tables: Set<string>;
  bodyTransactions: number;
  bodyRows: number;
  fixtureRows: number;
  truncated: boolean;
}

/**
 * Per-test write sets, body span only.
 *
 * R7: fixture construction crosses boundaries constantly and means nothing
 * about the assertion, so only the body counts — and the fixture rows are kept
 * beside it rather than discarded, because a test whose only writes are fixture
 * writes is a finding, not a blank. A test that marked a span and wrote nothing
 * is present with zeroes for the same reason.
 *
 * sort key: testId, byte-wise.
 */
export function testWrites(stream: AttributedStream): TestWrites[] {
  const byTest = new Map<string, Accumulator>();
  const accumulatorOf = (testId: string): Accumulator => {
    const existing = byTest.get(testId);
    if (existing !== undefined) {
      return existing;
    }
    const fresh: Accumulator = {
      tables: new Set(),
      bodyTransactions: 0,
      bodyRows: 0,
      fixtureRows: 0,
      truncated: false,
    };
    byTest.set(testId, fresh);
    return fresh;
  };

  for (const testId of stream.tests) {
    accumulatorOf(testId);
  }
  for (const entry of stream.attributed) {
    const accumulator = accumulatorOf(entry.attribution.testId);
    if (entry.span === "body") {
      accumulator.bodyTransactions += 1;
      accumulator.bodyRows += entry.transaction.changes.length;
      for (const change of entry.transaction.changes) {
        accumulator.tables.add(change.table);
      }
    } else {
      accumulator.fixtureRows += entry.transaction.changes.length;
    }
    accumulator.truncated ||= entry.transaction.truncated.length > 0;
  }
  return [...byTest]
    .map(([testId, accumulator]) => ({
      testId,
      tables: [...accumulator.tables].sort(byteCompare),
      bodyTransactions: accumulator.bodyTransactions,
      bodyRows: accumulator.bodyRows,
      fixtureRows: accumulator.fixtureRows,
      truncated: accumulator.truncated,
    }))
    .sort((a, b) => byteCompare(a.testId, b.testId));
}
