/**
 * The single sanctioned reader of the process environment.
 *
 * Every other package is forbidden from touching `process.env` by an ESLint
 * rule whose message points here. That rule only means something if there is
 * exactly one door — an environment variable is untracked input, and untracked
 * input is what the artifact contract exists to prevent.
 *
 * What passes through here is configuration: where a daemon lives, which key to
 * authenticate with. It must never reach an artifact body, and secrets must
 * never reach provenance.
 */

export function readEnv(name: string): string | null {
  const value = process.env[name];
  return value === undefined || value === "" ? null : value;
}

export class MissingConfigError extends Error {
  constructor(name: string, hint: string) {
    super(`${name} is not set. ${hint}`);
    this.name = "MissingConfigError";
  }
}

export function requireEnv(name: string, hint: string): string {
  const value = readEnv(name);
  if (value === null) {
    throw new MissingConfigError(name, hint);
  }
  return value;
}
