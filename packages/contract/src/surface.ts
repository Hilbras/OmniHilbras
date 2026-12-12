import surface from './surface.json' with { type: 'json' };

export const CONCRETE_ROUTE_PATHS: readonly string[] = surface.concretePaths;
export const ROUTE_PREFIXES: readonly string[] = surface.prefixes;
export const ROUTE_SURFACE = surface;
export type RouteSurface = typeof surface;
