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
import { FIRED_PREFIX, type CleanRun, type Fired } from "@qarth/mutation";
import { loadVocabulary, parsePrimaryKeys, PRIMARY_KEYS_SQL, unexpressibleOf, type UnexpressibleEntry } from "./e3-pilot-writes.ts";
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
    renderVitestConfig({ baseConfig: target.baseConfig, runnerPath: "./qarth-hook/vitest.mjs" }),
  );
  mkdirSync(OUT, { recursive: true });
}

export async function runPass(label: string, filters: readonly string[] = []): Promise<PassResult> {
  prepare();
  const markerLog = join(OUT, `${label}.markers.jsonl`);
  const outcomeLog = join(OUT, `${label}.outcomes.jsonl`);
  for (const path of [markerLog, outcomeLog]) {
    rmSync(path, { force: true });
    writeFileSync(path, "");
  }
  // Drain anything the last pass left, so this pass reads only its own writes.
  await psql(`SELECT count(*) FROM pg_logical_slot_get_changes('${SLOT}', NULL, NULL, 'include-xids', '1', 'skip-empty-xacts', '1')`);

  const url = `postgres://postgres:${target.password}@127.0.0.1:${await port()}/${target.database}`;
  const started = Date.now();
  const suite = await sh(
    join(TARGET, "node_modules/.bin/dotenv"),
    ["-e", join(TARGET, ".env"), "--", join(TARGET, "node_modules/.bin/vitest"), "run", "--config", "vitest.qarth.config.mts", ...filters],
    {
      cwd: WEB,
      env: { ...target.suiteEnv, QARTH_MARKER_URL: url, QARTH_MARKER_LOG: markerLog, QARTH_OUTCOME_LOG: outcomeLog },
    },
  );
  const seconds = Math.round((Date.now() - started) / 1000);

  const markers = readLines(markerLog);
  const outcomes = readLines(outcomeLog);
  const raw = await psql(`
    SELECT coalesce(json_agg(json_build_object('xid', xid::text, 'data', data)), '[]')
    FROM pg_logical_slot_get_changes('${SLOT}', NULL, NULL, 'include-xids', '1', 'skip-empty-xacts', '1')
  `);
  const rows: { xid: string; data: string }[] = JSON.parse(raw);
  const catalogForPass = await decodingCatalogOnce();
  const decoded = frameTransactions(rows).map((framed) => decodeTransaction(framed, catalogForPass));
  const stream = attributeSpans(decoded);
  const writes = testWrites(stream);
  const vocabulary = loadVocabulary(ROOT, TARGET_NAME, parsePrimaryKeys(await psql(PRIMARY_KEYS_SQL)));

  const result: PassResult = {
    label,
    tests: outcomes.map((o) => ({ id: String(o["testId"]), name: String(o["name"]), state: String(o["state"]) })),
    markers: markers.length,
    decodedMarkers: decoded.flatMap((t) => t.messages).length,
    brokenMarkers: [...stream.brokenMarkers],
    writesByTest: writes
      .filter((w) => w.bodyRows > 0 || w.fixtureRows > 0)
      .map((w) => ({ testId: w.testId, tables: [...w.tables], bodyRows: w.bodyRows, fixtureRows: w.fixtureRows })),
    unattributable: stream.unattributable.length,
    unattributableTables: [...new Set(stream.unattributable.flatMap((t) => [...t.changes.map((c) => c.table), ...t.truncated]))].sort(),
    unexpressible: unexpressibleOf(stream, vocabulary),
    fired: stream.messages
      .filter((m) => m.prefix === FIRED_PREFIX)
      .map((m) => ({ mutation: m.content, testId: m.testId, span: m.span })),
    suiteExit: suite.code,
  };
  writeFileSync(join(OUT, `${label}.pass.json`), `${JSON.stringify(result, null, 2)}\n`);
  console.log(
    `${label}: ${String(result.tests.length)} tests in ${String(seconds)}s · ${String(result.markers)} markers emitted, ${String(result.decodedMarkers)} decoded · ` +
      `${String(result.writesByTest.length)} tests wrote · ${String(result.unattributable)} unattributable · exit ${String(suite.code)}`,
  );
  if (result.brokenMarkers.length > 0) {
    console.log(`  broken markers: ${String(result.brokenMarkers.length)} — ${result.brokenMarkers.slice(0, 3).join("; ")}`);
  }
  return result;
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
/**
 * Where one mutation fired in a pass, as the verdict reads it. Null when the
 * pass predates fired reporting: reach cannot be decided, and pretending it was
 * "never fired" would turn every old verdict into `unreached`.
 */
export function firedFor(pass: PassResult, mutationId: string): Fired | null {
  if (pass.fired === undefined) {
    return null;
  }
  const mine = pass.fired.filter((f) => f.mutation === mutationId);
  return {
    body: new Set(mine.filter((f) => f.span === "body" && f.testId !== null).map((f) => f.testId ?? "")),
    fixture: new Set(mine.filter((f) => f.span !== null && f.span !== "body" && f.testId !== null).map((f) => f.testId ?? "")),
    outside: mine.filter((f) => f.testId === null).length,
  };
}

export function failedAgainst(clean: CleanRun, pass: PassResult): Set<string> {
  const passed = new Set(pass.tests.filter((t) => t.state === "pass").map((t) => t.id));
  return new Set([...clean.passed].filter((id) => !passed.has(id)));
}

/**
 * What several identical passes say together: who passed every time, whose
 * outcome moved, and which tables each test wrote.
 */
export function cleanRunOf(passes: readonly PassResult[]): CleanRun & { flaky: Set<string> } {
  const states = new Map<string, Set<string>>();
  const writeSets = new Map<string, Set<string>>();
  for (const pass of passes) {
    for (const test of pass.tests) {
      const seen = states.get(test.id) ?? new Set<string>();
      seen.add(test.state);
      states.set(test.id, seen);
    }
    for (const write of pass.writesByTest) {
      const seen = writeSets.get(write.testId) ?? new Set<string>();
      seen.add(`${write.tables.join(",")}|${String(write.bodyRows)}`);
      writeSets.set(write.testId, seen);
    }
  }
  const flaky = new Set([...states].filter(([, seen]) => seen.size > 1).map(([id]) => id));
  const passed = new Set([...states].filter(([, seen]) => seen.size === 1 && seen.has("pass")).map(([id]) => id));
  const wroteTable = new Map<string, Set<string>>();
  for (const pass of passes) {
    for (const write of pass.writesByTest) {
      for (const table of write.tables) {
        const tests = wroteTable.get(table) ?? new Set<string>();
        tests.add(write.testId);
        wroteTable.set(table, tests);
      }
    }
  }
  return { passed, flaky, wroteTable };
}
