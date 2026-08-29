import { gitSnapshot, type GitSnapshot } from "@qarth/core";
import type { StageResult } from "#src/outcome.ts";

/**
 * The corpus-mutation guard.
 *
 * `createWorkspace` is the only stage that ever touches `options.repo` (to
 * copy it) — everything downstream operates on the copy. Comparing a snapshot
 * taken before the boot against one taken after closes the whole window the
 * boot had to mutate the corpus, mechanically rather than by trusting
 * `workspace.ts` to stay correct as later stages are added.
 *
 * Compares raw `status --porcelain` text rather than `gitStamp`'s collapsed
 * `dirty` boolean: a transient git failure (a concurrent `gc`, a held
 * `index.lock`) makes `gitStamp` report `dirty: true` indistinguishably from
 * an actual mutation, and this guard's whole job is to not manufacture a
 * false "corpus-mutated" verdict on a run that never touched the corpus.
 */
export function corpusMutated(before: GitSnapshot, after: GitSnapshot): boolean {
  if (before.sha !== null && after.sha !== null && before.sha !== after.sha) {
    return true;
  }
  return before.status === "" && after.status !== null && after.status !== "";
}

/**
 * The guard's "after" half: re-read the origin and report it as a stage
 * result. Called once, unconditionally, whether the boot pipeline succeeded
 * or threw — a bug that mutates the corpus and then fails is exactly the run
 * this guard exists to catch, not one it's allowed to skip.
 */
export async function checkCorpusGuard(repo: string, before: GitSnapshot): Promise<StageResult> {
  const at = Date.now();
  const after = await gitSnapshot(repo);
  const mutated = corpusMutated(before, after);
  return {
    stage: "guard",
    outcome: mutated ? "corpus-mutated" : "ready",
    durationMs: Date.now() - at,
    detail: mutated ? `origin dirtied during boot: ${repo}` : "",
  };
}
