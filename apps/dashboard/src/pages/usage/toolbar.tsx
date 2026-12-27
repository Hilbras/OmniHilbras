import type { GatewayApiKey } from '../../lib/gatewayClient';
import type { Section } from '../usage-parts';

export function UsageToolbar({
  sections,
  activeSection,
  onSectionChange,
  modelFilter,
  onClearModelFilter,
  keyFilter,
  onKeyFilterChange,
  keys,
}: {
  sections: Array<{ value: Section; label: string }>;
  activeSection: Section;
  onSectionChange: (section: Section) => void;
  modelFilter: string;
  onClearModelFilter: () => void;
  keyFilter: string;
  onKeyFilterChange: (value: string) => void;
  keys: GatewayApiKey[];
}) {
  return (
    <div className="mt-4 flex flex-col gap-3 border-b border-line pb-3 lg:flex-row lg:items-center lg:justify-between">
      {/* The four sections behind one strip, in the order the operator asks: how much, where, how well, which. */}
      <div
        className="flex w-fit max-w-full overflow-x-auto rounded-lg border border-line bg-bg-soft p-0.5"
        role="tablist"
        aria-label="Usage sections"
      >
        {sections.map((option) => (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={activeSection === option.value}
            onClick={() => onSectionChange(option.value)}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${activeSection === option.value ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {/* A drill-down the page is holding must be visible from every section, and removable in one click —
            otherwise a narrowed figure looks like a smaller window rather than a filtered one. */}
        {modelFilter ? (
          <button
            type="button"
            onClick={() => onClearModelFilter()}
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg-soft px-3 py-1.5 text-[11px] text-text transition-colors hover:border-line-strong"
            title="Clear the model filter"
          >
            <span className="muted">model</span>
            <span className="max-w-[14rem] truncate font-mono">{modelFilter}</span>
            <span aria-hidden="true" className="text-muted">
              ×
            </span>
            <span className="sr-only">Clear the model filter</span>
          </button>
        ) : null}
        <label className="sr-only" htmlFor="usage-key-filter">
          Filter by API key
        </label>
        <select
          id="usage-key-filter"
          value={keyFilter}
          onChange={(event) => onKeyFilterChange(event.target.value)}
          className="input !h-9 !w-auto !rounded-lg !border !border-line !bg-surface-2 !px-2 !text-xs"
        >
          <option value="">All keys</option>
          {keys.map((key) => (
            <option key={key.id} value={key.id}>
              {key.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
