import { join, resolve, sep } from "node:path";
import {
  gitStamp,
  InputRecorder,
  openRun,
  QARTH_VERSION,
  writeArtifact,
  type Artifact,
} from "@qarth/core";
import {
  ALPHABET_ARTIFACT,
  buildAlphabet,
  displayLineCount,
  elementCountZone,
  extractionDiagnostics,
  groupForDisplay,
  survivalZone,
  type AlphabetBody,
} from "@qarth/alphabet";
import { loadFromRepo, RepoNotFoundError } from "@qarth/schema";

/**
 * `qarth alphabet <repo> [--out <dir>]`
 *
 * E1 from the experimentation protocol: how many declared columns survive the
 * membership rule. Deterministic and boot-free, which is what lets it run across
 * a corpus rather than a single repository — one number is an anecdote, a
 * distribution is a finding.
 */

interface Options {
  readonly repo: string;
  readonly out: string;
}

function parse(argv: readonly string[]): Options | null {
  const positional: string[] = [];
  let out: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out") {
      out = argv[i + 1] ?? null;
      i += 1;
    } else if (arg !== undefined && !arg.startsWith("-")) {
      positional.push(arg);
    }
  }
  const repo = positional[0];
  if (repo === undefined) {
    return null;
  }
  return { repo: resolve(repo), out: resolve(out ?? join(repo, ".qarth")) };
}

function pct(basisPointsValue: number): string {
  return `${(basisPointsValue / 100).toFixed(2)}%`;
}

/**
 * Two metrics, never blended.
 *
 * Column survival is a fraction and the E1 zones apply to it. Element count is
 * a count and the tractability zones apply to that. Dividing elements by
 * columns produced three wrong published values before the unit change was
 * noticed, so the two are printed apart and always together.
 */
function summarise(body: AlphabetBody): string {
  const c = body.census;
  const survival = survivalZone(c.survivingColumnRatio);
  // The zone reads the INDEPENDENT count: a vocabulary padded with coarsenings
  // is longer, not harder to select over.
  const elements = elementCountZone(c.independentElements);
  const groups = groupForDisplay(body);
  const derived = c.totalElements - c.independentElements;
  const diagnostics = extractionDiagnostics(c);
  const fidelityNote =
    body.fidelity === "full" ? "" : `  ⚠ fidelity ${body.fidelity} — members may be missing`;
  return [
    `  tables ${String(c.tables)}   columns ${String(c.columns)}   enum types ${String(c.enumTypes)}`,
    ...(fidelityNote === "" ? [] : ["", fidelityNote]),
    "",
    `  enum columns              ${String(c.enumColumns)}`,
    `  boolean columns           ${String(c.booleanColumns)}`,
    `  FK columns                ${String(c.foreignKeyColumns)}  (nullable ${String(c.nullableForeignKeyColumns)})`,
    `  numeric columns           ${String(c.numericColumns)}  (declared threshold ${String(c.numericWithDeclaredThreshold)})`,
    `  list columns              ${String(c.listColumns)}`,
    "",
    `  CHECK constraints         ${String(c.checkConstraints)}  (numeric thresholds ${String(c.checkConstraintsThatAreThresholds)})`,
    `  notes                     ${String(c.unreadableNotes)} unreadable · ${String(c.observationNotes)} observations`,
    "",
    `  METRIC 1  column survival ${String(c.survivingColumns)} / ${String(c.columns)} = ${pct(c.survivingColumnRatio)}`,
    `            ${survival.verdict.toUpperCase().padEnd(4)} — ${survival.label}`,
    "",
    `  METRIC 2  independent     ${String(c.independentElements)} of ${String(c.totalElements)} elements  (${String(derived)} derived)`,
    `            ${String(c.columnarElements)} columnar · ${String(c.relationalElements)} relational · ${String(c.invariantElements)} invariant`,
    `            ${String(displayLineCount(groups))} display lines across ${String(groups.length)} tables`,
    `            ${elements.verdict.toUpperCase().padEnd(4)} — ${elements.label}`,
    ...(diagnostics.length === 0
      ? []
      : ["", "  DIAGNOSTICS", ...diagnostics.flatMap((d) => wrapDiagnostic(d))]),
  ].join("\n");
}

function wrapDiagnostic(d: { code: string; message: string }): string[] {
  const words = d.message.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current.length + word.length > 68) {
      lines.push(current);
      current = word;
    } else {
      current = current === "" ? word : `${current} ${word}`;
    }
  }
  lines.push(current);
  return [`  ⚠ ${d.code}`, ...lines.map((l) => `      ${l}`)];
}

/**
 * A census must not write into its own input.
 *
 * Writing `.qarth/` into a target is correct product behaviour — the design puts
 * reviewable state in the customer's repository. It is wrong for a corpus clone,
 * which is a pinned, read-only input to a reproducible measurement: a run that
 * writes into one has corrupted the thing it was measuring.
 *
 * This kept happening by accident, because `--out` defaults to `<repo>/.qarth`
 * and the corpus is full of repos. Remembering the flag is not a mechanism.
 */
const CORPUS_DIR = "dataset";

function corpusViolation(out: string): string | null {
  if (!out.split(sep).includes(CORPUS_DIR)) {
    return null;
  }
  return (
    `refusing to write under ${CORPUS_DIR}/: ${out}\n` +
    `  corpus clones are pinned read-only inputs — a census that writes into one\n` +
    `  has modified the thing it was measuring.\n` +
    `  pass --out somewhere outside the corpus.`
  );
}

export async function alphabetCommand(argv: readonly string[]): Promise<number> {
  const options = parse(argv);
  if (options === null) {
    console.error("usage: qarth alphabet <repo> [--out <dir>]");
    return 64;
  }

  const violation = corpusViolation(options.out);
  if (violation !== null) {
    console.error(violation);
    return 73;
  }

  const startedAt = Date.now();
  const recorder = new InputRecorder(options.repo);

  let loaded;
  try {
    loaded = await loadFromRepo(options.repo, recorder);
  } catch (error) {
    if (error instanceof RepoNotFoundError) {
      console.error(`no such directory: ${error.path}`);
      console.error("  paths are resolved against the current directory, not the repo root.");
      console.error("  dataset clones live under experimental/dataset/");
      return 66;
    }
    throw error;
  }

  const run = await openRun(options.out, QARTH_VERSION);

  if (loaded === null) {
    run.record({
      stage: "alphabet",
      schema: null,
      path: null,
      durationMs: Date.now() - startedAt,
      outcome: "skipped",
    });
    await run.close();

    // Say only what was established. This build reads Prisma; finding no
    // schema.prisma does NOT establish that the repository declares nothing —
    // n8n has 59 TypeORM entities and lands here. Separating "empty" from
    // "unreadable" is Tier 0's job, and until it exists this message must not
    // pretend to have done it.
    console.log(`no schema this build can read in ${options.repo}`);
    console.log("  looked for: *.prisma, and TypeORM @Entity classes");
    console.log("  this does NOT establish that the repository declares nothing");
    return 0;
  }

  const body = buildAlphabet(loaded.facts);
  const stamp = await gitStamp(options.repo);
  const artifact: Artifact<AlphabetBody> = {
    schema: ALPHABET_ARTIFACT,
    producer: `@qarth/alphabet@${QARTH_VERSION}`,
    inputs: recorder.seal(stamp),
    provenance: { kind: "direct" },
    body,
  };

  const dest = join(options.out, "alphabet.json");
  await writeArtifact(dest, artifact, { repoRoot: options.repo });

  run.record({
    stage: "alphabet",
    schema: ALPHABET_ARTIFACT,
    path: "alphabet.json",
    durationMs: Date.now() - startedAt,
    outcome: "ok",
  });
  await run.close();

  console.log(`${loaded.schemaPath}  ·  ${String(loaded.migrationCount)} migrations`);
  console.log(summarise(body));
  console.log(`\nwrote ${dest}`);
  return 0;
}
