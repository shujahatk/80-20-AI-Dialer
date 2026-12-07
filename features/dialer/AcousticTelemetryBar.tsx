'use client';

import React from 'react';
import { Icon } from '@/lib/ui/icons';
import type { CallState } from '@/services/telephony/types';

interface AcousticTelemetryBarProps {
  onToggleDiagnostics?: () => void;
  showDiagnostics?: boolean;
  campaignName?: string;
  campaignStatus?: string;
  campaignProgress?: {
    totalLeads: number;
    pending: number;
    calling: number;
    completed: number;
    qualified: number;
    noAnswer: number;
    failed: number;
  };
  availableCampaigns?: Array<{ id: string; name: string; status: string }>;
  selectedCampaignId?: string | null;
  onSelectCampaign?: (id: string | null) => void;
  callState?: CallState;
  statusLabel?: string;
  leadName?: string;
}

export const AcousticTelemetryBar: React.FC<AcousticTelemetryBarProps> = ({
  onToggleDiagnostics,
  showDiagnostics,
  campaignName = 'Direct Outbound',
  campaignStatus,
  campaignProgress,
  availableCampaigns = [],
  selectedCampaignId,
  onSelectCampaign,
  callState = 'idle',
  statusLabel = 'Ready',
  leadName,
}) => {
  const isConnected = callState === 'connected';

  return (
    <section className="w-full bg-surface px-3 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 border-b border-border text-xs">
      {/* Left: Campaign & Live Status */}
      <div className="flex items-center gap-3.5 flex-wrap">
        {/* Telephony Connection Pulse */}
        <div className="flex items-center gap-2">
          <span
            className={`w-2.5 h-2.5 rounded-full ${
              isConnected
                ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]'
                : callState === 'dialing' || callState === 'ringing'
                ? 'bg-amber-400 animate-pulse'
                : 'bg-on-surface-muted'
            }`}
          />
          <span className="font-semibold text-on-surface text-[13px]">
            {statusLabel}
          </span>
        </div>

        {leadName && (
          <>
            <span className="text-border-strong">•</span>
            <div className="flex items-center gap-1.5 text-on-surface-variant">
              <span>Lead:</span>
              <span className="text-on-surface font-medium">{leadName}</span>
            </div>
          </>
        )}

        <span className="text-border-strong">•</span>
        {/* Campaign Monitor Dropdown / Selector */}
        <div className="flex items-center gap-2 text-on-surface-variant">
          <span>Campaign:</span>
          {availableCampaigns.length > 0 ? (
            <select
              value={selectedCampaignId || ''}
              onChange={(e) => onSelectCampaign?.(e.target.value ? e.target.value : null)}
              className="max-w-full bg-surface-elevated border border-border text-on-surface rounded px-2 py-1 text-xs font-medium focus:outline-none focus:border-primary"
            >
              <option value="">Standalone / Direct Outbound</option>
              {availableCampaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.status.toUpperCase()})
                </option>
              ))}
            </select>
          ) : (
            <span className="text-on-surface font-medium">{campaignName}</span>
          )}

          {campaignStatus && (
            <span
              className={`px-2 py-0.5 rounded text-[11px] font-semibold uppercase ${
                campaignStatus === 'running'
                  ? 'bg-emerald-950/60 text-emerald-400 border border-emerald-500/30'
                  : campaignStatus === 'paused'
                  ? 'bg-amber-950/60 text-amber-400 border border-amber-500/30'
                  : 'bg-surface-secondary text-on-surface-variant'
              }`}
            >
              {campaignStatus}
            </span>
          )}
        </div>

        {/* Real-time Campaign Progress KPIs */}
        {campaignProgress && (
          <>
            <span className="text-border-strong">•</span>
            <div className="flex items-center gap-2 text-[11.5px] font-mono">
              <span className="text-on-surface-variant" title="Total Enrolled Leads">
                Total: <strong className="text-on-surface">{campaignProgress.totalLeads}</strong>
              </span>
              <span className="text-border-strong">/</span>
              <span className="text-amber-400" title="Waiting in Queue">
                Queued: <strong>{campaignProgress.pending}</strong>
              </span>
              <span className="text-border-strong">/</span>
              <span className="text-emerald-400" title="Qualified Conversations">
                Qualified: <strong>{campaignProgress.qualified}</strong>
              </span>
              <span className="text-border-strong">/</span>
              <span className="text-on-surface-variant" title="Completed Calls">
                Done: <strong>{campaignProgress.completed}</strong>
              </span>
            </div>
          </>
        )}
      </div>

      {/* Right: Audio Diagnostics Toggle */}
      {onToggleDiagnostics && (
        <button
          onClick={onToggleDiagnostics}
          type="button"
          className={`flex items-center gap-1.5 px-3 py-1 rounded text-[12px] font-medium border transition-colors ${
            showDiagnostics
              ? 'bg-surface-secondary text-on-surface border-border-strong'
              : 'bg-surface text-on-surface-variant hover:text-on-surface border-border hover:bg-surface-elevated'
          }`}
          title="Toggle audio diagnostics"
        >
          <Icon name="tune" size={15} />
          <span>Diagnostics</span>
        </button>
      )}
    </section>
  );
};
