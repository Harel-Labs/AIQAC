import { cp, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PROBE_DIR, type ProbeTarget } from "@qarth/e4";
import { runInWorkspace, type DatabaseCredentials } from "@qarth/sandbox";

/**
 * The probe: a scratch project inside the disposable workspace, run in a node
 * container that shares the database container's network namespace.
 *
 * Nothing of the target's own install runs (E4 protocol §01). The probe installs
 * the lockfile-pinned ORM versions and generates the client from the target's
 * schema, copied in; the corpus clone is never written.
 */

export const PROBE_IMAGE = "node:22-bookworm";

export interface ProbeRunner {
  install(): Promise<void>;
  /** `phase(["writes"])` runs `<run> writes <target>`. Arguments are ours: words and integers. */
  phase(args: readonly (string | number)[], timeoutMs?: number): Promise<void>;
  report<T>(name: string, schema: { parse(value: unknown): T }): Promise<T>;
}

export async function prepareProbe(
  workspace: string,
  target: ProbeTarget,
  schemaPath: string,
): Promise<string> {
  const dir = join(workspace, ".qarth-e4");
  await mkdir(join(dir, "schema"), { recursive: true });
  await cp(join(PROBE_DIR, target.packageJson), join(dir, "package.json"));
  for (const source of target.sources) {
    await cp(join(PROBE_DIR, source), join(dir, source));
  }
  if (target.schema === "file") {
    await cp(schemaPath, join(dir, "schema", "schema.prisma"));
  } else {
    const folder = dirname(schemaPath);
    for (const name of (await readdir(folder)).filter((n) => n.endsWith(".prisma"))) {
      await cp(join(folder, name), join(dir, "schema", name));
    }
  }
  return dir;
}

export function databaseUrl(credentials: DatabaseCredentials): string {
  const user = encodeURIComponent(credentials.user);
  const password = encodeURIComponent(credentials.password);
  return `postgresql://${user}:${password}@127.0.0.1:5432/${encodeURIComponent(credentials.database)}`;
}

export function probeRunner(
  dir: string,
  target: ProbeTarget,
  container: string,
  credentials: DatabaseCredentials,
): ProbeRunner {
  const url = databaseUrl(credentials);
  const env = Object.fromEntries(target.urlVariables.map((name) => [name, url]));
  return {
    install: async () => {
      await runInWorkspace(dir, PROBE_IMAGE, target.install, container, 1_200_000, env);
    },
    phase: async ([phase, ...rest], timeoutMs = 600_000) => {
      const command = [target.run, String(phase), target.name, ...rest.map(String)].join(" ");
      await runInWorkspace(dir, PROBE_IMAGE, command, container, timeoutMs, env);
    },
    report: async (name, schema) =>
      schema.parse(JSON.parse(await readFile(join(dir, "out", name), "utf8"))),
  };
}
