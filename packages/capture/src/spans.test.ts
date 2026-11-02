import { describe, expect, test } from "bun:test";
import type { DecodedTransaction } from "#src/decoded.ts";
import type { RowChange } from "#src/row.ts";
import { attributeSpans, parseMarker, testWrites } from "#src/spans.ts";
import type { MessageLine } from "#src/test-decoding.ts";

function message(content: string, prefix = "qarth", transactional = true): MessageLine {
  return { kind: "message", transactional, prefix, content };
}

let serial = 0;

/** A transaction is its markers and which tables it wrote — nothing else matters here. */
function tx(parts: {
  messages?: readonly MessageLine[];
  writes?: readonly string[];
  truncated?: readonly string[];
}): DecodedTransaction {
  serial += 1;
  const xid = String(serial);
  const changes: RowChange[] = (parts.writes ?? []).map((table) => ({
    txId: xid,
    table,
    op: "insert",
    before: null,
    after: { id: xid },
  }));
  return {
    xid,
    changes,
    toast: [],
    messages: parts.messages ?? [],
    truncated: parts.truncated ?? [],
  };
}

const begin = (span: string, testId: string): MessageLine => message(`begin:${span}:${testId}`);
const end = (span: string, testId: string): MessageLine => message(`end:${span}:${testId}`);

describe("parseMarker", () => {
  test("reads the three fields, and keeps colons in the test id", () => {
    expect(parseMarker("begin:body:suite.ts > sends > when it is due")).toEqual({
      kind: "begin",
      span: "body",
      testId: "suite.ts > sends > when it is due",
    });
    expect(parseMarker("end:teardown:a:b:c")).toEqual({
      kind: "end",
      span: "teardown",
      testId: "a:b:c",
    });
  });

  test("refuses a span it does not know, a missing test id, and anything else", () => {
    expect(parseMarker("begin:setup:")).toBeNull();
    expect(parseMarker("begin:bodyish:t1")).toBeNull();
    expect(parseMarker("start:body:t1")).toBeNull();
    expect(parseMarker("t1")).toBeNull();
  });
});

describe("attributeSpans", () => {
  test("writes between two markers are bounded to that test, and the marker transaction is not one", () => {
    const write = tx({ writes: ["Envelope"] });
    const walk = attributeSpans([
      tx({ messages: [begin("body", "t1")] }),
      write,
      tx({ messages: [end("body", "t1")] }),
    ]);

    expect(walk.attributed).toEqual([
      { transaction: write, attribution: { testId: "t1", provenance: "bounded" }, span: "body" },
    ]);
    expect(walk.unattributable).toEqual([]);
    expect(walk.tests).toEqual(["t1"]);
    expect(walk.brokenMarkers).toEqual([]);
  });

  test("a write outside every span is unattributable, never the test either side of it", () => {
    const before = tx({ writes: ["Job"] });
    const after = tx({ writes: ["Job"] });
    const walk = attributeSpans([
      before,
      tx({ messages: [begin("body", "t1")] }),
      tx({ writes: ["Envelope"] }),
      tx({ messages: [end("body", "t1")] }),
      after,
    ]);

    expect(walk.unattributable).toEqual([before, after]);
    expect(walk.attributed.map((a) => a.attribution.testId)).toEqual(["t1"]);
  });

  test("a transaction that both opens a span and writes belongs to the span it opened", () => {
    const wrapped = tx({ messages: [begin("body", "t1")], writes: ["Envelope"] });
    const walk = attributeSpans([wrapped, tx({ messages: [end("body", "t1")] })]);

    expect(walk.attributed.map((a) => a.transaction)).toEqual([wrapped]);
  });

  test("another tool's message opens nothing", () => {
    const write = tx({ messages: [message("begin:body:t1", "otel")], writes: ["Envelope"] });
    const walk = attributeSpans([write]);

    expect(walk.unattributable).toEqual([write]);
    expect(walk.tests).toEqual([]);
    expect(walk.brokenMarkers).toEqual([]);
  });

  test("an end that closes nothing, and a begin inside an open span, are both recorded", () => {
    const walk = attributeSpans([
      tx({ messages: [end("body", "t0")] }),
      tx({ messages: [begin("body", "t1")] }),
      tx({ messages: [begin("body", "t2")] }),
      tx({ writes: ["Envelope"] }),
    ]);

    expect(walk.brokenMarkers).toEqual([
      "end body:t0 closes nothing",
      "begin body:t2 inside body:t1",
    ]);
    expect(walk.attributed.map((a) => a.attribution.testId)).toEqual(["t2"]);
  });

  test("an end for the wrong span closes the open one rather than carrying its writes on", () => {
    const orphan = tx({ writes: ["Envelope"] });
    const walk = attributeSpans([
      tx({ messages: [begin("body", "t1")] }),
      tx({ messages: [end("setup", "t1")] }),
      orphan,
    ]);

    expect(walk.brokenMarkers).toEqual(["end setup:t1 closes body:t1"]);
    expect(walk.unattributable).toEqual([orphan]);
  });

  test("a qarth marker nobody can read is recorded, and never silently dropped", () => {
    const unreadable = tx({ messages: [message("body t1")], writes: ["Envelope"] });
    const walk = attributeSpans([unreadable]);

    expect(walk.brokenMarkers).toEqual([`unreadable marker "body t1" in ${unreadable.xid}`]);
    expect(walk.unattributable).toEqual([unreadable]);
  });

  test("a non-transactional marker is applied where it sits and reported as a protocol break", () => {
    const opener = tx({ messages: [message("begin:body:t1", "qarth", false)] });
    const write = tx({ writes: ["Envelope"] });
    const walk = attributeSpans([opener, write]);

    expect(walk.brokenMarkers).toEqual([`non-transactional marker body:t1 in ${opener.xid}`]);
    expect(walk.attributed.map((a) => a.transaction)).toEqual([write]);
  });
});

describe("messages that are not boundaries", () => {
  test("are kept with the span open at their own position, even in a transaction that wrote nothing", () => {
    // A mutation trigger reports firing in a transaction of its own; the write
    // path would skip it as nobody's work.
    const walk = attributeSpans([
      tx({ messages: [begin("body", "t1")] }),
      tx({ messages: [message("freeze:col:Booking.status", "qarth.fired", false)] }),
      tx({ messages: [end("body", "t1"), begin("teardown", "t1")] }),
      tx({ messages: [message("drop:x", "qarth.fired", false)] }),
      tx({ messages: [end("teardown", "t1")] }),
      tx({ messages: [message("orphan:y", "qarth.fired", false)] }),
    ]);
    expect(walk.messages).toEqual([
      { prefix: "qarth.fired", content: "freeze:col:Booking.status", testId: "t1", span: "body" },
      { prefix: "qarth.fired", content: "drop:x", testId: "t1", span: "teardown" },
      { prefix: "qarth.fired", content: "orphan:y", testId: null, span: null },
    ]);
    // and none of them is a boundary, so none is a broken marker
    expect(walk.brokenMarkers).toEqual([]);
  });
});

describe("testWrites", () => {
  test("body rows count, setup and teardown rows are kept apart, and tables come from the body only", () => {
    const walk = attributeSpans([
      tx({ messages: [begin("setup", "t1")] }),
      tx({ writes: ["Fixture", "Fixture"] }),
      tx({ messages: [end("setup", "t1")] }),
      tx({ messages: [begin("body", "t1")] }),
      tx({ writes: ["Recipient", "Envelope"] }),
      tx({ writes: ["Envelope"] }),
      tx({ messages: [end("body", "t1")] }),
      tx({ messages: [begin("teardown", "t1")] }),
      tx({ writes: ["Fixture"] }),
      tx({ messages: [end("teardown", "t1")] }),
    ]);

    expect(testWrites(walk)).toEqual([
      {
        testId: "t1",
        tables: ["Envelope", "Recipient"],
        bodyTransactions: 2,
        bodyRows: 3,
        fixtureRows: 3,
        truncated: false,
      },
    ]);
  });

  test("a test that marked a span and wrote nothing is a row of zeroes, not an absence", () => {
    const walk = attributeSpans([
      tx({ messages: [begin("body", "t1")] }),
      tx({ messages: [end("body", "t1")] }),
    ]);

    expect(testWrites(walk)).toEqual([
      {
        testId: "t1",
        tables: [],
        bodyTransactions: 0,
        bodyRows: 0,
        fixtureRows: 0,
        truncated: false,
      },
    ]);
  });

  test("a TRUNCATE inside a span is attributed and flagged, though it folds no row", () => {
    const walk = attributeSpans([
      tx({ messages: [begin("body", "t1")] }),
      tx({ truncated: ["Envelope"] }),
      tx({ messages: [end("body", "t1")] }),
    ]);

    expect(walk.attributed).toHaveLength(1);
    expect(testWrites(walk)[0]).toMatchObject({
      bodyRows: 0,
      bodyTransactions: 1,
      truncated: true,
    });
  });

  test("tests sort byte-wise, not by when they ran", () => {
    const walk = attributeSpans([
      tx({ messages: [begin("body", "b")] }),
      tx({ writes: ["Envelope"] }),
      tx({ messages: [end("body", "b")] }),
      tx({ messages: [begin("body", "A")] }),
      tx({ writes: ["Envelope"] }),
      tx({ messages: [end("body", "A")] }),
    ]);

    expect(testWrites(walk).map((w) => w.testId)).toEqual(["A", "b"]);
    expect(walk.tests).toEqual(["b", "A"]);
  });
});
