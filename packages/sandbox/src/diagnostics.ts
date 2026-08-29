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
