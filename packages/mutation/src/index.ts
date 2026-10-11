export {
  divertFor,
  MUTATION_OPERATORS,
  operatorFor,
  type Inapplicable,
  type Mutation,
  type MutationOperator,
  type MutationSpec,
  type OperatorResult,
} from "#src/operators.ts";

export {
  MUTATION_VERDICTS,
  planMutations,
  UNREACHED_REASONS,
  verdictOf,
  type CleanRun,
  type Fired,
  type MutantRun,
  type UnreachedReason,
  type MutationOutcome,
  type MutationPlan,
  type MutationVerdict,
} from "#src/plan.ts";

export {
  FIRED_PREFIX,
  firedSql,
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
