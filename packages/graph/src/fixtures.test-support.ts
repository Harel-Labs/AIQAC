import type { ElementValuation, Transition } from "@qarth/capture";

/** Shared fixture builder for this package's tests. Not exported from the index. */

export function transition(
  testId: string,
  valuations: ElementValuation[],
  options: {
    readonly span?: Transition["span"];
    readonly provenance?: Transition["attribution"]["provenance"];
    readonly writes?: Transition["writes"];
    readonly anchorTable?: string;
  } = {},
): Transition {
  return {
    txId: `tx-${testId}`,
    anchorTable: options.anchorTable ?? "Envelope",
    instanceKey: '[["id","e1"]]',
    valuations,
    writes: options.writes ?? [],
    outOfVocabulary: [],
    attribution: { testId, provenance: options.provenance ?? "bounded" },
    span: options.span ?? "body",
  };
}
