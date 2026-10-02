import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { poolSize, runOperation, versionOf } from "./harness.mjs";

/**
 * node main.mjs <phase> <target> [args]
 *
 *   setup                 fixtures the writes need, before the slot exists
 *   writes                W1–W12, one at a time
 *   concurrency <rounds>  pool size + 2 workers, each running <rounds> transactions
 *   bulk <batch> <rows>   rows for the lag sampler
 *
 * Each phase writes its report to out/<phase>.json. Reports say what the probe
 * did; whether decoding agrees is decided on the host, from the slot.
 */

const [phase, targetName, ...args] = process.argv.slice(2);
const target = await import(`./${targetName}.mjs`);
const out = new URL("./out/", import.meta.url);
mkdirSync(out, { recursive: true });
const write = (name, value) =>
  writeFileSync(new URL(name, out), `${JSON.stringify(value, null, 1)}\n`);
const read = (name) => JSON.parse(readFileSync(new URL(name, out), "utf8"));

const db = target.connect();
try {
  if (phase === "setup") {
    write("fixtures.json", await target.setup(db));
  } else if (phase === "writes") {
    const fixtures = read("fixtures.json");
    const operations = [];
    for (const op of target.operations(db, fixtures)) {
      operations.push(await runOperation(op));
    }
    write("writes.json", {
      target: targetName,
      node: process.version,
      cpus: cpus().length,
      poolSize: poolSize(),
      versions: Object.fromEntries(target.PACKAGES.map((p) => [p, versionOf(p)])),
      operations,
    });
  } else if (phase === "concurrency") {
    const fixtures = read("fixtures.json");
    const rounds = Number(args[0]);
    const workers = poolSize() + 2;
    const transactions = [];
    await Promise.all(
      Array.from({ length: workers }, async (_, worker) => {
        for (let round = 0; round < rounds; round += 1) {
          const group = `C${worker}.${round}`;
          try {
            const rows = await target.transaction(db, fixtures, group);
            transactions.push({ worker, round, group, status: "committed", rows, detail: "" });
          } catch (error) {
            const detail = String(error?.message ?? error).slice(0, 300);
            transactions.push({ worker, round, group, status: "failed", rows: 0, detail });
          }
        }
      }),
    );
    transactions.sort((a, b) => a.worker - b.worker || a.round - b.round);
    write("concurrency.json", { workers, rounds, transactions });
  } else if (phase === "bulk") {
    const fixtures = read("fixtures.json");
    const batch = Number(args[0]);
    write(`bulk-${batch}.json`, {
      batch,
      rows: await target.bulk(db, fixtures, batch, Number(args[1])),
    });
  } else {
    throw new Error(`unknown phase ${phase}`);
  }
} finally {
  await target.disconnect(db);
}
