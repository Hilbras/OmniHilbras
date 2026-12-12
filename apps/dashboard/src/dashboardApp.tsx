import { type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { DashboardShell } from './components/DashboardShell';
import { UpdatePromptProvider } from './components/UpdatePromptProvider';
import {
  AboutContent,
  ApiKeysContent,
  AppHomeContent,
  BackupContent,
  CliToolsContent,
  LogsContent,
  McpContent,
  MitmContent,
  ModelsContent,
  PromptsContent,
  ProviderRouteContent,
  ProvidersContent,
  ProxyPoolsContent,
  RoutingContent,
  SettingsContent,
  SkillsContent,
  TokenSaverContent,
  TranslatorContent,
  TunnelsContent,
  UsageContent,
} from './lib/pageChunks';
import { dashboardRoutes } from './lib/routes';
import { MetricSkeletons, Skeleton, TableSkeleton } from './ui/Skeleton';

/** Public path the dashboard is served under. Android bundles it at the app root. */
const dashboardBase = import.meta.env.VITE_ANDROID === '1' ? '' : '/dashboard';

const activePageTitles = {
  home: 'Servers',
  overview: 'Overview',
  providers: 'Providers',
  models: 'Models',
  routing: 'Routing',
  keys: 'API keys',
  // Added in 1.64.0 with the page itself; `overview` is only a fallback title, never a route,
  // which the catch-all `<Route path="*">` redirects to Providers — so it is a title nothing can reach.
  usage: 'Usage',
  prompts: 'Prompts',
  logs: 'Request log',
  settings: 'Settings',
  backup: 'Encrypted backup',
  about: 'About',
  'token-saver': 'Token Saver',
  mitm: 'MITM',
  'proxy-pools': 'Proxy pools',
  tunnels: 'Tunnels',
  skills: 'Skills',
  mcp: 'MCP servers',
  translators: 'Translators',
  'cli-tools': 'CLI tools',
} as const;

const pageDescriptions = {
  home: 'Gateway lifecycle and live logs',
  overview: 'Your gateway at a glance',
  providers: 'Connect and manage the routes behind your gateway',
  models: 'One oh/ id routed across saved provider accounts',
  routing: 'Per-connection eligibility, health, and last attempt',
  keys: 'Keys that authorize access to your local gateway',
  // Worded to avoid the phrase the marketing guard forbids across all of `src/`. The guard is a
  // substring match, and the claim is now *true* — but "what it cost" with no published price is
  // exactly the overstatement the guard exists to catch, so the description says what the page
  // actually shows instead.
  usage: 'Requests your gateway actually served, and their measured cost',
  prompts: 'Versioned prompt content, with activation and a render check',
  logs: 'Requests as the gateway records them, newest first',
  settings: 'Appearance, gateway access, runtime and recovery',
  backup: 'Export or import the whole workspace under one passphrase',
  about: 'Version, runtime and links',
  'token-saver': 'Measured savings from context compression',
  mitm: 'Saved interception profiles from GET /v1/mitm',
  'proxy-pools': 'Saved proxy pools from GET /v1/proxy-pools',
  tunnels: 'Saved tunnels from GET /v1/tunnels',
  skills: 'Saved skills from GET /v1/skills',
  mcp: 'Outbound MCP servers whose tools reach every tool-capable provider',
  translators: 'Format pairs registered in GET /v1/translators',
  'cli-tools': 'A client snippet assembled from GET /v1/settings and GET /v1/keys',
} as const;

function PageTransition({ children }: { children: ReactNode }) {
  const location = useLocation();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    // Replay the entrance animation without remounting the page. The old `key={pathname}` did replay
    // it, and it also tore down every page on each navigation; removing the key fixed the teardown but
    // left the animation on the first mount only. Restarting the animation class is the narrow fix.
    node.classList.remove('page-enter');
    void node.offsetWidth;
    node.classList.add('page-enter');
  }, [location.pathname]);

  return (
    <div ref={ref} className="page-enter">
      {children}
    </div>
  );
}

/**
 * What the page area shows while a route's module downloads.
 *
 * A spinner would be wrong here: the shell, the header and the nav are already painted, and the only thing missing
 * is the page body — so the honest placeholder is the body's shape. Three muted blocks reserve roughly the layout
 * the content will occupy, which keeps the header from jumping when it arrives. `aria-busy` says the region is
 * filling in rather than empty; without it a screen reader is told the page has no content.
 */
function PageSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite" className="space-y-4">
      <div className="flex items-start gap-3">
        <Skeleton className="h-10 w-10 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1 space-y-2">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="h-3 w-64 max-w-full" />
        </div>
      </div>
      <MetricSkeletons count={4} />
      <section className="card overflow-hidden">
        <TableSkeleton rows={5} />
      </section>
    </div>
  );
}

function DashboardRoutes() {
  const location = useLocation();
  const isProviderDetail = location.pathname.startsWith('/providers/');
  const providerId = isProviderDetail ? location.pathname.split('/').filter(Boolean).at(-1) : undefined;
  /**
   * The provider's display name for the page header. The catalogue (with every manifest description)
   * is ~70 KB of static data only the provider pages need, so it is imported when that route is
   * open instead of sitting in the initial bundle. The header shows "Provider" for one frame.
   */
  const [providerName, setProviderName] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!providerId) {
      setProviderName(undefined);
      return;
    }
    let active = true;
    void import('./data/providers').then(({ getProviderById }) => {
      if (active) setProviderName(getProviderById(providerId)?.name);
    });
    return () => {
      active = false;
    };
  }, [providerId]);
  const activePage =
    location.pathname === '/' || location.pathname === ''
      ? 'home'
      : location.pathname.startsWith('/providers')
        ? 'providers'
        : location.pathname.startsWith('/models')
          ? 'models'
          : location.pathname.startsWith('/routing')
            ? 'routing'
            : location.pathname.startsWith('/keys')
              ? 'keys'
              : location.pathname.startsWith('/usage')
                ? 'usage'
                : location.pathname.startsWith('/prompts')
                  ? 'prompts'
                  : location.pathname.startsWith('/logs')
                    ? 'logs'
                    : location.pathname.startsWith('/settings')
                      ? 'settings'
                      : location.pathname.startsWith('/backup')
                        ? 'backup'
                        : location.pathname.startsWith('/about')
                          ? 'about'
                          : location.pathname.startsWith('/token-saver')
                            ? 'token-saver'
                            : location.pathname.startsWith('/mitm')
                              ? 'mitm'
                              : location.pathname.startsWith('/proxy-pools')
                                ? 'proxy-pools'
                                : location.pathname.startsWith('/tunnels')
                                  ? 'tunnels'
                                  : location.pathname.startsWith('/skills')
                                    ? 'skills'
                                    : location.pathname.startsWith('/mcp')
                                      ? 'mcp'
                                      : location.pathname.startsWith('/translators')
                                        ? 'translators'
                                        : location.pathname.startsWith('/cli-tools')
                                          ? 'cli-tools'
                                          : 'overview';
  const pageTitle = providerName ?? (isProviderDetail ? 'Provider' : activePageTitles[activePage]);
  const pageDescription = isProviderDetail ? 'Provider connection details' : pageDescriptions[activePage];

  return (
    <UpdatePromptProvider>
      <DashboardShell activePage={activePage} pageTitle={pageTitle} pageDescription={pageDescription}>
        {/*
         * **No pathname `key` on the wrapper.** It used to force a full unmount/remount on
         * every navigation — DOM torn down, page effects re-run. `PageTransition` instead restarts the
         * `.page-enter` animation on the same wrapper when the path changes, so the transition plays and
         * the page keeps its state.
         */}
        <PageTransition>
          {/* Every page is a separate chunk (`lib/pageChunks.ts`), so the boundary has to exist — and it sits
            inside `PageTransition`, not outside it, so the entrance animation and the skeleton share one
            wrapper and the transition is not restarted by the load. */}
          <Suspense fallback={<PageSkeleton />}>
            <Routes>
              <Route path="/" element={<AppHomeContent />} />
              <Route path="/providers" element={<ProvidersContent />} />
              <Route path="/providers/:providerId" element={<ProviderRouteContent />} />
              {/* The provider page's own usage tab, a real route so it can be linked to and reloaded. */}
              <Route path="/providers/:providerId/usage" element={<ProviderRouteContent />} />
              <Route path="/models" element={<ModelsContent />} />
              <Route path="/routing" element={<RoutingContent />} />
              <Route path="/keys" element={<ApiKeysContent />} />
              <Route path="/usage" element={<UsageContent />} />
              <Route path={dashboardRoutes.prompts} element={<PromptsContent />} />
              <Route path="/logs" element={<LogsContent />} />
              <Route path="/settings" element={<SettingsContent />} />
              <Route path={dashboardRoutes.about} element={<AboutContent />} />
              <Route path={dashboardRoutes.backup} element={<BackupContent />} />
              <Route path={dashboardRoutes.tokenSaver} element={<TokenSaverContent />} />
              <Route path={dashboardRoutes.mitm} element={<MitmContent />} />
              <Route path={dashboardRoutes.proxyPools} element={<ProxyPoolsContent />} />
              <Route path={dashboardRoutes.tunnels} element={<TunnelsContent />} />
              <Route path={dashboardRoutes.skills} element={<SkillsContent />} />
              <Route path={dashboardRoutes.mcp} element={<McpContent />} />
              <Route path={dashboardRoutes.translators} element={<TranslatorContent />} />
              <Route path={dashboardRoutes.cliTools} element={<CliToolsContent />} />
              <Route path="*" element={<Navigate to="/providers" replace />} />
            </Routes>
          </Suspense>
        </PageTransition>
      </DashboardShell>
    </UpdatePromptProvider>
  );
}

export default function DashboardApp() {
  // The SPA is mounted at /dashboard, so the router is baselined there and
  // every route is a real path: /dashboard/providers/openrouter.
  return (
    <BrowserRouter basename={dashboardBase}>
      <DashboardRoutes />
    </BrowserRouter>
  );
}
