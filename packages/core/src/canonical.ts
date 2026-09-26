/**
 * Canonical JSON.
 *
 * Byte-identity of deterministic artifacts is a checkable property, and it dies
 * to boring things: locale-sensitive key ordering, a float that renders
 * differently, an absolute path baked into an error string. This module is the
 * single writer, so those failures are impossible rather than unlikely.
 *
 * Rules (Plans/Tech/Bootstrap §05):
 *   - object keys sorted BYTE-WISE, never localeCompare
 *   - arrays are NEVER sorted — order is meaning; schemas declare their own key
 *   - no floats: integers with declared units, ratios computed at render time
 *   - no absolute filesystem paths: they leak usernames into committed files
 *   - fixed two-space indent, LF, single trailing newline
 */

const encoder = new TextEncoder();

/**
 * UTF-8 byte order. `Array.prototype.sort()` uses UTF-16 code units, which
 * diverges from byte order above the BMP; `localeCompare` diverges everywhere
 * and depends on the machine's locale. Neither is safe here.
 */
export function byteCompare(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  const ab = encoder.encode(a);
  const bb = encoder.encode(b);
  const n = Math.min(ab.length, bb.length);
  for (let i = 0; i < n; i += 1) {
    const x = ab[i] ?? 0;
    const y = bb[i] ?? 0;
    if (x !== y) {
      return x - y;
    }
  }
  return ab.length - bb.length;
}

export class CanonicalError extends Error {
  readonly path: string;

  constructor(message: string, path: string) {
    super(`${message} (at ${path === "" ? "<root>" : path})`);
    this.name = "CanonicalError";
    this.path = path;
  }
}

/**
 * Substrings that mean "somebody serialized a real filesystem path".
 *
 * Deliberately not "starts with /" — routes like `/api/users` are legitimate
 * body values and are the single most common string in a structural artifact.
 */
const ABSOLUTE_PATH_MARKERS = [
  "/Users/",
  "/home/",
  "/root/",
  "/private/",
  "/var/folders/",
  "/tmp/",
  "/opt/homebrew/",
  "/usr/local/",
];

/**
 * A word boundary before the drive letter, not just any single letter before
 * a colon-slash — without it, `https://` matches on the `s:` in `http`s`://`,
 * which is the single most common string in anything that captures real
 * command output (a registry URL, a changelog link). The first artifact body
 * to carry raw stderr instead of a hand-written string hit this immediately.
 */
const WINDOWS_PATH = /\b[A-Za-z]:[\\/]/;

export interface CanonicalOptions {
  /**
   * When supplied, any string containing this prefix is rejected. This catches
   * machine-specific paths that the generic markers miss (a checkout under
   * /Volumes, /workspace, a CI runner's scratch directory).
   */
  readonly repoRoot?: string;
}

function assertNoAbsolutePath(value: string, path: string, opts: CanonicalOptions): void {
  if (opts.repoRoot !== undefined && opts.repoRoot !== "" && value.includes(opts.repoRoot)) {
    throw new CanonicalError(
      "absolute path leaked into an artifact body; store repo-relative POSIX paths",
      path,
    );
  }
  for (const marker of ABSOLUTE_PATH_MARKERS) {
    if (value.includes(marker)) {
      throw new CanonicalError(
        `absolute path leaked into an artifact body (matched "${marker}"); store repo-relative POSIX paths`,
        path,
      );
    }
  }
  if (WINDOWS_PATH.test(value)) {
    throw new CanonicalError(
      "absolute Windows path leaked into an artifact body; store repo-relative POSIX paths",
      path,
    );
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function indentOf(depth: number): string {
  return "  ".repeat(depth);
}

function serialize(value: unknown, depth: number, path: string, opts: CanonicalOptions): string {
  if (value === null) {
    return "null";
  }

  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";

    case "string":
      assertNoAbsolutePath(value, path, opts);
      return JSON.stringify(value);

    case "number": {
      if (!Number.isFinite(value)) {
        throw new CanonicalError(`${String(value)} is not representable in JSON`, path);
      }
      if (!Number.isInteger(value)) {
        throw new CanonicalError(
          "floats are not permitted in artifact bodies; use integers with declared units and compute ratios at render time",
          path,
        );
      }
      // Normalises -0 to 0, and integers never reach exponent notation below 1e21.
      return JSON.stringify(value === 0 ? 0 : value);
    }

    case "undefined":
      throw new CanonicalError(
        "undefined is not representable; omit the key or use null explicitly",
        path,
      );

    case "bigint":
    case "function":
    case "symbol":
      throw new CanonicalError(`${typeof value} is not representable in an artifact`, path);

    default:
      break;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "[]";
    }
    // Arrays are NOT sorted. Order is meaning; each schema declares its own key.
    const inner = value
      .map(
        (item, i) => `${indentOf(depth + 1)}${serialize(item, depth + 1, `${path}[${i}]`, opts)}`,
      )
      .join(",\n");
    return `[\n${inner}\n${indentOf(depth)}]`;
  }

  if (!isPlainObject(value)) {
    throw new CanonicalError(
      "only plain objects, arrays and JSON primitives may appear in an artifact (no Date, Map, Set or class instances)",
      path,
    );
  }

  const keys = Object.keys(value).sort(byteCompare);
  if (keys.length === 0) {
    return "{}";
  }
  const inner = keys
    .map((key) => {
      const child = value[key];
      const childPath = path === "" ? key : `${path}.${key}`;
      return `${indentOf(depth + 1)}${JSON.stringify(key)}: ${serialize(child, depth + 1, childPath, opts)}`;
    })
    .join(",\n");
  return `{\n${inner}\n${indentOf(depth)}}`;
}

/** Deterministic UTF-8 JSON with a single trailing newline. */
export function canonicalize(value: unknown, opts: CanonicalOptions = {}): string {
  return `${serialize(value, 0, "", opts)}\n`;
}

/**
 * Ratios as basis points: 1779 is 17.79%.
 *
 * Lives here rather than in a consumer because it exists to serve this file's
 * no-floats rule — `0.1 + 0.2` renders differently across engines and
 * byte-identity dies with it. Rendering back to a percentage is the report's job.
 */
export function basisPoints(numerator: number, denominator: number): number {
  if (denominator === 0) {
    return 0;
  }
  return Math.round((numerator / denominator) * 10000);
}
