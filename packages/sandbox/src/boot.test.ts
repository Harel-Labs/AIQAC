import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot } from "#src/boot.ts";

const run = promisify(execFile);

async function git(args: readonly string[], cwd: string): Promise<void> {
  await run("git", args, { cwd });
}

async function makeOriginWithNoCompose(): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), "qarth-boot-test-"));
  await git(["init", "-q"], path);
  await git(["config", "user.email", "test@example.com"], path);
  await git(["config", "user.name", "test"], path);
  await writeFile(join(path, "package.json"), "{}\n", "utf8");
  await git(["add", "."], path);
  await git(["commit", "-q", "-m", "initial"], path);
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}

/**
 * These don't touch docker at all — `resolveCompose` fails before `up` ever
 * runs — which is exactly what lets the guard's failure-path wiring (the bug
 * `checkCorpusGuard` was extracted to fix: the guard used to run only after
 * `health` succeeded) be exercised without a daemon.
 */
describe("boot — guard wiring on a failure path, no docker required", () => {
  test("a repo with no compose file fails at resolve, and the guard still ran", async () => {
    const origin = await makeOriginWithNoCompose();
    try {
      const sandbox = await boot({ repo: origin.path });
      expect(sandbox.body.outcome).toBe("no-compose");
      expect(sandbox.connection).toBeNull();

      const guardStage = sandbox.body.stages.find((s) => s.stage === "guard");
      expect(guardStage).toBeDefined();
      expect(guardStage?.outcome).toBe("ready");

      await sandbox.down();
    } finally {
      await origin.cleanup();
    }
  });

  test("the origin's git status is unchanged after a failed boot", async () => {
    const origin = await makeOriginWithNoCompose();
    try {
      await boot({ repo: origin.path });
      const { stdout } = await run("git", ["status", "--porcelain"], { cwd: origin.path });
      expect(stdout.trim()).toBe("");
    } finally {
      await origin.cleanup();
    }
  });
});
