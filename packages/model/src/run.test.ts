import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { definePrompt, promptHash } from "#src/registry.ts";
import {
  registerBackend,
  type GenerateRequest,
  type GenerateResult,
  type ModelBackend,
  type ModelIdentity,
} from "#src/provider.ts";
import { ModelOutputError, run } from "#src/run.ts";

const IDENTITY: ModelIdentity = {
  name: "fake:1b",
  digest: "abcdef0123456789",
  parameterSize: "1B",
  quantization: "Q4_K_M",
};

/** A backend that returns whatever it is told to, and records what it was asked. */
function fakeBackend(reply: string | ((r: GenerateRequest) => string)): {
  backend: ModelBackend;
  seen: GenerateRequest[];
} {
  const seen: GenerateRequest[] = [];
  const backend = registerBackend(
    {
      name: "fake",
      identify: (): Promise<ModelIdentity | null> => Promise.resolve(IDENTITY),
      list: (): Promise<readonly ModelIdentity[]> => Promise.resolve([IDENTITY]),
    },
    (request: GenerateRequest): Promise<GenerateResult> => {
      seen.push(request);
      const text = typeof reply === "string" ? reply : reply(request);
      return Promise.resolve({ text, modelId: "fake/fake:1b@abcdef012345" });
    },
  );
  return { backend, seen };
}

const ECHO = definePrompt({
  id: "test.echo",
  version: 1,
  template: "Return JSON with a `states` array.",
  render: (input: { readonly elements: readonly string[] }) =>
    `Return JSON. Elements: ${input.elements.join(", ")}`,
  output: z.strictObject({ states: z.array(z.string()) }),
});

describe("run", () => {
  test("parses and validates the model's output", async () => {
    const { backend } = fakeBackend('{"states":["a","b"]}');
    const result = await run(ECHO, { elements: ["x"] }, { backend, model: "fake:1b" });
    expect(result.value).toEqual({ states: ["a", "b"] });
  });

  test("renders the prompt from the input", async () => {
    const { backend, seen } = fakeBackend('{"states":[]}');
    await run(ECHO, { elements: ["col:A.b", "col:C.d"] }, { backend, model: "fake:1b" });
    expect(seen[0]?.prompt).toContain("col:A.b, col:C.d");
  });

  test("defaults to greedy decoding with JSON format", async () => {
    const { backend, seen } = fakeBackend('{"states":[]}');
    await run(ECHO, { elements: [] }, { backend, model: "fake:1b" });
    expect(seen[0]?.params).toEqual({ seed: 0, temperatureMilli: 0, format: "json" });
  });

  test("passes the seed through, which is what makes a noise floor measurable", async () => {
    const { backend, seen } = fakeBackend('{"states":[]}');
    await run(
      ECHO,
      { elements: [] },
      {
        backend,
        model: "fake:1b",
        params: { seed: 7, temperatureMilli: 0, format: "json" },
      },
    );
    expect(seen[0]?.params.seed).toBe(7);
  });

  describe("provenance", () => {
    test("is content-derived only — no latency, no token counts", async () => {
      const { backend } = fakeBackend('{"states":[]}');
      const result = await run(ECHO, { elements: [] }, { backend, model: "fake:1b" });
      // strictObject on the provenance schema would reject extras, but the
      // stronger statement is that the keys are exactly these and nothing else.
      expect(Object.keys(result.provenance).sort()).toEqual([
        "inputHash",
        "kind",
        "modelId",
        "paramsHash",
        "promptHash",
        "promptId",
      ]);
    });

    test("pins the model by digest, not by tag", async () => {
      const { backend } = fakeBackend('{"states":[]}');
      const result = await run(ECHO, { elements: [] }, { backend, model: "fake:1b" });
      expect(result.provenance).toMatchObject({ modelId: "fake/fake:1b@abcdef012345" });
    });

    test("input changes move inputHash but not promptHash", async () => {
      const { backend } = fakeBackend('{"states":[]}');
      const a = await run(ECHO, { elements: ["x"] }, { backend, model: "fake:1b" });
      const b = await run(ECHO, { elements: ["y"] }, { backend, model: "fake:1b" });
      expect(a.provenance).toMatchObject({ kind: "model" });
      if (a.provenance.kind !== "model" || b.provenance.kind !== "model") {
        throw new Error("expected model provenance");
      }
      expect(a.provenance.inputHash).not.toBe(b.provenance.inputHash);
      expect(a.provenance.promptHash).toBe(b.provenance.promptHash);
    });
  });

  describe("failures are findings, not crashes to swallow", () => {
    test("invalid JSON raises ModelOutputError carrying the raw text", async () => {
      const { backend } = fakeBackend("I'm sorry, I can't do that.");
      await expect(run(ECHO, { elements: [] }, { backend, model: "fake:1b" })).rejects.toThrow(
        ModelOutputError,
      );
      try {
        await run(ECHO, { elements: [] }, { backend, model: "fake:1b" });
      } catch (error) {
        expect(error instanceof ModelOutputError && error.raw).toBe("I'm sorry, I can't do that.");
      }
    });

    test("valid JSON that violates the output schema also raises", async () => {
      const { backend } = fakeBackend('{"states":"not-an-array"}');
      await expect(run(ECHO, { elements: [] }, { backend, model: "fake:1b" })).rejects.toThrow(
        ModelOutputError,
      );
    });
  });
});

describe("promptHash", () => {
  test("changes when the template changes", () => {
    const other = definePrompt({ ...ECHO, template: "Different." });
    expect(promptHash(other)).not.toBe(promptHash(ECHO));
  });

  test("changes when the version changes", () => {
    expect(promptHash(definePrompt({ ...ECHO, version: 2 }))).not.toBe(promptHash(ECHO));
  });

  test("is stable across calls", () => {
    expect(promptHash(ECHO)).toBe(promptHash(ECHO));
  });
});

describe("the stringly-typed door is shut", () => {
  test("a hand-made backend cannot generate", async () => {
    // Structurally a ModelBackend, but never registered — so `run` has no
    // generator for it. Reaching a model with arbitrary text requires editing
    // @qarth/model, which is the point.
    const impostor: ModelBackend = {
      name: "impostor",
      identify: (): Promise<ModelIdentity | null> => Promise.resolve(IDENTITY),
      list: (): Promise<readonly ModelIdentity[]> => Promise.resolve([IDENTITY]),
    };
    await expect(
      run(ECHO, { elements: [] }, { backend: impostor, model: "fake:1b" }),
    ).rejects.toThrow(/reachable only through run/);
  });
});
