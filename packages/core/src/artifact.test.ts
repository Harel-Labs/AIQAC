import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArtifactError, readEnvelope, writeArtifact, type Artifact } from "#src/artifact.ts";
import { InputRecorder } from "#src/inputs.ts";

const REPO_ROOT = "/repo";

function envelope(overrides: Partial<Artifact<unknown>> = {}): Artifact<unknown> {
  const recorder = new InputRecorder(REPO_ROOT);
  recorder.recordRead("/repo/package.json", "{}");
  return {
    schema: "qarth.dev/structural/1",
    producer: "@qarth/detect@0.0.1+ts5.9",
    inputs: recorder.seal({ sha: "a".repeat(40), dirty: false }),
    provenance: { kind: "direct" },
    body: { deps: ["pg"] },
    ...overrides,
  };
}

async function scratch(): Promise<string> {
  return mkdtemp(join(tmpdir(), "qarth-artifact-"));
}

describe("writeArtifact", () => {
  test("writes canonical bytes and returns them", async () => {
    const dir = await scratch();
    const dest = join(dir, "structural.json");
    const written = await writeArtifact(dest, envelope(), { repoRoot: REPO_ROOT });
    expect(await readFile(dest, "utf8")).toBe(written);
    expect(written.endsWith("\n")).toBe(true);
  });

  test("is byte-identical across calls with reordered keys", async () => {
    const dir = await scratch();
    const a = await writeArtifact(join(dir, "a.json"), envelope(), { repoRoot: REPO_ROOT });
    const base = envelope();
    const reordered: Artifact<unknown> = {
      body: base.body,
      provenance: base.provenance,
      inputs: base.inputs,
      producer: base.producer,
      schema: base.schema,
    };
    const b = await writeArtifact(join(dir, "b.json"), reordered, { repoRoot: REPO_ROOT });
    expect(a).toBe(b);
  });

  test("rejects a malformed schema id", async () => {
    const dir = await scratch();
    await expect(
      writeArtifact(join(dir, "x.json"), envelope({ schema: "structural" }), {
        repoRoot: REPO_ROOT,
      }),
    ).rejects.toThrow(ArtifactError);
  });

  test("rejects provenance carrying anything temporal", async () => {
    const dir = await scratch();
    const hash = `sha256:${"0".repeat(64)}`;
    // A model SDK response object spread into provenance is the default mistake:
    // latency and token counts are right there. strictObject turns that into a
    // parse failure instead of a silently dead determinism gate.
    const withLatency: Artifact<unknown> = JSON.parse(
      JSON.stringify({
        ...envelope(),
        provenance: {
          kind: "model",
          promptId: "profile.passA",
          promptHash: hash,
          modelId: "test",
          paramsHash: hash,
          inputHash: hash,
          latencyMs: 812,
        },
      }),
    );
    await expect(
      writeArtifact(join(dir, "x.json"), withLatency, { repoRoot: REPO_ROOT }),
    ).rejects.toThrow(ArtifactError);
  });

  test("refuses to write a machine-specific path into the body", async () => {
    const dir = await scratch();
    await expect(
      writeArtifact(join(dir, "x.json"), envelope({ body: { file: "/Users/dev/app.ts" } }), {
        repoRoot: REPO_ROOT,
      }),
    ).rejects.toThrow(/absolute path/);
  });
});

describe("readEnvelope", () => {
  test("round-trips a written artifact", async () => {
    const dir = await scratch();
    const dest = join(dir, "structural.json");
    await writeArtifact(dest, envelope(), { repoRoot: REPO_ROOT });
    const read = await readEnvelope(dest, "qarth.dev/structural/1");
    expect(read.body).toEqual({ deps: ["pg"] });
  });

  test("refuses a version it does not know rather than best-effort parsing", async () => {
    const dir = await scratch();
    const dest = join(dir, "structural.json");
    await writeArtifact(dest, envelope({ schema: "qarth.dev/structural/2" }), {
      repoRoot: REPO_ROOT,
    });
    await expect(readEnvelope(dest, "qarth.dev/structural/1")).rejects.toThrow(
      /declares schema qarth\.dev\/structural\/2/,
    );
  });
});
