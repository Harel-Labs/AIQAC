import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalize, readEnvelope, sha256 } from "@qarth/core";
import { ALPHABET_ARTIFACT, alphabetBodySchema } from "@qarth/alphabet";
import { promptHash } from "@qarth/model";
import {
  buildSelectionPayload,
  DOCUMENSO_DECOYS,
  DOCUMENSO_RENAMING,
  FORMBRICKS_RENAMING,
  renamingConsistencyCheck,
  SELECTION_PROMPT,
  type ElementView,
  type RenamingMap,
} from "@qarth/states";

/**
 * Render E2a's prompt to disk, with everything grounding will need to judge the
 * reply.
 *
 * Split from generation on purpose. The plan's blocker was that no mid-size
 * model was reachable from `@qarth/model`; rendering to a file lets any
 * external agent answer while the *vocabulary*, the decoys and the prompt hash
 * stay minted by the instrument. What must never happen is a hand-assembled
 * prompt: the payload is where the evidence wall and the decoy control both
 * live, and a prompt typed by a human is a prompt with no provenance.
 */

/** Corpus-specific controls. A repo with no entry gets no renaming and no decoys. */
const CONTROLS: Readonly<Record<string, { renaming: RenamingMap; decoys: readonly ElementView[] }>> =
  {
    documenso: { renaming: DOCUMENSO_RENAMING, decoys: DOCUMENSO_DECOYS },
    formbricks: { renaming: FORMBRICKS_RENAMING, decoys: [] },
  };

export interface RenderManifest {
  readonly corpus: string;
  readonly promptId: string;
  readonly promptHash: string;
  readonly inputHash: string;
  readonly renamed: boolean;
  /** sort key: byte-wise by id. What grounding treats as planted. */
  readonly decoyIds: readonly string[];
  /** sort key: byte-wise by id. The exact vocabulary the model was shown. */
  readonly elements: readonly ElementView[];
}

function toElementViews(body: unknown): ElementView[] {
  const parsed = alphabetBodySchema.parse(body);
  return [...parsed.columnar, ...parsed.relational, ...parsed.invariant].map((element) => ({
    id: element.id,
    values: element.values,
    derivedFrom: element.derivedFrom,
  }));
}

export interface RenderResult {
  readonly promptPath: string;
  readonly manifestPath: string;
  readonly manifest: RenderManifest;
  readonly renderedChars: number;
}

export async function renderSelection(options: {
  readonly corpus: string;
  readonly alphabetPath: string;
  readonly outDir: string;
  readonly renamed: boolean;
  readonly repoRoot: string;
}): Promise<RenderResult> {
  const artifact = await readEnvelope(options.alphabetPath, ALPHABET_ARTIFACT);
  const real = toElementViews(artifact.body);

  const control = CONTROLS[options.corpus];
  const decoys = control?.decoys ?? [];
  const renaming = options.renamed ? (control?.renaming ?? null) : null;
  if (options.renamed && renaming === null) {
    throw new Error(
      `--renamed asked for, but no renaming map is defined for '${options.corpus}'. ` +
        `Maps are corpus-specific and do not transfer; add one to @qarth/states rename.ts.`,
    );
  }

  const elements = buildSelectionPayload(real, decoys);
  const input = { elements, renaming };
  const rendered = SELECTION_PROMPT.render(input);

  // Asserted over the rendered text, not the mapping table — a check on the
  // table passes even when render() forgot to apply it, which is the bug that
  // silently voids the memorisation control.
  if (renaming !== null) {
    const consistency = renamingConsistencyCheck(rendered, renaming);
    if (!consistency.clean) {
      throw new Error(
        `renaming left original nouns in the prompt: ${consistency.survivors.join(", ")}`,
      );
    }
  }

  const manifest: RenderManifest = {
    corpus: options.corpus,
    promptId: SELECTION_PROMPT.id,
    promptHash: promptHash(SELECTION_PROMPT),
    inputHash: sha256(canonicalize(input, { repoRoot: options.repoRoot })),
    renamed: options.renamed,
    decoyIds: decoys.map((d) => d.id),
    elements,
  };

  await mkdir(options.outDir, { recursive: true });
  const suffix = options.renamed ? "-renamed" : "";
  const promptPath = join(options.outDir, `e2a-prompt${suffix}.txt`);
  const manifestPath = join(options.outDir, `e2a-manifest${suffix}.json`);
  await writeFile(promptPath, rendered, "utf8");
  await writeFile(manifestPath, canonicalize(manifest, { repoRoot: options.repoRoot }), "utf8");

  return { promptPath, manifestPath, manifest, renderedChars: rendered.length };
}
