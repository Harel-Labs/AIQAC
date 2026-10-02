import type { E4Body } from "@qarth/e4";

/** The terminal summary of one `e4.json`. The artifact is the record; this is for reading it. */
export function printE4(body: E4Body): void {
  console.log(`target      ${body.target}`);
  if (body.outcome === "setup-failed") {
    console.log(`outcome     setup failed at ${body.step} — no zone (§03)`);
    console.log(`            ${body.detail.split("\n").join("\n            ")}`);
    return;
  }

  const { setup, environment: env, writes, concurrency, lag, sigint, capture, zone } = body;
  console.log(`zone        ${zone.zone ?? "none assigned"}`);
  for (const reason of zone.reasons) {
    console.log(`            · ${reason}`);
  }
  console.log(
    `setup       ${String(setup.migrationsApplied)} SQL migrations, ${String(setup.typeScriptSkipped.length)} TS skipped; ` +
      `census ${String(setup.census.tables)}/${String(setup.census.expectedTables)} tables, ` +
      `${String(setup.census.enums)}/${String(setup.census.expectedEnums)} enums`,
  );
  console.log(
    `environment ${env.serverVersion} · ${env.node} · ${String(env.cpus)} cpus · pool ${String(env.poolSize)} · ` +
      Object.entries(env.versions)
        .map(([k, v]) => `${k}@${v}`)
        .join(" "),
  );

  console.log("");
  for (const op of writes.operations) {
    const xids = `${String(op.observedXids)}/${op.expectedXids === null ? "—" : String(op.expectedXids)} xid`;
    const rows = `${String(op.observedRows)}/${op.expectedRows === null ? "—" : String(op.expectedRows)} rows`;
    const detail = op.detail === "" ? "" : `  ${op.detail.split("\n")[0] ?? ""}`;
    console.log(
      `  ${op.id.padEnd(4)} ${op.verdict.padEnd(15)} ${xids.padEnd(9)} ${rows.padEnd(10)}${detail}`.trimEnd(),
    );
  }
  const untagged = writes.untagged.map((u) => `${u.table} ${u.op} ×${String(u.count)}`).join(", ");
  console.log(
    `  untagged  ${untagged === "" ? "none" : untagged}; ambiguous ${String(writes.ambiguous)}`,
  );
  const toast = writes.toast.map(
    (t) => `${t.table}.${t.column} ${String(t.resolved)} resolved/${String(t.unresolved)} not`,
  );
  console.log(
    `  toast     ${toast.length === 0 ? "no unchanged-toast-datum seen" : toast.join(", ")}`,
  );

  const images = (label: string, i: typeof writes.images): string =>
    `${label} ${String(i.complete)}/${String(i.checked)} complete, ${String(i.mismatches.length)} mismatched, ` +
    `${String(i.missingBefore)} missing, ${String(i.unverifiable)} unverifiable`;
  console.log(`\nimages      ${images("writes", writes.images)}`);
  console.log(`            ${images("concurrency", concurrency.images)}`);

  const c = concurrency.result;
  console.log(
    `concurrency ${String(c.workers)} workers × ${String(c.rounds)} rounds: ${String(c.committed)} committed, ` +
      `${String(c.failed)} failed; split ${String(c.split.length)}, merged ${String(c.merged.length)}, ` +
      `lost ${String(c.lost.length)}, phantom ${String(c.phantom.length)}, out of order ${String(c.orderViolations.length)}, ` +
      `totals off ${String(c.totals.filter((t) => t.decoded !== t.counted).length)}`,
  );
  console.log(
    `lag         ${String(lag.bytesPer1kWrites)} bytes retained per 1k writes over ${String(lag.samples.length)} samples; ` +
      `${lag.fell ? "fell" : "did not fall"} once consumed (${String(lag.consumed.retainedBytes)} bytes)`,
  );
  console.log(
    `sigint      slot ${sigint.dropped ? "dropped" : "LEFT BEHIND"} (exit ${String(sigint.exitCode)})`,
  );
  console.log(
    `capture     ${String(capture.transactions)} transactions → ${String(capture.transitions)} transitions; ` +
      `${String(capture.errors.length)} errors, ${String(capture.countMismatches.length)} count mismatches, ` +
      `${String(capture.mirrorMismatches.length)} mirror mismatches, ${String(capture.extraInstances)} extra instances`,
  );
  for (const error of capture.errors.slice(0, 5)) {
    console.log(
      `            · ${error.xid} [${error.groups.join(",")}] ${error.error}: ${error.message}`,
    );
  }
}
