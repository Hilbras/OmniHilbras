import { providerSlug } from '@omnihilbras/kernel-api/public';
import { Check, Cpu, LoaderCircle, X, Zap } from 'lucide-react';
import { PaginationBar } from '../../components/PaginationBar';
import type { ProviderRecord } from '../../components/ProviderCard';
import { AddModelForm } from './add-model-form';
import { ModelFilterBar } from './model-filter-bar';
import { concurrencyOptions, ModelRow } from './model-row';
import type { ProviderModelsState } from './use-provider-models';

export function ModelsSection({
  provider,
  models,
  testingConnection,
}: {
  provider: ProviderRecord;
  models: ProviderModelsState;
  testingConnection: boolean;
}) {
  return (
    <section className="card flex min-w-0 flex-col p-4 sm:p-5" aria-labelledby="models-title">
      {/*
        The controls are a toolbar on the right, not a sibling of the title.
        They were `sm:items-start` inside the same flex row as the heading and its two-line
        description, so the group was top-aligned against the first line of text and shrank to its
        content — which put "Test all" wherever the text happened to end rather than at the card's
        edge. `sm:items-end` aligns the group to the baseline of the block, and `sm:shrink-0` stops it
        being squeezed by a long description at intermediate widths.
      */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 id="models-title" className="text-sm font-semibold">
            Available models
          </h2>
          <p className="muted mt-1 text-xs">
            Models currently exposed by this provider route. Test sends one real minimal request.
            {models.visibleModels.length !== models.allModels.length && (
              <>
                {' '}
                Showing {models.visibleModels.length} of {models.allModels.length}.
              </>
            )}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-3 sm:justify-end">
          {models.bulkProgress && (
            <span
              className="flex items-center gap-1.5 rounded-full border border-gold/25 bg-gold-soft px-2.5 py-1 font-mono text-[10px] text-gold-text"
              role="status"
            >
              <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
              {models.bulkProgress.done}/{models.bulkProgress.total}
            </span>
          )}
          <label className="flex items-center gap-1.5">
            <span className="sr-only">Concurrent model tests</span>
            <select
              value={models.concurrency}
              onChange={(event) => models.setConcurrency(Number(event.target.value))}
              disabled={models.testing}
              className="input !h-8 !w-auto min-w-[7.25rem] !py-1 !text-[11px]"
            >
              {concurrencyOptions.map((option) => (
                <option key={option} value={option}>
                  {option} at a time
                </option>
              ))}
            </select>
          </label>
          {models.testing ? (
            <button type="button" onClick={models.stopTesting} className="btn-ghost !px-3 !py-2 !text-xs">
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void models.testAllModels()}
              disabled={testingConnection || models.visibleModels.length === 0}
              className="btn-gold !px-3 !py-2 !text-xs"
            >
              <Zap className="h-3.5 w-3.5" aria-hidden="true" />
              {models.visibleModels.length !== models.allModels.length
                ? `Test ${models.visibleModels.length} shown`
                : 'Test all'}
            </button>
          )}
        </div>
      </div>
      <ModelFilterBar
        providerName={provider.name}
        filters={models.filters}
        setFilters={models.setFilters}
        availability={models.availability}
        resultCounts={models.resultCounts}
      />
      {/*
        Bounded on purpose. `cline` serves 479 models and `kilocode` 381; rendered as one unbounded
        column the card became thousands of pixels tall, so the heading and "Test all" sat far above
        the list you were reading and the page jump-scrolled on every test. A fixed-height scroll
        region keeps the controls in place and the section a predictable size.
      */}
      <div
        key={models.modelPages.page}
        className="page-swap mt-3 max-h-[min(60vh,32rem)] space-y-2 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
      >
        {models.modelPages.visible.length > 0 ? (
          models.modelPages.visible.map((entry) => (
            <ModelRow
              key={entry.model}
              model={entry.model}
              prefix={providerSlug(provider.id)}
              facets={entry.facets}
              providerTools={provider.tools}
              onCopy={() => void models.copyModel(`${providerSlug(provider.id)}/${entry.model}`)}
              onTest={() => void models.testModel(entry.model)}
              {...(models.customModels.includes(entry.model)
                ? {
                    onRemove: () => void models.removeModel(entry.model),
                    removing: models.removingModel === entry.model,
                  }
                : {})}
              testing={models.testingSet.has(entry.model)}
              disabled={models.testing || testingConnection}
              cooling={models.coolingModels[entry.model]}
              testState={models.modelTests[entry.model] ?? 'idle'}
              testError={models.modelTestErrors[entry.model]}
              testLatencyMs={models.modelTestLatencies[entry.model]}
              testNote={models.modelTestNotes[entry.model]}
            />
          ))
        ) : (
          <div className="rounded-xl border border-dashed border-line-strong px-5 py-9 text-center">
            <Cpu className="mx-auto h-6 w-6 text-muted" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold">
              {models.filters.query ? 'No matching models' : 'No models discovered'}
            </p>
            <p className="muted mt-1 text-xs">
              {models.filters.query ? (
                <>
                  Nothing in {models.allModels.length} models matches &ldquo;{models.filters.query.trim()}&rdquo;.
                </>
              ) : (
                'Connect the provider or add a custom model ID below.'
              )}
            </p>
          </div>
        )}
      </div>
      <PaginationBar
        page={models.modelPages.page}
        totalPages={models.modelPages.totalPages}
        total={models.modelPages.total}
        pageSize={models.modelPages.pageSize}
        onChange={models.modelPages.setPage}
        label="models"
      />
      <div className="mt-4 border-t border-line pt-5">
        <AddModelForm onAdd={models.addModel} providerId={provider.id} />
      </div>
      {models.copiedModel && (
        <p role="status" className="mt-3 flex items-center gap-1.5 text-[11px] text-success">
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          Copied {models.copiedModel}
        </p>
      )}
    </section>
  );
}
