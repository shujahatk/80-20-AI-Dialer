'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { authenticatedFetch } from '@/lib/api/client';
import { invalidateCachePrefix } from '@/lib/api/cache';
import { Icon } from '@/lib/ui/icons';
import { Badge } from '@/components/ui/badge';
import { Drawer } from '@/components/ui/drawer';
import { callOutcomeLabel, callOutcomeTone } from '@/lib/ui/status';
import type { HydratedCallDetail } from '@/repositories/calls.repository';

interface ManualCallHistoryPanelProps {
  refreshTrigger?: number;
  onRedialNumber?: (phone: string, leadId?: string | null) => void;
}

const STATUS_OPTIONS = [
  { value: 'all', label: 'All Statuses' },
  { value: 'completed', label: 'Completed' },
  { value: 'in_progress', label: 'Connected' },
  { value: 'ringing', label: 'Ringing' },
  { value: 'queued', label: 'Initiating' },
  { value: 'no_answer', label: 'No Answer' },
  { value: 'busy', label: 'Busy' },
  { value: 'failed', label: 'Failed' },
  { value: 'cancelled', label: 'Cancelled' },
];

const OUTCOME_OPTIONS = [
  { value: 'all', label: 'All Outcomes' },
  { value: 'interested', label: 'Interested' },
  { value: 'callback', label: 'Callback requested' },
  { value: 'not_interested', label: 'Not interested' },
  { value: 'wrong_contact', label: 'Wrong contact' },
  { value: 'hung_up', label: 'Hung up early' },
  { value: 'no_answer', label: 'No answer' },
  { value: 'voicemail', label: 'Voicemail' },
  { value: 'busy', label: 'Busy' },
  { value: 'failed', label: 'Call failed' },
  { value: 'do_not_call', label: 'Do Not Call' },
];

function formatSec(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return '0:00';
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function statusBadgeTone(status: string): 'success' | 'warning' | 'error' | 'info' | 'neutral' {
  const s = String(status || '').toLowerCase();
  if (s === 'completed') return 'success';
  if (s === 'in_progress' || s === 'connected' || s === 'ringing' || s === 'queued') return 'info';
  if (s === 'no_answer' || s === 'busy') return 'warning';
  if (s === 'failed' || s === 'cancelled') return 'error';
  return 'neutral';
}

function statusDisplayLabel(status: string): string {
  const s = String(status || '').toLowerCase();
  if (s === 'registered' || s === 'queued') return 'Calling';
  if (s === 'ringing') return 'Ringing';
  if (s === 'in_progress' || s === 'connected') return 'On call';
  if (s === 'completed') return 'Completed';
  if (s === 'no_answer') return 'No answer';
  if (s === 'busy') return 'Busy';
  if (s === 'failed') return 'Failed';
  if (s === 'cancelled') return 'Cancelled';
  return s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : 'Unknown';
}

export const ManualCallHistoryPanel: React.FC<ManualCallHistoryPanelProps> = ({
  refreshTrigger = 0,
  onRedialNumber,
}) => {
  const [calls, setCalls] = useState<HydratedCallDetail[]>([]);
  const [users, setUsers] = useState<Array<{ id: string; name: string; email: string }>>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [outcomeFilter, setOutcomeFilter] = useState('all');
  const [userFilter, setUserFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState<'all' | 'today' | '7d' | '30d'>('all');
  const [unlinkedOnly, setUnlinkedOnly] = useState(false);

  // Selected Call Drawer
  const [selectedCall, setSelectedCall] = useState<HydratedCallDetail | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isReconciling, setIsReconciling] = useState(false);
  const [drawerNotice, setDrawerNotice] = useState<string | null>(null);

  // Create Lead from Unlinked Call Form
  const [showCreateLeadForm, setShowCreateLeadForm] = useState(false);
  const [leadForm, setLeadForm] = useState({
    firstName: '',
    lastName: '',
    companyName: '',
    email: '',
    jobTitle: '',
    note: '',
  });
  const [isCreatingLead, setIsCreatingLead] = useState(false);
  const [createLeadError, setCreateLeadError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(t);
  }, [search]);

  const loadHistory = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      params.set('limit', '50');
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (outcomeFilter !== 'all') params.set('outcome', outcomeFilter);
      if (userFilter !== 'all') params.set('userId', userFilter);
      if (unlinkedOnly) params.set('unlinkedOnly', 'true');
      if (dateFilter !== 'all') {
        const now = Date.now();
        const ms = dateFilter === 'today' ? 24 * 3600 * 1000 : dateFilter === '7d' ? 7 * 24 * 3600 * 1000 : 30 * 24 * 3600 * 1000;
        params.set('dateFrom', new Date(now - ms).toISOString());
      }

      const res = await authenticatedFetch(`/api/calls/manual?${params.toString()}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || json.error || 'Failed to load manual call history');
      }

      const list = Array.isArray(json.data) ? (json.data as HydratedCallDetail[]) : [];
      setCalls(list);
      setTotalCount(Number(json.totalCount ?? list.length));
      if (Array.isArray(json.users) && json.users.length > 0) {
        setUsers(json.users);
      }

      // Keep open drawer synchronized with latest DB state
      setSelectedCall((prev) => {
        if (!prev) return null;
        return list.find((c) => c.id === prev.id) || prev;
      });
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load manual call history');
    } finally {
      setIsLoading(false);
    }
  }, [debouncedSearch, statusFilter, outcomeFilter, userFilter, dateFilter, unlinkedOnly]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory, refreshTrigger]);

  const openCallDetails = (call: HydratedCallDetail) => {
    setSelectedCall(call);
    setDrawerNotice(null);
    setCreateLeadError(null);
    setShowCreateLeadForm(false);

    // Pre-populate create-lead form with any Claude-extracted facts (without inventing values)
    const ext = (call.extracted_data || (call.analysis as any)?.extracted_contact || {}) as Record<string, any>;
    const fullName = String(ext.contact_name || '').trim();
    const parts = fullName ? fullName.split(/\s+/) : [];
    setLeadForm({
      firstName: parts[0] || '',
      lastName: parts.slice(1).join(' ') || '',
      companyName: String(ext.company || ext.company_name || ''),
      email: String(ext.email || ext.extracted_email || ''),
      jobTitle: String(ext.job_title || ''),
      note: call.outcome_notes || '',
    });
  };

  const handleRerunAnalysis = async (callId: string) => {
    setIsAnalyzing(true);
    setDrawerNotice(null);
    try {
      const res = await authenticatedFetch(`/api/calls/${callId}/analyze`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Analysis failed');
      }
      setDrawerNotice('Claude post-call analysis completed and persisted.');
      await loadHistory();
    } catch (err: unknown) {
      setDrawerNotice(err instanceof Error ? err.message : 'Failed to run analysis');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleReconcile = async (callId: string) => {
    setIsReconciling(true);
    setDrawerNotice(null);
    try {
      const res = await authenticatedFetch(`/api/calls/${callId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reconcile' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Reconciliation failed');
      }
      setDrawerNotice(json.data?.message || 'Call status synchronized with provider.');
      await loadHistory();
    } catch (err: unknown) {
      setDrawerNotice(err instanceof Error ? err.message : 'Failed to reconcile call');
    } finally {
      setIsReconciling(false);
    }
  };

  const handleCreateLeadFromCall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCall) return;
    setCreateLeadError(null);
    setIsCreatingLead(true);
    try {
      const res = await authenticatedFetch(`/api/calls/${selectedCall.id}/create-lead`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: leadForm.firstName.trim(),
          lastName: leadForm.lastName.trim(),
          companyName: leadForm.companyName.trim(),
          email: leadForm.email.trim() || null,
          jobTitle: leadForm.jobTitle.trim(),
          phone: selectedCall.to_number || '',
          note: leadForm.note.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Could not create lead from call');
      }

      invalidateCachePrefix('/api/leads');
      invalidateCachePrefix('/api/analytics');
      setShowCreateLeadForm(false);
      setDrawerNotice(`Lead "${json.data.lead.name}" created and linked to this call.`);
      await loadHistory();
    } catch (err: unknown) {
      setCreateLeadError(err instanceof Error ? err.message : 'Error creating lead');
    } finally {
      setIsCreatingLead(false);
    }
  };

  const extractedData = (selectedCall?.extracted_data || (selectedCall?.analysis as any)?.extracted_contact || null) as Record<string, any> | null;
  const qualData = ((selectedCall?.analysis as any)?.qualification || null) as Record<string, any> | null;

  return (
    <div className="bg-surface rounded-xl border border-border shadow-xs flex flex-col overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 border-b border-border flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Icon name="history" size={18} className="text-primary" />
            <h2 className="text-base font-semibold text-on-surface">Your manual calls</h2>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-primary/10 text-primary border border-primary/20">
              {totalCount} Calls
            </span>
          </div>
          <p className="text-xs text-on-surface-variant mt-0.5">
            Every manual call is saved automatically with its outcome, duration, recording, and transcript.
          </p>
        </div>

        <button
          type="button"
          onClick={loadHistory}
          disabled={isLoading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-elevated hover:bg-surface-secondary border border-border text-xs font-medium text-on-surface"
        >
          <Icon name="refresh" size={14} />
          <span>{isLoading ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      {/* Filters Toolbar */}
      <div className="px-5 py-3 bg-surface-elevated/60 border-b border-border flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search phone, lead name, or company..."
            className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-xs text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </div>

        <select
          aria-label="Filter by date"
          value={dateFilter}
          onChange={(e) => setDateFilter(e.target.value as any)}
          className="px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs text-on-surface"
        >
          <option value="all">All Dates</option>
          <option value="today">Last 24h</option>
          <option value="7d">Last 7 Days</option>
          <option value="30d">Last 30 Days</option>
        </select>

        <select
          aria-label="Filter by call status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs text-on-surface"
        >
          {STATUS_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by call outcome"
          value={outcomeFilter}
          onChange={(e) => setOutcomeFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs text-on-surface"
        >
          {OUTCOME_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>

        {users.length > 0 && (
          <select
            aria-label="Filter by user"
            value={userFilter}
            onChange={(e) => setUserFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs text-on-surface"
          >
            <option value="all">All Users</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        )}

        <label className="inline-flex items-center gap-1.5 text-xs text-on-surface-variant cursor-pointer select-none px-2">
          <input
            type="checkbox"
            checked={unlinkedOnly}
            onChange={(e) => setUnlinkedOnly(e.target.checked)}
            className="rounded border-border accent-primary"
          />
          <span>Unlinked Only</span>
        </label>
      </div>

      {errorMsg && (
        <div className="m-4 p-3 rounded-lg bg-error-surface border border-error/25 text-error text-xs">
          {errorMsg}
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
        {isLoading && calls.length === 0 ? (
          <div className="p-8 text-center text-xs text-on-surface-variant">Loading permanent call history...</div>
        ) : calls.length === 0 ? (
          <div className="p-10 text-center flex flex-col items-center gap-1.5">
            <Icon name="phone" size={24} className="text-on-surface-variant/50" />
            <div className="text-sm font-medium text-on-surface">No manual calls found</div>
            <p className="text-xs text-on-surface-variant">
              Calls placed from Manual Dialpad will appear here permanently with transcripts, recordings, and Claude analysis.
            </p>
          </div>
        ) : (
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="sticky top-0 bg-surface-elevated border-b border-border z-10">
              <tr className="text-[11px] uppercase tracking-wider text-on-surface-variant">
                <th className="py-2.5 px-4">Recipient / Lead</th>
                <th className="py-2.5 px-3">Dialed Number</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3">Outcome</th>
                <th className="py-2.5 px-3">Duration</th>
                <th className="py-2.5 px-3">AI Analysis</th>
                <th className="py-2.5 px-3">Time</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {calls.map((call) => {
                const isUnlinked = !call.lead_id;
                return (
                  <tr
                    key={call.id}
                    onClick={() => openCallDetails(call)}
                    className="hover:bg-surface-elevated/70 cursor-pointer transition-colors"
                  >
                    <td className="py-2.5 px-4">
                      {call.lead ? (
                        <div>
                          <div className="font-semibold text-on-surface">{call.lead.name}</div>
                          <div className="text-[11px] text-on-surface-variant">{call.lead.company || '—'}</div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-warning-surface text-warning border border-warning/25 text-[10px] font-semibold">
                            Unlinked
                          </span>
                          <span className="text-on-surface-variant">Direct Number</span>
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-on-surface">
                      <div>{call.to_number || call.lead?.phone || '—'}</div>
                      {call.from_number && (
                        <div className="text-[10px] text-on-surface-variant">From {call.from_number}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge tone={statusBadgeTone(call.status)}>{statusDisplayLabel(call.status)}</Badge>
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge tone={callOutcomeTone(call.outcome)}>
                        {callOutcomeLabel(call.outcome, call.outcome)}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-on-surface">
                      <div>{formatSec(call.duration_seconds)}</div>
                      {call.ringing_duration_seconds != null && (
                        <div className="text-[10px] text-on-surface-variant">Ring {call.ringing_duration_seconds}s</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold border ${
                          call.ai_analysis_status === 'completed'
                            ? 'bg-success-surface text-success border-success/25'
                            : call.ai_analysis_status === 'failed'
                              ? 'bg-error-surface text-error border-error/25'
                              : 'bg-surface-secondary text-on-surface-variant border-border'
                        }`}
                      >
                        {String(call.ai_analysis_status || 'pending').toUpperCase()}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-on-surface-variant whitespace-nowrap">
                      {new Date(call.started_at || call.created_at).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td
                      className="py-2.5 px-4 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        {onRedialNumber && (call.to_number || call.lead?.phone) && (
                          <button
                            type="button"
                            onClick={() => onRedialNumber(call.to_number || call.lead?.phone || '', call.lead_id)}
                            className="px-2 py-1 rounded bg-surface-elevated hover:bg-surface-secondary border border-border text-[11px] font-medium text-on-surface"
                            title="Load into Dialpad"
                          >
                            Redial
                          </button>
                        )}
                        {!isUnlinked && call.lead_id ? (
                          <Link
                            href={`/leads?leadId=${encodeURIComponent(call.lead_id)}`}
                            className="px-2 py-1 rounded bg-primary/10 hover:bg-primary/20 text-primary border border-primary/25 text-[11px] font-semibold"
                          >
                            Lead
                          </Link>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              openCallDetails(call);
                              setShowCreateLeadForm(true);
                            }}
                            className="px-2 py-1 rounded bg-primary/10 hover:bg-primary/20 text-primary border border-primary/25 text-[11px] font-semibold"
                          >
                            + Lead
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Manual Call Detail Drawer */}
      <Drawer
        open={Boolean(selectedCall)}
        onClose={() => setSelectedCall(null)}
        widthClassName="max-w-3xl"
        title={selectedCall?.lead ? selectedCall.lead.name : `Unlinked Manual Call (${selectedCall?.to_number || 'Direct'})`}
        subtitle={
          selectedCall
            ? `MANUAL OUTBOUND · ${selectedCall.to_number || '—'}${selectedCall.lead?.company ? ` · ${selectedCall.lead.company}` : ''}`
            : undefined
        }
      >
        {selectedCall && (
          <div className="flex flex-col gap-5 text-xs">
            {drawerNotice && (
              <div className="p-3 rounded-lg bg-primary/10 border border-primary/25 text-primary font-medium">
                {drawerNotice}
              </div>
            )}

            {/* Status & Action Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="info">MANUAL OUTBOUND</Badge>
                <Badge tone={statusBadgeTone(selectedCall.status)}>{statusDisplayLabel(selectedCall.status)}</Badge>
                <Badge tone={callOutcomeTone(selectedCall.outcome)}>
                  {callOutcomeLabel(selectedCall.outcome, selectedCall.outcome)}
                </Badge>
                {!selectedCall.lead_id && <Badge tone="warning">Unlinked Call</Badge>}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {selectedCall.lead_id ? (
                  <Link
                    href={`/leads?leadId=${encodeURIComponent(selectedCall.lead_id)}`}
                    className="px-3 py-1.5 rounded-lg bg-primary text-on-primary font-semibold hover:bg-primary/90"
                  >
                    Open Lead Analysis
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowCreateLeadForm((prev) => !prev)}
                    className="px-3 py-1.5 rounded-lg bg-primary text-on-primary font-semibold hover:bg-primary/90"
                  >
                    {showCreateLeadForm ? 'Close Lead Form' : 'Create Lead from Call'}
                  </button>
                )}

                <button
                  type="button"
                  disabled={isReconciling}
                  onClick={() => handleReconcile(selectedCall.id)}
                  className="px-3 py-1.5 rounded-lg bg-surface-elevated border border-border font-medium text-on-surface hover:bg-surface-secondary disabled:opacity-50"
                >
                  {isReconciling ? 'Syncing...' : 'Sync Provider Status'}
                </button>

                {selectedCall.transcript && (
                  <button
                    type="button"
                    disabled={isAnalyzing}
                    onClick={() => handleRerunAnalysis(selectedCall.id)}
                    className="px-3 py-1.5 rounded-lg bg-surface-elevated border border-border font-medium text-on-surface hover:bg-surface-secondary disabled:opacity-50"
                  >
                    {isAnalyzing ? 'Analyzing...' : 'Run Claude Analysis'}
                  </button>
                )}
              </div>
            </div>

            {/* Inline Create Lead from Unlinked Call Form */}
            {!selectedCall.lead_id && showCreateLeadForm && (
              <form
                onSubmit={handleCreateLeadFromCall}
                className="p-4 rounded-xl bg-surface-elevated border border-primary/30 flex flex-col gap-3"
              >
                <div className="font-semibold text-sm text-on-surface">
                  Create Lead from Unlinked Call ({selectedCall.to_number})
                </div>
                {createLeadError && (
                  <div className="p-2.5 rounded-lg bg-error-surface text-error border border-error/25">
                    {createLeadError}
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-on-surface mb-1">First Name *</label>
                    <input
                      required
                      value={leadForm.firstName}
                      onChange={(e) => setLeadForm((p) => ({ ...p, firstName: e.target.value }))}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-on-surface"
                      placeholder="First name"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-on-surface mb-1">Last Name</label>
                    <input
                      value={leadForm.lastName}
                      onChange={(e) => setLeadForm((p) => ({ ...p, lastName: e.target.value }))}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-on-surface"
                      placeholder="Last name"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-on-surface mb-1">Company Name *</label>
                    <input
                      required
                      value={leadForm.companyName}
                      onChange={(e) => setLeadForm((p) => ({ ...p, companyName: e.target.value }))}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-on-surface"
                      placeholder="Company"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-on-surface mb-1">Email (optional)</label>
                    <input
                      type="email"
                      value={leadForm.email}
                      onChange={(e) => setLeadForm((p) => ({ ...p, email: e.target.value }))}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-on-surface"
                      placeholder="contact@company.com"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-on-surface mb-1">Job Title</label>
                    <input
                      value={leadForm.jobTitle}
                      onChange={(e) => setLeadForm((p) => ({ ...p, jobTitle: e.target.value }))}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface border border-border text-on-surface"
                      placeholder="Procurement Manager"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-on-surface mb-1">Dialed Phone</label>
                    <input
                      disabled
                      value={selectedCall.to_number || ''}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface-secondary border border-border text-on-surface-variant font-mono"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateLeadForm(false)}
                    className="px-3 py-1.5 rounded-lg bg-surface border border-border text-on-surface"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isCreatingLead}
                    className="px-4 py-1.5 rounded-lg bg-primary text-on-primary font-semibold disabled:opacity-50"
                  >
                    {isCreatingLead ? 'Creating & Linking...' : 'Create Lead & Attach Call'}
                  </button>
                </div>
              </form>
            )}

            {/* Telemetry Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 rounded-xl bg-surface-elevated border border-border">
              <div>
                <div className="text-[11px] text-on-surface-variant">Dialed Number</div>
                <div className="font-mono font-semibold text-on-surface mt-0.5">{selectedCall.to_number || '—'}</div>
              </div>
              <div>
                <div className="text-[11px] text-on-surface-variant">Caller ID Used</div>
                <div className="font-mono font-semibold text-on-surface mt-0.5">{selectedCall.from_number || '—'}</div>
              </div>
              <div>
                <div className="text-[11px] text-on-surface-variant">Connected Duration</div>
                <div className="font-mono font-semibold text-on-surface mt-0.5">{formatSec(selectedCall.duration_seconds)}</div>
              </div>
              <div>
                <div className="text-[11px] text-on-surface-variant">Ringing Duration</div>
                <div className="font-mono font-semibold text-on-surface mt-0.5">
                  {selectedCall.ringing_duration_seconds != null ? `${selectedCall.ringing_duration_seconds}s` : '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-on-surface-variant">Started At</div>
                <div className="text-on-surface mt-0.5">
                  {selectedCall.started_at ? new Date(selectedCall.started_at).toLocaleString() : '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-on-surface-variant">Answered At</div>
                <div className="text-on-surface mt-0.5">
                  {selectedCall.connected_at ? new Date(selectedCall.connected_at).toLocaleString() : 'Not answered'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-on-surface-variant">Ended At</div>
                <div className="text-on-surface mt-0.5">
                  {selectedCall.ended_at ? new Date(selectedCall.ended_at).toLocaleString() : 'In progress'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-on-surface-variant">Initiated By</div>
                <div className="text-on-surface mt-0.5">{selectedCall.initiator?.name || 'Operator'}</div>
              </div>
              <div className="col-span-2">
                <div className="text-[11px] text-on-surface-variant">Internal Call ID</div>
                <div className="font-mono text-[11px] text-on-surface-variant mt-0.5 break-all">{selectedCall.id}</div>
              </div>
              <div className="col-span-2">
                <div className="text-[11px] text-on-surface-variant">Call Reference ID</div>
                <div className="font-mono text-[11px] text-on-surface-variant mt-0.5 break-all">
                  {selectedCall.retell_call_id || 'Pending / Failed before dispatch'}
                </div>
              </div>
            </div>

            {(selectedCall.failure_reason || selectedCall.disconnection_reason || selectedCall.ai_analysis_error) && (
              <div className="p-3 rounded-lg bg-warning-surface/60 border border-warning/25 text-on-surface flex flex-col gap-1">
                {selectedCall.failure_reason && (
                  <div>
                    <strong>Failure Reason:</strong> {selectedCall.failure_reason}
                  </div>
                )}
                {selectedCall.disconnection_reason && (
                  <div>
                    <strong>Disconnection Reason:</strong> {selectedCall.disconnection_reason}
                  </div>
                )}
                {selectedCall.ai_analysis_error && (
                  <div className="text-error">
                    <strong>AI Analysis Error:</strong> {selectedCall.ai_analysis_error}
                  </div>
                )}
              </div>
            )}

            {/* Recording Playback */}
            <div className="p-4 rounded-xl bg-surface-elevated border border-border">
              <div className="text-xs font-semibold text-on-surface mb-2 flex items-center gap-1.5">
                <Icon name="graphic_eq" size={16} className="text-primary" />
                <span>Call Recording</span>
              </div>
              {selectedCall.recording_url ? (
                <audio controls src={selectedCall.recording_url} className="w-full h-9" preload="metadata" />
              ) : (
                <div className="text-on-surface-variant">No recording available for this call.</div>
              )}
            </div>

            {/* Claude Analysis & Extracted Information */}
            <div className="p-4 rounded-xl bg-surface-elevated border border-border flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-on-surface">Claude Post-Call Analysis &amp; Extracted Data</span>
                <span className="text-[11px] font-mono text-on-surface-variant">
                  Status: {String(selectedCall.ai_analysis_status || 'pending').toUpperCase()}
                </span>
              </div>

              {selectedCall.outcome_notes && (
                <p className="text-on-surface leading-relaxed">{selectedCall.outcome_notes}</p>
              )}

              {(extractedData || qualData) ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-border/70">
                  {[
                    ['Contact Name', extractedData?.contact_name || qualData?.contactName],
                    ['Email', extractedData?.email || extractedData?.extracted_email || qualData?.emailAddress],
                    ['Phone', extractedData?.phone || extractedData?.extracted_phone || qualData?.directPhoneNumber],
                    ['Company', extractedData?.company || extractedData?.company_name || qualData?.companyName],
                    ['Job Title / Dept', [extractedData?.job_title || qualData?.decisionMakerRole, extractedData?.department || qualData?.department].filter(Boolean).join(' · ') || null],
                    ['Material / Polymer', [extractedData?.material_or_product || qualData?.materialInterest, extractedData?.polymer || qualData?.polymer, extractedData?.material_grade || qualData?.materialGrade].filter(Boolean).join(' · ') || null],
                    ['Volume / Tonnage', extractedData?.estimated_volume || qualData?.estimatedVolume],
                    ['Packaging', extractedData?.packaging || qualData?.packaging],
                    ['Location', extractedData?.location || qualData?.deliveryOrPickupLocation],
                    ['Price / Terms', [extractedData?.price || qualData?.price, extractedData?.price_terms || qualData?.priceTerms].filter(Boolean).join(' ') || null],
                    ['TDS / Photos', [
                      (extractedData?.tds_available ?? qualData?.tdsAvailable) === true ? 'TDS Available' : null,
                      (extractedData?.photos_available ?? qualData?.photosAvailable) === true ? 'Photos Available' : null,
                    ].filter(Boolean).join(', ') || null],
                    ['Next Action', extractedData?.next_action || qualData?.nextSteps],
                  ]
                    .filter(([, val]) => Boolean(val))
                    .map(([label, val]) => (
                      <div key={String(label)} className="rounded-lg bg-surface p-2.5 border border-border/70">
                        <div className="text-[10px] uppercase tracking-wide text-on-surface-variant">{label}</div>
                        <div className="font-medium text-on-surface mt-0.5 break-words">{String(val)}</div>
                      </div>
                    ))}
                </div>
              ) : (
                <div className="text-on-surface-variant">
                  No structured extraction available yet for this call.
                </div>
              )}
            </div>

            {/* Transcript */}
            <div className="p-4 rounded-xl bg-surface-elevated border border-border">
              <div className="text-xs font-semibold text-on-surface mb-2">Call Transcript</div>
              {selectedCall.transcript ? (
                <pre className="whitespace-pre-wrap font-sans text-xs text-on-surface leading-relaxed max-h-[280px] overflow-y-auto bg-surface p-3 rounded-lg border border-border">
                  {selectedCall.transcript}
                </pre>
              ) : (
                <div className="text-on-surface-variant">No transcript recorded for this call.</div>
              )}
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
};
