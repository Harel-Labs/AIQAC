import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRun } from "#src/run.ts";

async function scratch(): Promise<string> {
  return mkdtemp(join(tmpdir(), "qarth-run-"));
}

describe("openRun", () => {
  test("allocates sequential four-digit ids", async () => {
    const dir = await scratch();
    expect((await openRun(dir, "0.0.1")).id).toBe("0001");
    expect((await openRun(dir, "0.0.1")).id).toBe("0002");
  });

  test("concurrent opens never collide on an id", async () => {
    const dir = await scratch();
    const runs = await Promise.all(Array.from({ length: 12 }, () => openRun(dir, "0.0.1")));
    const ids = new Set(runs.map((r) => r.id));
    expect(ids.size).toBe(runs.length);
  });

  test("the manifest is where the clock lives", async () => {
    const dir = await scratch();
    const run = await openRun(dir, "0.0.1");
    run.record({
      stage: "detect",
      schema: "qarth.dev/structural/1",
      path: ".qarth/structural.json",
      durationMs: 41,
      outcome: "ok",
    });
    const manifestPath = await run.close();

    const manifest: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(manifest).toMatchObject({
      runId: run.id,
      qarthVersion: "0.0.1",
      entries: [{ stage: "detect", outcome: "ok", durationMs: 41 }],
    });
    // The property the whole envelope design protects: timestamps exist here,
    // and only here.
    expect(JSON.stringify(manifest)).toContain("startedAt");
  });

  test("rejects a manifest entry with a fractional duration", async () => {
    const dir = await scratch();
    const run = await openRun(dir, "0.0.1");
    expect(() =>
      run.record({
        stage: "detect",
        schema: null,
        path: null,
        durationMs: 41.5,
        outcome: "ok",
      }),
    ).toThrow();
  });
});
