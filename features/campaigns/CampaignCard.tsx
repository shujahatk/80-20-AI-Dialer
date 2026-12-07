'use client';

import React from 'react';
import type { Campaign } from '@/types';
import { Icon } from '@/lib/ui/icons';

interface CampaignCardProps {
  campaign: Campaign;
  onStart?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onViewDetails?: () => void;
  onViewLeads?: () => void;
  onEdit?: () => void;
  onArchive?: () => void;
  onRestore?: () => void;
  onDelete?: () => void;
}

export const CampaignCard: React.FC<CampaignCardProps> = ({
  campaign,
  onStart,
  onPause,
  onResume,
  onViewDetails,
  onViewLeads,
  onEdit,
  onArchive,
  onRestore,
  onDelete,
}) => {
  const isRunning = campaign.status === 'running' || campaign.status === 'live';
  const isPaused = campaign.status === 'paused';
  const isDraft = campaign.status === 'draft';
  const isScheduled = campaign.status === 'scheduled';
  const isCompleted = campaign.status === 'completed';
  const isCancelled = campaign.status === 'cancelled';
  const isArchived = campaign.status === 'archived';

  const getStatusBadge = () => {
    if (isArchived) {
      return (
        <span className="inline-flex items-center px-2.5 py-0.5 rounded text-[12px] font-semibold bg-surface-elevated text-on-surface-variant border border-border">
          Archived
        </span>
      );
    }
    if (isRunning) {
      return (
        <span className="inline-flex items-center px-2.5 py-0.5 rounded text-[12px] font-semibold bg-success-surface text-success border border-success/20">
          Running
        </span>
      );
    }
    if (isPaused) {
      return (
        <span className="inline-flex items-center px-2.5 py-0.5 rounded text-[12px] font-semibold bg-warning-surface text-warning border border-warning/20">
          Paused
        </span>
      );
    }
    if (isScheduled) {
      return (
        <span className="inline-flex items-center px-2.5 py-0.5 rounded text-[12px] font-semibold bg-info-surface text-info border border-info/20">
          Scheduled
        </span>
      );
    }
    if (isCompleted) {
      return (
        <span className="inline-flex items-center px-2.5 py-0.5 rounded text-[12px] font-semibold bg-surface-secondary text-on-surface border border-border">
          Completed
        </span>
      );
    }
    if (isCancelled) {
      return (
        <span className="inline-flex items-center px-2.5 py-0.5 rounded text-[12px] font-semibold bg-error-surface text-error border border-error/20">
          Cancelled
        </span>
      );
    }
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded text-[12px] font-semibold bg-surface-secondary text-on-surface-variant border border-border">
        Draft
      </span>
    );
  };

  const calledCount = campaign.detailedMetrics?.attempted ?? campaign.completedLeads;
  const connectedCount = campaign.detailedMetrics?.connected ?? campaign.stats?.connectedPickups ?? 0;
  const qualifiedCount = campaign.detailedMetrics?.qualified ?? campaign.stats?.aiQualified ?? 0;
  const appointmentsCount = campaign.detailedMetrics?.appointments ?? campaign.stats?.bookedAppointments ?? 0;
  const m = campaign.detailedMetrics;
  const pendingCount = m?.pending ?? m?.remaining ?? Math.max(0, campaign.leadCount - calledCount);
  const dispatchingCount = m?.dispatching ?? 0;
  const dialingCount = m?.dialing ?? 0;
  const ringingCount = m?.ringing ?? 0;
  const completedCount = m?.completed ?? 0;
  const noAnswerCount = m?.noAnswer ?? 0;
  const rejectedCount = m?.rejected ?? m?.unqualified ?? 0;
  const failedCount = m?.failed ?? 0;
  const blockedCount = m?.blocked ?? 0;
  const retryPendingCount = m?.pendingRetries ?? 0;
  const activeCallsCount = m?.activeCalls ?? (dispatchingCount + dialingCount + ringingCount);
  const lastDispatchedAt = m?.lastDispatchedAt;
  const lastError = m?.lastError;

  return (
    <div className="rm-card flex flex-col gap-4 p-5">
      {/* Header: Title, Status, Schedule */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-lg bg-primary text-on-primary flex items-center justify-center font-bold">
            <Icon name="campaign" size={22} />
          </div>
          <div className="flex flex-col">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-[17px] font-bold text-on-surface">
                {campaign.name}
              </h3>
              {getStatusBadge()}
            </div>
            <span className="text-[13px] text-on-surface-variant">
              {campaign.description || 'Outbound calling campaign'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 text-[13px] text-on-surface-variant bg-surface-secondary px-3 py-1.5 rounded-md border border-border">
          <Icon name="schedule" size={16} />
          <span>{campaign.scheduleWindow}</span>
        </div>
      </div>

      {/* Restrained Linear Progress Bar */}
      <div className="flex flex-col gap-1.5 bg-surface-secondary rounded-lg p-3.5 border border-border">
        <div className="flex items-center justify-between text-[13px]">
          <span className="text-on-surface font-semibold">
            Calling Progress
          </span>
          <span className="text-primary font-bold">
            {calledCount.toLocaleString()} / {campaign.leadCount.toLocaleString()} leads ({campaign.progressPercent}%)
          </span>
        </div>
        <div className="w-full h-2.5 rounded-full bg-surface-elevated overflow-hidden">
          <div
            className="h-full origin-left rounded-full bg-primary transition-[width] duration-500"
            style={{ width: `${Math.min(100, campaign.progressPercent)}%` }}
          />
        </div>
      </div>

      {/* 5 Business Metrics Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-center text-[13px]">
        <div className="p-3 rounded-lg bg-surface-secondary border border-border">
          <span className="text-on-surface-variant block mb-0.5 text-[12px]">Leads</span>
          <span className="text-[16px] font-bold text-on-surface">
            {campaign.leadCount.toLocaleString()}
          </span>
        </div>

        <div className="p-3 rounded-lg bg-surface-secondary border border-border">
          <span className="text-on-surface-variant block mb-0.5 text-[12px]">Called</span>
          <span className="text-[16px] font-bold text-on-surface">
            {calledCount.toLocaleString()}
          </span>
        </div>

        <div className="p-3 rounded-lg bg-surface-secondary border border-border">
          <span className="text-on-surface-variant block mb-0.5 text-[12px]">Connected</span>
          <span className="text-[16px] font-bold text-success">
            {connectedCount.toLocaleString()}
          </span>
        </div>

        <div className="p-3 rounded-lg bg-surface-secondary border border-border">
          <span className="text-on-surface-variant block mb-0.5 text-[12px]">Qualified</span>
          <span className="text-[16px] font-bold text-primary">
            {qualifiedCount.toLocaleString()}
          </span>
        </div>

        <div className="p-3 rounded-lg bg-surface-secondary border border-border col-span-2 sm:col-span-1">
          <span className="text-on-surface-variant block mb-0.5 text-[12px]">Appointments</span>
          <span className="text-[16px] font-bold text-success">
            {appointmentsCount.toLocaleString()}
          </span>
        </div>
      </div>

      {/* Real-Time Telemetry & Status Breakdown */}
      <div className="flex flex-col gap-2.5 rounded-lg bg-surface-secondary/70 p-3 border border-border">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <div className="flex items-center gap-3 flex-wrap">
            {isRunning && (
              <span className="inline-flex items-center gap-1.5 font-semibold text-success">
                <span className="h-2 w-2 rounded-full bg-success animate-pulse" />
                Live Telemetry
              </span>
            )}
            <span className="text-on-surface-variant">
              Active Calls: <strong className="text-on-surface">{activeCallsCount}</strong>
            </span>
            <span className="text-on-surface-variant">
              Last Dispatch:{' '}
              <strong className="text-on-surface">
                {lastDispatchedAt ? new Date(lastDispatchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Not yet dispatched'}
              </strong>
            </span>
          </div>
          {campaign.startedAt && (
            <span className="text-on-surface-variant">
              Started: <strong className="text-on-surface">{new Date(campaign.startedAt).toLocaleString()}</strong>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Pending: <strong className="text-on-surface">{pendingCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Dispatching: <strong className="text-on-surface">{dispatchingCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Dialing: <strong className="text-on-surface">{dialingCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Ringing: <strong className="text-on-surface">{ringingCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Connected: <strong className="text-success">{connectedCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Completed: <strong className="text-on-surface">{completedCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Qualified: <strong className="text-primary">{qualifiedCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">No Answer: <strong className="text-on-surface">{noAnswerCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Rejected: <strong className="text-on-surface">{rejectedCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Failed: <strong className="text-error">{failedCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Retry Pending: <strong className="text-warning">{retryPendingCount}</strong></span>
          <span className="px-2 py-0.5 rounded bg-surface border border-border text-on-surface-variant">Blocked: <strong className="text-warning">{blockedCount}</strong></span>
        </div>

        {lastError && (
          <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-surface px-2.5 py-2 text-[12px] text-warning">
            <Icon name="warning" size={16} className="shrink-0 mt-0.5" />
            <span>Last Dispatch Block / Error: <strong>{lastError}</strong></span>
          </div>
        )}
      </div>

      {/* Footer: AI Persona & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-border text-[13px]">
        <div className="flex items-center gap-2 text-on-surface-variant">
          <Icon name="smart_toy" size={18} className="text-primary" />
          <span>Assigned Persona: <strong className="text-on-surface">{campaign.agentName}</strong></span>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {(isDraft || isScheduled) && (
            <button
              onClick={onStart}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary hover:bg-primary-hover text-on-primary font-semibold transition-colors shadow-sm"
              type="button"
              title="Start calling campaign"
            >
              <Icon name="play_arrow" size={16} />
              <span>Start Campaign</span>
            </button>
          )}

          {isRunning && (
            <button
              onClick={onPause}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-surface text-on-surface hover:bg-surface-secondary font-semibold transition-colors border border-border"
              type="button"
              title="Pause campaign"
            >
              <Icon name="pause" size={16} />
              <span>Pause</span>
            </button>
          )}

          {isPaused && (
            <button
              onClick={onResume}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary text-on-primary hover:bg-primary-hover font-semibold transition-colors shadow-sm"
              type="button"
              title="Resume campaign"
            >
              <Icon name="play_arrow" size={16} />
              <span>Resume</span>
            </button>
          )}

          {!isCompleted && !isCancelled && !isArchived && (
            <button
              onClick={onEdit}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface hover:bg-surface-secondary text-on-surface font-medium transition-colors border border-border"
              type="button"
              title="Edit campaign settings"
            >
              <Icon name="edit" size={16} />
              <span>Edit</span>
            </button>
          )}

          {isArchived ? (
            <button
              onClick={onRestore}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary hover:bg-primary-hover text-on-primary font-semibold transition-colors shadow-sm"
              type="button"
              title="Restore archived campaign to draft"
            >
              <Icon name="restore" size={16} />
              <span>Restore</span>
            </button>
          ) : (
            <button
              onClick={onArchive}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface hover:bg-surface-secondary text-on-surface-variant hover:text-on-surface font-medium transition-colors border border-border"
              type="button"
              title="Archive campaign (hides from active lists)"
            >
              <Icon name="archive" size={16} />
              <span>Archive</span>
            </button>
          )}

          <button
            onClick={onDelete}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-surface hover:bg-red-950/40 text-on-surface-variant hover:text-red-400 font-medium transition-colors border border-border hover:border-red-900/40"
            type="button"
            title="Permanently delete campaign (Admin only)"
          >
            <Icon name="delete" size={16} />
            <span className="hidden sm:inline">Delete</span>
          </button>

          <button
            onClick={onViewLeads || onViewDetails}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-surface-secondary text-on-surface hover:bg-surface-elevated font-semibold transition-colors border border-border"
            type="button"
            title="View campaign leads"
          >
            <span>View Leads</span>
            <Icon name="arrow_forward" size={16} />
          </button>
        </div>
      </div>
    </div>
  );
};
