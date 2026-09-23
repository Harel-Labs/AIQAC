export {
  HOOK_DIR,
  HOOK_SOURCES,
  markerEnvironment,
  MARKER_LOG_VARIABLE,
  MARKER_URL_VARIABLE,
  renderVitestConfig,
  type MarkerEnvironment,
  type VitestInjection,
} from "#src/inject.ts";

export {
  emitSql,
  MARKER_PREFIX,
  MarkerError,
  openEmitter,
  quoteLiteral,
  renderMarker,
  type EmittedMarker,
  type EmitterOptions,
  type MarkerEmitter,
  type MarkerKind,
  type Span,
} from "#src/hook/markers.ts";
