import {
  ArrowLeft,
  ArrowUpRight,
  CircleAlert,
  KeyRound,
  ListRestart,
  LoaderCircle,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import type { ProviderRecord } from '../../components/ProviderCard';
import { ProviderMark } from '../../components/ProviderMark';
import type { GatewayConnection } from '../../lib/gatewayClient';
import { dashboardRoutes, providerRoute, providerUsageRoute } from '../../lib/routes';

export function ProviderHero({
  provider,
  tab,
  meta,
  connection,
  refreshingModels,
  testingConnection,
  testing,
  connectionsCount,
  oauthFlowAvailable,
  planned,
  onRefreshModels,
  onTestConnection,
  onAddConnection,
}: {
  provider: ProviderRecord;
  tab: 'overview' | 'usage';
  meta: { label: string; className: string; dot: string };
  connection: GatewayConnection | undefined;
  refreshingModels: boolean;
  testingConnection: boolean;
  testing: boolean;
  connectionsCount: number;
  oauthFlowAvailable: boolean;
  planned: boolean;
  onRefreshModels: () => void;
  onTestConnection: () => void;
  onAddConnection: () => void;
}) {
  return (
    <>
      <div className="mb-6">
        <Link to={dashboardRoutes.providers} className="btn-quiet -ml-2 mb-4 !px-2 !py-1.5 text-xs">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to providers
        </Link>
        <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-start">
          <div className="flex min-w-0 items-start gap-3.5 sm:gap-4">
            <ProviderMark
              logo={provider.logo}
              initial={provider.initial}
              color={provider.color}
              className="h-12 w-12 rounded-xl text-sm"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="truncate text-2xl font-semibold tracking-tight sm:text-3xl">{provider.name}</h2>
                {provider.apiKeysUrl && (
                  <a
                    href={provider.apiKeysUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 text-xs font-medium text-gold-text hover:underline"
                    title={`Open ${provider.name}’s key page`}
                  >
                    <KeyRound className="h-3 w-3" aria-hidden="true" />
                    API keys
                    <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 font-mono text-[9px] ${meta.className}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                  {meta.label}
                </span>
              </div>
              <p className="muted mt-1 text-sm">{provider.description}</p>
              {provider.freeTier && (
                <p className="mt-2 text-sm text-gold-text">
                  <span className="font-semibold">Free tier: </span>
                  {provider.freeTier}
                </p>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onRefreshModels}
              disabled={!connection || refreshingModels}
              title={connection ? 'Ask the provider which models it serves right now' : 'Connect this provider first'}
              className="btn-ghost !px-3 !py-2.5 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
            >
              {refreshingModels ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ListRestart className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {refreshingModels ? 'Updating' : 'Update models'}
            </button>
            <button
              type="button"
              onClick={onTestConnection}
              disabled={testingConnection || testing}
              className="btn-ghost !px-3 !py-2.5 !text-xs"
            >
              {testingConnection ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {testingConnection ? 'Testing' : connectionsCount > 1 ? 'Test all accounts' : 'Test account'}
            </button>
            <button
              type="button"
              onClick={onAddConnection}
              disabled={!oauthFlowAvailable || planned}
              title={
                planned
                  ? provider.unavailableReason
                  : !oauthFlowAvailable
                    ? `${provider.name} sign-in is not available yet.`
                    : undefined
              }
              className="btn-gold !px-3 !py-2.5 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add account
            </button>
          </div>
        </div>
      </div>
      {provider.riskNotice && (
        <div
          role="note"
          className="mb-5 flex items-start gap-2 rounded-xl border border-[warning]/30 bg-[warning]/10 px-3.5 py-3 text-xs leading-relaxed text-[warning]"
        >
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {provider.riskNotice}
        </div>
      )}
      {/*
        The tab strip. Both tabs are real routes, so the Usage tab can be linked to and survives a reload;
        the active one is marked with `aria-current` and both read their path from `routes.ts`.
      */}
      <div
        className="mb-5 flex w-fit items-center gap-0.5 rounded-lg border border-line bg-bg-soft p-0.5"
        role="tablist"
        aria-label={`${provider.name} sections`}
      >
        <Link
          to={providerRoute(provider.id)}
          role="tab"
          aria-selected={tab === 'overview'}
          aria-current={tab === 'overview' ? 'page' : undefined}
          className={`tab-pill rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${tab === 'overview' ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
        >
          Overview
        </Link>
        <Link
          to={providerUsageRoute(provider.id)}
          role="tab"
          aria-selected={tab === 'usage'}
          aria-current={tab === 'usage' ? 'page' : undefined}
          className={`tab-pill rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${tab === 'usage' ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
        >
          Usage
        </Link>
      </div>
    </>
  );
}
