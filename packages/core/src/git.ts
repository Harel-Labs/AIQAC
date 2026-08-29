import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);

export const gitStampSchema = z.strictObject({
  sha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable(),
  dirty: z.boolean(),
});

export type GitStamp = z.infer<typeof gitStampSchema>;

/**
 * Recorded alongside `inputs` rather than inside its hash.
 *
 * It handles the CRLF problem (autocrlf changes content bytes without changing
 * meaning) and it is what makes a corpus result reproducible six months later.
 * A target that is not a git checkout reports `{sha: null, dirty: true}` —
 * unknown provenance is treated as dirty, never as clean.
 */
export async function gitStamp(cwd: string): Promise<GitStamp> {
  const sha = await capture(["rev-parse", "HEAD"], cwd);
  if (sha === null) {
    return { sha: null, dirty: true };
  }
  const status = await capture(["status", "--porcelain"], cwd);
  return { sha, dirty: status === null || status.length > 0 };
}

/** Absolute path to the git root, or null when `cwd` is not a checkout. */
export async function findRepoRoot(cwd: string): Promise<string | null> {
  return capture(["rev-parse", "--show-toplevel"], cwd);
}

export interface GitSnapshot {
  readonly sha: string | null;
  /**
   * Raw `git status --porcelain` output, or null if the command could not be
   * read — a real git failure, not the same thing as "clean".
   */
  readonly status: string | null;
}

/**
 * Like `gitStamp`, but keeps the raw status text instead of collapsing it to
 * a `dirty` boolean.
 *
 * `gitStamp` treats "the command failed" the same as "there are changes" —
 * correct for provenance, where unknown must never be reported as clean. A
 * caller that needs to tell an actual mutation apart from a transient git
 * error (a concurrent `gc`, a held `index.lock`) needs the distinction back.
 */
export async function gitSnapshot(cwd: string): Promise<GitSnapshot> {
  const sha = await capture(["rev-parse", "HEAD"], cwd);
  const status = await capture(["status", "--porcelain"], cwd);
  return { sha, status };
}

async function capture(args: readonly string[], cwd: string): Promise<string | null> {
  try {
    const { stdout } = await run("git", [...args], { cwd, encoding: "utf8" });
    return stdout.trim();
  } catch {
    return null;
  }
}
