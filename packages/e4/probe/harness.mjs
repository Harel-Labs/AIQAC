import { readFileSync } from "node:fs";
import { cpus } from "node:os";

/** `qarth-e4:<group>:<n>` — the value a decoded change is matched on. Mirrors src/tags.ts. */
export const tag = (group, n) => `qarth-e4:${group}:${n}`;

/** Thrown by W10 on purpose, after writing. */
export class ExpectedAbort extends Error {
  constructor(calls, rows) {
    super("expected abort");
    this.name = "ExpectedAbort";
    this.calls = calls;
    this.rows = rows;
  }
}

/** A form the pinned library does not offer. Recorded as unsupported, never substituted. */
export class Unsupported extends Error {
  constructor(message) {
    super(message);
    this.name = "Unsupported";
  }
}

/** Prisma 6's default connection_limit, which formbricks' adapter copies: 2 x CPUs + 1, at least 2. */
export const poolSize = () => Math.max(2 * cpus().length + 1, 2);

export function versionOf(pkg) {
  const manifest = new URL(`./node_modules/${pkg}/package.json`, import.meta.url);
  return JSON.parse(readFileSync(manifest, "utf8")).version;
}

export function databaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set");
  }
  return url;
}

/** An ORM may rethrow a callback's error or wrap it; match on name as well as identity. */
const is = (error, Kind) =>
  error instanceof Kind || error?.name === Kind.name || error?.cause?.name === Kind.name;

export async function runOperation(op) {
  try {
    const { calls, rows } = await op.run();
    return { id: op.id, status: "ran", calls, rows, detail: "" };
  } catch (error) {
    if (is(error, ExpectedAbort)) {
      return {
        id: op.id,
        status: "threw-as-expected",
        calls: error.calls ?? 1,
        rows: error.rows ?? 0,
        detail: "",
      };
    }
    if (is(error, Unsupported)) {
      return { id: op.id, status: "unsupported", calls: 0, rows: 0, detail: String(error.message) };
    }
    return {
      id: op.id,
      status: "failed",
      calls: 0,
      rows: 0,
      detail: String(error?.message ?? error).slice(0, 500),
    };
  }
}
