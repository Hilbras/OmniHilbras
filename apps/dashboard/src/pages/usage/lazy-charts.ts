import { lazy } from 'react';

/**
 * The charts are reached only through this dynamic import, never a static one.
 *
 * `recharts` is heavy (it pulls redux-toolkit, immer and victory-vendor), and every page is statically
 * imported from `dashboardApp.tsx`, so a static import here would put that weight in front of every
 * navigation — the exact trap that once put `motion` (284 KB rendered) on every page. The dynamic import
 * keeps it off the initial chunk, and `tests/bundle-budget.test.js` fails if it ever becomes static.
 */
export const UsageCharts = lazy(() =>
  import('../../components/UsageCharts').then((module) => ({
    default: module.UsageTimelineChart,
  })),
);
export const ProviderBarChart = lazy(() =>
  import('../../components/UsageCharts').then((module) => ({
    default: module.ProviderBarChart,
  })),
);
export const TopModelsChart = lazy(() =>
  import('../../components/UsageCharts').then((module) => ({
    default: module.TopModelsChart,
  })),
);
export const UsageTopology = lazy(() =>
  import('../../components/UsageTopology').then((module) => ({ default: module.UsageTopology })),
);
