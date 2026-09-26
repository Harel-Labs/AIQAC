#!/usr/bin/env bun
import { QARTH_VERSION, findRepoRoot } from "@qarth/core";
import { NotImplementedDriver, type Driver } from "@qarth/driver";
import { alphabetCommand } from "#src/commands/alphabet.ts";
import { bootCommand } from "#src/commands/boot.ts";
import { e4Command } from "#src/commands/e4.ts";
import { migrateCommand } from "#src/commands/migrate.ts";
import { modelCommand } from "#src/commands/model.ts";
import { statesCommand } from "#src/commands/states.ts";

/**
 * The orchestrator.
 *
 * Note that this is the one package allowed to import everything, which makes it
 * the laundering path the package-graph check structurally cannot cover. The
 * evidence wall holds here through the ESLint cast ban, not through the
 * dependency allowlist — see Plans/Tech/Bootstrap §04.
 */

const USAGE = `qarth ${QARTH_VERSION} — runtime testing instrument

USAGE
  qarth <command> [options]

COMMANDS
  version            Print the version and exit
  doctor             Report what this build can and cannot do
  alphabet <repo>    Build the alphabet from a repository's declared schema (E1)
  model [list|check] Inspect the local Ollama backend and measure its noise floor
  boot <repo>        Boot the target database with logical decoding (E4 prep)
  migrate <repo>     Install and migrate the target, verified by query (E5 Phase A)
  states <sub>       Render E2a's selection prompt, or ingest a reply (render|ingest)
  e4 <repo>          Does logical decoding survive the ORM? Writes e4.json (E4 protocol)

  run                (M04) Run the pipeline against a target repository
  scan <corpus>      (M01) Survey a corpus and emit the distribution
  stats <corpus>     (M01) Aggregate gate measurements across runs

OPTIONS
  --out <dir>        Where artifacts are written (default: <repo>/.qarth)
  --only <stage>     Run a single pipeline stage
  --from <artifact>  Start from an existing artifact
  -h, --help         Show this message
`;

/** Registered so `goal -> trace` is type-exercised while the driver is deferred. */
const driver: Driver = NotImplementedDriver;

async function doctor(): Promise<number> {
  const root = await findRepoRoot(process.cwd());
  const lines = [
    `qarth        ${QARTH_VERSION}`,
    `bun          ${Bun.version}`,
    `repo root    ${root === null ? "(not a git checkout)" : root}`,
    `driver       ${driver.name} — deferred, see Plans/Tech/Bootstrap §08`,
    "",
    "MILESTONE     M00 foundations",
    "available     canonical artifacts, evidence brands, run allocation",
    "not yet       detect, alphabet, sandbox, runner, capture, mutation, report",
  ];
  console.log(lines.join("\n"));
  return 0;
}

async function main(argv: readonly string[]): Promise<number> {
  const [command] = argv;

  switch (command) {
    case undefined:
    case "-h":
    case "--help":
      console.log(USAGE);
      return 0;

    case "version":
    case "--version":
    case "-v":
      console.log(QARTH_VERSION);
      return 0;

    case "doctor":
      return doctor();

    case "alphabet":
      return alphabetCommand(argv.slice(1));

    case "model":
      return modelCommand(argv.slice(1));

    case "boot":
      return bootCommand(argv.slice(1));

    case "migrate":
      return migrateCommand(argv.slice(1));

    case "states":
      return statesCommand(argv.slice(1), process.cwd());

    case "e4":
      return e4Command(argv.slice(1));

    case "run":
    case "scan":
      console.error(
        `qarth ${command}: not implemented at M00. See Plans/Tech/Bootstrap §07 for the milestone order.`,
      );
      return 2;

    default:
      console.error(`qarth: unknown command "${command}"\n`);
      console.error(USAGE);
      return 64;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}

export { main };
