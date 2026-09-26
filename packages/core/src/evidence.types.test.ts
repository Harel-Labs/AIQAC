import { expect, test } from "bun:test";
import { AppEvidence, SuiteEvidence, type AppEvidenceBody } from "#src/evidence.ts";

/**
 * Compile-time assertions. These "tests" pass by type-checking; `bun run
 * typecheck` is what actually runs them, and each @ts-expect-error fails the
 * build if the error it expects ever stops occurring.
 *
 * This is the half of the evidence wall that `bun test` cannot see.
 */

function acceptsAppEvidence(_evidence: AppEvidence): void {
  /* signature is the assertion */
}

test("branded evidence is nominal", () => {
  const app = AppEvidence.parse({ deps: [], routes: [], tables: [], queues: [] });
  const suite = SuiteEvidence.parse({ runner: null, testFiles: [], testCount: 0 });
  const body: AppEvidenceBody = { deps: [], routes: [], tables: [], queues: [] };

  acceptsAppEvidence(app);

  // @ts-expect-error suite evidence must never satisfy an AppEvidence parameter
  acceptsAppEvidence(suite);

  // @ts-expect-error a bare body is not evidence; it has not been through parse
  acceptsAppEvidence(body);

  // @ts-expect-error a structurally identical literal is not evidence either
  acceptsAppEvidence({ body, kind: "app" });

  // @ts-expect-error spreading strips the private field that makes it nominal
  acceptsAppEvidence({ ...app });

  // @ts-expect-error the constructor is private; parse is the only mint point
  acceptsAppEvidence(new AppEvidence(body));

  expect(app.kind).toBe("app");
});
