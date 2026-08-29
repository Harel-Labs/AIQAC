import { describe, expect, test } from "bun:test";
import { bootBodySchema, stageResultSchema, type BootBody } from "#src/outcome.ts";

describe("schemas", () => {
  test("stageResultSchema accepts the guard stage and the corpus-mutated outcome", () => {
    const parsed = stageResultSchema.parse({
      stage: "guard",
      outcome: "corpus-mutated",
      durationMs: 3,
      detail: "origin dirtied during boot: /tmp/x",
    });
    expect(parsed.stage).toBe("guard");
  });

  test("bootBodySchema round-trips a ready body", () => {
    const body: BootBody = {
      outcome: "ready",
      rung: "their-compose",
      composeFiles: ["/compose.yaml"],
      databaseService: "db",
      databaseImage: "postgres:15",
      hostPort: 54321,
      logicalDecoding: true,
      stages: [{ stage: "workspace", outcome: "ready", durationMs: 10, detail: "" }],
      totalMs: 100,
    };
    expect(bootBodySchema.parse(body)).toEqual(body);
  });

  test("bootBodySchema rejects an unknown outcome", () => {
    expect(() =>
      bootBodySchema.parse({
        outcome: "not-a-real-outcome",
        rung: null,
        composeFiles: [],
        databaseService: null,
        databaseImage: null,
        hostPort: 0,
        logicalDecoding: false,
        stages: [],
        totalMs: 0,
      }),
    ).toThrow();
  });
});
