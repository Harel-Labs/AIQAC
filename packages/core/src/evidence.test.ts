import { describe, expect, test } from "bun:test";
import { AppEvidence, SuiteEvidence } from "#src/evidence.ts";

const APP_BODY = { deps: ["pg"], routes: ["/api/cart"], tables: ["carts"], queues: [] };
const SUITE_BODY = { runner: "vitest", testFiles: ["cart.test.ts"], testCount: 847 };

describe("the evidence wall, layer 1", () => {
  test("parse validates before minting", () => {
    expect(() => AppEvidence.parse({ deps: ["pg"] })).toThrow();
    expect(() => SuiteEvidence.parse({ runner: "vitest" })).toThrow();
  });

  test("parse rejects unknown keys rather than dropping them", () => {
    expect(() => AppEvidence.parse({ ...APP_BODY, testCount: 847 })).toThrow();
  });

  test("minted evidence carries its discriminator", () => {
    expect(AppEvidence.parse(APP_BODY).kind).toBe("app");
    expect(SuiteEvidence.parse(SUITE_BODY).kind).toBe("suite");
  });

  test("a spread loses the brand at runtime as well as in the type system", () => {
    const app = AppEvidence.parse(APP_BODY);
    const spread = { ...app };
    expect(spread instanceof AppEvidence).toBe(false);
    expect(app instanceof AppEvidence).toBe(true);
  });

  test("the two evidence types are not interchangeable", () => {
    const app = AppEvidence.parse(APP_BODY);
    expect(app instanceof SuiteEvidence).toBe(false);
  });

  test("suite evidence cannot be parsed as app evidence", () => {
    expect(() => AppEvidence.parse(SUITE_BODY)).toThrow();
  });
});
