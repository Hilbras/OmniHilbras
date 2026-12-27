import { contextOptions, type ModelFilterState } from '@omnihilbras/kernel-api/public';
import { Search, X } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { modelSortOptions, resultFilterOptions } from './config';

export function ModelFilterBar({
  providerName,
  filters,
  setFilters,
  availability,
  resultCounts,
}: {
  providerName: string;
  filters: ModelFilterState;
  setFilters: Dispatch<SetStateAction<ModelFilterState>>;
  availability: { pricing: boolean; context: boolean; modalities: boolean; free: boolean };
  resultCounts: Record<ModelFilterState['result'], number>;
}) {
  return (
    <>
      {/*
        The filter bar. Search on its own row, filters on the next — they were one flex row, so at
        any middling width the five selects wrapped into a ragged column beside the search box and the
        whole block read as broken. A rule separates the controls from the table they filter.
      */}
      <div className="mt-4 rounded-xl border border-line bg-bg-soft/40 p-2.5 sm:p-3">
        <label className="relative block">
          <span className="sr-only">Search {providerName} models</span>
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            value={filters.query}
            onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
            placeholder={`Search ${providerName} models`}
            aria-label={`Search ${providerName} models`}
            className="input !h-9 !w-full !py-2 !pl-9 !pr-8 !text-xs"
            autoComplete="off"
            spellCheck={false}
          />
          {filters.query && (
            <button
              type="button"
              onClick={() => setFilters((current) => ({ ...current, query: '' }))}
              aria-label="Clear model search"
              title="Clear search"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted transition-colors hover:text-text"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </label>
        <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-line pt-2.5">
          <span className="muted mr-0.5 hidden shrink-0 text-[10px] font-medium uppercase tracking-wide sm:inline">
            Filter
          </span>
          {/* A filter is only offered when the provider published the field it
          filters on. Offering one that can never match reads as a broken page. */}
          {availability.pricing && (
            <label className="shrink-0">
              <span className="sr-only">Filter by price</span>
              <select
                value={filters.free}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    free: event.target.value as ModelFilterState['free'],
                  }))
                }
                aria-label="Filter models by price"
                className="input !h-9 !py-1.5 !pr-7 !text-[10px]"
              >
                <option value="any">Any price</option>
                <option value="free">Free only</option>
                <option value="priced">Paid only</option>
                <option value="unpriced">No price listed</option>
              </select>
            </label>
          )}
          {availability.modalities && (
            <label className="shrink-0">
              <span className="sr-only">Filter by modality</span>
              <select
                value={filters.modality}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    modality: event.target.value as ModelFilterState['modality'],
                  }))
                }
                aria-label="Filter models by modality"
                className="input !h-9 !py-1.5 !pr-7 !text-[10px]"
              >
                <option value="any">Any modality</option>
                <option value="image">Accepts image</option>
                <option value="text">Text only</option>
              </select>
            </label>
          )}
          {availability.context && (
            <label className="shrink-0">
              <span className="sr-only">Filter by context window</span>
              <select
                value={filters.minContext}
                onChange={(event) => setFilters((current) => ({ ...current, minContext: Number(event.target.value) }))}
                aria-label="Filter models by minimum context window"
                className="input !h-9 !py-1.5 !pr-7 !text-[10px]"
              >
                {contextOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.value === 0 ? 'Any context' : `${option.label} context`}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div
            className="flex shrink-0 overflow-x-auto rounded-lg border border-line bg-bg-soft p-0.5"
            role="tablist"
            aria-label="Filter models by test result"
          >
            {resultFilterOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={filters.result === option.value}
                onClick={() => setFilters((current) => ({ ...current, result: option.value }))}
                className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-[10px] font-medium transition-colors ${filters.result === option.value ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
              >
                {option.label}
                {resultCounts[option.value] > 0 && (
                  <span className="ml-1 font-mono opacity-70">{resultCounts[option.value]}</span>
                )}
              </button>
            ))}
          </div>
          <label className="shrink-0">
            <span className="sr-only">Sort models</span>
            <select
              value={filters.sort}
              onChange={(event) =>
                setFilters((current) => ({ ...current, sort: event.target.value as ModelFilterState['sort'] }))
              }
              aria-label="Sort models"
              className="input !h-9 !py-1.5 !pr-7 !text-[10px]"
            >
              {modelSortOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
    </>
  );
}
