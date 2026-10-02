import { byteCompare } from "@qarth/core";
import type { ElementView, NaiveBody } from "#src/schema.ts";

/**
 * E2n's post-hoc grounding matcher.
 *
 * The naive arm is shown a repository slice and no alphabet, so its output has
 * no element ids in it at all. Comparing it to the guided arm needs a mapping
 * from free-form prose onto real elements, and that mapping cannot come from the
 * model — it would be marking its own work.
 *
 * So: keyword overlap against each element's identifying tokens, accepted only
 * above a fixed threshold and returning `unresolved` otherwise.
 *
 * **Its real quality is unknown until it runs against real E2n prose, which does
 * not exist yet.** Built now so the interface and the refusal test exist;
 * calibrated later against real output. Recorded as `unsupported` rather than
 * assumed working, per review 02's own standard.
 */

const MIN_OVERLAP = 2;
const STOP = new Set([
  "col",
  "rel",
  "inv",
  "the",
  "a",
  "an",
  "is",
  "of",
  "to",
  "and",
  "or",
  "in",
  "id",
  "at",
  "by",
  "for",
  "with",
  "has",
  "not",
  "no",
  "state",
  "status",
]);

/** `col:Document.status` → `document`, `status`. Splits camelCase and snake_case. */
export function tokenise(text: string): string[] {
  return [
    ...new Set(
      text
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .split(/[^A-Za-z0-9]+/)
        .map((t) => t.toLowerCase())
        .filter((t) => t.length > 1 && !STOP.has(t)),
    ),
  ].sort(byteCompare);
}

function elementTokens(element: ElementView): Set<string> {
  return new Set([...tokenise(element.id), ...element.values.flatMap((v) => tokenise(v))]);
}

export interface PosthocMatch {
  readonly stateName: string;
  /** Null when nothing cleared the threshold. */
  readonly element: string | null;
  readonly overlap: number;
  readonly resolved: boolean;
}

export interface PosthocResult {
  readonly matches: readonly PosthocMatch[];
  readonly resolved: number;
  readonly unresolved: number;
}

/**
 * Match each naive state onto at most one element.
 *
 * Ties are refused rather than broken: two elements overlapping equally means
 * the evidence does not distinguish them, and picking one would manufacture a
 * mapping the prose never supported.
 */
export function matchNaiveStates(
  naive: NaiveBody,
  elements: readonly ElementView[],
): PosthocResult {
  const vocab = elements.map((e) => ({ id: e.id, tokens: elementTokens(e) }));

  const matches: PosthocMatch[] = naive.states.map((state) => {
    const tokens = new Set([...tokenise(state.name), ...tokenise(state.description)]);

    let best: { id: string; overlap: number } | null = null;
    let tied = false;
    for (const element of vocab) {
      let overlap = 0;
      for (const token of tokens) {
        if (element.tokens.has(token)) {
          overlap += 1;
        }
      }
      if (best === null || overlap > best.overlap) {
        best = { id: element.id, overlap };
        tied = false;
      } else if (overlap === best.overlap && overlap > 0) {
        tied = true;
      }
    }

    const resolved = best !== null && best.overlap >= MIN_OVERLAP && !tied;
    return {
      stateName: state.name,
      element: resolved && best !== null ? best.id : null,
      overlap: best?.overlap ?? 0,
      resolved,
    };
  });

  return {
    matches,
    resolved: matches.filter((m) => m.resolved).length,
    unresolved: matches.filter((m) => !m.resolved).length,
  };
}
