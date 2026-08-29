import { describe, expect, test } from "bun:test";
import { classifyUpFailure, stderrOf } from "#src/diagnostics.ts";

describe("stderrOf", () => {
  test("prefers a non-empty stderr field", () => {
    expect(stderrOf({ stderr: "boom\n" })).toBe("boom");
  });

  test("falls back to 'unknown' when stderr is blank and the value isn't an Error", () => {
    // A plain object never reaches the `instanceof Error` branch, even if it
    // happens to carry a `message` field — that field is never read here.
    expect(stderrOf({ stderr: "   ", message: "fallback" })).toBe("unknown");
  });

  test("falls back to the Error's own message when there is no usable stderr", () => {
    expect(stderrOf(new Error("plain failure"))).toBe("plain failure");
  });

  test("falls back to 'unknown' for a non-Error, non-stderr value", () => {
    expect(stderrOf("just a string")).toBe("unknown");
    expect(stderrOf(null)).toBe("unknown");
  });
});

describe("classifyUpFailure", () => {
  test("port conflicts, in either compose phrasing", () => {
    expect(classifyUpFailure("Error: port is already allocated")).toBe("port-conflict");
    expect(classifyUpFailure("bind: address already in use")).toBe("port-conflict");
  });

  test("image pull failures", () => {
    expect(classifyUpFailure("Error: pull access denied for x")).toBe("image-pull-failed");
    expect(classifyUpFailure("manifest unknown")).toBe("image-pull-failed");
  });

  test("anything else falls through to the generic up-failed", () => {
    expect(classifyUpFailure("some other docker error")).toBe("up-failed");
  });
});
