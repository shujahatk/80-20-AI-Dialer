'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { authenticatedFetch } from '@/lib/api/client';
import { Icon } from '@/lib/ui/icons';
import { formatBrusselsDateTime } from '@/lib/telephony/timezone';
import { sanitizeUserError } from '@/lib/telephony/canonical-outcomes';

interface ActiveCallConsoleProps {
  campaignId?: string | null;
  campaignName?: string | null;
  campaignStatus?: string | null;
}

interface ConsoleRow {
  id: string;
  leadId: string | null;
  leadName: string;
  companyName: string;
  phone: string;
  callType: 'manual_outbound' | 'campaign';
  status: string;
  isActiveSession: boolean;
  connectedAt: string | null;
  timestamp: string | null;
  durationSeconds: number;
  lastError: string | null;
  nextRetryAt: string | null;
  retellCallId: string | null;
}

function normalizeConsoleStatus(raw: string, hasConnectedAt: boolean): {
  label: string;
  tone: 'active' | 'success' | 'warning' | 'error' | 'neutral';
} {
  const s = (raw || 'queued').toLowerCase();
  if (s === 'connected' || s === 'answered') return { label: 'ANSWERED', tone: 'active' };
  if (s === 'in_progress') return { label: hasConnectedAt ? 'LIVE' : 'RINGING', tone: 'active' };
  if (s === 'ringing') return { label: 'RINGING', tone: 'active' };
  if (s === 'registered' || s === 'initiated' || s === 'dialing') return { label: 'DIALING', tone: 'active' };
  if (s === 'calling' || s === 'dispatching') return { label: 'DISPATCHING', tone: 'active' };
  if (s === 'queued' || s === 'pending') return { label: 'QUEUED', tone: 'neutral' };
  if (s === 'retry_pending') return { label: 'RETRY PENDING', tone: 'warning' };
  if (s === 'outside_local_hours') return { label: 'DEFERRED', tone: 'warning' };
  if (s === 'blocked' || s === 'canary_filtered' || s === 'dnc') return { label: 'BLOCKED', tone: 'warning' };
  if (s === 'no_answer' || s === 'busy') return { label: s === 'busy' ? 'BUSY' : 'NO ANSWER', tone: 'neutral' };
  if (s === 'rejected' || s === 'unqualified' || s === 'not_interested') return { label: 'REJECTED', tone: 'neutral' };
  if (s === 'failed' || s === 'provider_failed' || s === 'invalid_number') return { label: 'FAILED', tone: 'error' };
  if (s === 'completed' || s === 'qualified') return { label: 'COMPLETED', tone: 'success' };
  return { label: raw.replace(/_/g, ' ').toUpperCase(), tone: 'neutral' };
}

function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60).toString().padStart(2, '0');
  const s = (safe % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export const ActiveCallConsole: React.FC<ActiveCallConsoleProps> = ({
  campaignId,
  campaignName,
  campaignStatus,
}) => {
  const [rows, setRows] = useState<ConsoleRow[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadConsoleData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [callsRes, campLeadsRes] = await Promise.all([
        authenticatedFetch('/api/calls?limit=25', { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
        campaignId
          ? authenticatedFetch(`/api/campaigns/${campaignId}/leads?limit=100`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null)
          : Promise.resolve(null),
      ]);

      const callSessions: any[] = callsRes?.success && Array.isArray(callsRes.data) ? callsRes.data : [];
      const enrollments: any[] = campLeadsRes?.success && Array.isArray(campLeadsRes.data) ? campLeadsRes.data : [];

      const byLead = new Map<string, ConsoleRow>();

      for (const c of callSessions) {
        const st = String(c.status || '');
        const isActive = ['queued', 'registered', 'initiated', 'ringing', 'in_progress'].includes(st);
        const connectedAt = c.connectedAt || c.connected_at || null;
        const dur = Number(c.durationSeconds ?? c.duration_seconds ?? 0);
        const leadId = c.leadId || c.lead_id || null;
        const key = leadId || c.id;
        const isManual = c.call_type === 'manual_outbound' || !c.campaign_id;

        if (!byLead.has(key)) {
          byLead.set(key, {
            id: c.id,
            leadId,
            leadName: c.leadName || c.lead?.name || (isManual ? 'Unlinked Direct Dial' : 'Unknown Contact'),
            companyName: c.companyName || c.lead?.company || (isManual ? 'Manual Outbound' : '—'),
            phone: c.to_number || c.phone || c.lead?.phone || '—',
            callType: isManual ? 'manual_outbound' : 'campaign',
            status: st,
            isActiveSession: isActive,
            connectedAt,
            timestamp: c.startedAt || c.started_at || c.createdAt || c.created_at || null,
            durationSeconds: dur,
            lastError: sanitizeUserError(c.failureReason || c.failure_reason || null),
            nextRetryAt: null,
            retellCallId: c.retellCallId || c.retell_call_id || null,
          });
        }
      }

      for (const e of enrollments) {
        const key = e.leadId || e.id;
        const existing = byLead.get(key);
        if (existing) {
          if (!existing.lastError && e.lastError) existing.lastError = e.lastError;
          if (!existing.nextRetryAt && e.nextAttemptAt) existing.nextRetryAt = e.nextAttemptAt;
        } else {
          byLead.set(key, {
            id: e.id,
            leadId: e.leadId || null,
            leadName: e.lead?.fullName || 'Unknown Contact',
            companyName: e.lead?.companyName || '—',
            phone: e.lead?.phone || '—',
            callType: 'campaign',
            status: e.callingStatus || e.state || 'queued',
            isActiveSession: false, // Never mark as active without a real call_session
            connectedAt: null,
            timestamp: e.lastAttemptAt || null,
            durationSeconds: 0,
            lastError: e.lastError || null,
            nextRetryAt: e.nextAttemptAt || null,
            retellCallId: null,
          });
        }
      }

      setRows(Array.from(byLead.values()).slice(0, 30));
    } finally {
      setIsLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    loadConsoleData();
  }, [loadConsoleData]);

  const hasActiveCalls = rows.some((r) => r.isActiveSession);

  useEffect(() => {
    if (!hasActiveCalls && campaignStatus !== 'running') return;
    const poll = setInterval(() => {
      loadConsoleData();
    }, 8000);
    return () => clearInterval(poll);
  }, [hasActiveCalls, campaignStatus, loadConsoleData]);

  useEffect(() => {
    if (!rows.some((r) => r.isActiveSession && r.connectedAt)) return;
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [rows]);

  const activeCount = rows.filter((r) => r.isActiveSession).length;

  return (
    <div className="mx-3 mb-4 xl:mx-4 rounded-xl border border-border bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex items-center gap-2.5">
          <Icon name="graphic_eq" size={20} className="text-primary" />
          <div>
            <h3 className="text-sm font-bold text-on-surface">
              Today&apos;s Calls {campaignName ? `— ${campaignName}` : ''}
            </h3>
            <p className="text-xs text-on-surface-variant">
              Live calls and recent call attempts (Brussels time, timer starts on pickup).
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="rounded-full border border-border bg-surface-secondary px-2.5 py-1 font-semibold text-on-surface">
            Active Calls: <strong className="text-primary">{activeCount}</strong>
          </span>
          <button
            type="button"
            onClick={loadConsoleData}
            disabled={isLoading}
            className="rounded-lg border border-border bg-surface-elevated px-3 py-1 font-semibold text-on-surface hover:bg-surface-secondary"
          >
            {isLoading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto">
        {rows.length === 0 ? (
          <div className="py-6 text-center text-xs text-on-surface-variant">
            No active or recent calls recorded yet.
          </div>
        ) : (
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead>
              <tr className="border-b border-border text-[11px] uppercase tracking-wider text-on-surface-variant">
                <th className="py-2 pr-3">Contact</th>
                <th className="py-2 px-3">Type</th>
                <th className="py-2 px-3">Company</th>
                <th className="py-2 px-3">Phone</th>
                <th className="py-2 px-3">Status</th>
                <th className="py-2 px-3">Duration</th>
                <th className="py-2 px-3">Timestamp</th>
                <th className="py-2 px-3">Next Retry</th>
                <th className="py-2 pl-3">Last Error / Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {rows.map((row) => {
                const badge = normalizeConsoleStatus(row.status, Boolean(row.connectedAt));
                const isPreAnswer = ['queued', 'registered', 'initiated', 'dialing', 'ringing', 'calling', 'dispatching'].includes(
                  (row.status || '').toLowerCase()
                );
                const liveDur =
                  isPreAnswer && !row.connectedAt
                    ? 0
                    : row.isActiveSession && row.connectedAt
                      ? Math.max(0, Math.floor((nowMs - new Date(row.connectedAt).getTime()) / 1000))
                      : row.durationSeconds;
                const badgeClass =
                  badge.tone === 'active'
                    ? 'bg-primary/15 text-primary border border-primary/30 animate-pulse'
                    : badge.tone === 'success'
                      ? 'bg-success-surface text-success border border-success/25'
                      : badge.tone === 'warning'
                        ? 'bg-warning-surface text-warning border border-warning/25'
                        : badge.tone === 'error'
                          ? 'bg-error-surface text-error border border-error/25'
                          : 'bg-surface-secondary text-on-surface-variant border border-border';

                return (
                  <tr key={row.id} className="hover:bg-surface-elevated/60">
                    <td className="py-2 pr-3 font-medium text-on-surface">{row.leadName}</td>
                    <td className="py-2 px-3">
                      <span
                        className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold border ${
                          row.callType === 'manual_outbound'
                            ? 'bg-primary/10 text-primary border-primary/25'
                            : 'bg-surface-secondary text-on-surface-variant border-border'
                        }`}
                      >
                        {row.callType === 'manual_outbound' ? 'Manual' : 'Campaign'}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-on-surface-variant">{row.companyName}</td>
                    <td className="py-2 px-3 font-mono text-on-surface-variant">{row.phone}</td>
                    <td className="py-2 px-3">
                      <span className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-semibold ${badgeClass}`}>
                        {badge.label}
                      </span>
                    </td>
                    <td className="py-2 px-3 font-mono tabular-nums text-on-surface">
                      {formatDuration(liveDur)}
                    </td>
                    <td className="py-2 px-3 text-on-surface-variant whitespace-nowrap">
                      {row.timestamp ? formatBrusselsDateTime(row.timestamp) : '—'}
                    </td>
                    <td className="py-2 px-3 text-on-surface-variant whitespace-nowrap">
                      {row.nextRetryAt ? formatBrusselsDateTime(row.nextRetryAt) : '—'}
                    </td>
                    <td className="py-2 pl-3 max-w-[260px] truncate text-warning" title={row.lastError || ''}>
                      {sanitizeUserError(row.lastError) || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
