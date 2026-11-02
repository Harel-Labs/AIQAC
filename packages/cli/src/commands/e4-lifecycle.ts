import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { bulkReportSchema, evaluateLag, type LagResult, type LagSample } from "@qarth/e4";
import { dropSlotSql, openSlot, psqlScript, slotExists, type Slot } from "@qarth/sandbox";
import type { ProbeRunner } from "#src/commands/e4-probe.ts";
import { setupStep } from "#src/commands/e4-setup.ts";

/** §06 consumer lag and §07 slot lifecycle. */

export async function measureLag(
  files: readonly string[],
  service: string,
  probe: ProbeRunner,
  slot: Slot,
  rows: number,
  batchSize: number,
): Promise<LagResult> {
  const sample = async (written: number): Promise<LagSample> => {
    const state = await slot.state();
    if (state === null) {
      throw new Error(`slot ${slot.name} vanished while being sampled`);
    }
    return {
      rows: written,
      retainedBytes: state.retainedBytes,
      walStatus: state.walStatus,
      safeWalSize: state.safeWalSize,
    };
  };

  // Nothing consumes between samples: every bulk phase runs, then the slot is only asked its state.
  const samples = [await sample(0)];
  let written = 0;
  for (let batch = 0; written < rows; batch += 1) {
    const n = Math.min(batchSize, rows - written);
    await setupStep("probe-run", () => probe.phase(["bulk", batch, n]));
    const report = await setupStep("probe-run", () =>
      probe.report(`bulk-${String(batch)}.json`, bulkReportSchema),
    );
    if (report.rows === 0) {
      throw new Error(`bulk batch ${String(batch)} wrote no rows`);
    }
    written += report.rows;
    samples.push(await sample(written));
  }

  // restart_lsn advances only when decoding passes a running-xacts record past the
  // confirmed position; a checkpoint writes one. The sequence is part of the result.
  await slot.consume();
  await psqlScript(files, service, "CHECKPOINT;");
  await slot.consume();
  return evaluateLag(samples, await sample(written));
}

export const SIGINT_SLOT = "qarth_e4_sigint";

export interface SigintResult {
  readonly slot: string;
  readonly exitCode: number | null;
  readonly dropped: boolean;
}

/**
 * Interrupt a harness holding a slot while its database is still running, then
 * ask a separate connection whether the slot is gone. Teardown destroys the
 * database, so checking after it would pass without the handler ever running.
 */
export async function measureSigint(
  files: readonly string[],
  service: string,
): Promise<SigintResult> {
  const cli = fileURLToPath(new URL("../index.ts", import.meta.url));
  const args = [
    cli,
    "e4",
    "hold-slot",
    "--service",
    service,
    "--slot",
    SIGINT_SLOT,
    ...files.flatMap((f) => ["--file", f]),
  ];
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  const holding = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 120_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (chunk.toString("utf8").includes(`holding ${SIGINT_SLOT}`)) {
        clearTimeout(timer);
        resolve(true);
      }
    });
    void exited.then(() => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  if (!holding) {
    child.kill("SIGKILL");
    throw new Error(`hold-slot never reported holding its slot: ${stderr.slice(-300)}`);
  }
  // Without the slot existing first, "dropped" would be vacuous.
  if (!(await slotExists(files, service, SIGINT_SLOT))) {
    child.kill("SIGKILL");
    throw new Error("hold-slot reported holding a slot the database does not have");
  }

  child.kill("SIGINT");
  const exitCode = await Promise.race([
    exited,
    new Promise<null>((r) => setTimeout(() => r(null), 60_000)),
  ]);
  if (exitCode === null) {
    child.kill("SIGKILL");
  }
  const dropped = !(await slotExists(files, service, SIGINT_SLOT));
  if (!dropped) {
    await psqlScript(files, service, dropSlotSql(SIGINT_SLOT));
  }
  return { slot: SIGINT_SLOT, exitCode, dropped };
}

/** `qarth e4 hold-slot --service <s> --slot <name> --file <f>...` — §07's interrupted harness. */
export async function holdSlotCommand(argv: readonly string[]): Promise<number> {
  const files: string[] = [];
  let service: string | null = null;
  let name: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i + 1] ?? null;
    if (argv[i] === "--file" && value !== null) {
      files.push(value);
    } else if (argv[i] === "--service") {
      service = value;
    } else if (argv[i] === "--slot") {
      name = value;
    }
  }
  if (service === null || name === null || files.length === 0) {
    console.error("usage: qarth e4 hold-slot --service <s> --slot <name> --file <compose>...");
    return 64;
  }
  const slot = await openSlot(files, service, name);
  console.log(`holding ${slot.name}`);
  // Held until a signal: the interrupt stack drops the slot, then exits 130.
  await new Promise<never>(() => {
    setInterval(() => undefined, 60_000);
  });
  return 0;
}
