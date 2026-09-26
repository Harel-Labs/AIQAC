import { createHash } from "node:crypto";
import { relative, sep } from "node:path";
import { z } from "zod";
import { byteCompare, canonicalize } from "#src/canonical.ts";
import { gitStampSchema, type GitStamp } from "#src/git.ts";

/**
 * `read` — contents were opened and influenced the output.
 * `stat` — only existence or file type was consulted.
 *
 * The distinction matters. A file whose mere presence flips a boolean is an
 * input even though it was never opened; dropping it from the set means adding
 * an empty docker-compose.yml changes structural.json while `inputs` does not.
 */
export const inputModeSchema = z.enum(["read", "stat"]);
export type InputMode = z.infer<typeof inputModeSchema>;

export const inputFileSchema = z.strictObject({
  /** Repo-relative, POSIX separators, always. */
  path: z.string().min(1),
  mode: inputModeSchema,
  /** sha256 of contents for `read`; null for `stat`. */
  hash: z
    .string()
    .regex(/^sha256:[0-9a-f]{64}$/)
    .nullable(),
});

export type InputFile = z.infer<typeof inputFileSchema>;

export const inputSetSchema = z.strictObject({
  /** Pure function of `files`. Git state is deliberately excluded. */
  hash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  git: gitStampSchema,
  files: z.array(inputFileSchema),
});

export type InputSet = z.infer<typeof inputSetSchema>;

export function sha256(data: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(data).digest("hex")}`;
}

/** Absolute path to repo-relative POSIX. Case and separators normalised once. */
export function toRepoRelative(repoRoot: string, absolutePath: string): string {
  const rel = relative(repoRoot, absolutePath);
  return sep === "/" ? rel : rel.split(sep).join("/");
}

/**
 * Accumulates the input set for one deterministic stage.
 *
 * Packages record as they go rather than declaring up front, because the honest
 * definition of "what this stage read" is only knowable by the stage.
 */
export class InputRecorder {
  readonly #files = new Map<string, InputFile>();
  readonly #repoRoot: string;

  constructor(repoRoot: string) {
    this.#repoRoot = repoRoot;
  }

  recordRead(absolutePath: string, contents: string | Uint8Array): void {
    const path = toRepoRelative(this.#repoRoot, absolutePath);
    this.#files.set(path, { path, mode: "read", hash: sha256(contents) });
  }

  recordStat(absolutePath: string): void {
    const path = toRepoRelative(this.#repoRoot, absolutePath);
    // A read already recorded for this path is strictly more informative.
    if (this.#files.get(path)?.mode === "read") {
      return;
    }
    this.#files.set(path, { path, mode: "stat", hash: null });
  }

  get size(): number {
    return this.#files.size;
  }

  /**
   * Byte-wise sort by path, then hash the rendered list. Map iteration order is
   * insertion order, which is directory-read order, which differs across
   * filesystems — sorting here is what makes the whole property hold.
   */
  seal(git: GitStamp): InputSet {
    const files = [...this.#files.values()].sort((a, b) => byteCompare(a.path, b.path));
    return { hash: sha256(canonicalize(files)), git, files };
  }
}
