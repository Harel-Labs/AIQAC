import { psqlText, runInWorkspace } from "#src/docker.ts";
import { redactPaths, stderrOf } from "#src/diagnostics.ts";
import { BootError, type BootOutcome } from "#src/outcome.ts";
import { parseNpmVersion } from "#src/toolchain.ts";

/**
 * Phase A's three write-heavy stages: install, migrate, verify.
 *
 * Split out of `boot.ts` for the same reason `docker.ts`/`diagnostics.ts`
 * already are — pure/testable classification kept apart from orchestration,
 * and to stay under the 300-line cap.
 */

export const DEFAULT_NODE_IMAGE = "node:22-bookworm";

/**
 * Picks a concrete image tag from a declared node version.
 *
 * `engines.node` is conventionally a semver *range* (`>=22.0.0`), not a tag —
 * interpolating it directly into an image reference produces something
 * docker will never resolve. Only the major version is usable as a tag; a
 * `.nvmrc` exact version degrades to the same thing.
 *
 * A real target's range can be several OR'd clauses — formbricks declares
 * `>=20.19.0 <21 || >=22.12.0 <23 || >=24.0.0 <25` while its own
 * `packageManager` pins a pnpm version that refuses to run below Node 22.13.
 * Taking the *first* number (20) is syntactically inside the range and still
 * wrong in practice, on the first real target that declares more than one
 * clause. Taking the highest declared `>=` floor is a better bet: newer Node
 * is normally backward-compatible with what a package expects, and a target
 * that bothered to list a newer clause at all is signalling that its tooling
 * wants it. Anything with no extractable lower bound falls back to the
 * default rather than guessing further.
 */
export function nodeImageFor(nodeVersion: string | null): string {
  if (nodeVersion === null) {
    return DEFAULT_NODE_IMAGE;
  }
  const floors = [...nodeVersion.matchAll(/>=\s*(\d+)/g)].map((m) => Number(m[1]));
  if (floors.length === 0) {
    const plain = /\d+/.exec(nodeVersion)?.[0];
    if (plain === undefined) {
      return DEFAULT_NODE_IMAGE;
    }
    floors.push(Number(plain));
  }
  return `node:${String(Math.max(...floors))}-bookworm`;
}

/**
 * `npm warn EBADENGINE` fires for any transitive dependency that wants a
 * stricter engine than what's running, and is not why the install failed —
 * `npm ci` still exits 0 with warnings like this scattered through its
 * output. Classifying against the raw blob let a real run's benign engine
 * warning shadow the actual fatal error two lines later: a lockfile out of
 * sync (`Missing: typescript@5.9.3 from lock file`) got coded
 * `install-node-version` instead of `install-lockfile-drift`, on documenso's
 * real package-lock.json, on the first real run of this stage. Same fix
 * `classifyUpFailure` already needed for compose's warning lines.
 */
function dropWarnings(message: string): string {
  return message
    .split("\n")
    .filter((line) => !/^\s*npm warn\b/i.test(line))
    .join("\n");
}

export function classifyInstallFailure(message: string): BootOutcome {
  const lower = dropWarnings(message).toLowerCase();
  if (/eresolve|conflicting peer|lock ?file|not in sync|npm ci can only install/.test(lower)) {
    return "install-lockfile-drift";
  }
  if (/gyp|node-gyp|native module|prebuild/.test(lower)) {
    return "install-native-module";
  }
  if (/401|403|eneedauth|private registry|no auth/.test(lower)) {
    return "install-private-registry";
  }
  if (/engine "node"|unsupported engine|nvm/.test(lower)) {
    return "install-node-version";
  }
  if (/429|econnreset|etimedout|network/.test(lower)) {
    return "registry-transient";
  }
  return "install-lockfile-drift";
}

export function classifyMigrateFailure(message: string): BootOutcome {
  const lower = message.toLowerCase();
  if (/command not found|enoent|no such file/.test(lower)) {
    return "migrate-command-not-found";
  }
  return "migrate-failed";
}

export interface RunStageOptions {
  readonly workspace: string;
  readonly command: string;
  readonly image: string;
  readonly networkContainer: string;
  readonly timeoutMs: number;
}

async function runContainerized(options: RunStageOptions): Promise<void> {
  await runInWorkspace(
    options.workspace,
    options.image,
    options.command,
    options.networkContainer,
    options.timeoutMs,
  );
}

/**
 * Ask the container which npm a target command will get. Same image, same
 * workspace, same shell prefix as the install itself, so the answer describes
 * the install and not a neighbouring environment. A failed probe is null, not
 * an error: it must never be the reason an install is not attempted.
 */
export async function probeNpmVersion(options: RunStageOptions): Promise<string | null> {
  try {
    const out = await runInWorkspace(
      options.workspace,
      options.image,
      options.command,
      options.networkContainer,
      options.timeoutMs,
    );
    return parseNpmVersion(out);
  } catch {
    return null;
  }
}

export async function runInstall(options: RunStageOptions): Promise<void> {
  try {
    await runContainerized(options);
  } catch (error) {
    const message = stderrOf(error);
    // Classify against the raw text — an install log's own /root/... paths
    // carry no classification signal either way — but redact before it
    // becomes a stored `detail`, or a mundane failure whose log mentions one
    // crashes the whole command via `writeArtifact`'s absolute-path guard
    // instead of reporting the coded outcome it should.
    throw new BootError(
      "install",
      classifyInstallFailure(message),
      redactPaths(message).slice(0, 300),
    );
  }
}

export async function runMigrate(options: RunStageOptions): Promise<void> {
  try {
    await runContainerized(options);
  } catch (error) {
    const message = stderrOf(error);
    throw new BootError(
      "migrate",
      classifyMigrateFailure(message),
      redactPaths(message).slice(0, 300),
    );
  }
}

export interface VerifyLedger {
  readonly table: string;
  readonly expectedCount: number;
}

export interface VerifyInput {
  readonly expectedTableCount: number;
  readonly expectedEnumCount: number;
  /**
   * Migration ledger row count vs. files on disk. Null skips the check —
   * TypeORM's ledger table name isn't fixed the way Prisma's is, and this
   * round's callers only resolve it for Prisma targets.
   */
  readonly ledger: VerifyLedger | null;
}

export const LEDGER_TABLE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface VerifyCounts {
  readonly tableCount: number;
  readonly enumCount: number;
  /** Null when `input.ledger` was null — the check that produced it didn't run. */
  readonly ledgerCount: number | null;
}

/**
 * The pure comparison — never proposes a threshold from what it observes,
 * `expectedTableCount`/`expectedEnumCount` come from the caller's static read
 * of the schema, the same membership-rule discipline `@qarth/alphabet`
 * applies one layer up. Separated from the querying below so it's testable
 * without a database.
 */
export function checkCounts(actual: VerifyCounts, input: VerifyInput): readonly string[] {
  const problems: string[] = [];

  if (actual.tableCount < input.expectedTableCount) {
    problems.push(
      `table count ${String(actual.tableCount)} < expected ${String(input.expectedTableCount)}`,
    );
  }
  if (actual.enumCount < input.expectedEnumCount) {
    problems.push(
      `enum count ${String(actual.enumCount)} < expected ${String(input.expectedEnumCount)}`,
    );
  }
  if (
    input.ledger !== null &&
    actual.ledgerCount !== null &&
    actual.ledgerCount !== input.ledger.expectedCount
  ) {
    problems.push(
      `migration ledger ${String(actual.ledgerCount)} rows, expected ${String(input.ledger.expectedCount)} files on disk`,
    );
  }
  return problems;
}

async function psql(files: readonly string[], service: string, sql: string): Promise<number> {
  const value = Number.parseInt(await psqlText(files, service, sql), 10);
  return Number.isFinite(value) ? value : -1;
}

/**
 * Verify by query, never by exit code. A migration that half-applies exits 0
 * and looks identical to one that worked, right up until this comes back
 * short and something else gets blamed.
 */
export async function runVerify(
  files: readonly string[],
  service: string,
  input: VerifyInput,
): Promise<void> {
  if (input.ledger !== null && !LEDGER_TABLE_IDENTIFIER.test(input.ledger.table)) {
    throw new Error(
      `refusing to query a ledger table name that isn't a plain identifier: ${input.ledger.table}`,
    );
  }

  const tableCount = await psql(
    files,
    service,
    "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
  );
  const enumCount = await psql(files, service, "SELECT count(DISTINCT enumtypid) FROM pg_enum");
  const ledgerCount =
    input.ledger === null
      ? null
      : await psql(files, service, `SELECT count(*) FROM ${input.ledger.table}`);

  const problems = checkCounts({ tableCount, enumCount, ledgerCount }, input);
  if (problems.length > 0) {
    throw new BootError("verify", "migrate-partial", problems.join("; "));
  }
}
