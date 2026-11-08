import { basename, join, resolve } from "node:path";
import { ALPHABET_ARTIFACT, alphabetBodySchema } from "@qarth/alphabet";
import type { Vocabulary } from "@qarth/capture";
import {
  corpusViolation,
  gitStamp,
  InputRecorder,
  openRun,
  QARTH_VERSION,
  readEnvelope,
  writeArtifact,
  type Artifact,
} from "@qarth/core";
import { assignZone, E4_ARTIFACT, knownWritesFor, PROBE_TARGETS, type E4Body } from "@qarth/e4";
import { armDeadline, openSlot, type BootedSandbox, type Slot } from "@qarth/sandbox";
import { loadFromRepo } from "@qarth/schema";
import { holdSlotCommand, measureLag, measureSigint } from "#src/commands/e4-lifecycle.ts";
import { measureConcurrency, measureWrites, primaryKeysOf } from "#src/commands/e4-measure.ts";
import { PROBE_IMAGE } from "#src/commands/e4-probe.ts";
import { printE4 } from "#src/commands/e4-print.ts";
import { runSetup, SetupFailure, setupStep } from "#src/commands/e4-setup.ts";

/**
 * `qarth e4 <repo> --out <dir> [--alphabet <path>] [--rounds N] [--lag-rows N] [--lag-batch N] [--deadline-min N]`
 *
 * E4 — does logical decoding survive the ORM? Runs the protocol in
 * `Plans/Tech/experiments/stategraphs/e4-decoding-protocol.html` against one
 * target and writes `e4.json`, run-tier.
 */

const USAGE =
  "usage: qarth e4 <repo> --out <dir> [--alphabet <path>] [--rounds N] [--lag-rows N] [--lag-batch N] [--deadline-min N]";

const MAIN_SLOT = "qarth_e4";

interface Options {
  readonly repo: string;
  readonly out: string;
  readonly alphabet: string;
  readonly rounds: number;
  readonly lagRows: number;
  readonly lagBatch: number;
  readonly deadlineMinutes: number;
}

function parse(argv: readonly string[]): Options | null {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg.startsWith("--")) {
      flags.set(arg.slice(2), argv[i + 1] ?? "");
      i += 1;
    } else {
      positional.push(arg);
    }
  }
  const repo = positional[0];
  const out = flags.get("out");
  const positive = (name: string, fallback: number): number => {
    const value = Number.parseInt(flags.get(name) ?? String(fallback), 10);
    return Number.isInteger(value) && value > 0 ? value : Number.NaN;
  };
  const options = {
    rounds: positive("rounds", 10),
    lagRows: positive("lag-rows", 5000),
    lagBatch: positive("lag-batch", 500),
    deadlineMinutes: positive("deadline-min", 90),
  };
  if (repo === undefined || out === undefined || Object.values(options).some(Number.isNaN)) {
    return null;
  }
  return {
    repo: resolve(repo),
    out: resolve(out),
    alphabet: resolve(flags.get("alphabet") ?? join(out, "alphabet.json")),
    ...options,
  };
}

export async function e4Command(argv: readonly string[]): Promise<number> {
  if (argv[0] === "hold-slot") {
    return holdSlotCommand(argv.slice(1));
  }
  const options = parse(argv);
  if (options === null) {
    console.error(USAGE);
    return 64;
  }
  const target = PROBE_TARGETS.get(basename(options.repo));
  if (target === undefined) {
    console.error(
      `no E4 probe for ${basename(options.repo)} — round 1 covers ${[...PROBE_TARGETS.keys()].join(", ")}`,
    );
    return 64;
  }
  const violation = corpusViolation(options.out);
  if (violation !== null) {
    console.error(violation);
    return 73;
  }

  const startedAt = Date.now();
  const recorder = new InputRecorder(options.repo);
  const alphabet = alphabetBodySchema.parse(
    (await readEnvelope(options.alphabet, ALPHABET_ARTIFACT)).body,
  );
  const loaded = await loadFromRepo(options.repo, recorder);
  if (loaded === null) {
    console.error(`no schema found in ${options.repo}`);
    return 66;
  }

  const disarm = armDeadline(options.deadlineMinutes * 60_000);
  const held: { sandbox: BootedSandbox | null } = { sandbox: null };
  let slot: Slot | null = null;
  let body: E4Body;
  try {
    const env = await runSetup({
      repo: options.repo,
      target,
      recorder,
      schemaPath: loaded.schemaPath,
      expected: { tables: loaded.facts.tables.length, enums: loaded.facts.enums.length },
      declaredColumns: loaded.facts.columns.map((c) => ({ table: c.table, column: c.name })),
      held,
    });
    const { files, service, catalog, probe } = env;
    const opened = await setupStep("slot", () => openSlot(files, service, MAIN_SLOT));
    slot = opened;
    const vocabulary: Vocabulary = {
      elements: [...alphabet.columnar, ...alphabet.relational, ...alphabet.invariant],
      primaryKeys: primaryKeysOf(catalog),
    };
    const known = knownWritesFor(target.name);
    const ctx = { files, service, catalog, vocabulary, probe, slot: opened, known };

    const measured = await measureWrites(ctx);
    const concurrency = await measureConcurrency(ctx, options.rounds);
    const lag = await measureLag(files, service, probe, opened, options.lagRows, options.lagBatch);
    const sigint = await setupStep("slot", () => measureSigint(files, service));

    body = {
      outcome: "measured",
      target: target.name,
      setup: {
        migrationsDirectory: env.plan.directory,
        migrationsApplied: env.plan.sql.length,
        typeScriptSkipped: [...env.plan.typeScript],
        census: env.census,
        replicaIdentityNotFull: 0,
      },
      environment: {
        databaseImage: env.sandbox.body.databaseImage ?? "",
        serverVersion: env.serverVersion,
        probeImage: PROBE_IMAGE,
        node: measured.report.node,
        cpus: measured.report.cpus,
        poolSize: measured.report.poolSize,
        versions: measured.report.versions,
      },
      writes: measured.writes,
      concurrency,
      lag,
      sigint,
      capture: measured.capture,
      zone: assignZone({
        operations: measured.writes.operations,
        images: [measured.writes.images, concurrency.images],
        concurrency: concurrency.result,
        lag,
        sigintDropped: sigint.dropped,
        decodeErrors: measured.writes.decodeErrors.length + concurrency.decodeErrors.length,
      }),
    };
  } catch (error) {
    if (!(error instanceof SetupFailure)) {
      throw error;
    }
    body = { outcome: "setup-failed", target: target.name, step: error.step, detail: error.detail };
  } finally {
    await slot?.drop().catch(() => undefined);
    await held.sandbox?.down();
    disarm();
  }

  const artifact: Artifact<E4Body> = {
    schema: E4_ARTIFACT,
    producer: `@qarth/e4@${QARTH_VERSION}`,
    inputs: recorder.seal(await gitStamp(options.repo)),
    provenance: { kind: "direct" },
    body,
  };
  const dest = join(options.out, "e4.json");
  await writeArtifact(dest, artifact, { repoRoot: options.repo });

  const run = await openRun(options.out, QARTH_VERSION);
  run.record({
    stage: "e4",
    schema: E4_ARTIFACT,
    path: "e4.json",
    durationMs: Date.now() - startedAt,
    outcome: body.outcome === "measured" ? "ok" : "failed",
  });
  await run.close();

  printE4(body);
  console.log(`\nwrote ${dest}`);
  return body.outcome === "measured" ? 0 : 1;
}
