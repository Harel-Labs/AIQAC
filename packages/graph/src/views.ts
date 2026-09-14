/**
 * What the diff needs to know about states and tests, declared structurally.
 *
 * `@qarth/graph` sits on the scoring path, so it may never reach a model, and
 * `@qarth/states` depends on `@qarth/model`. States therefore arrive as this
 * view, adapted by the CLI — the same arrangement as `ElementView` in states
 * and the vocabulary in capture.
 */

export interface StateView {
  /**
   * The state's canonical extension key (`extensionKey()` in `@qarth/states`).
   * Identity across seeds — two runs naming the same state differently agree.
   */
  readonly key: string;
  /** For display only. Never used to match. */
  readonly name: string;
  /** Raw element valuations, so they compare directly against a transition's. */
  readonly valuations: readonly { readonly element: string; readonly value: string }[];
}

/** One test the runner reported. The denominator of every density ratio. */
export interface TestRecord {
  readonly testId: string;
}
