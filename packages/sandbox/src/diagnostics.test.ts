import { describe, expect, test } from "bun:test";
import { classifyUpFailure, redactPaths, stderrOf } from "#src/diagnostics.ts";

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

describe("redactPaths", () => {
  test("strips a real npm log path, captured verbatim from a failed install", () => {
    // Left unredacted, this exact line crashes `qarth migrate` via
    // @qarth/core's absolute-path guard instead of reporting a coded
    // failure — found on the first real install failure this stage ever hit.
    const line =
      "npm error A complete log of this run can be found in: /root/.npm/_logs/2026-08-30T06_07_21_937Z-debug-0.log";
    expect(redactPaths(line)).toBe("npm error A complete log of this run can be found in: <path>");
  });

  test("strips every marker the artifact guard rejects", () => {
    expect(redactPaths("/Users/x/a")).toBe("<path>");
    expect(redactPaths("/home/x/a")).toBe("<path>");
    expect(redactPaths("/private/tmp/x")).toBe("<path>");
    expect(redactPaths("/var/folders/ab/x")).toBe("<path>");
    expect(redactPaths("/tmp/x")).toBe("<path>");
  });

  test("leaves everything else untouched, including URLs", () => {
    const text = "see https://registry.npmjs.org/pnpm/-/pnpm-11.7.0.tgz";
    expect(redactPaths(text)).toBe(text);
  });
});
