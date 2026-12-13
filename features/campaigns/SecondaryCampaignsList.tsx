'use client';

import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import type { Campaign, CampaignStatus } from '@/types';

interface SecondaryCampaignsListProps {
  campaigns: Campaign[];
  selectedIds?: string[];
  isAdmin?: boolean;
  onSelectCampaign?: (campaignId: string, selected: boolean) => void;
  onSelectAllFiltered?: (filteredIds: string[]) => void;
  onClearSelection?: () => void;
  onBulkArchive?: (selectedCampaigns: Campaign[]) => void;
  onBulkDelete?: (selectedCampaigns: Campaign[]) => void;
  onStartCampaign?: (campaign: Campaign) => void;
  onPauseCampaign?: (campaign: Campaign) => void;
  onResumeCampaign?: (campaign: Campaign) => void;
  onEditCampaign?: (campaign: Campaign) => void;
  onViewCampaignDetails?: (campaign: Campaign) => void;
  onArchiveCampaign?: (campaign: Campaign) => void;
  onRestoreCampaign?: (campaign: Campaign) => void;
  onDeleteCampaign?: (campaign: Campaign) => void;
}

export const SecondaryCampaignsList: React.FC<SecondaryCampaignsListProps> = ({
  campaigns,
  selectedIds = [],
  isAdmin = false,
  onSelectCampaign,
  onSelectAllFiltered,
  onClearSelection,
  onBulkArchive,
  onBulkDelete,
  onStartCampaign,
  onPauseCampaign,
  onResumeCampaign,
  onEditCampaign,
  onViewCampaignDetails,
  onArchiveCampaign,
  onRestoreCampaign,
  onDeleteCampaign,
}) => {
  const [activeFilter, setActiveFilter] = useState<'all' | 'running' | 'scheduled' | 'paused' | 'completed' | 'draft' | 'cancelled' | 'failed' | 'archived'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'calling' | 'email' | 'combined'>('all');
  const [dateFilter, setDateFilter] = useState<'all' | 'today' | '7d' | '30d'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'created_desc' | 'created_asc' | 'name' | 'progress' | 'leads'>('created_desc');

  const counts = useMemo(() => {
    return {
      all: campaigns.length,
      running: campaigns.filter((c) => c.status === 'running' || c.status === 'live').length,
      scheduled: campaigns.filter((c) => c.status === 'scheduled').length,
      paused: campaigns.filter((c) => c.status === 'paused').length,
      completed: campaigns.filter((c) => c.status === 'completed').length,
      draft: campaigns.filter((c) => c.status === 'draft').length,
      archived: campaigns.filter((c) => c.status === 'archived').length,
    };
  }, [campaigns]);

  const filteredCampaigns = useMemo(() => {
    let result = [...campaigns];

    if (activeFilter !== 'all') {
      if (activeFilter === 'running') {
        result = result.filter((c) => c.status === 'running' || c.status === 'live');
      } else {
        result = result.filter((c) => c.status === activeFilter);
      }
    }

    if (typeFilter !== 'all') {
      result = result.filter((c) => (c.campaignType || 'calling') === typeFilter);
    }

    if (dateFilter !== 'all') {
      const now = Date.now();
      const cutoff =
        dateFilter === 'today'
          ? now - 24 * 60 * 60 * 1000
          : dateFilter === '7d'
            ? now - 7 * 24 * 60 * 60 * 1000
            : now - 30 * 24 * 60 * 60 * 1000;
      result = result.filter((c) => {
        const ts = c.createdAt ? new Date(c.createdAt).getTime() : 0;
        return ts >= cutoff;
      });
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter(
        (c) => c.name.toLowerCase().includes(q) || (c.description && c.description.toLowerCase().includes(q))
      );
    }

    result.sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name);
      if (sortBy === 'progress') return b.progressPercent - a.progressPercent;
      if (sortBy === 'leads') return b.leadCount - a.leadCount;
      const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (sortBy === 'created_asc') return ta - tb;
      return tb - ta;
    });

    return result;
  }, [campaigns, activeFilter, typeFilter, dateFilter, searchQuery, sortBy]);

  const getStatusBadge = (status: CampaignStatus) => {
    if (status === 'running' || status === 'live') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded text-[12px] font-semibold bg-success-surface text-success border border-success/20">
          Running
        </span>
      );
    }
    if (status === 'paused') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded text-[12px] font-semibold bg-warning-surface text-warning border border-warning/20">
          Paused
        </span>
      );
    }
    if (status === 'scheduled') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded text-[12px] font-semibold bg-info-surface text-info border border-info/20">
          Scheduled
        </span>
      );
    }
    if (status === 'archived') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded text-[12px] font-semibold bg-surface-elevated text-on-surface-variant border border-border">
          Archived
        </span>
      );
    }
    if (status === 'completed') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded text-[12px] font-semibold bg-surface-secondary text-on-surface border border-border">
          Completed
        </span>
      );
    }
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-[12px] font-semibold bg-surface-secondary text-on-surface-variant border border-border">
        Draft
      </span>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Filters Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-surface p-4 rounded-xl border border-border shadow-sm">
        <div className="flex items-center gap-1.5 flex-wrap">
          {(['all', 'running', 'scheduled', 'paused', 'completed', 'archived'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setActiveFilter(tab)}
              className={`px-3 py-1.5 rounded-md text-[13px] font-medium transition-colors capitalize ${activeFilter === tab
                ? 'bg-primary text-on-primary font-semibold'
                : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-elevated'
                }`}
            >
              {tab} ({counts[tab] ?? 0})
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by campaign type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as any)}
            className="px-2.5 py-1.5 rounded-md bg-surface-elevated text-[12.5px] border border-border text-on-surface focus:outline-none focus:border-primary"
          >
            <option value="all">All Types</option>
            <option value="calling">AI Calling</option>
            <option value="email">Email</option>
            <option value="combined">Combined</option>
          </select>

          <select
            aria-label="Filter by date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value as any)}
            className="px-2.5 py-1.5 rounded-md bg-surface-elevated text-[12.5px] border border-border text-on-surface focus:outline-none focus:border-primary"
          >
            <option value="all">All Dates</option>
            <option value="today">Today</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
          </select>

          <select
            aria-label="Sort campaigns"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as any)}
            className="px-2.5 py-1.5 rounded-md bg-surface-elevated text-[12.5px] border border-border text-on-surface focus:outline-none focus:border-primary"
          >
            <option value="created_desc">Newest First</option>
            <option value="created_asc">Oldest First</option>
            <option value="name">Name (A–Z)</option>
            <option value="progress">Highest Progress</option>
            <option value="leads">Most Leads</option>
          </select>

          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search campaigns..."
            className="px-3 py-1.5 rounded-md bg-surface-elevated text-[13px] border border-border text-on-surface placeholder:text-on-surface-muted focus:outline-none focus:border-primary"
          />
        </div>
      </div>

      {/* Bulk Action Bar */}
      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-accent-surface px-4 py-2.5 text-[12.5px]">
          <div className="flex items-center gap-3">
            <span className="font-medium text-on-surface">
              <strong className="font-semibold text-primary">{selectedIds.length}</strong>{' '}
              {selectedIds.length === 1 ? 'campaign' : 'campaigns'} selected
            </span>
            {onClearSelection && (
              <button
                type="button"
                onClick={onClearSelection}
                className="text-[12px] font-medium text-on-surface-variant hover:text-on-surface underline"
              >
                Clear selection
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {onBulkArchive && (
              <button
                type="button"
                onClick={() => onBulkArchive(campaigns.filter((c) => selectedIds.includes(c.id)))}
                className="px-3 py-1.5 rounded-md text-[12px] font-semibold bg-surface hover:bg-surface-secondary text-on-surface border border-border"
              >
                Archive Selected ({selectedIds.length})
              </button>
            )}
            {isAdmin && onBulkDelete && (
              <button
                type="button"
                onClick={() => onBulkDelete(campaigns.filter((c) => selectedIds.includes(c.id)))}
                className="px-3 py-1.5 rounded-md text-[12px] font-semibold bg-error-surface hover:bg-error text-error hover:text-white border border-error/30 transition-colors"
              >
                Permanently Delete Selected ({selectedIds.length})
              </button>
            )}
          </div>
        </div>
      )}

      {/* Campaigns Table */}
      <div className="bg-surface rounded-xl border border-border shadow-sm overflow-x-auto">
        <table className="w-full text-left text-[14px] min-w-[800px]">
          <thead>
            <tr className="bg-surface-elevated text-on-surface-variant text-[13px] uppercase tracking-wider border-b border-border font-semibold">
              <th className="py-3.5 pl-4 pr-2 w-10">
                <input
                  type="checkbox"
                  aria-label="Select all campaigns on current page"
                  checked={
                    filteredCampaigns.length > 0 &&
                    filteredCampaigns.every((c) => selectedIds.includes(c.id))
                  }
                  onChange={() => onSelectAllFiltered?.(filteredCampaigns.map((c) => c.id))}
                  className="h-3.5 w-3.5 cursor-pointer accent-primary"
                />
              </th>
              <th className="py-3.5 px-4">Campaign</th>
              <th className="py-3.5 px-3">Type</th>
              <th className="py-3.5 px-4">Status</th>
              <th className="py-3.5 px-4">Progress</th>
              <th className="py-3.5 px-4">Leads</th>
              <th className="py-3.5 px-4">Agent / Sender</th>
              <th className="py-3.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {filteredCampaigns.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-on-surface-variant text-[14px]">
                  No campaigns match the selected filter.
                </td>
              </tr>
            ) : (
              filteredCampaigns.map((camp) => {
                const isSelected = selectedIds.includes(camp.id);
                return (
                  <tr key={camp.id} className={`transition-colors ${isSelected ? 'bg-primary/[0.07]' : 'hover:bg-surface-elevated'}`}>
                    <td className="py-3.5 pl-4 pr-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${camp.name}`}
                        checked={isSelected}
                        onChange={(e) => onSelectCampaign?.(camp.id, e.target.checked)}
                        className="h-3.5 w-3.5 cursor-pointer accent-primary"
                      />
                    </td>
                    <td className="py-3.5 px-4 font-semibold text-on-surface">
                      <Link href={`/campaigns/${camp.id}`} className="hover:text-primary hover:underline">
                        {camp.name}
                      </Link>
                      {camp.createdAt && (
                        <div className="text-[11px] font-normal text-on-surface-muted">
                          {new Date(camp.createdAt).toLocaleDateString()}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-3">
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-primary/15 text-primary capitalize">
                        {camp.campaignType === 'email'
                          ? 'Email'
                          : camp.campaignType === 'combined'
                            ? 'Combined'
                            : 'Calling'}
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      {getStatusBadge(camp.status)}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2 w-32">
                        <div className="flex-1 h-2 rounded-full bg-surface-secondary overflow-hidden">
                          <div
                            className="h-full bg-primary rounded-full"
                            style={{ width: `${Math.min(100, camp.progressPercent)}%` }}
                          />
                        </div>
                        <span className="text-[12px] text-on-surface-variant font-medium">
                          {camp.progressPercent}%
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 font-medium text-on-surface">
                      {camp.completedLeads} / {camp.leadCount}
                    </td>
                    <td className="py-3.5 px-4 text-on-surface-variant text-[12.5px]">
                      {camp.campaignType === 'email'
                        ? camp.emailSenderAddress || camp.emailSenderName || 'Resend Email'
                        : camp.agentName}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {camp.status === 'running' && (
                          <button
                            onClick={() => onPauseCampaign?.(camp)}
                            className="px-2.5 py-1 rounded text-[12px] font-semibold bg-surface-elevated hover:bg-surface-secondary text-on-surface border border-border"
                          >
                            Pause
                          </button>
                        )}
                        {camp.status === 'paused' && (
                          <button
                            onClick={() => onResumeCampaign?.(camp)}
                            className="px-2.5 py-1 rounded text-[12px] font-semibold bg-primary hover:bg-primary-hover text-on-primary"
                          >
                            Resume
                          </button>
                        )}
                        {(camp.status === 'draft' || camp.status === 'scheduled') && (
                          <button
                            onClick={() => onStartCampaign?.(camp)}
                            className="px-2.5 py-1 rounded text-[12px] font-semibold bg-primary hover:bg-primary-hover text-on-primary"
                          >
                            Start
                          </button>
                        )}
                        <Link
                          href={`/campaigns/${camp.id}`}
                          className="px-2.5 py-1 rounded text-[12px] font-semibold bg-surface-elevated hover:bg-surface-secondary text-primary border border-primary/30"
                        >
                          Open
                        </Link>
                        <button
                          onClick={() => onViewCampaignDetails?.(camp)}
                          className="px-2.5 py-1 rounded text-[12px] font-semibold bg-surface-elevated hover:bg-surface-secondary text-on-surface border border-border"
                        >
                          Quick View
                        </button>
                        {camp.status === 'archived' ? (
                          <button
                            onClick={() => onRestoreCampaign?.(camp)}
                            className="px-2.5 py-1 rounded text-[12px] font-semibold bg-primary hover:bg-primary-hover text-on-primary shadow-sm"
                            title="Restore campaign to draft"
                          >
                            Restore
                          </button>
                        ) : (
                          <button
                            onClick={() => onArchiveCampaign?.(camp)}
                            className="px-2.5 py-1 rounded text-[12px] font-medium bg-surface hover:bg-surface-secondary text-on-surface-variant hover:text-on-surface border border-border"
                            title="Archive campaign"
                          >
                            Archive
                          </button>
                        )}
                        <button
                          onClick={() => onDeleteCampaign?.(camp)}
                          className="px-2.5 py-1 rounded text-[12px] font-medium bg-surface hover:bg-red-950/40 text-on-surface-variant hover:text-red-400 border border-border hover:border-red-900/40"
                          title="Delete campaign"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
