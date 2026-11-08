import { join } from "node:path";
import { writeArtifact, type Artifact, type WriteArtifactOptions } from "#src/artifact.ts";
import type { RunContext } from "#src/run.ts";

/**
 * Where a run-tier result (`e4.json`, `migrate.json`) lands. Decided once,
 * before any sweep (e5-round-03-plan pointer 09):
 *
 * - a measured run writes `<qarthDir>/<file>`, replacing the previous measured
 *   result — re-measuring is the point of running again;
 * - a failed run writes `<qarthDir>/runs/NNNN/<file>` beside its manifest and
 *   never touches the top-level file.
 *
 * So `<qarthDir>/<file>` only ever holds a measured result, and a failure
 * stays inspectable under the run that produced it. The layout needs no clock:
 * the run id comes from `openRun()`, which is the only minter of ids.
 *
 * Returns the path written, absolute.
 */
export async function writeResult<B>(
  qarthDir: string,
  run: RunContext,
  file: string,
  artifact: Artifact<B>,
  measured: boolean,
  options: WriteArtifactOptions,
): Promise<string> {
  const dest = measured ? join(qarthDir, file) : join(run.dir, file);
  await writeArtifact(dest, artifact, options);
  return dest;
}
