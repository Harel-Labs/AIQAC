import { basisPoints } from "@qarth/core";
import { percent, zoneOf, type SensitivityBody, type ZoneReading } from "#src/sensitivity.ts";

/**
 * The page, rendered from the artifact and from nothing else.
 *
 * Three rules, each paid for by a failure this project already had:
 *
 *   1. the out-of-domain count is printed above the denominator, never inside it;
 *   2. the escape rate is never printed without `unreached` beside it;
 *   3. the unexpressible list ships in the same run or the number is withheld.
 *
 * The renderer takes no clock and no run id. A report that differed between two
 * runs of one artifact would be a second source of truth.
 */

const ZONE_READING: Readonly<Record<string, string>> = {
  "thesis-holds":
    "The thesis holds hard. Most declared transitions the suite touches can break silently.",
  mixed: "Real detection alongside real blind spots. The product is the map of which is which.",
  "thesis-weakened":
    "The thesis is weakened: this suite does detect state breakage. The value moves to the unexpressible list and the effects with no observer.",
  uninterpretable: "No headline. The run does not support one, for the reasons above.",
};

function line(label: string, value: string, note = ""): string {
  const left = `${label.padEnd(34)}${value.padStart(9)}`;
  return note === "" ? left : `${left}  // ${note}`;
}

function countAndShare(count: number, total: number): string {
  return total === 0 ? String(count) : `${String(count)}  ${percent(basisPoints(count, total))}`;
}

export function renderSensitivity(body: SensitivityBody): string {
  const reading: ZoneReading = zoneOf(body);
  const { tests, writes, mutations, effects } = body;
  const out: string[] = [];

  out.push(`suite-sensitivity — ${body.target} · ${body.suite}`, "=".repeat(64), "");

  // What could break, before what did. A page of zeroes is unreadable without
  // the surface the zeroes are zero of.
  const { declared } = body;
  out.push(line("declared surface", String(declared.elements), "alphabet elements"));
  out.push(line("  tables", String(declared.tables)));
  out.push(line("  tables with a transition", String(declared.tablesWithTransitions)));
  out.push(line("  mutable transitions", String(body.mutations.planned), "one operator each"));
  if (body.states !== null) {
    out.push(
      line(
        "  declared states",
        String(body.states.declared),
        `anchored on ${String(body.states.anchorTables)} tables`,
      ),
    );
    out.push(
      line(
        "  states the suite can reach",
        String(body.states.reachable),
        "a test wrote to the anchor table",
      ),
    );
  }

  // E3-4 / risk 07: the states' share of the alphabet, beside the counts.
  // Under-coverage inflates the numbers below in the flattering direction, so
  // the page names the denominator the selection actually touches — and when
  // no selection exists it says so rather than staying silent, which is the
  // flattering direction risk 07 describes.
  const covered = body.states === null ? null : body.states.elementsCovered;
  out.push(
    line(
      "  states cover",
      covered === null ? "—" : `${String(covered)} of ${String(declared.elements)}`,
      covered === null ? "not measured — needs a state selection" : "alphabet elements",
    ),
  );
  if (declared.byTable.length > 0) {
    out.push("");
    out.push(
      `  ${"table".padEnd(32)}${"transitions".padStart(12)}${"tests reaching".padStart(16)}`,
    );
    for (const row of declared.byTable) {
      out.push(
        `  ${row.table.padEnd(32)}${String(row.mutations).padStart(12)}${String(row.reachedBy).padStart(16)}`,
      );
    }
  }
  out.push("");

  // Rule 1: out of domain sits above the denominator, not inside it.
  out.push(line("tests", String(tests.executed), "executed, unmodified suite"));
  out.push(
    line(
      "  data layer mocked",
      tests.mockedDataLayer === null ? "—" : countAndShare(tests.mockedDataLayer, tests.executed),
      tests.mockedDataLayer === null
        ? "not established"
        : "reach the data layer and replace it with a fake",
    ),
  );
  out.push(
    line(
      "  out of domain",
      tests.outOfDomain === null ? "—" : countAndShare(tests.outOfDomain, tests.executed),
      tests.outOfDomain === null
        ? "not measured — needs layer 1"
        : "no observable state effect — no claim made",
    ),
  );
  out.push(
    line(
      "  state-capable",
      tests.stateCapable === null ? "—" : countAndShare(tests.stateCapable, tests.executed),
      tests.stateCapable === null
        ? "not measured — see the note below"
        : "the denominator for everything below",
    ),
  );
  out.push(line("  failed", String(tests.failed), "kept in the denominator (R8)"));
  out.push("");

  // Without a measured capable set the share is taken over every executed test,
  // which is the conservative reading: it cannot shrink the denominator.
  out.push(
    tests.stateCapable === null
      ? line(
          "wrote something",
          countAndShare(writes.wroteSomething, tests.executed),
          "layer 2 — of all executed",
        )
      : line(
          "wrote something",
          countAndShare(writes.wroteSomething, tests.stateCapable),
          "layer 2 — of state-capable",
        ),
  );
  out.push(
    line(
      "crossed a declared boundary",
      writes.crossedDeclaredBoundary === null ? "—" : String(writes.crossedDeclaredBoundary),
      writes.crossedDeclaredBoundary === null
        ? "not computed: needs the state graph (R5)"
        : "layer 2",
    ),
  );
  out.push(
    line(
      "unattributable writes",
      String(writes.unattributable),
      "real writes with no honest owner",
    ),
  );
  out.push(
    line(
      "unexpressible writes",
      writes.unexpressible === null ? "—" : String(writes.unexpressible),
      writes.unexpressible === null
        ? "NOT PRODUCED — the number below is withheld (R4)"
        : "observed, no element describes them",
    ),
  );
  out.push("");

  out.push(line("mutations planned", String(mutations.planned)));
  out.push(line("  applied", String(mutations.applied)));
  out.push(line("  invalid", String(mutations.invalid), "the operator raised — not a kill"));
  out.push(
    line(
      "  anomalous",
      String(mutations.anomalous),
      "a test failed, the trigger never fired — not a kill",
    ),
  );
  out.push(line("  killed", String(mutations.killed)));
  // Rule 2: escaped and unreached are adjacent, always.
  out.push(line("  ESCAPED", String(mutations.escaped), "← the headline"));
  out.push(line("  unreached", String(mutations.unreached), "no test went near the element"));
  out.push("");

  out.push(line("flaky tests", String(tests.flaky), `${String(tests.runs)} identical runs`));
  out.push(
    line("unstable write sets", String(tests.unstableWriteSets), "same test, different writes"),
  );
  out.push("");

  out.push("effects with no observer          // counted, never folded into a ratio");
  for (const [channel, count] of [
    ["http", effects.http],
    ["queue", effects.queue],
    ["filesystem", effects.filesystem],
  ] as const) {
    out.push(
      line(
        `  ${channel}`,
        count === null ? "—" : String(count),
        count === null ? "no observer in this run" : "",
      ),
    );
  }
  out.push("");

  out.push("-".repeat(64));
  if (reading.escapeRate === null) {
    out.push("ESCAPE RATE: withheld");
    for (const reason of reading.withheld) {
      out.push(`  · ${reason}`);
    }
    // Withholding the headline is not hiding the measurement. The reached-set
    // rate is printed, beside its unreached count and under a label that says
    // it is not the headline, so a reader sees what was measured and why it
    // does not qualify — rather than an absence they have to trust.
    if (reading.denominator > 0) {
      out.push(
        `  among reached only — not a headline: ${percent(basisPoints(mutations.escaped, reading.denominator))} ` +
          `(${String(mutations.escaped)} of ${String(reading.denominator)} escaped), beside ${String(mutations.unreached)} unreached`,
      );
    }
  } else {
    out.push(
      `ESCAPE RATE: ${percent(reading.escapeRate)} — ${String(mutations.escaped)} of ${String(reading.denominator)} reached mutations broke with the suite still green`,
    );
    out.push(
      `  beside it: ${String(mutations.unreached)} unreached — the suite never went near those`,
    );
  }
  out.push(`zone: ${reading.zone}`);
  out.push(`  ${ZONE_READING[reading.zone] ?? ""}`);

  if (body.notes.length > 0) {
    out.push("", "notes");
    for (const note of body.notes) {
      out.push(`  · ${note}`);
    }
  }
  out.push("");
  return out.join("\n");
}
