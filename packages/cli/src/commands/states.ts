import { basename, join, resolve } from "node:path";
import { renderSelection } from "#src/commands/states-render.ts";
import { ingestStates, statesOutPath } from "#src/commands/states-ingest.ts";

/**
 * `qarth states render <alphabet.json> [--renamed] [--out <dir>]`
 * `qarth states ingest <manifest.json> --response <file> --model <id> [--seed N]`
 *
 * E2a, split so an external agent can supply the completion. `render` mints the
 * payload and the hashes; `ingest` grounds the reply and writes the artifact.
 * Nothing in between is trusted — the reply is checked against the vocabulary
 * the manifest recorded, not against whatever the model claims it was shown.
 */

const USAGE = `usage:
  qarth states render <alphabet.json> [--renamed] [--out <dir>]
  qarth states ingest <manifest.json> --response <file> --model <id> [--seed N]

  render   writes e2a-prompt.txt and e2a-manifest.json beside the alphabet
  ingest   parses a reply, grounds it, writes states-<corpus>-seedN.json
`;

interface Parsed {
  readonly positional: readonly string[];
  readonly flags: Readonly<Record<string, string | true>>;
}

function parseArgs(argv: readonly string[]): Parsed {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    if (arg.startsWith("--")) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[arg.slice(2)] = next;
        i += 1;
      } else {
        flags[arg.slice(2)] = true;
      }
      continue;
    }
    positional.push(arg);
  }
  return { positional, flags };
}

function str(value: string | true | undefined): string | null {
  return typeof value === "string" ? value : null;
}

export async function statesCommand(argv: readonly string[], repoRoot: string): Promise<number> {
  const [sub, ...rest] = argv;
  const { positional, flags } = parseArgs(rest);

  if (sub === "render") {
    const alphabetPath = positional[0];
    if (alphabetPath === undefined) {
      process.stdout.write(USAGE);
      return 64;
    }
    const resolved = resolve(alphabetPath);
    const dir = str(flags["out"]) === null ? join(resolved, "..") : resolve(String(flags["out"]));
    const corpus = basename(join(resolved, ".."));

    const result = await renderSelection({
      corpus,
      alphabetPath: resolved,
      outDir: dir,
      renamed: flags["renamed"] === true,
      repoRoot,
    });

    const { manifest } = result;
    process.stdout.write(
      [
        `corpus     ${manifest.corpus}${manifest.renamed ? "  (renamed)" : ""}`,
        `elements   ${String(manifest.elements.length)} shown, ${String(manifest.decoyIds.length)} of them planted`,
        `prompt     ${String(result.renderedChars)} chars · ${manifest.promptHash.slice(0, 19)}`,
        ``,
        `  ${result.promptPath}`,
        `  ${result.manifestPath}`,
        ``,
        manifest.decoyIds.length === 0
          ? `no decoys defined for '${manifest.corpus}' — grounding will report confabulation but not reach\n`
          : `decoys planted:\n${manifest.decoyIds.map((d) => `  ${d}`).join("\n")}\n`,
      ].join("\n"),
    );
    return 0;
  }

  if (sub === "ingest") {
    const manifestPath = positional[0];
    const response = str(flags["response"]);
    const model = str(flags["model"]);
    if (manifestPath === undefined || response === null || model === null) {
      process.stdout.write(USAGE);
      return 64;
    }
    const resolved = resolve(manifestPath);
    const seed = Number(str(flags["seed"]) ?? "1");
    const dir = join(resolved, "..");
    const raw = JSON.parse(await Bun.file(resolved).text()) as {
      corpus: string;
      renamed: boolean;
    };

    const result = await ingestStates({
      manifestPath: resolved,
      responsePath: resolve(response),
      outPath: statesOutPath(dir, raw.corpus, seed, raw.renamed),
      modelId: model,
      seed,
      repoRoot,
    });

    const { grounding } = result;
    process.stdout.write(
      [
        `states     ${String(result.body.states.length)}`,
        `grounded   ${String(grounding.grounded)} / ${String(grounding.total)} valuations`,
        `violations ${String(grounding.violations.length)}`,
        `decoy uses ${String(grounding.decoyUses)}${grounding.decoysUsed.length > 0 ? `  (${grounding.decoysUsed.join(", ")})` : ""}`,
        ``,
        result.passes
          ? `  GROUNDED — every valuation names a declared element and a legal value`
          : `  NOT GROUNDED — protocol §07 forces 'bad' regardless of agreement`,
        ``,
        ...grounding.violations
          .slice(0, 12)
          .map((v) => `  ✕ ${v.stateName}: ${v.element}=${v.value} (${v.kind})`),
        grounding.violations.length > 12
          ? `  … ${String(grounding.violations.length - 12)} more`
          : ``,
        ``,
        `wrote ${result.artifactPath}`,
        ``,
      ].join("\n"),
    );
    return result.passes ? 0 : 1;
  }

  process.stdout.write(USAGE);
  return 64;
}
