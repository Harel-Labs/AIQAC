import { describe, expect, test } from "bun:test";
import { matchNaiveStates, tokenise } from "#src/posthoc.ts";
import { naiveBodySchema, type ElementView } from "#src/schema.ts";

const ELEMENTS: ElementView[] = [
  { id: "col:Document.status", values: ["DRAFT", "PENDING"], derivedFrom: null },
  { id: "col:Invoice.paymentState", values: ["unpaid", "paid"], derivedFrom: null },
];

function naive(states: { name: string; description: string }[]) {
  return naiveBodySchema.parse({ states });
}

describe("tokenise", () => {
  test("splits camelCase and drops the id prefix", () => {
    expect(tokenise("col:Document.paymentState")).toEqual(["document", "payment"]);
  });

  test("drops single characters and stopwords", () => {
    expect(tokenise("a_of_x_signed")).toEqual(["signed"]);
  });
});

describe("matchNaiveStates", () => {
  test("a clear overlap resolves", () => {
    const result = matchNaiveStates(
      naive([{ name: "invoice_unpaid", description: "The invoice payment is still unpaid" }]),
      ELEMENTS,
    );
    expect(result.matches[0]?.element).toBe("col:Invoice.paymentState");
    expect(result.resolved).toBe(1);
  });

  // The distinction between "nothing matched" and "I could not tell" is the
  // failure this project exists to name. A heuristic that always answers is a
  // heuristic that cannot fail.
  test("prose with no overlap is unresolved, not forced onto the nearest element", () => {
    const result = matchNaiveStates(
      naive([{ name: "onboarding_complete", description: "the tenant finished setup" }]),
      ELEMENTS,
    );
    expect(result.matches[0]?.resolved).toBe(false);
    expect(result.matches[0]?.element).toBeNull();
    expect(result.unresolved).toBe(1);
  });

  test("a tie is refused rather than broken", () => {
    const ambiguous: ElementView[] = [
      { id: "col:Order.state", values: ["open"], derivedFrom: null },
      { id: "col:Order.state2", values: ["open"], derivedFrom: null },
    ];
    const result = matchNaiveStates(
      naive([{ name: "order_open", description: "the order is open" }]),
      ambiguous,
    );
    expect(result.matches[0]?.resolved).toBe(false);
    expect(result.unresolved).toBe(1);
  });

  test("a single shared token is below the threshold", () => {
    const result = matchNaiveStates(
      naive([{ name: "document", description: "" }]),
      ELEMENTS,
    );
    expect(result.matches[0]?.resolved).toBe(false);
  });

  test("an empty vocabulary resolves nothing", () => {
    const result = matchNaiveStates(naive([{ name: "x", description: "y" }]), []);
    expect(result.resolved).toBe(0);
    expect(result.unresolved).toBe(1);
  });
});
