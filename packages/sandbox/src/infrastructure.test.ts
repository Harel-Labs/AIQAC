import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot } from "#src/boot.ts";
import { daemonReachable } from "#src/docker.ts";

const run = promisify(execFile);

/** A repo whose compose resolves, so the pipeline reaches `up` and needs the daemon. */
async function makeOriginWithCompose(
  image = "postgres:16",
): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), "qarth-infra-test-"));
  const git = (args: readonly string[]): Promise<unknown> => run("git", args, { cwd: path });
  await git(["init", "-q"]);
  await git(["config", "user.email", "test@example.com"]);
  await git(["config", "user.name", "test"]);
  await writeFile(
    join(path, "compose.yaml"),
    `services:\n  db:\n    image: ${image}\n    environment:\n      POSTGRES_PASSWORD: x\n`,
    "utf8",
  );
  await git(["add", "."]);
  await git(["commit", "-q", "-m", "initial"]);
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}

// Starts with "postgres" so the resolver takes it for the database service.
const BAD_IMAGE = "postgres-no-such.invalid/x:0";

const gone = async (): Promise<boolean> => false;
const healthy = async (): Promise<boolean> => true;

describe("infrastructure-lost is assigned by asking the daemon", () => {
  test("control A: a daemon that is not reachable codes the failure infrastructure-lost", async () => {
    // A stage has to fail for the daemon to be asked; the bad image makes `up` fail.
    const origin = await makeOriginWithCompose(BAD_IMAGE);
    try {
      const sandbox = await boot({ repo: origin.path, daemonProbe: gone, timeoutMs: 20_000 });
      expect(sandbox.body.outcome).toBe("infrastructure-lost");
      const failed = sandbox.body.stages.find((s) => s.stage === "up");
      expect(failed?.outcome).toBe("infrastructure-lost");
      await sandbox.down();
    } finally {
      await origin.cleanup();
    }
  }, 60_000);

  test("control B: a reachable daemon keeps the repo's own code", async () => {
    // An image that cannot exist: the repo fails on its own, daemon or no daemon.
    const origin = await makeOriginWithCompose(BAD_IMAGE);
    try {
      // Docker may really be stopped here; the probe says healthy, so whatever
      // `up` reports is the repo's own code and must not become infrastructure-lost.
      const sandbox = await boot({ repo: origin.path, daemonProbe: healthy, timeoutMs: 20_000 });
      expect(sandbox.body.outcome).not.toBe("infrastructure-lost");
      expect(sandbox.body.outcome).not.toBe("ready");
      await sandbox.down();
    } finally {
      await origin.cleanup();
    }
  }, 60_000);

  test("control B, real daemon: the same repo against the host's own daemon", async () => {
    if (!(await daemonReachable())) {
      return; // needs a healthy daemon; the probe-injected B above covers the rest
    }
    const origin = await makeOriginWithCompose(BAD_IMAGE);
    try {
      const sandbox = await boot({ repo: origin.path, timeoutMs: 20_000 });
      expect(["up-failed", "image-pull-failed"]).toContain(sandbox.body.outcome);
      await sandbox.down();
    } finally {
      await origin.cleanup();
    }
  }, 60_000);

  test("a failure before any docker call keeps its own code even when the daemon is gone", async () => {
    const path = await mkdtemp(join(tmpdir(), "qarth-infra-nocompose-"));
    try {
      await run("git", ["init", "-q"], { cwd: path });
      await run(
        "git",
        ["-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"],
        { cwd: path },
      );
      const sandbox = await boot({ repo: path, daemonProbe: gone });
      expect(sandbox.body.outcome).toBe("no-compose");
    } finally {
      await rm(path, { recursive: true, force: true });
    }
  });

  test("control A, real daemon: when docker is actually stopped, boot says so", async () => {
    if (await daemonReachable()) {
      return; // only meaningful on a host whose daemon is down
    }
    const origin = await makeOriginWithCompose();
    try {
      const sandbox = await boot({ repo: origin.path, timeoutMs: 20_000 });
      expect(sandbox.body.outcome).toBe("infrastructure-lost");
      await sandbox.down();
    } finally {
      await origin.cleanup();
    }
  }, 60_000);
});
