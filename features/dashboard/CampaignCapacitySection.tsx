'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  Clock,
  PhoneCall,
  PhoneForwarded,
  PhoneIncoming,
  PhoneOff,
  RefreshCw,
  ShieldCheck,
  Timer,
  Upload,
  Users,
  Layers,
} from 'lucide-react';
import { authenticatedFetch } from '@/lib/api/client';
import type { LiveCapacitySnapshot } from '@/services/telephony/capacity.service';

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '0s';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function formatEstimatedTime(minutes: number | null): string {
  if (minutes === null || minutes <= 0) return 'Idle';
  if (minutes < 60) return `~${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `~${h}h ${m}m` : `~${h}h`;
}

interface OperationalHealthSnapshot {
  status: 'healthy' | 'degraded';
  emailQueue: {
    queueSize: number;
    queued: number;
    processing: number;
    retryBacklog: number;
    failedJobs: number;
    processingRatePerHour: number;
    avgDeliveryProcessingMs: number;
    resendRateLimitHits24h: number;
  };
  workers: Array<{
    workerKey: string;
    state: 'active' | 'idle';
    lastRunAt: string | null;
    lastDurationMs: number;
    lastProcessedCount: number;
    rateLimitHits: number;
    lastError: string | null;
  }>;
  performance: {
    dbLatencyMs: number;
    endpointResponseMs: number;
  };
}

export function CampaignCapacitySection() {
  const [snapshot, setSnapshot] = useState<LiveCapacitySnapshot | null>(null);
  const [opHealth, setOpHealth] = useState<OperationalHealthSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [reclaiming, setReclaiming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const loadCapacity = useCallback(async (forceRefresh = false) => {
    if (inFlightRef.current && !forceRefresh) return;
    inFlightRef.current = true;
    try {
      const [capRes, healthRes] = await Promise.all([
        authenticatedFetch(forceRefresh ? '/api/capacity?refresh=1' : '/api/capacity', { cache: 'no-store' }),
        authenticatedFetch('/api/monitoring/health', { cache: 'no-store' }).catch(() => null),
      ]);
      const json = await capRes.json().catch(() => ({}));
      if (!capRes.ok || !json.success || !json.data) {
        setError(json.error || 'Could not load live call capacity.');
        return;
      }
      setSnapshot(json.data as LiveCapacitySnapshot);
      setError(null);

      if (healthRes && healthRes.ok) {
        const hJson = await healthRes.json().catch(() => ({}));
        if (hJson.success && hJson.data) {
          setOpHealth(hJson.data as OperationalHealthSnapshot);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch live call capacity.');
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  // Adaptive polling: 5s when calls are active or email queue is draining, 20s when idle
  const hasActiveWorkload = Boolean(
    (snapshot?.activeCalls ?? 0) > 0 || (opHealth?.emailQueue.queueSize ?? 0) > 0
  );

  useEffect(() => {
    void loadCapacity(false);
  }, [loadCapacity]);

  useEffect(() => {
    const pollMs = hasActiveWorkload ? 5000 : 20000;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadCapacity(false);
      }
    }, pollMs);
    return () => window.clearInterval(interval);
  }, [loadCapacity, hasActiveWorkload]);

  const handleReclaimStale = async () => {
    setReclaiming(true);
    try {
      const res = await authenticatedFetch('/api/capacity', { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success && json.data) {
        setSnapshot(json.data as LiveCapacitySnapshot);
        setError(null);
      }
    } finally {
      setReclaiming(false);
    }
  };

  const maxCap = snapshot?.maxConcurrentCalls ?? 0;
  const activeCalls = snapshot?.activeCalls ?? 0;
  const availableSlots = snapshot?.availableSlots ?? 0;
  const utilizationPct = maxCap > 0 ? Math.min(100, Math.round((activeCalls / maxCap) * 100)) : 0;

  return (
    <section
      aria-label="Campaign Capacity and Live Call Concurrency"
      className="rounded-xl border border-border bg-surface p-4 space-y-4"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Activity className="h-4 w-4 text-primary shrink-0" />
            <h2 className="text-[14px] font-semibold text-on-surface">
              Campaign Capacity &amp; Live Call Concurrency
            </h2>
            {snapshot?.retell.verified ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success-surface px-2.5 py-0.5 text-[11px] font-medium text-success">
                <ShieldCheck className="h-3 w-3" />
                Verified Account Limit: {maxCap} concurrent calls
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning-surface px-2.5 py-0.5 text-[11px] font-medium text-warning">
                <AlertTriangle className="h-3 w-3" />
                {loading ? 'Verifying live call capacity...' : 'Account concurrency unverified'}
              </span>
            )}
          </div>
          <p className="mt-1 text-[11.5px] text-on-surface-variant">
            {snapshot?.retell.phoneNumberRestrictionNote ||
              'Shared database-backed account concurrency pool across all active campaigns · Adaptive live refresh (5s active / 20s idle)'}
            {snapshot?.timestamp
              ? ` · Live as of ${new Date(snapshot.timestamp).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}`
              : ''}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleReclaimStale}
            disabled={reclaiming}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-[11.5px] font-medium text-on-surface hover:bg-surface-secondary disabled:opacity-50"
            title="Safely recover any stale or expired concurrency locks"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-primary" />
            <span>{reclaiming ? 'Checking...' : 'Recover Stale Locks'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadCapacity(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-[11.5px] font-medium text-on-surface hover:bg-surface-secondary"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-error/30 bg-error-surface px-3 py-2 text-xs text-error">
          {error}
        </div>
      )}

      {snapshot && !snapshot.retell.verified && snapshot.retell.error && (
        <div className="rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs text-warning">
          {snapshot.retell.error}
        </div>
      )}

      {/* Live Concurrency Bar + Live Call State Breakdown */}
      <div className="rounded-lg border border-border bg-surface-elevated p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-on-surface">Live Shared Account Slots</span>
            <span className="font-mono font-bold text-primary">
              {activeCalls} / {maxCap} Active
            </span>
            <span className="text-on-surface-variant">
              ({availableSlots} {availableSlots === 1 ? 'slot' : 'slots'} available)
            </span>
          </div>
          <span className="font-mono text-[11px] text-on-surface-muted">
            {utilizationPct}% utilized
            {snapshot?.retell.burstEnabled && snapshot.retell.burstLimit
              ? ` · Burst limit: ${snapshot.retell.burstLimit}`
              : ''}
          </span>
        </div>

        <div className="h-2.5 w-full overflow-hidden rounded-full bg-surface-secondary border border-border/60">
          <div
            className={`h-full transition-all duration-300 ${
              utilizationPct >= 90
                ? 'bg-error'
                : utilizationPct >= 70
                  ? 'bg-warning'
                  : 'bg-primary'
            }`}
            style={{ width: `${utilizationPct}%` }}
          />
        </div>

        {/* Distinct Real-Time Call State Strip (Queued != Active, Ringing != Connected) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-1">
          <div className="rounded-md border border-border bg-surface px-2.5 py-2">
            <div className="flex items-center gap-1 text-[10.5px] text-on-surface-muted">
              <PhoneForwarded className="h-3 w-3 text-primary" />
              <span>Dialing</span>
            </div>
            <div className="mt-0.5 font-mono text-[15px] font-bold text-on-surface">
              {(snapshot?.dialingCalls ?? 0).toLocaleString()}
            </div>
          </div>
          <div className="rounded-md border border-border bg-surface px-2.5 py-2">
            <div className="flex items-center gap-1 text-[10.5px] text-on-surface-muted">
              <PhoneIncoming className="h-3 w-3 text-warning" />
              <span>Ringing</span>
            </div>
            <div className="mt-0.5 font-mono text-[15px] font-bold text-warning">
              {(snapshot?.ringingCalls ?? 0).toLocaleString()}
            </div>
          </div>
          <div className="rounded-md border border-border bg-surface px-2.5 py-2">
            <div className="flex items-center gap-1 text-[10.5px] text-on-surface-muted">
              <PhoneCall className="h-3 w-3 text-success" />
              <span>Connected</span>
            </div>
            <div className="mt-0.5 font-mono text-[15px] font-bold text-success">
              {(snapshot?.connectedCalls ?? 0).toLocaleString()}
            </div>
          </div>
          <div className="rounded-md border border-border bg-surface px-2.5 py-2">
            <div className="flex items-center gap-1 text-[10.5px] text-on-surface-muted">
              <Clock className="h-3 w-3 text-on-surface-variant" />
              <span>Waiting in Queue</span>
            </div>
            <div className="mt-0.5 font-mono text-[15px] font-bold text-on-surface">
              {(snapshot?.queuedCalls ?? 0).toLocaleString()}
            </div>
          </div>
          <div className="rounded-md border border-border bg-surface px-2.5 py-2">
            <div className="flex items-center gap-1 text-[10.5px] text-on-surface-muted">
              <ShieldCheck className="h-3 w-3 text-primary" />
              <span>Completed</span>
            </div>
            <div className="mt-0.5 font-mono text-[15px] font-bold text-on-surface">
              {(snapshot?.completedCalls ?? 0).toLocaleString()}
            </div>
          </div>
          <div className="rounded-md border border-border bg-surface px-2.5 py-2">
            <div className="flex items-center gap-1 text-[10.5px] text-on-surface-muted">
              <PhoneOff className="h-3 w-3 text-error" />
              <span>Failed</span>
            </div>
            <div className="mt-0.5 font-mono text-[15px] font-bold text-error">
              {(snapshot?.failedCalls ?? 0).toLocaleString()}
            </div>
          </div>
        </div>
      </div>

      {/* 9 Dashboard Campaign Capacity KPIs */}
      <div className="grid grid-cols-1 gap-2.5 min-[360px]:grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9">
        {[
          {
            label: 'Leads Uploaded Today',
            value: (snapshot?.leadsUploadedToday ?? 0).toLocaleString(),
            icon: Upload,
            tone: 'text-on-surface',
          },
          {
            label: 'Leads Across Campaigns',
            value: (snapshot?.totalLeadsAcrossCampaigns ?? 0).toLocaleString(),
            icon: Users,
            tone: 'text-on-surface',
          },
          {
            label: 'Max Simultaneous Calls',
            value: maxCap.toLocaleString(),
            icon: Layers,
            tone: 'text-primary',
          },
          {
            label: 'Currently Active Calls',
            value: activeCalls.toLocaleString(),
            icon: Activity,
            tone: activeCalls > 0 ? 'text-success' : 'text-on-surface',
          },
          {
            label: 'Available Call Slots',
            value: availableSlots.toLocaleString(),
            icon: ShieldCheck,
            tone: availableSlots === 0 && maxCap > 0 ? 'text-warning' : 'text-primary',
          },
          {
            label: 'Queued Leads',
            value: (snapshot?.queuedCalls ?? 0).toLocaleString(),
            icon: Clock,
            tone: 'text-on-surface',
          },
          {
            label: 'Calls Completed Today',
            value: (snapshot?.completedCallsToday ?? 0).toLocaleString(),
            icon: PhoneCall,
            tone: 'text-success',
          },
          {
            label: 'Avg Call Duration',
            value: formatDuration(snapshot?.averageCallDurationSeconds ?? 0),
            icon: Timer,
            tone: 'text-on-surface',
          },
          {
            label: 'Est. Completion Time',
            value: formatEstimatedTime(snapshot?.estimatedCompletionMinutes ?? null),
            icon: Clock,
            tone: 'text-primary',
          },
        ].map((metric) => {
          const IconComp = metric.icon;
          return (
            <div
              key={metric.label}
              className="flex min-w-0 flex-col justify-between rounded-lg border border-border bg-surface-elevated p-2.5"
            >
              <div className="flex items-start justify-between gap-1 text-on-surface-variant">
                <span className="break-words text-[10.5px] font-medium leading-tight">
                  {metric.label}
                </span>
                <IconComp className="h-3.5 w-3.5 shrink-0 text-on-surface-muted" />
              </div>
              <div className={`mt-2 truncate font-mono text-[17px] font-bold tabular-nums ${metric.tone}`}>
                {loading && !snapshot ? '—' : metric.value}
              </div>
            </div>
          );
        })}
      </div>

      {/* Calling Eligibility & Legal Window Visibility Strip */}
      {snapshot?.callingEligibility && (
        <div className="rounded-lg border border-border bg-surface-elevated p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-on-surface">Calling Eligibility &amp; Legal Windows</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                  !snapshot.callingEligibility.callingEnabled
                    ? 'bg-error-surface text-error'
                    : snapshot.callingEligibility.continuousExecution
                      ? 'bg-success-surface text-success'
                      : 'bg-surface border border-border text-on-surface-variant'
                }`}
              >
                {!snapshot.callingEligibility.callingEnabled
                  ? 'Calling Paused Globally'
                  : snapshot.callingEligibility.continuousExecution
                    ? 'Continuous 24/7 Execution (Legal Compliance Active)'
                    : 'Custom Office Hours Active'}
              </span>
            </div>
            <Link href="/settings?tab=working-hours" className="text-[11.5px] font-medium text-primary hover:underline">
              Configure Schedule →
            </Link>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="rounded-md border border-border bg-surface px-3 py-2">
              <div className="text-[10.5px] text-on-surface-muted">Eligible Leads Now</div>
              <div className="mt-0.5 font-mono text-[16px] font-bold text-success">
                {snapshot.callingEligibility.eligibleLeadsNow.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border border-border bg-surface px-3 py-2">
              <div className="text-[10.5px] text-on-surface-muted">Waiting for Legal Window</div>
              <div className="mt-0.5 font-mono text-[16px] font-bold text-warning">
                {snapshot.callingEligibility.waitingForWindowLeads.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border border-border bg-surface px-3 py-2">
              <div className="text-[10.5px] text-on-surface-muted">Blocked (DNC / Invalid)</div>
              <div className="mt-0.5 font-mono text-[16px] font-bold text-error">
                {snapshot.callingEligibility.blockedByDncOrRestrictions.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border border-border bg-surface px-3 py-2">
              <div className="text-[10.5px] text-on-surface-muted">Next Eligible Calling Time</div>
              <div className="mt-0.5 font-mono text-[12.5px] font-semibold text-primary truncate">
                {snapshot.callingEligibility.nextEligibleCallingTime
                  ? new Date(snapshot.callingEligibility.nextEligibleCallingTime).toLocaleString([], {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : snapshot.callingEligibility.eligibleLeadsNow > 0
                    ? 'Now'
                    : '—'}
              </div>
            </div>
          </div>

          {snapshot.callingEligibility.deferredOrBlockedLeads.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-border bg-surface">
              <table className="w-full text-left text-[11.5px]">
                <thead>
                  <tr className="border-b border-border bg-surface-elevated text-[10.5px] text-on-surface-variant">
                    <th className="px-2.5 py-1.5 font-medium">Lead</th>
                    <th className="px-2.5 py-1.5 font-medium">Campaign</th>
                    <th className="px-2.5 py-1.5 font-medium">Destination TZ</th>
                    <th className="px-2.5 py-1.5 font-medium">Status</th>
                    <th className="px-2.5 py-1.5 font-medium">Reason</th>
                    <th className="px-2.5 py-1.5 font-medium text-right">Next Eligible</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {snapshot.callingEligibility.deferredOrBlockedLeads.slice(0, 10).map((item) => (
                    <tr key={item.enrollmentId}>
                      <td className="px-2.5 py-1.5 font-medium text-on-surface">
                        {item.leadName}
                        {item.company ? <span className="text-on-surface-muted"> ({item.company})</span> : null}
                      </td>
                      <td className="px-2.5 py-1.5 text-on-surface-variant">{item.campaignName}</td>
                      <td className="px-2.5 py-1.5 font-mono text-[10.5px] text-on-surface-variant">
                        {item.resolvedTimezone} ({item.destinationCountry})
                      </td>
                      <td className="px-2.5 py-1.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            item.status === 'waiting_window'
                              ? 'bg-warning-surface text-warning'
                              : 'bg-error-surface text-error'
                          }`}
                        >
                          {item.status === 'waiting_window'
                            ? 'Waiting Window'
                            : item.status === 'dnc_blocked'
                              ? 'DNC Blocked'
                              : item.status === 'invalid_number'
                                ? 'Invalid Phone'
                                : 'Restricted'}
                        </span>
                      </td>
                      <td className="px-2.5 py-1.5 text-on-surface-variant max-w-xs truncate" title={item.reason}>
                        {item.reason}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono text-[10.5px] text-primary whitespace-nowrap">
                        {item.nextEligibleAt
                          ? new Date(item.nextEligibleAt).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Operational Email Queue & Performance Monitor */}
      {opHealth && (
        <div className="rounded-lg border border-border bg-surface-elevated/60 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-on-surface">
              <Activity className="h-3.5 w-3.5 text-primary" />
              <span>Operational Email Queue &amp; Worker Health</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                  opHealth.status === 'healthy'
                    ? 'bg-success-surface text-success'
                    : 'bg-warning-surface text-warning'
                }`}
              >
                {opHealth.status}
              </span>
            </div>
            <span className="font-mono text-[11px] text-on-surface-muted">
              DB Latency: {opHealth.performance.dbLatencyMs}ms · API: {opHealth.performance.endpointResponseMs}ms
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
            <div className="rounded-md border border-border bg-surface px-2.5 py-2">
              <div className="text-[10.5px] text-on-surface-muted">Email Queue Size</div>
              <div className="mt-0.5 font-mono text-[14px] font-bold text-primary">
                {opHealth.emailQueue.queueSize.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border border-border bg-surface px-2.5 py-2">
              <div className="text-[10.5px] text-on-surface-muted">Rate (Last Hour)</div>
              <div className="mt-0.5 font-mono text-[14px] font-bold text-on-surface">
                {opHealth.emailQueue.processingRatePerHour.toLocaleString()}/hr
              </div>
            </div>
            <div className="rounded-md border border-border bg-surface px-2.5 py-2">
              <div className="text-[10.5px] text-on-surface-muted">Avg Send Time</div>
              <div className="mt-0.5 font-mono text-[14px] font-bold text-on-surface">
                {opHealth.emailQueue.avgDeliveryProcessingMs > 0
                  ? `${opHealth.emailQueue.avgDeliveryProcessingMs}ms`
                  : '—'}
              </div>
            </div>
            <div className="rounded-md border border-border bg-surface px-2.5 py-2">
              <div className="text-[10.5px] text-on-surface-muted">Retry Backlog</div>
              <div className="mt-0.5 font-mono text-[14px] font-bold text-warning">
                {opHealth.emailQueue.retryBacklog.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border border-border bg-surface px-2.5 py-2">
              <div className="text-[10.5px] text-on-surface-muted">Failed Jobs</div>
              <div className="mt-0.5 font-mono text-[14px] font-bold text-error">
                {opHealth.emailQueue.failedJobs.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border border-border bg-surface px-2.5 py-2">
              <div className="text-[10.5px] text-on-surface-muted">Resend 429 Hits (24h)</div>
              <div className="mt-0.5 font-mono text-[14px] font-bold text-on-surface">
                {opHealth.emailQueue.resendRateLimitHits24h.toLocaleString()}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Multi-Campaign Shared Capacity Allocation Table */}
      {snapshot && snapshot.campaigns.length > 0 && (
        <div className="rounded-lg border border-border overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-elevated px-3.5 py-2 border-b border-border">
            <span className="text-xs font-semibold text-on-surface">
              Shared Concurrency Across Campaigns ({snapshot.activeCampaignsCount} running)
            </span>
            <Link href="/campaigns" className="text-[11.5px] font-medium text-primary hover:underline">
              Manage Campaigns →
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-surface text-[11px] text-on-surface-variant">
                  <th className="px-3 py-2 font-medium">Campaign</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium text-right">Active / Cap</th>
                  <th className="px-3 py-2 font-medium text-right">Ringing</th>
                  <th className="px-3 py-2 font-medium text-right">Connected</th>
                  <th className="px-3 py-2 font-medium text-right">Queued</th>
                  <th className="px-3 py-2 font-medium text-right">Completed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-surface">
                {snapshot.campaigns.slice(0, 8).map((c) => (
                  <tr key={c.campaignId} className="hover:bg-surface-elevated">
                    <td className="px-3 py-2 font-medium text-on-surface">
                      <Link href={`/campaigns/${c.campaignId}`} className="hover:text-primary hover:underline">
                        {c.campaignName}
                      </Link>
                    </td>
                    <td className="px-3 py-2 capitalize text-on-surface-variant">{c.status}</td>
                    <td className="px-3 py-2 text-right font-mono font-semibold text-primary">
                      {c.activeCalls} / {c.concurrencyLimit}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-warning">{c.ringingCalls}</td>
                    <td className="px-3 py-2 text-right font-mono text-success">{c.connectedCalls}</td>
                    <td className="px-3 py-2 text-right font-mono text-on-surface">{c.queuedLeads}</td>
                    <td className="px-3 py-2 text-right font-mono text-on-surface-variant">
                      {c.completedLeads} / {c.totalLeads}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
