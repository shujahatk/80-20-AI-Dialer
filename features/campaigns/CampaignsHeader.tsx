'use client';

import React from 'react';
import { Plus } from 'lucide-react';

interface CampaignsHeaderProps {
  onOpenPacingModal?: () => void;
  onCreateCampaign?: () => void;
  metrics?: {
    running: number;
    scheduled: number;
    paused: number;
    completed: number;
    archived?: number;
  };
  activeFilter?: string;
  onFilterChange?: (filter: string) => void;
}

export const CampaignsHeader: React.FC<CampaignsHeaderProps> = ({
  onCreateCampaign,
  metrics,
}) => {
  const runningCount = metrics?.running ?? 0;

  return (
    <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
      <div>
        <div className="flex items-center gap-2.5">
          <h1 className="page-heading">Campaigns</h1>
          {runningCount > 0 && (
            <span className="rounded border border-primary/25 bg-accent-surface px-2 py-0.5 text-[11px] font-semibold text-primary">
              {runningCount} Running
            </span>
          )}
        </div>
        <p className="page-description">
          Create, schedule, and monitor automated calling campaigns and follow-up emails.
        </p>
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={onCreateCampaign}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[12.5px] font-semibold text-on-primary transition-colors hover:bg-primary-hover shadow-xs"
          type="button"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Create Campaign</span>
        </button>
      </div>
    </div>
  );
};
