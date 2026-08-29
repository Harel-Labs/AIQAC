import { resolve } from "node:path";
import { boot } from "@qarth/sandbox";

/**
 * `qarth boot <repo> [--keep]`
 *
 * Brings up the target's database with logical decoding on, reports the boot
 * taxonomy, and tears down. `--keep` leaves it running so capture has something
 * to attach to.
 */
export async function bootCommand(argv: readonly string[]): Promise<number> {
  const positional = argv.filter((a) => !a.startsWith("-"));
  const repo = positional[0];
  if (repo === undefined) {
    console.error("usage: qarth boot <repo> [--keep]");
    return 64;
  }
  const keep = argv.includes("--keep");

  const sandbox = await boot({ repo: resolve(repo) });
  const b = sandbox.body;

  console.log(`outcome     ${b.outcome}`);
  console.log(`rung        ${b.rung ?? "—"}`);
  console.log(`service     ${b.databaseService ?? "—"}  ${b.databaseImage ?? ""}`.trimEnd());
  if (b.hostPort > 0) {
    console.log(`connection  127.0.0.1:${String(b.hostPort)}  wal_level=logical`);
  }
  console.log("");
  for (const stage of b.stages) {
    const mark = stage.outcome === "ready" ? " " : "✕";
    const ms = `${String(stage.durationMs)}ms`.padStart(8);
    console.log(`  ${mark} ${stage.stage.padEnd(10)} ${ms}  ${stage.detail}`.trimEnd());
  }
  console.log(`\ntotal       ${String(b.totalMs)}ms`);

  if (keep && b.outcome === "ready") {
    console.log(
      "\n--keep: left running. Tear down with `docker compose down -v` in the workspace.",
    );
    return 0;
  }
  await sandbox.down();
  return b.outcome === "ready" ? 0 : 1;
}
