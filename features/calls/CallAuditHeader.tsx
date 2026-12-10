'use client';

import React from 'react';
import { Download } from 'lucide-react';
import { Icon } from '@/lib/ui/icons';
import { CANONICAL_OUTCOME_LIST } from '@/lib/telephony/canonical-outcomes';

interface CallAuditHeaderProps {
  search: string;
  activeOutcome: string;
  activeDate: string;
  onSearchChange: (term: string) => void;
  onFilterOutcome: (outcome: string) => void;
  onDateChange: (date: string) => void;
  onExportCsv: () => void;
}

export const CallAuditHeader: React.FC<CallAuditHeaderProps> = ({
  search,
  activeOutcome,
  activeDate,
  onSearchChange,
  onFilterOutcome,
  onDateChange,
  onExportCsv,
}) => {
  const dates = ['All', 'Today', 'Last 7d', 'Month'];

  const outcomeOptions = [
    { value: 'all', label: 'All outcomes' },
    { value: 'picked_up', label: 'Picked up' },
    ...CANONICAL_OUTCOME_LIST.map((o) => ({ value: o.code, label: o.shortLabel })),
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-surface p-5 shadow-xs lg:flex-row lg:items-center">
        <div className="flex flex-col gap-1">
          <h1 className="page-heading">Call History</h1>
          <p className="text-[13px] text-on-surface-variant">
            Every outbound call with recordings, transcripts, summaries, and captured supplier details (Brussels time).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center rounded-lg border border-border bg-surface-elevated p-1">
            {dates.map((d) => (
              <button
                key={d}
                onClick={() => onDateChange(d)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                  activeDate === d
                    ? 'bg-primary font-semibold text-on-primary shadow-xs'
                    : 'text-on-surface-variant hover:bg-surface-secondary hover:text-on-surface'
                }`}
                type="button"
              >
                {d}
              </button>
            ))}
          </div>

          <div className="relative flex min-w-[220px] items-center">
            <Icon name="search" size={16} className="pointer-events-none absolute left-3 text-on-surface-muted" />
            <input
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search contact, company or phone..."
              className="h-9 w-full rounded-lg border border-border bg-surface-elevated pl-9 pr-3 text-[13px] text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              type="search"
              aria-label="Search calls"
            />
          </div>

          <button
            type="button"
            onClick={onExportCsv}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-[12.5px] font-semibold text-on-surface hover:border-primary/40 hover:text-primary transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Single canonical outcome filter bar (fixes B14, B15, B16, B19) */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-[12px]">
        {outcomeOptions.map((o) => (
          <button
            key={o.value}
            onClick={() => onFilterOutcome(o.value)}
            className={`whitespace-nowrap rounded-md border px-3 py-1.5 font-medium transition-colors ${
              activeOutcome === o.value
                ? 'border-primary bg-primary text-on-primary'
                : 'border-border bg-surface text-on-surface-variant hover:bg-surface-elevated hover:text-on-surface'
            }`}
            type="button"
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
};
