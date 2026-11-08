import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Artifact } from "#src/artifact.ts";
import { InputRecorder } from "#src/inputs.ts";
import { writeResult } from "#src/result.ts";
import { openRun } from "#src/run.ts";

const REPO_ROOT = "/repo";

function artifact(body: unknown): Artifact<unknown> {
  return {
    schema: "qarth.dev/e4/1",
    producer: "@qarth/e4@0.0.1",
    inputs: new InputRecorder(REPO_ROOT).seal({ sha: "a".repeat(40), dirty: false }),
    provenance: { kind: "direct" },
    body,
  };
}

const opts = { repoRoot: REPO_ROOT };

describe("writeResult", () => {
  test("a setup-failed run leaves the measured file byte-unchanged", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qarth-result-"));
    const first = await openRun(dir, "0.0.1");
    await writeResult(dir, first, "e4.json", artifact({ outcome: "measured" }), true, opts);
    const measuredBytes = await readFile(join(dir, "e4.json"), "utf8");

    const second = await openRun(dir, "0.0.1");
    const failed = artifact({ outcome: "setup-failed" });
    const dest = await writeResult(dir, second, "e4.json", failed, false, opts);

    expect(await readFile(join(dir, "e4.json"), "utf8")).toBe(measuredBytes);
    expect(dest).toBe(join(dir, "runs", second.id, "e4.json"));
    expect(await readFile(dest, "utf8")).toContain("setup-failed");
  });

  test("a measured run replaces the measured file at the top level", async () => {
    const dir = await mkdtemp(join(tmpdir(), "qarth-result-"));
    const run = await openRun(dir, "0.0.1");
    await writeResult(dir, run, "e4.json", artifact({ n: 1 }), true, opts);
    const dest = await writeResult(dir, run, "e4.json", artifact({ n: 2 }), true, opts);
    expect(dest).toBe(join(dir, "e4.json"));
    expect(await readFile(dest, "utf8")).toContain('"n": 2');
  });
});
