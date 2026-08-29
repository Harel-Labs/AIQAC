import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { BootError } from "#src/outcome.ts";

const run = promisify(execFile);

/**
 * A disposable copy of the target.
 *
 * Booting writes: an overlay, `.env`, `node_modules`, migration state. The
 * corpus clones are pinned read-only inputs to a reproducible census, and a run
 * that writes into one has modified the thing it was measuring — which already
 * happened three times before the CLI started refusing it.
 *
 * So nothing is ever written into the clone. The workspace is a copy, and a
 * crashed run can leave it dirty without consequence.
 *
 * On APFS `cp -c` is copy-on-write, so the copy is close to free regardless of
 * repository size. Elsewhere it degrades to a real copy, which is slower and
 * still correct.
 */

export interface Workspace {
  readonly path: string;
  /** The source clone, untouched. */
  readonly origin: string;
  dispose(): Promise<void>;
}

export async function createWorkspace(origin: string): Promise<Workspace> {
  const parent = await mkdtemp(join(tmpdir(), "qarth-ws-"));
  const path = join(parent, "target");

  // `.git` is excluded: the commit is recorded before the copy, and carrying a
  // history that may be gigabytes serves nothing a boot needs.
  const attempts: readonly (readonly string[])[] = [
    ["-c", "-R", origin, path],
    ["-R", origin, path],
  ];

  let lastError = "";
  for (const args of attempts) {
    try {
      await run("cp", [...args]);
      await rm(join(path, ".git"), { recursive: true, force: true });
      return {
        path,
        origin,
        dispose: async (): Promise<void> => {
          await rm(parent, { recursive: true, force: true });
        },
      };
    } catch (error) {
      lastError = error instanceof Error ? error.message : "unknown";
    }
  }

  throw new BootError("workspace", "workspace-failed", `could not copy ${origin}: ${lastError}`);
}
