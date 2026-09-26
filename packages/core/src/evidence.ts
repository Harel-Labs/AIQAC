import { z } from "zod";

/**
 * The evidence wall, layer 1 of 4 (Plans/Tech/Bootstrap §04).
 *
 * `structural.json` and `suite.json` are separate artifacts precisely so that
 * profile pass A can depend on detect without receiving suite evidence. These
 * wrappers make the two non-interchangeable at compile time: the `#kind` private
 * field is nominal, so a plain object — or a spread of one of these — is not
 * assignable to either type.
 *
 * The constructors are private and the only mint points are the static `parse`
 * methods, which validate first. Forging one therefore requires a type
 * assertion, and assertions on these names are an ESLint error repo-wide.
 *
 * This is the cheap first line. The gate that actually holds is the negative
 * evidence snapshot over the rendered pass-A prompt, which arrives with
 * @qarth/profile at M02.
 *
 * Bodies are the minimal honest shapes for M00; @qarth/detect widens them at M01.
 */

export const appEvidenceBodySchema = z.strictObject({
  /** Vendor identity is domain identity. */
  deps: z.array(z.string()),
  routes: z.array(z.string()),
  tables: z.array(z.string()),
  queues: z.array(z.string()),
});

export type AppEvidenceBody = z.infer<typeof appEvidenceBodySchema>;

export const suiteEvidenceBodySchema = z.strictObject({
  runner: z.string().nullable(),
  testFiles: z.array(z.string()),
  testCount: z.number().int().nonnegative(),
});

export type SuiteEvidenceBody = z.infer<typeof suiteEvidenceBodySchema>;

/** Declared structure. The only evidence profile pass A may ever see. */
export class AppEvidence {
  readonly #kind = "app";
  readonly body: AppEvidenceBody;

  private constructor(body: AppEvidenceBody) {
    this.body = body;
  }

  get kind(): "app" {
    return this.#kind;
  }

  static parse(input: unknown): AppEvidence {
    return new AppEvidence(appEvidenceBodySchema.parse(input));
  }
}

/** Test-suite structure. Reaches pass B only, and never pass A. */
export class SuiteEvidence {
  readonly #kind = "suite";
  readonly body: SuiteEvidenceBody;

  private constructor(body: SuiteEvidenceBody) {
    this.body = body;
  }

  get kind(): "suite" {
    return this.#kind;
  }

  static parse(input: unknown): SuiteEvidence {
    return new SuiteEvidence(suiteEvidenceBodySchema.parse(input));
  }
}
