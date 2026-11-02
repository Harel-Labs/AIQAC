#!/usr/bin/env bun
/**
 * Joins what the experiments already produced — alphabet, states, E3 mutation
 * plans and outcomes — into one compact payload per target, and inlines it into
 * the explorer template (board ticket V2).
 *
 * Model-free and clockless: it reads files and writes files, so two runs over the
 * same inputs are byte-identical. States are model output (external, unpinned for
 * seed 1) and are carried with their provenance, never as detection.
 *
 *   bun run scripts/explore-export.ts
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const RUNS = join(ROOT, "experimental", "runs");
const E3 = join(ROOT, ".qarth", "runs", "e3");
const OUT = join(ROOT, "experimental", "results", "explorer");

interface RawElement {
  readonly id: string;
  readonly kind: string;
  readonly subkind: string;
  readonly source: string;
  readonly derivedFrom: unknown;
  readonly values: readonly string[];
  readonly table?: string;
  readonly parentTable?: string;
  readonly childTable?: string;
}
interface RawAlphabet {
  readonly body: {
    readonly columnar: readonly RawElement[];
    readonly relational: readonly RawElement[];
    readonly census: Record<string, number>;
    readonly fidelity: string;
  };
  readonly inputs: { readonly git: { readonly sha: string } };
}
interface RawStates {
  readonly body: {
    readonly states: readonly {
      name: string;
      rationale: string;
      valuations: readonly { element: string; value: string }[];
    }[];
  };
  readonly provenance: { readonly kind: string; readonly modelId?: string };
}
interface RawOutcome {
  readonly mutation: string;
  readonly verdict: string;
  readonly killedBy?: readonly string[];
  readonly reason?: string;
  readonly unreachedBecause?: string;
}
interface RawMutations {
  readonly planned?: unknown;
  readonly inapplicable: readonly { element: string; operator: string; reason: string }[];
  readonly outcomes: readonly RawOutcome[];
}
interface RawPlan {
  readonly mutations: readonly { id: string; operator: string; table: string }[];
  readonly inapplicable: readonly { element: string; operator: string; reason: string }[];
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Everything after the operator, as in scripts/e3-arm-union.ts. */
const elementOf = (mutationId: string): string => mutationId.slice(mutationId.indexOf(":") + 1);
const operatorOf = (mutationId: string): string => mutationId.slice(0, mutationId.indexOf(":"));

/** A relational change lands on the parent instance (R1 §04), so that is its table. */
const tableOf = (e: RawElement): string => e.table ?? e.parentTable ?? "?";

interface ArmOutcome {
  readonly op: string;
  readonly el: string;
  readonly verdict: string;
  readonly killedBy: number;
  readonly why: string;
}

const arm = (path: string): ArmOutcome[] | null => {
  if (!existsSync(path)) return null;
  return readJson<RawMutations>(path)
    .outcomes.map((o) => ({
      op: operatorOf(o.mutation),
      el: elementOf(o.mutation),
      verdict: o.verdict,
      killedBy: o.killedBy?.length ?? 0,
      why: o.unreachedBecause ?? o.reason ?? "",
    }))
    .sort((a, b) => byText(a.el + a.op, b.el + b.op));
};

interface TargetSpec {
  readonly name: string;
  readonly role: string;
  readonly dbRun?: string;
  readonly storeRun?: string;
  readonly planRun?: string;
  readonly note: string;
}

const TARGETS: readonly TargetSpec[] = [
  {
    name: "calcom",
    role: "E3 thesis repository",
    dbRun: "calcom",
    storeRun: "calcom-unit",
    planRun: "calcom",
    note: "Database arm: integration suite against Postgres triggers (round 03 firing-based reach). Store arm: unit suite against prismock (round 04).",
  },
  {
    name: "formbricks",
    role: "target (E3 pilot)",
    planRun: "formbricks",
    note: "The apps/web unit suite mocks the data layer globally: 8,013 tests, 0 wrote anything, 193 mutations planned and none reached.",
  },
  {
    name: "documenso",
    role: "target (E1 · E2 · E4)",
    note: "Not an E3 target: its write density is bimodal (9 unit tests touch no database, 125 Playwright specs all touch it).",
  },
];

const build = (spec: TargetSpec): Record<string, unknown> => {
  const alphabet = readJson<RawAlphabet>(join(RUNS, spec.name, "alphabet.json"));
  const states = readJson<RawStates>(join(RUNS, spec.name, `states-${spec.name}-seed1.json`));
  const elements = [...alphabet.body.columnar, ...alphabet.body.relational]
    .map((e) => ({
      id: e.id,
      k: e.kind,
      sk: e.subkind,
      t: tableOf(e),
      v: e.values,
      src: e.source,
      ind: e.derivedFrom === null ? 1 : 0,
    }))
    .sort((a, b) => byText(a.id, b.id));
  const plan =
    spec.planRun === undefined
      ? null
      : readJson<RawPlan>(join(E3, spec.planRun, "mutation-plan.json"));
  const db = spec.dbRun === undefined ? null : arm(join(E3, spec.dbRun, "mutations.json"));
  const store = spec.storeRun === undefined ? null : arm(join(E3, spec.storeRun, "mutations.json"));
  return {
    name: spec.name,
    role: spec.role,
    note: spec.note,
    sha: alphabet.inputs.git.sha,
    fidelity: alphabet.body.fidelity,
    census: alphabet.body.census,
    elements,
    states: {
      provenance:
        states.provenance.kind === "model"
          ? (states.provenance.modelId ?? "model")
          : states.provenance.kind,
      list: states.body.states.map((s) => ({
        n: s.name,
        r: s.rationale,
        v: s.valuations.map((x) => [x.element, x.value]),
      })),
    },
    mutations:
      plan === null
        ? null
        : {
            planned: plan.mutations
              .map((m) => [m.operator, elementOf(m.id), m.table] as const)
              .sort((a, b) => byText(a[1] + a[0], b[1] + b[0])),
            inapplicable: plan.inapplicable
              .map((i) => [i.operator, i.element, i.reason] as const)
              .sort((a, b) => byText(a[1] + a[0], b[1] + b[0])),
            db,
            store,
          },
  };
};

const payload = TARGETS.map(build);
mkdirSync(OUT, { recursive: true });
const template = readFileSync(join(OUT, "explorer.template.html"), "utf8");
// "</" inside inlined JSON would end the script element early.
const json = JSON.stringify(payload).replaceAll("</", "<\\/");
writeFileSync(join(OUT, "qarth-explorer.html"), template.replace("/*__DATA__*/null", json));

for (const t of payload) {
  const m = t["mutations"] as {
    planned: unknown[];
    db: ArmOutcome[] | null;
    store: ArmOutcome[] | null;
  } | null;
  console.log(
    `${String(t["name"]).padEnd(11)} elements ${(t["elements"] as unknown[]).length}  states ${(t["states"] as { list: unknown[] }).list.length}  planned ${m?.planned.length ?? "-"}  db ${m?.db?.length ?? "-"}  store ${m?.store?.length ?? "-"}`,
  );
}
console.log(`wrote ${join(OUT, "qarth-explorer.html")}`);
