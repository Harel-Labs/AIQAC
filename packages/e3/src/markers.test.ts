import { parseMarker, MARKER_PREFIX as CAPTURE_PREFIX } from "@qarth/capture";
import { describe, expect, test } from "bun:test";
import {
  emitSql,
  MARKER_PREFIX,
  MarkerError,
  quoteLiteral,
  renderMarker,
} from "#src/hook/markers.ts";

/**
 * The emitter and the reader are two implementations of one grammar, and this
 * is where they meet. A change to either side that the other does not expect
 * fails here rather than in a corpus run, where it would look like a suite that
 * wrote nothing.
 */

describe("the grammar, rendered here and parsed by capture", () => {
  test("both sides agree on the prefix", () => {
    expect(MARKER_PREFIX).toBe(CAPTURE_PREFIX);
  });

  test("every span and kind survives the round trip", () => {
    for (const span of ["setup", "body", "teardown"] as const) {
      for (const kind of ["begin", "end"] as const) {
        expect(parseMarker(renderMarker(kind, span, "t1"))).toEqual({ kind, span, testId: "t1" });
      }
    }
  });

  test("a vitest task id and a test name full of punctuation both survive", () => {
    const ids = [
      "-1735821_0_0",
      "apps/web/src/lib/survey.test.ts > updates > when the user: is an owner",
      "tab\tand\nnewline",
      "unicode — ünïcödé",
    ];
    for (const id of ids) {
      expect(parseMarker(renderMarker("begin", "body", id))?.testId).toBe(id);
    }
  });

  test("an id that would make an unreadable marker is refused at the emitter", () => {
    expect(() => renderMarker("begin", "body", "")).toThrow(MarkerError);
    expect(() => renderMarker("begin", "body", "a\0b")).toThrow(MarkerError);
  });
});

describe("the statement that carries it", () => {
  test("is transactional, so the marker lands only if its commit does", () => {
    expect(emitSql("begin:body:t1")).toBe(
      "SELECT pg_logical_emit_message(true, 'qarth', 'begin:body:t1')",
    );
  });

  test("doubles a quote rather than letting a test name end the literal", () => {
    expect(quoteLiteral("it's")).toBe("'it''s'");
    expect(emitSql(renderMarker("begin", "body", "'); DROP TABLE t; --"))).toBe(
      "SELECT pg_logical_emit_message(true, 'qarth', 'begin:body:''); DROP TABLE t; --')",
    );
  });

  test("the escaped literal still parses back to the id it came from", () => {
    const id = "name with ' quote";
    const sql = emitSql(renderMarker("end", "teardown", id));
    const content = sql
      .slice(sql.indexOf(", '", sql.indexOf("'qarth'")) + 3, -2)
      .replaceAll("''", "'");
    expect(parseMarker(content)).toEqual({ kind: "end", span: "teardown", testId: id });
  });
});
