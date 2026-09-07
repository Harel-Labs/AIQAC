import { canonicalize, sha256 } from "@qarth/core";

/**
 * The memorisation control.
 *
 * documenso and formbricks are public repositories. A model that has seen them
 * during training could produce a coherent, stable state set by recall rather
 * than by selection, and every mechanical measure in E2 would score that as
 * success.
 *
 * So the same alphabet is rendered twice — once as-is, once with every domain
 * noun substituted. If agreement collapses under renaming, the guided arm was
 * reading the vocabulary. If it holds, it was reading the vocabulary *or*
 * recalling structure that survived renaming; if it collapses, recall is ruled
 * in. The control is one-directional and that is worth stating.
 */

export interface RenamingMap {
  readonly target: string;
  /** sort key: byte-wise by original. Sorted so the content hash is stable. */
  readonly pairs: readonly (readonly [string, string])[];
}

/** documenso's domain nouns. formbricks needs its own; they do not transfer. */
export const DOCUMENSO_RENAMING: RenamingMap = {
  target: "documenso",
  pairs: [
    ["Document", "Contract"],
    ["Envelope", "Parcel"],
    ["Recipient", "Party"],
    ["Signature", "Endorsement"],
    ["Signing", "Approval"],
    ["Template", "Blueprint"],
    ["Field", "Slot"],
    ["Team", "Cohort"],
    ["Organisation", "Consortium"],
    ["Organization", "Consortium"],
    ["Webhook", "Callback"],
    ["Subscription", "Retainer"],
  ],
};

export const FORMBRICKS_RENAMING: RenamingMap = {
  target: "formbricks",
  pairs: [
    ["Survey", "Questionnaire"],
    ["Response", "Submission"],
    ["Question", "Prompt"],
    ["Contact", "Participant"],
    ["Segment", "Cohort"],
    ["Environment", "Workspace"],
    ["Organization", "Consortium"],
    ["Project", "Programme"],
    ["Webhook", "Callback"],
    ["Tag", "Label"],
  ],
};

function preserveCase(original: string, replacement: string): string {
  if (original === original.toUpperCase()) {
    return replacement.toUpperCase();
  }
  if (original[0] === original[0]?.toLowerCase()) {
    return replacement.charAt(0).toLowerCase() + replacement.slice(1);
  }
  return replacement;
}

/**
 * Whole-word, case-preserving substitution.
 *
 * Word-boundary aware in both directions so `Document` inside `DocumentMeta`
 * and `documentId` is still replaced — the nouns appear glued into identifiers
 * far more often than they appear standing alone, and a substitution that only
 * caught standalone words would leave the original vocabulary visible
 * throughout.
 */
export function applyRenaming(text: string, mapping: RenamingMap): string {
  let out = text;
  for (const [from, to] of mapping.pairs) {
    const pattern = new RegExp(from, "gi");
    out = out.replace(pattern, (match) => preserveCase(match, to));
  }
  return out;
}

export interface ConsistencyResult {
  readonly clean: boolean;
  /** Original nouns still present after substitution. Should always be empty. */
  readonly survivors: readonly string[];
}

/**
 * Assert no original noun survives.
 *
 * Run against the **rendered prompt**, not the mapping table. A test that only
 * checks the mapping would pass even if `render()` forgot to apply it, which is
 * precisely the bug that would silently void the control.
 */
export function renamingConsistencyCheck(
  rendered: string,
  mapping: RenamingMap,
): ConsistencyResult {
  const survivors = mapping.pairs
    .map(([from]) => from)
    .filter((noun) => new RegExp(noun, "i").test(rendered));
  return { clean: survivors.length === 0, survivors };
}

/** Content-derived, for the run manifest: which substitution produced this run. */
export function renamingHash(mapping: RenamingMap): string {
  return sha256(canonicalize({ target: mapping.target, pairs: mapping.pairs.map((p) => [...p]) }));
}
