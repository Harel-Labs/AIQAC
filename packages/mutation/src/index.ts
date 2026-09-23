export {
  divertFor,
  MUTATION_OPERATORS,
  operatorFor,
  type Inapplicable,
  type Mutation,
  type MutationOperator,
  type OperatorResult,
} from "#src/operators.ts";

export {
  MUTATION_VERDICTS,
  planMutations,
  verdictOf,
  type CleanRun,
  type MutantRun,
  type MutationOutcome,
  type MutationPlan,
  type MutationVerdict,
} from "#src/plan.ts";

export {
  INSTALLED_MUTATIONS_SQL,
  installSql,
  quoteIdent,
  quoteLiteral,
  removeSql,
  triggerName,
  TRIGGER_EVENTS,
  type TriggerEvent,
  type TriggerSpec,
} from "#src/sql.ts";
