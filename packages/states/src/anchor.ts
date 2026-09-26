/**
 * The table a valuation is about.
 *
 * Parses the id grammar `@qarth/alphabet` emits rather than importing it — this
 * package is allowlisted to `core` and `model`, and the id string is already
 * the contract between the two. Relational elements are parent-side, so
 * `rel:Envelope.id<-Recipient.envelopeId:cardinality` is a fact about an
 * Envelope row: how many Recipients point at it. It anchors to `Envelope`.
 */

const RELATIONAL = /^rel:([^.<]+)\.[^<]+<-[^.]+\.[^:]+:[a-z_]+$/;
const TABLE_SCOPED = /^(?:col|inv):([^.[\]]+)\.[^.]+$/;

export function anchorTableOf(elementId: string): string | null {
  const relational = RELATIONAL.exec(elementId);
  if (relational !== null) {
    return relational[1] ?? null;
  }
  return TABLE_SCOPED.exec(elementId)?.[1] ?? null;
}
