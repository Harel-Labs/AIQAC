#!/usr/bin/env bun
/**
 * One pass of the target's suite: run it with markers, then read the WAL.
 *
 * Split from the harness because it is the part that touches the world —
 * docker, the target's node_modules, a replication slot — while `e3-pilot.ts`
 * only decides which passes to take and what they mean together.
 *
 * The suite is never modified (R8): the hook is copied beside it and a second
 * vitest config imports theirs.
 */
import { attributeSpans, decodeTransaction, frameTransactions, testWrites, type DecodingCatalog } from "@qarth/capture";
import { HOOK_DIR, HOOK_SOURCES, renderVitestConfig } from "@qarth/e3";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIRED_PREFIX } from "@qarth/mutation";
import { loadVocabulary, parsePrimaryKeys, PRIMARY_KEYS_SQL, unexpressibleOf, type UnexpressibleEntry } from "./e3-pilot-writes.ts";
import { readStoreEvidence, type StoreEvidence } from "./e3-pilot-store.ts";
import { TARGET_CONFIG, TARGET_NAME } from "./e3-targets.ts";

export { TARGET_CONFIG, TARGET_NAME };

const ROOT = join(import.meta.dir, "..");

const target = TARGET_CONFIG;
const TARGET = join(ROOT, target.repo);
const WEB = join(ROOT, target.cwd);
// Raw pass output is run history, not an artifact: `.qarth/runs/` is
// gitignored for exactly this, and one pass of 8,013 tests is 1.3 MB.
const OUT = join(ROOT, ".qarth/runs/e3", TARGET_NAME);
const CONTAINER = target.container;
const SLOT = target.slot;

function sh(command: string, args: readonly string[], options: { cwd?: string; env?: Record<string, string>; stdin?: string } = {}): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], {
      stdio: ["pipe", "pipe", "pipe"],
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: { ...process.env, ...(options.env ?? {}) },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (err += c.toString("utf8")));
    child.on("close", (code) => resolve({ code: code ?? -1, out, err }));
    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

export async function psql(sql: string): Promise<string> {
  const result = await sh("docker", ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", target.database, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1"], { stdin: sql });
  if (result.code !== 0) {
    throw new Error(`psql failed: ${result.err.trim().slice(0, 400)}`);
  }
  return result.out.trim();
}

async function port(): Promise<string> {
  const published = await sh("docker", ["port", CONTAINER, "5432/tcp"]);
  const found = published.out.trim().split("\n")[0]?.split(":").at(-1);
  if (found === undefined) {
    throw new Error(`${CONTAINER} publishes no port — is it running?`);
  }
  return found;
}

async function catalog(): Promise<DecodingCatalog> {
  const raw = await psql(`
    SELECT coalesce(json_agg(json_build_object('table', t, 'columns', cols, 'replicaFull', full_identity)), '[]') FROM (
      SELECT c.relname AS t,
             array_agg(a.attname ORDER BY a.attnum) AS cols,
             bool_or(c.relreplident = 'f') AS full_identity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      GROUP BY c.relname
    ) s
  `);
  const rows: { table: string; columns: string[]; replicaFull: boolean }[] = JSON.parse(raw);
  return new Map(rows.map((r) => [r.table, { columns: r.columns, replicaFull: r.replicaFull }]));
}

export interface PassResult {
  readonly label: string;
  readonly tests: { id: string; name: string; state: string }[];
  readonly markers: number;
  readonly decodedMarkers: number;
  readonly brokenMarkers: string[];
  readonly writesByTest: { testId: string; tables: string[]; bodyRows: number; fixtureRows: number }[];
  readonly unattributable: number;
  // Optional because passes recorded before these existed are still on disk,
  // and a reader must see "absent" rather than a default that looks measured.
  /** Tables the unattributable transactions touched — what "no honest owner" was writing. */
  readonly unattributableTables?: string[];
  /** R4, produced in the same run. */
  readonly unexpressible?: UnexpressibleEntry[];
  /**
   * Every time a mutation trigger altered a row, with the span it sat in
   * (round 03). Absent on passes recorded before triggers reported firing — and
   * then reach cannot be decided from them.
   */
  readonly fired?: { mutation: string; testId: string | null; span: string | null }[];
  /** The in-memory arm only: which files built the store, and what it could not act on. */
  readonly store?: StoreEvidence["store"];
  readonly suiteExit: number;
}

export const OUTPUT_DIR = OUT;

/**
 * Read once per process, and only when a pass actually runs.
 *
 * It used to be a top-level await, which made `report` — a pure function of
 * what is already on disk — refuse to run unless the sandbox happened to be up.
 */
let cachedCatalog: DecodingCatalog | null = null;
async function decodingCatalogOnce(): Promise<DecodingCatalog> {
  cachedCatalog ??= await catalog();
  return cachedCatalog;
}

function prepare(): void {
  const hookDir = join(WEB, "qarth-hook");
  mkdirSync(hookDir, { recursive: true });
  for (const file of HOOK_SOURCES) {
    cpSync(join(HOOK_DIR, file), join(hookDir, file));
  }
  writeFileSync(
    join(WEB, "vitest.qarth.config.mts"),
    renderVitestConfig({
      baseConfig: target.baseConfig,
      runnerPath: "./qarth-hook/vitest.mjs",
      aliases: target.aliases.map((a) => ({ specifier: a.specifier, replacement: join(TARGET, a.replacement) })),
    }),
  );
  mkdirSync(OUT, { recursive: true });
}

function fresh(path: string): string {
  rmSync(path, { force: true });
  writeFileSync(path, "");
  return path;
}

/**
 * One pass. Running the suite is the same for both arms; what differs is where
 * the evidence comes from — the WAL through a slot, or the store shim's log.
 * `env` carries what one pass needs beyond the target's own settings, such as
 * the mutation the store shim applies.
 */
export async function runPass(label: string, filters: readonly string[] = [], env: Readonly<Record<string, string>> = {}): Promise<PassResult> {
  prepare();
  const outcomeLog = fresh(join(OUT, `${label}.outcomes.jsonl`));
  const markerLog = fresh(join(OUT, `${label}.markers.jsonl`));
  const storeLog = target.arm === "store" ? fresh(join(OUT, `${label}.store.jsonl`)) : null;

  const armEnv: Record<string, string> = {};
  if (storeLog === null) {
    // Drain anything the last pass left, so this pass reads only its own writes.
    await psql(`SELECT count(*) FROM pg_logical_slot_get_changes('${SLOT}', NULL, NULL, 'include-xids', '1', 'skip-empty-xacts', '1')`);
    armEnv["QARTH_MARKER_URL"] = `postgres://postgres:${target.password}@127.0.0.1:${await port()}/${target.database}`;
    armEnv["QARTH_MARKER_LOG"] = markerLog;
  } else {
    armEnv["QARTH_STORE_LOG"] = storeLog;
  }

  const started = Date.now();
  const suite = await sh(
    join(TARGET, "node_modules/.bin/dotenv"),
    [
      "-e", join(TARGET, ".env"), "--", join(TARGET, "node_modules/.bin/vitest"), "run", "--config", "vitest.qarth.config.mts",
      // The hook directory carries qarth's own parity test; it is never part
      // of a measured pass unless named outright.
      ...(filters.some((f) => f.includes("qarth-hook")) ? [] : ["--exclude", "qarth-hook/**"]),
      ...filters,
    ],
    { cwd: WEB, env: { ...target.suiteEnv, ...armEnv, ...env, QARTH_OUTCOME_LOG: outcomeLog } },
  );
  const seconds = Math.round((Date.now() - started) / 1000);
  const tests = readLines(outcomeLog).map((o) => ({ id: String(o["testId"]), name: String(o["name"]), state: String(o["state"]) }));

  const result: PassResult = storeLog === null
    ? { label, tests, suiteExit: suite.code, ...(await walEvidence(markerLog)) }
    : { label, tests, suiteExit: suite.code, ...storeEvidence(storeLog) };
  writeFileSync(join(OUT, `${label}.pass.json`), `${JSON.stringify(result, null, 2)}\n`);
  console.log(
    `${label}: ${String(tests.length)} tests in ${String(seconds)}s · ` +
      (storeLog === null
        ? `${String(result.markers)} markers emitted, ${String(result.decodedMarkers)} decoded · `
        : `${String(result.store?.files.length ?? 0)} files built the store · `) +
      `${String(result.writesByTest.length)} tests wrote · ${String(result.fired?.length ?? 0)} fires · exit ${String(suite.code)}`,
  );
  if (result.brokenMarkers.length > 0) {
    console.log(`  broken markers: ${String(result.brokenMarkers.length)} — ${result.brokenMarkers.slice(0, 3).join("; ")}`);
  }
  return result;
}

type ArmEvidence = Omit<PassResult, "label" | "tests" | "suiteExit">;

async function walEvidence(markerLog: string): Promise<ArmEvidence> {
  const raw = await psql(`
    SELECT coalesce(json_agg(json_build_object('xid', xid::text, 'data', data)), '[]')
    FROM pg_logical_slot_get_changes('${SLOT}', NULL, NULL, 'include-xids', '1', 'skip-empty-xacts', '1')
  `);
  const rows: { xid: string; data: string }[] = JSON.parse(raw);
  const catalogForPass = await decodingCatalogOnce();
  const decoded = frameTransactions(rows).map((framed) => decodeTransaction(framed, catalogForPass));
  const stream = attributeSpans(decoded);
  const vocabulary = loadVocabulary(ROOT, target.alphabet, parsePrimaryKeys(await psql(PRIMARY_KEYS_SQL)));
  return {
    markers: readLines(markerLog).length,
    decodedMarkers: decoded.flatMap((t) => t.messages).length,
    brokenMarkers: [...stream.brokenMarkers],
    writesByTest: testWrites(stream)
      .filter((w) => w.bodyRows > 0 || w.fixtureRows > 0)
      .map((w) => ({ testId: w.testId, tables: [...w.tables], bodyRows: w.bodyRows, fixtureRows: w.fixtureRows })),
    unattributable: stream.unattributable.length,
    unattributableTables: [...new Set(stream.unattributable.flatMap((t) => [...t.changes.map((c) => c.table), ...t.truncated]))].sort(),
    unexpressible: unexpressibleOf(stream, vocabulary),
    fired: stream.messages.filter((m) => m.prefix === FIRED_PREFIX).map((m) => ({ mutation: m.content, testId: m.testId, span: m.span })),
  };
}

/** No WAL, so no markers to count and nothing unattributable: every store write happens inside a span the runner announced. */
function storeEvidence(storeLog: string): ArmEvidence {
  const evidence = readStoreEvidence(storeLog);
  return { markers: 0, decodedMarkers: 0, brokenMarkers: [], unattributable: 0, ...evidence };
}

function readLines(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line): Record<string, unknown> => JSON.parse(line));
}

export function loadPass(label: string): PassResult {
  return JSON.parse(readFileSync(join(OUT, `${label}.pass.json`), "utf8"));
}


/**
 * Tests that passed clean and do not pass under the mutation — including the
 * ones that vanished.
 *
 * A mutation that breaks a `beforeAll` takes its whole file down, and those
 * tests never reach the outcome log. Counting only logged failures scored such
 * a mutation `escaped` while CI was red. The clean runs are deterministic (the
 * same tests, every time), so a test missing from a mutant pass is missing
 * because of the mutation.
 */

export { cleanRunOf, failedAgainst, firedFor } from "./e3-pilot-judge.ts";
