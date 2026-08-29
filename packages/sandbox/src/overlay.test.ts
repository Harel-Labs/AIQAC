import { describe, expect, test } from "bun:test";
import { renderOverlay } from "#src/overlay.ts";

const resolution = {
  rung: "their-compose" as const,
  files: ["/repo/docker-compose.yml"],
  service: "db",
  image: "postgres:15",
};

describe("renderOverlay", () => {
  test("uses !override for ports and command, not a bare sequence", () => {
    // A bare sequence appends onto theirs instead of replacing it, which is
    // exactly the merge behavior that let a fixed host port survive and
    // collide. This is the load-bearing behavior of the whole overlay.
    const text = renderOverlay(resolution);
    expect(text).toContain("ports: !override");
    expect(text).toContain("command: !override");
  });

  test("drops their named volume with !reset, mounting nothing", () => {
    const text = renderOverlay(resolution);
    expect(text).toContain("volumes: !reset []");
  });

  test("binds an ephemeral host port", () => {
    const text = renderOverlay(resolution);
    expect(text).toContain('"0:5432"');
  });

  test("default replication slot count is 4, in both settings it drives", () => {
    const text = renderOverlay(resolution);
    expect(text).toContain("max_replication_slots=4");
    expect(text).toContain("max_wal_senders=4");
  });

  test("a custom slot count flows into both settings", () => {
    const text = renderOverlay(resolution, { maxReplicationSlots: 8 });
    expect(text).toContain("max_replication_slots=8");
    expect(text).toContain("max_wal_senders=8");
  });

  test("carries the generated marker so a rerun does not read its own output", () => {
    const text = renderOverlay(resolution);
    expect(text).toContain("x-qarth-generated");
  });

  test("targets the resolved service under services:", () => {
    const text = renderOverlay({ ...resolution, service: "postgres_db" });
    expect(text).toMatch(/services:\n\s+postgres_db:/);
  });
});
