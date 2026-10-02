import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, test } from "bun:test";
import { gitSnapshot, type GitSnapshot } from "@qarth/core";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCorpusGuard, corpusMutated } from "#src/guard.ts";

const run = promisify(execFile);

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function snapshot(sha: string | null, status: string | null): GitSnapshot {
  return { sha, status };
}

describe("corpusMutated", () => {
  test("same sha, still clean — not mutated", () => {
    expect(corpusMutated(snapshot(SHA_A, ""), snapshot(SHA_A, ""))).toBe(false);
  });

  test("same sha, still dirty — not mutated (dirty is the origin's own baseline state)", () => {
    expect(corpusMutated(snapshot(SHA_A, "M file"), snapshot(SHA_A, "M file"))).toBe(false);
  });

  test("clean became dirty — mutated", () => {
    expect(corpusMutated(snapshot(SHA_A, ""), snapshot(SHA_A, "?? new-file"))).toBe(true);
  });

  test("the sha itself changed — mutated, regardless of status", () => {
    expect(corpusMutated(snapshot(SHA_A, ""), snapshot(SHA_B, ""))).toBe(true);
  });

  test("a transient git failure on the second read is NOT reported as a mutation", () => {
    // The whole reason this guard reads raw status text instead of gitStamp's
    // collapsed `dirty` boolean: a command that failed to run (status: null)
    // must not be indistinguishable from a command that found real changes.
    expect(corpusMutated(snapshot(SHA_A, ""), snapshot(SHA_A, null))).toBe(false);
  });

  test("a transient failure on the first read is NOT reported as a mutation either", () => {
    expect(corpusMutated(snapshot(SHA_A, null), snapshot(SHA_A, ""))).toBe(false);
  });

  test("a non-git origin (both snapshots all-null) is never flagged", () => {
    expect(corpusMutated(snapshot(null, null), snapshot(null, null))).toBe(false);
  });
});

async function git(args: readonly string[], cwd: string): Promise<void> {
  await run("git", args, { cwd });
}

async function makeCleanRepo(): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), "qarth-guard-test-"));
  await git(["init", "-q"], path);
  await git(["config", "user.email", "test@example.com"], path);
  await git(["config", "user.name", "test"], path);
  await writeFile(join(path, "file.txt"), "content\n", "utf8");
  await git(["add", "."], path);
  await git(["commit", "-q", "-m", "initial"], path);
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}

describe("checkCorpusGuard", () => {
  test("a repo untouched between snapshots reports ready", async () => {
    const repo = await makeCleanRepo();
    try {
      const before = await gitSnapshot(repo.path);
      const result = await checkCorpusGuard(repo.path, before);
      expect(result).toEqual({
        stage: "guard",
        outcome: "ready",
        durationMs: result.durationMs,
        detail: "",
      });
    } finally {
      await repo.cleanup();
    }
  });

  test("an uncommitted write into the origin between snapshots is caught", async () => {
    const repo = await makeCleanRepo();
    try {
      const before = await gitSnapshot(repo.path);
      await writeFile(join(repo.path, "leaked.txt"), "should not be here\n", "utf8");
      const result = await checkCorpusGuard(repo.path, before);
      expect(result.outcome).toBe("corpus-mutated");
      expect(result.detail).toContain(repo.path);
    } finally {
      await repo.cleanup();
    }
  });

  test("a new commit into the origin between snapshots is caught", async () => {
    const repo = await makeCleanRepo();
    try {
      const before = await gitSnapshot(repo.path);
      await writeFile(join(repo.path, "file.txt"), "changed\n", "utf8");
      await git(["commit", "-q", "-am", "sneaky change"], repo.path);
      const result = await checkCorpusGuard(repo.path, before);
      expect(result.outcome).toBe("corpus-mutated");
    } finally {
      await repo.cleanup();
    }
  });
});
