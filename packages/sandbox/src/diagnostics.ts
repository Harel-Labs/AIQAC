import type { BootOutcome } from "#src/outcome.ts";

/**
 * `execFile` rejects with a message that is only the command line — the useful
 * half is on `error.stderr`, and a classifier that never sees it cannot classify
 * anything. Surfacing it is what makes the taxonomy a measurement rather than a
 * guess.
 */
export function stderrOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "stderr" in error) {
    const value = (error as { stderr?: unknown }).stderr;
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }
  return error instanceof Error ? error.message : "unknown";
}

/**
 * Absolute paths that would otherwise crash the whole command.
 *
 * `writeArtifact` rejects any body containing one of these prefixes — correct
 * for a machine-specific path that shouldn't be there, but a stage `detail`
 * built from a real command's raw stderr routinely contains one anyway (an
 * npm log location, a container's own `/root/...`). Left unredacted, a
 * mundane install failure crashes `qarth migrate` via an uncaught
 * `CanonicalError` instead of reporting the coded outcome it should. Mirrors
 * `@qarth/core`'s own marker list exactly, because that's the list that throws.
 */
const ABSOLUTE_PATH =
  /\/(?:Users|home|root|private|var\/folders|tmp|opt\/homebrew|usr\/local)\/\S*/g;

export function redactPaths(text: string): string {
  return text.replace(ABSOLUTE_PATH, "<path>");
}

export function classifyUpFailure(message: string): BootOutcome {
  const lower = message.toLowerCase();
  if (lower.includes("port is already allocated") || lower.includes("address already in use")) {
    return "port-conflict";
  }
  if (lower.includes("pull access denied") || lower.includes("manifest unknown")) {
    return "image-pull-failed";
  }
  return "up-failed";
}
