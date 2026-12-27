import { ArrowUpRight, ChevronRight, Layers, Server } from 'lucide-react';
import { type CSSProperties, Suspense } from 'react';
import { Link } from 'react-router-dom';
import { PaginationBar } from '../../components/PaginationBar';
import type { GatewayUsageBreakdown, GatewayUsageModelGroup, GatewayUsageProviderGroup } from '../../lib/gatewayClient';
import { providerUsageRoute } from '../../lib/routes';
import { ChartSkeleton } from '../../ui/Skeleton';
import { formatTokens, formatUsd, formatWhen } from '../usage-parts';
import { GROUPS_PER_PAGE } from './constants';
import { ProviderBarChart, TopModelsChart, UsageTopology } from './lazy-charts';

export function UsageTrafficSection({
  breakdown,
  providerId,
  visibleProviders,
  visibleModels,
  modelGroups,
  modelGroupPage,
  modelPageCount,
  onModelGroupPageChange,
  onDrillIntoModel,
}: {
  breakdown: GatewayUsageBreakdown | undefined;
  providerId?: string;
  visibleProviders: GatewayUsageProviderGroup[];
  visibleModels: GatewayUsageModelGroup[];
  modelGroups: GatewayUsageModelGroup[];
  modelGroupPage: number;
  modelPageCount: number;
  onModelGroupPageChange: (page: number) => void;
  onDrillIntoModel: (model: string) => void;
}) {
  return (
    <>
      {breakdown ? (
        <>
          <section
            className={`rise-in mt-4 grid gap-3${providerId ? '' : ' lg:grid-cols-2'}`}
            style={{ '--i': 0 } as CSSProperties}
            aria-label={providerId ? 'Charts by model' : 'Charts by provider and model'}
          >
            {/* The by-provider chart is dropped on a provider page: filtered to one provider it is a single
                bar, which is a worse way to show the same number the card above already shows. The models
                are kept — which models this provider served is the question its own page asks. */}
            {providerId ? null : (
              <Suspense fallback={<ChartSkeleton />}>
                <ProviderBarChart groups={breakdown.byProvider} />
              </Suspense>
            )}
            <Suspense fallback={<ChartSkeleton />}>
              <TopModelsChart groups={breakdown.byModel} />
            </Suspense>
          </section>

          <div className={`mt-4 grid gap-3${providerId ? '' : ' xl:grid-cols-2'}`}>
            {providerId ? null : (
              <section
                className="card rise-in overflow-hidden"
                aria-label="Usage by provider"
                style={{ '--i': 1 } as CSSProperties}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-3">
                  <div className="flex items-center gap-2">
                    <Server className="h-4 w-4 text-muted" aria-hidden="true" />
                    <h3 className="text-sm font-semibold">By provider</h3>
                  </div>
                  <span className="muted text-[11px]">a row opens that provider&rsquo;s own usage</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] text-left">
                    <thead>
                      <tr className="text-[11px] uppercase tracking-[0.12em] text-muted">
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Provider
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Requests
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Answered
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Failed
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Tokens
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Cost
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleProviders.map((group) => (
                        <tr key={group.id} className="border-t border-line">
                          <td className="px-4 py-2.5 text-xs">
                            {/* An unattributed group has no provider page to open, because no provider was
                                reached — a link would invent one. */}
                            {group.id === 'unattributed' ? (
                              <span className="muted">unattributed</span>
                            ) : (
                              <Link
                                to={providerUsageRoute(group.id)}
                                className="inline-flex items-center gap-1 font-medium transition-colors hover:text-gold-text"
                              >
                                {group.id}
                                <ArrowUpRight className="h-3 w-3 text-muted" aria-hidden="true" />
                              </Link>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-xs tabular-nums">{group.requests.toLocaleString()}</td>
                          <td className="px-4 py-2.5 text-xs tabular-nums">{group.succeeded.toLocaleString()}</td>
                          <td className="px-4 py-2.5 text-xs tabular-nums">{group.failed.toLocaleString()}</td>
                          <td className="px-4 py-2.5 text-xs tabular-nums">
                            {group.tokensMeasured === 0 ? '—' : formatTokens(group.inputTokens + group.outputTokens)}
                          </td>
                          <td className="px-4 py-2.5 text-xs tabular-nums">
                            {group.pricedRequests === 0 ? 'Not priced' : formatUsd(group.costUsd)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            <section
              className="card rise-in overflow-hidden"
              aria-label="Usage by model"
              style={{ '--i': 2 } as CSSProperties}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-3">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-muted" aria-hidden="true" />
                  <h3 className="text-sm font-semibold">By model</h3>
                </div>
                <span className="muted text-[11px]">a model opens its requests</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-left">
                  <thead>
                    <tr className="text-[11px] uppercase tracking-[0.12em] text-muted">
                      <th scope="col" className="px-4 py-2.5 font-semibold">
                        Model
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-semibold">
                        Requests
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-semibold">
                        Tokens
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-semibold">
                        Cost
                      </th>
                      <th scope="col" className="px-4 py-2.5 font-semibold">
                        Last used
                      </th>
                      <th scope="col" className="px-4 py-2.5">
                        <span className="sr-only">Open requests</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleModels.map((group) => (
                      <tr key={group.model} className="border-t border-line">
                        <td className="px-4 py-2.5 text-xs">
                          <button
                            type="button"
                            onClick={() => onDrillIntoModel(group.model)}
                            aria-label={`Show requests for ${group.model}`}
                            className="max-w-[18rem] truncate text-left font-medium transition-colors hover:text-gold-text"
                            title="Show this model's requests"
                          >
                            {group.model}
                          </button>
                        </td>
                        <td className="px-4 py-2.5 text-xs tabular-nums">{group.requests.toLocaleString()}</td>
                        <td className="px-4 py-2.5 text-xs tabular-nums">
                          {group.tokensMeasured === 0 ? '—' : formatTokens(group.inputTokens + group.outputTokens)}
                        </td>
                        <td className="px-4 py-2.5 text-xs tabular-nums">
                          {group.pricedRequests === 0 ? 'Not priced' : formatUsd(group.costUsd)}
                        </td>
                        <td className="px-4 py-2.5 text-xs whitespace-nowrap">{formatWhen(group.lastUsed)}</td>
                        {/* The model name is the row's one control; the chevron is its affordance rather
                            than a second tab stop with the same accessible name. */}
                        <td className="px-4 py-2.5 text-right">
                          <ChevronRight className="inline h-4 w-4 text-muted" aria-hidden="true" />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                page={modelGroupPage}
                totalPages={modelPageCount}
                total={modelGroups.length}
                pageSize={GROUPS_PER_PAGE}
                onChange={onModelGroupPageChange}
                label="models"
              />
            </section>
          </div>

          {providerId ? null : (
            <section
              className="card rise-in mt-4 overflow-hidden p-4"
              aria-label="Provider connections"
              style={{ '--i': 3 } as CSSProperties}
            >
              <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
                <h3 className="text-sm font-semibold">Providers</h3>
                {/* The classification is the windowed aggregate, not liveness, and the hint says so rather than
                    letting "active" read as "in flight right now". */}
                <span className="muted text-[11px]">
                  gold served a request in this window · red failed only · dim never used
                </span>
              </div>
              <Suspense fallback={<ChartSkeleton />}>
                <UsageTopology groups={breakdown?.byProvider ?? []} />
              </Suspense>
            </section>
          )}
        </>
      ) : (
        <section className="card mt-4 p-5" aria-label="Provider and model aggregates">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <Layers className="h-4 w-4 text-muted" aria-hidden="true" />
            This gateway sent no per-provider or per-model aggregate
          </p>
          <p className="muted mt-2 text-[11px] leading-relaxed">
            The cards stay on their own measurements, and the Requests section still lists what was recorded.
            Per-provider and per-model figures need a gateway that builds the breakdown.
          </p>
        </section>
      )}
    </>
  );
}
