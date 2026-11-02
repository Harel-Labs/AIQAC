import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import {
  HOOK_DIR,
  HOOK_SOURCES,
  markerEnvironment,
  MARKER_LOG_VARIABLE,
  MARKER_URL_VARIABLE,
  renderVitestConfig,
} from "#src/inject.ts";

describe("what gets copied", () => {
  /**
   * The list and the directory are two records of one fact, and only the
   * directory is authoritative. A file added here and forgotten there fails as
   * an unresolved import inside someone else's test run, which is the most
   * expensive place for this repository to learn anything.
   */
  test("the copy list is exactly the hook directory", () => {
    const listed: string[] = [...HOOK_SOURCES];
    expect(listed.sort()).toEqual(readdirSync(HOOK_DIR).sort());
  });

  test("the entry point is first, because the rest only travel with it", () => {
    expect(HOOK_SOURCES[0]).toBe("vitest.mjs");
  });
});

describe("the config qarth runs vitest with", () => {
  test("imports the target's own config rather than replacing it", () => {
    const rendered = renderVitestConfig({
      baseConfig: "./vitest.config.ts",
      runnerPath: "/w/hook/vitest.mjs",
    });
    expect(rendered).toContain('import base from "./vitest.config.ts";');
    expect(rendered).toContain("mergeConfig(base, {");
    expect(rendered).toContain('runner: "/w/hook/vitest.mjs",');
  });

  test("merges onto nothing when the target has no config", () => {
    const rendered = renderVitestConfig({ baseConfig: null, runnerPath: "/w/hook/vitest.mjs" });
    expect(rendered).toContain("mergeConfig({}, {");
    expect(rendered).not.toContain("import base");
  });

  test("turns off parallelism, which is the difference between bounded and inferred", () => {
    const rendered = renderVitestConfig({ baseConfig: null, runnerPath: "/w/hook/vitest.mjs" });
    expect(rendered).toContain("fileParallelism: false,");
    expect(rendered).toContain("sequence: { concurrent: false },");
  });

  test("a path with a quote in it cannot break out of the generated module", () => {
    const rendered = renderVitestConfig({ baseConfig: null, runnerPath: '/w/a"b/vitest.mjs' });
    expect(rendered).toContain('runner: "/w/a\\"b/vitest.mjs",');
  });
});

describe("the environment the hook reads", () => {
  test("carries the url, and the log only when there is one", () => {
    expect(markerEnvironment("postgres://localhost/app")).toEqual({
      [MARKER_URL_VARIABLE]: "postgres://localhost/app",
    });
    expect(markerEnvironment("postgres://localhost/app", "/runs/0001/markers.jsonl")).toEqual({
      [MARKER_URL_VARIABLE]: "postgres://localhost/app",
      [MARKER_LOG_VARIABLE]: "/runs/0001/markers.jsonl",
    });
  });
});

describe("aliases — the in-memory arm's shim (round 04)", () => {
  test("are matched exactly, so a nearby specifier is never redirected", () => {
    const rendered = renderVitestConfig({
      baseConfig: "./vitest.config.mts",
      runnerPath: "./qarth-hook/vitest.mjs",
      aliases: [
        { specifier: "prismock/build/main/lib/client", replacement: "/w/qarth-hook/prismock.mjs" },
        {
          specifier: "qarth-prismock-real",
          replacement: "/w/node_modules/prismock/build/main/lib/client.js",
        },
      ],
    });
    expect(rendered).toContain(
      `{ find: /^prismock\\/build\\/main\\/lib\\/client$/, replacement: "/w/qarth-hook/prismock.mjs" },`,
    );
    expect(rendered).toContain(
      `{ find: /^qarth-prismock-real$/, replacement: "/w/node_modules/prismock/build/main/lib/client.js" },`,
    );
    const pattern = /^prismock\/build\/main\/lib\/client$/;
    expect(pattern.test("prismock/build/main/lib/client")).toBe(true);
    expect(pattern.test("prismock/build/main/lib/client-extra")).toBe(false);
  });

  test("are absent when none are given — the database arm's config is unchanged", () => {
    expect(renderVitestConfig({ baseConfig: null, runnerPath: "./r.mjs" })).not.toContain(
      "resolve:",
    );
  });
});
