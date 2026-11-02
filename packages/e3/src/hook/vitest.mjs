import { appendFileSync } from "node:fs";
import { openEmitter } from "./markers.ts";

/**
 * The marker hook, as a vitest runner.
 *
 * Why a runner and not a setup file: a setup file can only register
 * `beforeEach`/`afterEach`, and a root-level hook runs *first* among the
 * beforeEach hooks and *last* among the afterEach ones. That brackets
 * setup+body+teardown as one span, and E3's R7 counts body writes only — so a
 * setup file cannot express the requirement. The runner interface can, because
 * vitest calls it at four points that straddle the suite's own hooks:
 *
 *   onBeforeTryTask   → begin:setup
 *   (the suite's beforeEach hooks run)
 *   runTask           → end:setup, begin:body, the test itself, end:body, begin:teardown
 *   (the suite's afterEach hooks run)
 *   onAfterRunTask    → end:teardown
 *
 * This file runs inside the target's process under the target's vitest, like
 * E4's probes run inside a container — so it is `.mjs` and is exercised by a
 * live run rather than by this repository's unit suite. Everything it can be
 * wrong about on its own (the grammar, the wire protocol, the auth) lives in
 * the `.ts` files beside it, which are typechecked and tested here.
 */

const URL_VARIABLE = "QARTH_MARKER_URL";
const LOG_VARIABLE = "QARTH_MARKER_LOG";
/**
 * Where each test's outcome is appended, keyed by the same id the markers carry.
 *
 * Kept apart from the marker log on purpose. The marker log is what the WAL is
 * checked against; this is what the suite says about itself. A kill needs both
 * — "this test passed clean and fails mutated" — and joining them through the
 * runner's own task id avoids matching on test names, which repeat.
 */
const OUTCOME_VARIABLE = "QARTH_OUTCOME_LOG";

function required(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value === "") {
    throw new Error(`${name} is unset: the marker hook has no database to mark`);
  }
  return value;
}

let BaseRunner;
try {
  ({ VitestTestRunner: BaseRunner } = await import("vitest/runners"));
} catch (cause) {
  throw new Error(
    "vitest/runners did not resolve. This hook extends vitest's own runner and supports vitest 1–4; " +
      "vitest 5 moved the base class and needs a hook of its own.",
    { cause },
  );
}

// vitest 5 hands the body fn out as a static on the runner class; 1–4 export it.
let getFn = null;
try {
  ({ getFn } = await import("@vitest/runner"));
} catch {
  getFn = null;
}

function bodyOf(runner, test) {
  const fn = getFn ?? runner.constructor.getTestFn;
  if (typeof fn !== "function") {
    throw new Error(
      "this vitest exposes no way to read a test's function; the body span cannot be marked",
    );
  }
  return fn(test);
}

/** `file > suite > test`, for the log only — the WAL carries the id. */
function nameOf(test) {
  const parts = [];
  for (let node = test; node !== undefined && node !== null; node = node.suite) {
    if (typeof node.name === "string" && node.name !== "") {
      parts.unshift(node.name);
    }
  }
  return parts.join(" > ");
}

/**
 * The in-memory arm (E3 round 04) runs without a database: its writes are
 * observed inside the store, so there is nothing to mark in a WAL. It announces
 * itself by naming a store log; every other run still requires the database.
 */
const STORE_ARM = process.env.QARTH_STORE_LOG !== undefined;

const emitter =
  STORE_ARM && process.env[URL_VARIABLE] === undefined
    ? null
    : openEmitter({
        url: required(URL_VARIABLE),
        ...(process.env[LOG_VARIABLE] === undefined ? {} : { logPath: process.env[LOG_VARIABLE] }),
      });

/**
 * One boundary. The current span is published on globalThis before a begin and
 * cleared after an end, so anything recording inside the test — the store shim
 * — attributes to the span it actually sat in; the shim is told first on an end
 * so its last diff still knows whose it is.
 */
async function mark(kind, span, test, name) {
  const event = { kind, span, testId: test.id, file: test.file?.filepath ?? null };
  if (kind === "begin") {
    globalThis.__qarthSpan = { testId: test.id, span, file: event.file };
    globalThis.__qarthOnSpan?.(event);
  } else {
    globalThis.__qarthOnSpan?.(event);
    globalThis.__qarthSpan = null;
  }
  if (emitter !== null) {
    await emitter.emit(kind, span, test.id, name);
  }
}

export default class QarthMarkerRunner extends BaseRunner {
  /** test id → the span currently open for it. */
  #openSpan = new Map();

  /**
   * Parallel workers interleave transactions from different tests in one WAL,
   * and no marker can unpick that. §04 says E3 runs serially or produces a
   * diagnostic; this is the diagnostic, raised before any number exists to be
   * tempted by.
   */
  async onBeforeRunFiles(files) {
    // `fileParallelism` is a main-process setting and does not reach the worker;
    // what arrives is its consequence, `maxWorkers: 1`. Observed on vitest 4.1.6
    // — the first version of this guard read `fileParallelism` and refused every
    // correctly configured run. An absent field is not treated as a failure,
    // because the backstop is downstream: interleaved workers produce
    // overlapping spans, and `attributeSpans` records those as broken markers.
    const workers = this.config.maxWorkers;
    if (workers !== undefined && workers !== 1) {
      throw new Error(
        `qarth markers require one worker (fileParallelism: false); this run has maxWorkers=${String(workers)}. ` +
          "Attribution from a parallel run is inferred, and inferred never counts toward a headline.",
      );
    }
    if (this.config.sequence?.concurrent === true) {
      throw new Error(
        "qarth markers require sequence.concurrent: false — concurrent tests inside one file interleave",
      );
    }
    await super.onBeforeRunFiles?.(files);
  }

  /** Which file a store built during collection belongs to — workers outlive files. */
  onCollectStart(file) {
    globalThis.__qarthCollecting = file.filepath;
    return super.onCollectStart?.(file);
  }

  async onBeforeTryTask(test, options) {
    await super.onBeforeTryTask?.(test, options);
    this.#openSpan.set(test.id, "setup");
    await mark("begin", "setup", test, nameOf(test));
  }

  async runTask(test) {
    await mark("end", "setup", test);
    await mark("begin", "body", test);
    this.#openSpan.set(test.id, "body");
    try {
      await bodyOf(this, test)();
    } finally {
      // A failing test still wrote what it wrote, and R8 keeps it in the
      // denominator — so its span closes exactly like a passing one's.
      await mark("end", "body", test);
      await mark("begin", "teardown", test);
      this.#openSpan.set(test.id, "teardown");
    }
  }

  /**
   * Closes whichever span is actually open.
   *
   * It used to assume teardown. When a `beforeEach` throws, vitest never calls
   * `runTask`, so the open span is still setup — and closing "teardown" over it
   * produced a broken marker per test. Observed on cal.com under a mutation that
   * broke a fixture; the run's writes were then attributed to nobody.
   */
  async #closeTeardown(test) {
    const span = this.#openSpan.get(test.id);
    if (span !== undefined) {
      this.#openSpan.delete(test.id);
      await mark("end", span, test);
    }
  }

  async onAfterRetryTask(test, options) {
    await super.onAfterRetryTask?.(test, options);
    await this.#closeTeardown(test);
  }

  async onAfterRunTask(test) {
    await super.onAfterRunTask?.(test);
    await this.#closeTeardown(test);
    const outcomeLog = process.env[OUTCOME_VARIABLE];
    if (outcomeLog !== undefined && outcomeLog !== "") {
      appendFileSync(
        outcomeLog,
        `${JSON.stringify({
          testId: test.id,
          name: nameOf(test),
          file: test.file?.filepath ?? null,
          state: test.result?.state ?? "unknown",
          retries: test.result?.retryCount ?? 0,
        })}\n`,
        "utf8",
      );
    }
  }

  async onAfterRunFiles(files) {
    await super.onAfterRunFiles?.(files);
    await emitter?.close();
  }
}
