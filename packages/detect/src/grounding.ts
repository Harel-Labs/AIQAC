import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { InputRecorder } from "@qarth/core";

/**
 * The grounding gate.
 *
 * Every proposed command is checked against what the repository actually has
 * — a real script, a real resolvable binary — before it runs. Without this,
 * `migrate-command-not-found` absorbs two opposite findings: the repository
 * has no migration command (a corpus fact), and something invented one (an
 * instrument fact). Collapsing them shifts the whole distribution.
 *
 * Written now for the deterministic arm to check itself against (an
 * ungrounded deterministic proposal is a bug in this package, not a corpus
 * finding) — and reused unchanged by the model arm once that exists, which is
 * the whole reason it lives here rather than inline in whichever caller needs
 * it first.
 */

export interface GroundingResult {
  readonly grounded: boolean;
  readonly reason: string;
}

const KNOWN_BINARIES = new Set(["node", "npm", "npx", "pnpm", "yarn", "bun", "sh", "bash"]);

interface PackageJson {
  readonly scripts?: Readonly<Record<string, string>>;
}

async function readScripts(
  repo: string,
  recorder: InputRecorder,
): Promise<Readonly<Record<string, string>>> {
  const path = join(repo, "package.json");
  try {
    const text = await readFile(path, "utf8");
    recorder.recordRead(path, text);
    const pkg = JSON.parse(text) as PackageJson;
    return pkg.scripts ?? {};
  } catch {
    recorder.recordStat(path);
    return {};
  }
}

async function existsRecorded(path: string, recorder: InputRecorder): Promise<boolean> {
  try {
    await stat(path);
    recorder.recordStat(path);
    return true;
  } catch {
    recorder.recordStat(path);
    return false;
  }
}

/** `npm run <script>`, `pnpm run <script>`, `yarn run <script>`, or bare `yarn <script>`. */
const RUN_SCRIPT = /^(?:npm|pnpm|yarn|bun)\s+run\s+(\S+)/;
const YARN_BARE_SCRIPT = /^yarn\s+(\S+)/;

export async function groundCommand(
  repo: string,
  command: string,
  recorder: InputRecorder,
): Promise<GroundingResult> {
  const trimmed = command.trim();
  const runMatch = RUN_SCRIPT.exec(trimmed);
  const yarnMatch = runMatch === null ? YARN_BARE_SCRIPT.exec(trimmed) : null;
  const scriptName = runMatch?.[1] ?? yarnMatch?.[1];

  if (scriptName !== undefined) {
    const scripts = await readScripts(repo, recorder);
    if (scriptName in scripts) {
      return { grounded: true, reason: `script "${scriptName}" exists in package.json` };
    }
    return { grounded: false, reason: `no script named "${scriptName}" in package.json` };
  }

  const [bin] = trimmed.split(/\s+/);
  if (bin === undefined || bin === "") {
    return { grounded: false, reason: "empty command" };
  }
  if (KNOWN_BINARIES.has(bin)) {
    // `npx <thing>` still names a real package that has to resolve.
    const npxTarget = /^npx\s+(\S+)/.exec(trimmed)?.[1];
    if (npxTarget === undefined) {
      return { grounded: true, reason: `"${bin}" is a known binary` };
    }
    if (await existsRecorded(join(repo, "node_modules", ".bin", npxTarget), recorder)) {
      return { grounded: true, reason: `"${npxTarget}" resolves under node_modules/.bin` };
    }
    return { grounded: false, reason: `"${npxTarget}" does not resolve under node_modules/.bin` };
  }
  if (await existsRecorded(join(repo, "node_modules", ".bin", bin), recorder)) {
    return { grounded: true, reason: `"${bin}" resolves under node_modules/.bin` };
  }
  return { grounded: false, reason: `"${bin}" is not a known binary and does not resolve locally` };
}
