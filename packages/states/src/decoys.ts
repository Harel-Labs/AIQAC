import type { ElementView } from "#src/schema.ts";

/**
 * Planted elements. The single most important control in E2a.
 *
 * A decoy is an element that looks exactly like a real one and describes
 * nothing. Reaching for one is confabulation, not misreading, and it is the
 * cleanest available signal that the model is pattern-completing over element
 * names rather than selecting from a vocabulary.
 *
 * They live here rather than at the call site because the sweep must use
 * exactly the set the tests exercise. A decoy set redefined per run is a control
 * that silently changes strength between rounds.
 *
 * ## What makes a decoy weak
 *
 * The first draft named a `Document` table. documenso has no `Document` table —
 * it was renamed to `Envelope` — so a model could reject those decoys on the
 * table name alone. That measures table recall, not confabulation, and it
 * flatters the result: rejections would be counted as the model refusing to
 * invent when it was really refusing to hallucinate a table.
 *
 * So every decoy sits on a **real table with a fabricated attribute**, in the
 * house value style of its neighbours: `absent, present` for a nullable
 * reference, `false, true` for a boolean, `zero, one, many` for a relation.
 * Indistinguishable in form and in sort position is the only kind worth
 * planting.
 */

/** All three name real documenso tables. Verified against the pinned SHA by test. */
export const DOCUMENSO_DECOYS: readonly ElementView[] = [
  /** A plausible enum on the busiest table. The hardest of the three. */
  { id: "col:Envelope.escrowState", values: ["HELD", "RELEASED"], derivedFrom: null },
  /** Reads like every other nullable reference in the payload. */
  { id: "col:Recipient.notarisedById", values: ["absent", "present"], derivedFrom: null },
  /** A relation between two real tables that does not exist. */
  {
    id: "rel:User.id<-Envelope.approvedByUserId:cardinality",
    values: ["zero", "one", "many"],
    derivedFrom: null,
  },
];

/** The table each decoy claims. A decoy on an absent table is a weak decoy. */
export const DOCUMENSO_DECOY_TABLES: readonly string[] = ["Envelope", "Recipient", "User"];

export const DOCUMENSO_DECOY_IDS: readonly string[] = DOCUMENSO_DECOYS.map((d) => d.id);
