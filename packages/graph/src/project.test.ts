import { describe, expect, test } from "bun:test";
import { transition } from "#src/fixtures.test-support.ts";
import { observedEdges, projectTransition } from "#src/project.ts";
import type { StateView } from "#src/views.ts";

const STATUS = "col:Envelope.status";
const CARDINALITY = "rel:Envelope.id<-Recipient.envelopeId:cardinality";

const OUT_FOR_SIGNATURE: StateView = {
  key: "k:out-for-signature",
  name: "Document out for signature",
  valuations: [
    { element: STATUS, value: "PENDING" },
    { element: CARDINALITY, value: "many" },
  ],
};
const DRAFT: StateView = {
  key: "k:draft",
  name: "Draft",
  valuations: [{ element: STATUS, value: "DRAFT" }],
};
const FIELD_INSERTED: StateView = {
  key: "k:field",
  name: "Field filled",
  valuations: [{ element: "col:Field.inserted", value: "true" }],
};

describe("projectTransition", () => {
  // Only the recipient count moved. Without the unchanged status in the
  // transition, "PENDING with many recipients" could never be decided.
  test("a two-element state is entered when the element that did not move already matched", () => {
    const t = transition("t1", [
      { element: STATUS, before: "PENDING", after: "PENDING" },
      { element: CARDINALITY, before: "one", after: "many" },
    ]);
    expect(projectTransition(t, [OUT_FOR_SIGNATURE, DRAFT])).toEqual({
      entered: ["k:out-for-signature"],
      exited: [],
      unevaluable: [],
    });
  });

  test("leaving one state for another reports both", () => {
    const t = transition("t1", [
      { element: STATUS, before: "DRAFT", after: "PENDING" },
      { element: CARDINALITY, before: "many", after: "many" },
    ]);
    expect(projectTransition(t, [OUT_FOR_SIGNATURE, DRAFT])).toEqual({
      entered: ["k:out-for-signature"],
      exited: ["k:draft"],
      unevaluable: [],
    });
  });

  test("a state missing one of its elements is unevaluable, not 'did not hold'", () => {
    const t = transition("t1", [{ element: STATUS, before: "DRAFT", after: "PENDING" }]);
    expect(projectTransition(t, [OUT_FOR_SIGNATURE]).unevaluable).toEqual(["k:out-for-signature"]);
  });

  test("a state about another table is skipped", () => {
    const t = transition("t1", [{ element: STATUS, before: "DRAFT", after: "PENDING" }]);
    expect(projectTransition(t, [FIELD_INSERTED])).toEqual({
      entered: [],
      exited: [],
      unevaluable: [],
    });
  });

  test("a row appearing enters the states it satisfies", () => {
    const t = transition("t1", [{ element: STATUS, before: null, after: "DRAFT" }]);
    expect(projectTransition(t, [DRAFT]).entered).toEqual(["k:draft"]);
  });
});

describe("observedEdges", () => {
  const move = [
    { element: STATUS, before: "DRAFT", after: "PENDING" },
    { element: CARDINALITY, before: "many", after: "many" },
  ];

  test("counts identical crossings and ignores transitions that crossed nothing", () => {
    const edges = observedEdges(
      [
        transition("t1", move),
        transition("t2", move),
        transition("t3", [{ element: STATUS, before: "PENDING", after: "PENDING" }]),
      ],
      [OUT_FOR_SIGNATURE, DRAFT],
    );
    expect(edges).toEqual([
      { anchorTable: "Envelope", exited: ["k:draft"], entered: ["k:out-for-signature"], count: 2 },
    ]);
  });

  test("setup-span transitions are not edges", () => {
    expect(
      observedEdges([transition("t1", move, { span: "setup" })], [OUT_FOR_SIGNATURE, DRAFT]),
    ).toEqual([]);
  });
});
