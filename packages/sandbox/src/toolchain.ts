/**
 * The shell prefix every containerised target command runs under.
 *
 * A plain `node:X-bookworm` image ships `npm` only — `pnpm`/`yarn` are not
 * there, and formbricks' own `pnpm install --frozen-lockfile` fails with
 * `sh: pnpm: not found` before it ever touches the corpus. `corepack enable`
 * shims those two to whatever version the target's `packageManager` names.
 *
 * It does not shim npm. documenso pins `npm@11.11.0` and node:22 ships 10.9,
 * so its install may have run under the wrong npm while the failure was filed
 * as the corpus's lockfile drift (e5 round 03 plan, pointer 01). npm is therefore
 * shimmed only when the target itself pins npm: shimming it unconditionally
 * would swap the image's npm for corepack's default on every npm repository
 * and change results nobody asked to change.
 *
 * Each enable is allowed to fail quietly: an image with no corepack at all
 * (pre-16.9, or from scratch) degrades to "command not found" from the real
 * install line instead of dying silently on this one.
 */
export function withCorepack(command: string): string {
  const pinsNpm = `grep -Eq '"packageManager"[[:space:]]*:[[:space:]]*"npm@' package.json 2>/dev/null`;
  return [
    "corepack enable >/dev/null 2>&1",
    `if ${pinsNpm}; then corepack enable npm >/dev/null 2>&1; fi`,
    command,
  ].join("; ");
}

/**
 * The version line of `npm --version`, tolerant of corepack's download notice
 * that can precede it. Null rather than a guess when none is there: a missing
 * version must stay visible in the artifact.
 */
export function parseNpmVersion(output: string): string | null {
  const lines = output.split("\n").map((l) => l.trim());
  return lines.reverse().find((l) => /^\d+\.\d+\.\d+(?:[-+][\w.]+)?$/.test(l)) ?? null;
}
