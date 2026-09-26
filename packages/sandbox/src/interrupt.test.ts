import { describe, expect, test } from "bun:test";
import { onInterrupt, pendingCleanups, runCleanups } from "#src/interrupt.ts";

describe("the interrupt stack", () => {
  test("runs newest first, so a slot drops before the database it lives in is torn down", async () => {
    const order: string[] = [];
    onInterrupt("compose down", async () => {
      order.push("compose down");
    });
    onInterrupt("drop slot", async () => {
      order.push("drop slot");
    });
    expect(pendingCleanups()).toEqual(["drop slot", "compose down"]);
    await runCleanups();
    expect(order).toEqual(["drop slot", "compose down"]);
    expect(pendingCleanups()).toEqual([]);
  });

  test("an unregistered cleanup is not run", async () => {
    const order: string[] = [];
    const release = onInterrupt("dropped already", async () => {
      order.push("ran");
    });
    release();
    await runCleanups();
    expect(order).toEqual([]);
  });

  test("a failing cleanup does not stop the ones beneath it, and is reported", async () => {
    const order: string[] = [];
    onInterrupt("teardown", async () => {
      order.push("teardown");
    });
    onInterrupt("broken", async () => {
      throw new Error("boom");
    });
    expect(await runCleanups()).toEqual(["broken"]);
    expect(order).toEqual(["teardown"]);
  });

  test("concurrent calls share one run, so nothing is dropped twice", async () => {
    let runs = 0;
    onInterrupt("once", async () => {
      runs += 1;
      await new Promise((r) => setTimeout(r, 5));
    });
    await Promise.all([runCleanups(), runCleanups()]);
    expect(runs).toBe(1);
  });
});
