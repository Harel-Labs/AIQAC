import { describe, expect, test } from "bun:test";
import { byteCompare, canonicalize, CanonicalError } from "#src/canonical.ts";

describe("byteCompare", () => {
  test("orders by UTF-8 bytes, not by locale", () => {
    // Under a Swedish locale localeCompare sorts "z" before "ä"; byte order does not.
    expect(byteCompare("z", "ä")).toBeLessThan(0);
    expect(byteCompare("a", "b")).toBeLessThan(0);
    expect(byteCompare("b", "a")).toBeGreaterThan(0);
    expect(byteCompare("a", "a")).toBe(0);
  });

  test("orders by bytes above the BMP, where UTF-16 code units disagree", () => {
    // "\u{1F600}" is U+1F600; "\uFFFD" is U+FFFD. In UTF-8 the former sorts
    // later; a naive UTF-16 sort puts the surrogate pair (0xD83D) first.
    expect(byteCompare("\uFFFD", "\u{1F600}")).toBeLessThan(0);
  });

  test("a prefix sorts before its extension", () => {
    expect(byteCompare("src", "src/index.ts")).toBeLessThan(0);
  });
});

describe("canonicalize", () => {
  test("is independent of key insertion order", () => {
    const forward = canonicalize({ alpha: 1, beta: 2, gamma: 3 });
    const reverse = canonicalize({ gamma: 3, beta: 2, alpha: 1 });
    expect(forward).toBe(reverse);
  });

  test("sorts nested keys too", () => {
    const out = canonicalize({ b: { z: 1, a: 2 }, a: 3 });
    expect(out).toBe('{\n  "a": 3,\n  "b": {\n    "a": 2,\n    "z": 1\n  }\n}\n');
  });

  test("never reorders arrays", () => {
    const out = canonicalize({ files: ["c", "a", "b"] });
    expect(out).toBe('{\n  "files": [\n    "c",\n    "a",\n    "b"\n  ]\n}\n');
  });

  test("ends with exactly one newline", () => {
    expect(canonicalize({ a: 1 }).endsWith("}\n")).toBe(true);
    expect(canonicalize({ a: 1 }).endsWith("}\n\n")).toBe(false);
  });

  test("renders empty containers compactly", () => {
    expect(canonicalize({ a: [], b: {} })).toBe('{\n  "a": [],\n  "b": {}\n}\n');
  });

  describe("rejections", () => {
    test("floats", () => {
      expect(() => canonicalize({ ratio: 0.71 })).toThrow(CanonicalError);
    });

    test("NaN and Infinity", () => {
      expect(() => canonicalize({ x: Number.NaN })).toThrow(CanonicalError);
      expect(() => canonicalize({ x: Number.POSITIVE_INFINITY })).toThrow(CanonicalError);
    });

    test("undefined", () => {
      expect(() => canonicalize({ x: undefined })).toThrow(CanonicalError);
    });

    test("class instances and Dates", () => {
      expect(() => canonicalize({ at: new Date(0) })).toThrow(CanonicalError);
      expect(() => canonicalize({ m: new Map() })).toThrow(CanonicalError);
    });

    test("absolute POSIX paths", () => {
      expect(() => canonicalize({ file: "/Users/someone/src/app.ts" })).toThrow(CanonicalError);
      expect(() => canonicalize({ file: "/home/ci/checkout/app.ts" })).toThrow(CanonicalError);
    });

    test("absolute Windows paths", () => {
      expect(() => canonicalize({ file: "C:\\src\\app.ts" })).toThrow(CanonicalError);
      expect(() => canonicalize({ file: "D:/src/app.ts" })).toThrow(CanonicalError);
    });

    test("a Windows drive letter preceded by a word character is not a path", () => {
      // The Windows-path check matched on the "s:" inside "http**s**://" —
      // any artifact carrying a real command's raw output (a registry URL, a
      // changelog link) hit this immediately, on the first body that ever
      // stored one.
      expect(() => canonicalize({ note: "see https://example.com/docs" })).not.toThrow();
      expect(() =>
        canonicalize({ note: "npm notice Changelog: https://github.com/npm/cli/releases" }),
      ).not.toThrow();
    });

    test("the configured repo root, wherever it lives", () => {
      expect(() =>
        canonicalize(
          { file: "/Volumes/scratch/checkout/src/app.ts" },
          {
            repoRoot: "/Volumes/scratch/checkout",
          },
        ),
      ).toThrow(CanonicalError);
    });
  });

  test("accepts route-shaped strings, which are not filesystem paths", () => {
    // The reason the absolute-path check is substring-based rather than
    // "starts with /": routes are the most common string in a structural artifact.
    expect(() => canonicalize({ routes: ["/api/users", "/checkout/:id"] })).not.toThrow();
  });

  test("names the offending path in the error", () => {
    expect(() => canonicalize({ outer: { inner: [1, 2.5] } })).toThrow(/outer\.inner\[1\]/);
  });

  test("integers, negative zero and large values round-trip stably", () => {
    expect(canonicalize({ a: -0 })).toBe('{\n  "a": 0\n}\n');
    expect(canonicalize({ a: -17 })).toBe('{\n  "a": -17\n}\n');
    expect(canonicalize(0)).toBe("0\n");
  });
});
