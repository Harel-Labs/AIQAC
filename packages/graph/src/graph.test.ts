import { describe, expect, test } from "bun:test";
import type { CaptureElement } from "@qarth/capture";
import { transition } from "#src/fixtures.test-support.ts";
import { assembleGraph, graphBodySchema } from "#src/graph.ts";

const STATUS = "col:Envelope.status";
const ELEMENTS: CaptureElement[] = [
  {
    kind: "columnar",
    id: STATUS,
    subkind: "enum",
    table: "Envelope",
    column: "status",
    values: ["DRAFT", "PENDING"],
  },
];
const WRITES = [{ table: "Envelope", column: "status", verb: "update" as const }];

const INPUT = {
  tests: [{ testId: "t1" }, { testId: "t2" }],
  transitions: [
    transition("t1", [{ element: STATUS, before: "DRAFT", after: "PENDING" }], { writes: WRITES }),
  ],
  elements: ELEMENTS,
};

describe("assembleGraph", () => {
  test("produces a body that satisfies its own schema, with no states", () => {
    const body = assembleGraph({ ...INPUT, states: null });
    expect(graphBodySchema.parse(body)).toEqual(body);
    expect(body.observedEdges).toEqual([]);
    expect(body.density.crossedState).toBeNull();
    expect(body.tests.map((t) => t.verdict)).toEqual(["valuation-change", "no-effect"]);
  });

  test("adds observed edges when states are given", () => {
    const body = assembleGraph({
      ...INPUT,
      states: [
        { key: "k:pending", name: "Pending", valuations: [{ element: STATUS, value: "PENDING" }] },
      ],
    });
    expect(body.observedEdges).toEqual([
      { anchorTable: "Envelope", exited: [], entered: ["k:pending"], count: 1 },
    ]);
  });
});

describe("graphBodySchema", () => {
  test("rejects tests out of order", () => {
    const body = assembleGraph({ ...INPUT, states: null });
    expect(() => graphBodySchema.parse({ ...body, tests: [...body.tests].reverse() })).toThrow();
  });

  test("rejects a ratio that is not an integer — bodies carry no floats", () => {
    const body = assembleGraph({ ...INPUT, states: null });
    expect(() =>
      graphBodySchema.parse({ ...body, density: { ...body.density, wroteRatio: 0.5 } }),
    ).toThrow();
  });
});
