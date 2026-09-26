import { describe, expect, test } from "bun:test";
import { createOpenRouterBackend } from "#src/openrouter.ts";
import { isPinned, pinnedModelId, ProviderError } from "#src/provider.ts";

const SECRET = "sk-or-v1-thisisnotarealkey000000000000";

describe("pinning", () => {
  test("a local model is pinned by digest", () => {
    const local = {
      name: "llama3.2:latest",
      digest: "a80c4f17acd5deadbeef",
      parameterSize: "3.2B",
      quantization: "Q4_K_M",
    };
    expect(isPinned(local)).toBe(true);
    expect(pinnedModelId("ollama", local)).toBe("ollama/llama3.2:latest@a80c4f17acd5");
  });

  test("a hosted model is marked unpinned, greppably", () => {
    // The asymmetry is the point. Hosted weights can change between two calls,
    // so a result recorded against one is less reproducible than a local one
    // and the artifact has to say so rather than imply otherwise.
    const hosted = {
      name: "anthropic/claude-sonnet-4",
      digest: null,
      parameterSize: null,
      quantization: null,
    };
    expect(isPinned(hosted)).toBe(false);
    expect(pinnedModelId("openrouter", hosted)).toBe(
      "openrouter/anthropic/claude-sonnet-4@unpinned",
    );
  });
});

describe("createOpenRouterBackend", () => {
  test("refuses an empty key rather than failing at the first call", () => {
    expect(() => createOpenRouterBackend({ apiKey: "" })).toThrow(ProviderError);
    expect(() => createOpenRouterBackend({ apiKey: "   " })).toThrow(ProviderError);
  });

  test("constructs with a key and exposes no way to generate", () => {
    const backend = createOpenRouterBackend({ apiKey: SECRET });
    expect(backend.name).toBe("openrouter");
    // ModelBackend has identify and list. Generation is reachable only via run().
    expect(Object.keys(backend).sort()).toEqual(["identify", "list", "name"]);
  });

  test("the key does not appear on the handle", () => {
    // A backend handle gets passed around and could end up in a debug dump.
    const backend = createOpenRouterBackend({ apiKey: SECRET });
    expect(JSON.stringify(backend)).not.toContain(SECRET);
  });

  test("an unreachable host reports the host, never the key", async () => {
    const backend = createOpenRouterBackend({
      apiKey: SECRET,
      host: "http://127.0.0.1:1/v1",
      timeoutMs: 1500,
    });
    try {
      await backend.list();
      throw new Error("expected the call to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).message).not.toContain(SECRET);
    }
  });
});
