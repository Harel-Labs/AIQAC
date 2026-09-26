import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * `.env` synthesis.
 *
 * Compose refuses to run when an `env_file` it references does not exist —
 * formbricks names `apps/web/.env` and ships only a root `.env.example`, so
 * every compose command fails until the file is created. Nothing about that is
 * visible from the compose file's own validity.
 *
 * The example file is the seed. It is the target's own statement of what its
 * variables are called and what shape their values take, which is a better
 * source than anything we could invent — and using it means we are not choosing
 * values, only ensuring the file exists.
 */

const ENV_FILE_REF = /^\s*-\s*([^\s#][^\s#]*\.env[^\s#]*)\s*$/;
const ENV_FILE_KEY = /^\s*env_file:\s*(\S+)?\s*$/;

/** Every `env_file:` path a compose file names, relative to the workspace. */
export function referencedEnvFiles(text: string): string[] {
  const out = new Set<string>();
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const key = ENV_FILE_KEY.exec(line);
    if (key === null) {
      continue;
    }
    const inline = key[1];
    if (inline !== undefined && inline !== "") {
      out.add(inline.replace(/^["']|["']$/g, ""));
      continue;
    }
    // A list follows: consume entries until the indentation breaks.
    for (let j = i + 1; j < lines.length; j += 1) {
      const entry = ENV_FILE_REF.exec(lines[j] ?? "");
      if (entry === null) {
        break;
      }
      const value = entry[1];
      if (value !== undefined) {
        out.add(value.replace(/^["']|["']$/g, ""));
      }
    }
  }
  return [...out];
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export interface EnvSynthesis {
  /** Paths created, workspace-relative. */
  readonly created: readonly string[];
  /** Paths a compose file wants and for which no example could be found. */
  readonly unseeded: readonly string[];
}

/**
 * Create every `.env` a compose file references, from the nearest example.
 *
 * Never overwrites an existing file: a target that ships a real `.env` knows
 * better than we do.
 */
export async function synthesiseEnv(
  workspace: string,
  composeTexts: readonly string[],
): Promise<EnvSynthesis> {
  const wanted = new Set<string>([".env"]);
  for (const text of composeTexts) {
    for (const ref of referencedEnvFiles(text)) {
      wanted.add(ref);
    }
  }

  const created: string[] = [];
  const unseeded: string[] = [];

  for (const relative of wanted) {
    const target = join(workspace, relative);
    if (await exists(target)) {
      continue;
    }
    const candidates = [join(dirname(target), ".env.example"), join(workspace, ".env.example")];
    let seeded = false;
    for (const candidate of candidates) {
      if (!(await exists(candidate))) {
        continue;
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, await readFile(candidate, "utf8"), "utf8");
      created.push(relative);
      seeded = true;
      break;
    }
    if (!seeded && relative !== ".env") {
      unseeded.push(relative);
    }
  }

  return { created, unseeded };
}
