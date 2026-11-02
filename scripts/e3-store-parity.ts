#!/usr/bin/env bun
/**
 * Run the store arm's parity test inside the target, against its real prismock
 * (E3 round 04 §06). The specs come from the real mutation plan, so the test
 * checks the mutations the run will apply, not copies of them.
 *
 *   QARTH_TARGET=calcom-unit bun run scripts/e3-store-parity.ts
 */
import { runPass } from "./e3-pilot-pass.ts";
import { alphabetElements } from "./e3-pilot-report.ts";

const IDS = [
  "freeze:col:Booking.status",
  "divert:col:Booking.status",
  "orphan:col:Booking.userId",
  "drop:rel:Booking.id<-Attendee.bookingId:cardinality",
];

const plan = alphabetElements().mutations;
const specs: Record<string, unknown> = {};
for (const id of IDS) {
  const mutation = plan.find((m) => m.id === id);
  if (mutation === undefined) {
    throw new Error(
      `the plan has no ${id} — parity would be checking a mutation the run never applies`,
    );
  }
  specs[id] = mutation.spec;
}

const pass = await runPass("parity", ["qarth-hook/store-parity.test.mjs"], {
  QARTH_PARITY_SPECS: JSON.stringify(specs),
});
for (const t of pass.tests) {
  console.log(`  ${t.state.padEnd(5)} ${t.name}`);
}
const failed = pass.tests.filter((t) => t.state !== "pass");
if (pass.tests.length === 0 || failed.length > 0) {
  console.error(`\nstore parity FAILED — ${String(failed.length)} of ${String(pass.tests.length)}`);
  process.exit(1);
}
console.log(
  `\nstore parity ok — ${String(pass.tests.length)} of ${String(pass.tests.length)} match Postgres`,
);
