import { resolve } from "node:path";
import { join } from "node:path";
import {
  gitStamp,
  InputRecorder,
  openRun,
  QARTH_VERSION,
  writeArtifact,
  type Artifact,
} from "@qarth/core";
import { ALPHABET_ARTIFACT, buildAlphabet, type AlphabetBody } from "@qarth/alphabet";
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

function summarise(body: AlphabetBody): string {
  const c = body.census;
  return [
    `  tables ${String(c.tables)}   columns ${String(c.columns)}   enum types ${String(c.enumTypes)}`,
    "",
    `  enum columns              ${String(c.enumColumns)}`,
    `  boolean columns           ${String(c.booleanColumns)}`,
    `  FK columns                ${String(c.foreignKeyColumns)}  (nullable ${String(c.nullableForeignKeyColumns)})`,
    `  numeric columns           ${String(c.numericColumns)}  (declared threshold ${String(c.numericWithDeclaredThreshold)})`,
    "",
    `  columnar elements         ${String(c.columnarElements)}`,
    `  relational elements       ${String(c.relationalElements)}`,
    `  invariant elements        ${String(c.invariantElements)}`,
    "",
    `  CHECK constraints         ${String(c.checkConstraints)}  (numeric thresholds ${String(c.checkConstraintsThatAreThresholds)})`,
    `  unparsed lines            ${String(c.unparsedLines)}`,
    "",
    `  E1 surviving-column ratio ${pct(c.survivingColumnRatio)}`,
  ].join("\n");
}

export async function alphabetCommand(argv: readonly string[]): Promise<number> {
  const options = parse(argv);
  if (options === null) {
    console.error("usage: qarth alphabet <repo> [--out <dir>]");
    return 64;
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
    console.log("  looked for: schema.prisma — Prisma is the only adapter here");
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
