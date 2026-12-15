'use client';

import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Play,
  Pause,
  RotateCcw,
  XCircle,
  RefreshCw,
  PhoneCall,
  Mail,
  Users,
  CheckCircle2,
  AlertCircle,
  Clock,
  Search,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { PageShell } from '@/components/ui/page-shell';
import { authenticatedFetch } from '@/lib/api/client';
import type { Campaign } from '@/types';

interface CampaignEmailDeliveryStats {
  totalAssignedLeads: number;
  validEmailAddresses: number;
  queued: number;
  processing: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  failed: number;
  awaitingRetry: number;
  skippedOrSuppressed: number;
  remaining: number;
  emailComplete: boolean;
}

interface CampaignWithStats extends Campaign {
  emailDeliveryStats?: CampaignEmailDeliveryStats;
}

interface CampaignLeadRow {
  id: string;
  leadId: string;
  state: string;
  callingStatus?: string;
  retryStatus?: string | null;
  attemptCount: number;
  maxAttempts?: number;
  attemptLabel?: string;
  outcome?: string | null;
  qualificationOutcome?: string | null;
  lastAttemptAt?: string | null;
  nextAttemptAt?: string | null;
  lastError?: string | null;
  emailStatus?: string | null;
  emailSubject?: string | null;
  emailSentAt?: string | null;
  emailDeliveredAt?: string | null;
  emailOpenedAt?: string | null;
  emailClickedAt?: string | null;
  emailBouncedAt?: string | null;
  emailLastError?: string | null;
  emailAttempts?: number;
  emailResendId?: string | null;
  emailAutomationEventId?: string | null;
  lead: {
    id: string;
    fullName: string;
    phone: string;
    companyName: string;
    email?: string | null;
    status?: string;
  };
}

interface HistoryEvent {
  id: string;
  type: 'lifecycle' | 'call' | 'email';
  title: string;
  description: string;
  status?: string;
  timestamp: string;
}

const EMAIL_STATUS_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'queued', label: 'Queued' },
  { key: 'processing', label: 'Processing' },
  { key: 'sent', label: 'Sent' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'opened', label: 'Opened' },
  { key: 'clicked', label: 'Clicked' },
  { key: 'retrying', label: 'Awaiting Retry' },
  { key: 'failed', label: 'Failed' },
  { key: 'bounced', label: 'Bounced' },
  { key: 'skipped', label: 'Skipped' },
] as const;

const PAGE_SIZE = 50;

export default function CampaignDetailPage() {
  const params = useParams();
  const campaignId = String(params?.id || '');

  const [campaign, setCampaign] = useState<CampaignWithStats | null>(null);
  const [emailStats, setEmailStats] = useState<CampaignEmailDeliveryStats | null>(null);
  const [leads, setLeads] = useState<CampaignLeadRow[]>([]);
  const [totalLeadCount, setTotalLeadCount] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [emailStatusFilter, setEmailStatusFilter] = useState<string>('all');

  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [activeTab, setActiveTab] = useState<'leads' | 'history'>('leads');
  const [loading, setLoading] = useState(true);
  const [tableLoading, setTableLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const inFlightRef = useRef(false);

  // Debounce search input (280ms) for smooth responsiveness on 1,000-5,000+ lead campaigns
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 280);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadCampaignAndLeads = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!campaignId || inFlightRef.current) return;
      inFlightRef.current = true;
      if (!opts?.silent) {
        if (!campaign) setLoading(true);
        else setTableLoading(true);
      }
      try {
        const qs = new URLSearchParams({
          page: String(page),
          limit: String(PAGE_SIZE),
        });
        if (debouncedSearch) qs.set('search', debouncedSearch);
        if (emailStatusFilter !== 'all') qs.set('emailStatus', emailStatusFilter);

        const [campRes, leadsRes] = await Promise.all([
          authenticatedFetch(`/api/campaigns/${campaignId}`, { cache: 'no-store' }),
          authenticatedFetch(`/api/campaigns/${campaignId}/leads?${qs.toString()}`, { cache: 'no-store' }),
        ]);
        const [campJson, leadsJson] = await Promise.all([campRes.json(), leadsRes.json()]);

        if (campJson.success && campJson.data) {
          setCampaign(campJson.data);
          if (campJson.data.emailDeliveryStats) {
            setEmailStats(campJson.data.emailDeliveryStats);
          }
        }
        if (leadsJson.success && Array.isArray(leadsJson.data)) {
          setLeads(leadsJson.data);
          setTotalLeadCount(Number(leadsJson.totalCount ?? leadsJson.data.length));
          setTotalPages(Math.max(1, Number(leadsJson.totalPages ?? 1)));
          if (leadsJson.emailDeliveryStats) {
            setEmailStats(leadsJson.emailDeliveryStats);
          }
        }
      } catch (err) {
        setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Failed to load campaign details.' });
      } finally {
        inFlightRef.current = false;
        setLoading(false);
        setTableLoading(false);
      }
    },
    [campaignId, page, debouncedSearch, emailStatusFilter, campaign]
  );

  // Lazy-load execution history only when the History tab is opened
  const loadHistory = useCallback(async () => {
    if (!campaignId) return;
    setHistoryLoading(true);
    try {
      const res = await authenticatedFetch(`/api/campaigns/${campaignId}/history`, { cache: 'no-store' });
      const json = await res.json();
      if (json.success && Array.isArray(json.data?.events)) {
        setHistory(json.data.events);
        setHistoryLoaded(true);
      }
    } catch {
      // Non-fatal
    } finally {
      setHistoryLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    loadCampaignAndLeads();
  }, [campaignId, page, debouncedSearch, emailStatusFilter]);

  // Live auto-refresh without manual page reload while campaign is running or emails are queued/processing/retrying
  const shouldAutoRefresh = Boolean(
    campaign?.status === 'running' || (emailStats && emailStats.remaining > 0)
  );
  useEffect(() => {
    if (!shouldAutoRefresh) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadCampaignAndLeads({ silent: true });
      }
    }, 5000);
    return () => window.clearInterval(interval);
  }, [shouldAutoRefresh, loadCampaignAndLeads]);

  useEffect(() => {
    if (activeTab === 'history' && !historyLoaded) {
      loadHistory();
    }
  }, [activeTab, historyLoaded, loadHistory]);

  const handleRefreshAll = async () => {
    await loadCampaignAndLeads();
    if (activeTab === 'history' || historyLoaded) {
      await loadHistory();
    }
  };

  const runCampaignAction = async (action: 'start' | 'pause' | 'resume' | 'cancel' | 'retry_failed') => {
    if (!campaign) return;
    setBusyAction(action);
    setNotice(null);
    try {
      const endpoint =
        action === 'retry_failed'
          ? `/api/email/campaigns/${campaign.id}/actions`
          : `/api/campaigns/${campaign.id}/actions`;
      const res = await authenticatedFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!json.success) {
        setNotice({ type: 'error', text: json.error || `Failed to ${action} campaign.` });
        return;
      }
      const successMsg =
        action === 'retry_failed'
          ? `Re-queued ${json.data?.requeued ?? 0} failed/retrying email(s) without resending delivered emails.`
          : json.warning || `Campaign ${action.replace('_', ' ')} completed.`;
      setNotice({ type: 'success', text: successMsg });
      await loadCampaignAndLeads();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  if (loading && !campaign) {
    return (
      <PageShell wide>
        <div className="space-y-4 animate-pulse">
          <div className="h-16 rounded-xl border border-border bg-surface" />
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="h-24 rounded-xl border border-border bg-surface" />
            ))}
          </div>
          <div className="h-64 rounded-xl border border-border bg-surface" />
        </div>
      </PageShell>
    );
  }

  if (!campaign) {
    return (
      <PageShell wide>
        <div className="rounded-xl border border-error/30 bg-error-surface p-8 text-center space-y-3">
          <p className="text-sm font-semibold text-error">Campaign not found.</p>
          <Link href="/campaigns" className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Campaigns
          </Link>
        </div>
      </PageShell>
    );
  }

  const campType = campaign.campaignType || 'calling';
  const showCalling = campType === 'calling' || campType === 'combined';
  const showEmail = campType === 'email' || campType === 'combined' || campaign.emailFollowupEnabled;

  const stats: CampaignEmailDeliveryStats = emailStats ?? {
    totalAssignedLeads: campaign.leadCount ?? 0,
    validEmailAddresses: campaign.leadCount ?? 0,
    queued: campaign.emailsQueued ?? 0,
    processing: 0,
    sent: campaign.emailsSent ?? 0,
    delivered: campaign.emailsDelivered ?? 0,
    opened: campaign.emailsOpened ?? 0,
    clicked: campaign.emailsClicked ?? 0,
    bounced: campaign.emailsBounced ?? 0,
    failed: campaign.emailsFailed ?? 0,
    awaitingRetry: 0,
    skippedOrSuppressed: campaign.emailsSuppressed ?? 0,
    remaining: campaign.emailsQueued ?? 0,
    emailComplete: (campaign.emailsQueued ?? 0) === 0 && (campaign.leadCount ?? 0) > 0,
  };

  const canRetryFailed = showEmail && (stats.failed > 0 || stats.awaitingRetry > 0);

  return (
    <PageShell wide>
      <div className="space-y-5">
        {/* Top Bar */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
          <div className="space-y-1">
            <Link
              href="/campaigns"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-on-surface-variant hover:text-primary"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back to Campaigns
            </Link>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold text-on-surface">{campaign.name}</h1>
              <span className="rounded bg-primary/15 px-2.5 py-0.5 text-[11px] font-semibold text-primary uppercase">
                {campType === 'email' ? 'Email Campaign' : campType === 'combined' ? 'Combined Calling + Email' : 'AI Calling Campaign'}
              </span>
              <span className="rounded border border-border bg-surface-elevated px-2.5 py-0.5 text-[11px] font-semibold text-on-surface uppercase">
                {campaign.status}
              </span>
              {showEmail && (
                <span
                  className={`rounded px-2.5 py-0.5 text-[11px] font-semibold uppercase ${
                    stats.emailComplete
                      ? 'bg-success-surface text-success border border-success/30'
                      : stats.remaining > 0
                        ? 'bg-primary/15 text-primary border border-primary/30'
                        : 'bg-surface-secondary text-on-surface-muted border border-border'
                  }`}
                >
                  {stats.emailComplete
                    ? 'Email Delivery Complete'
                    : stats.remaining > 0
                      ? `Email Queue Active · ${stats.remaining} Remaining`
                      : 'Email Pending'}
                </span>
              )}
            </div>
            {campaign.description && (
              <p className="text-xs text-on-surface-variant">{campaign.description}</p>
            )}
            <div className="text-[11px] text-on-surface-muted font-mono">
              ID: {campaign.id} · Created: {campaign.createdAt ? new Date(campaign.createdAt).toLocaleString() : '—'}
              {campaign.emailSenderAddress && ` · Sender: ${campaign.emailSenderName || 'RM GROUP'} <${campaign.emailSenderAddress}>`}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRefreshAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-elevated"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${tableLoading ? 'animate-spin' : ''}`} /> Refresh
            </button>
            {(campaign.status === 'draft' || campaign.status === 'scheduled') && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runCampaignAction('start')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-on-primary hover:bg-primary/90 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" /> Launch Campaign
              </button>
            )}
            {campaign.status === 'running' && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runCampaignAction('pause')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-warning/40 bg-warning-surface px-3 py-1.5 text-xs font-semibold text-warning disabled:opacity-50"
              >
                <Pause className="h-3.5 w-3.5" /> Pause
              </button>
            )}
            {campaign.status === 'paused' && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runCampaignAction('resume')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-on-primary hover:bg-primary/90 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" /> Resume
              </button>
            )}
            {canRetryFailed && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runCampaignAction('retry_failed')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-secondary disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Retry Failed Emails ({stats.failed + stats.awaitingRetry})
              </button>
            )}
            {['running', 'paused', 'scheduled'].includes(campaign.status) && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runCampaignAction('cancel')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-error/30 bg-error-surface px-3 py-1.5 text-xs font-medium text-error disabled:opacity-50"
              >
                <XCircle className="h-3.5 w-3.5" /> Cancel
              </button>
            )}
          </div>
        </div>

        {notice && (
          <div
            className={`flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
              notice.type === 'success'
                ? 'border-success/30 bg-success-surface text-success'
                : 'border-error/30 bg-error-surface text-error'
            }`}
          >
            {notice.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        {/* Calling Summary Row (when calling or combined) */}
        {showCalling && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-border bg-surface p-3.5">
              <div className="text-[11px] uppercase text-on-surface-variant flex items-center gap-1">
                <Users className="h-3.5 w-3.5" /> Total Leads
              </div>
              <div className="mt-1 text-2xl font-bold font-mono text-on-surface">{campaign.leadCount}</div>
              <div className="text-[11px] text-on-surface-muted">{campaign.progressPercent}% calling progress</div>
            </div>
            <div className="rounded-xl border border-border bg-surface p-3.5">
              <div className="text-[11px] uppercase text-on-surface-variant flex items-center gap-1">
                <PhoneCall className="h-3.5 w-3.5" /> Calls Connected
              </div>
              <div className="mt-1 text-2xl font-bold font-mono text-primary">{campaign.connectedLeads}</div>
              <div className="text-[11px] text-on-surface-muted">{campaign.attemptedLeads} attempted</div>
            </div>
            <div className="rounded-xl border border-border bg-surface p-3.5">
              <div className="text-[11px] uppercase text-on-surface-variant">Qualified</div>
              <div className="mt-1 text-2xl font-bold font-mono text-success">{campaign.qualifiedLeads}</div>
              <div className="text-[11px] text-on-surface-muted">Verified supplier opportunities</div>
            </div>
            <div className="rounded-xl border border-border bg-surface p-3.5">
              <div className="text-[11px] uppercase text-on-surface-variant">Failed / No Answer</div>
              <div className="mt-1 text-2xl font-bold font-mono text-warning">{campaign.failedLeads}</div>
              <div className="text-[11px] text-on-surface-muted">Auto-retried up to 3 attempts</div>
            </div>
          </div>
        )}

        {/* 12-Metric Campaign Email Delivery Dashboard */}
        {showEmail && (
          <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-primary" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-on-surface">
                  Campaign Email Delivery Dashboard
                </h2>
              </div>
              <div className="text-[11px] text-on-surface-muted">
                Campaign-isolated delivery · Never marks delivered until Resend confirms
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Total Assigned Leads</div>
                <div className="mt-1 text-xl font-bold font-mono text-on-surface">{stats.totalAssignedLeads}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Valid Email Addresses</div>
                <div className="mt-1 text-xl font-bold font-mono text-on-surface">{stats.validEmailAddresses}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Emails Queued</div>
                <div className="mt-1 text-xl font-bold font-mono text-primary">{stats.queued}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Emails Processing</div>
                <div className="mt-1 text-xl font-bold font-mono text-primary">{stats.processing}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Emails Sent</div>
                <div className="mt-1 text-xl font-bold font-mono text-primary">{stats.sent}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Emails Delivered</div>
                <div className="mt-1 text-xl font-bold font-mono text-success">{stats.delivered}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Emails Opened</div>
                <div className="mt-1 text-xl font-bold font-mono text-success">{stats.opened}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Emails Clicked</div>
                <div className="mt-1 text-xl font-bold font-mono text-success">{stats.clicked}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Emails Bounced</div>
                <div className="mt-1 text-xl font-bold font-mono text-error">{stats.bounced}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Emails Failed</div>
                <div className="mt-1 text-xl font-bold font-mono text-error">{stats.failed}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Awaiting Retry</div>
                <div className="mt-1 text-xl font-bold font-mono text-warning">{stats.awaitingRetry}</div>
              </div>
              <div className="rounded-lg border border-border bg-surface-elevated/60 p-3">
                <div className="text-[10.5px] uppercase text-on-surface-variant">Remaining Emails</div>
                <div className="mt-1 text-xl font-bold font-mono text-on-surface">{stats.remaining}</div>
              </div>
            </div>
          </div>
        )}

        {/* Tab Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('leads')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold ${
                activeTab === 'leads'
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface border border-border text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Recipient Tracking ({totalLeadCount})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold ${
                activeTab === 'history'
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface border border-border text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Execution History {historyLoaded ? `(${history.length})` : ''}
            </button>
          </div>

          {activeTab === 'leads' && (
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-on-surface-muted" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search lead, company, email..."
                className="w-full rounded-lg border border-border bg-surface py-1.5 pl-8 pr-3 text-xs text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none"
              />
            </div>
          )}
        </div>

        {/* Email Status Filter Pills */}
        {activeTab === 'leads' && showEmail && (
          <div className="flex flex-wrap items-center gap-1.5">
            {EMAIL_STATUS_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => {
                  setEmailStatusFilter(f.key);
                  setPage(1);
                }}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  emailStatusFilter === f.key
                    ? 'bg-primary text-on-primary'
                    : 'border border-border bg-surface text-on-surface-variant hover:text-on-surface'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}

        {/* Paginated Recipient-Level Calling & Email Delivery Table */}
        {activeTab === 'leads' && (
          <div className="rounded-xl border border-border bg-surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs min-w-[1040px]">
                <thead>
                  <tr className="border-b border-border bg-surface-elevated text-[11px] uppercase tracking-wider text-on-surface-variant">
                    <th className="py-3 px-4">Lead</th>
                    <th className="py-3 px-3">Phone</th>
                    <th className="py-3 px-3">Email</th>
                    {showCalling && <th className="py-3 px-3">Call Attempts</th>}
                    {showCalling && <th className="py-3 px-3">Call Outcome</th>}
                    {showCalling && <th className="py-3 px-3">Calling Status</th>}
                    <th className="py-3 px-3">Email Status</th>
                    <th className="py-3 px-3">Last Attempt / Delivery</th>
                    <th className="py-3 px-3">Failure / Skip Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {tableLoading && leads.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-on-surface-variant">
                        Loading recipient delivery records...
                      </td>
                    </tr>
                  ) : leads.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-on-surface-variant">
                        No recipients match the current filter.
                      </td>
                    </tr>
                  ) : (
                    leads.map((row) => {
                      const maxAtt = row.maxAttempts ?? 3;
                      const attemptText =
                        row.attemptLabel ||
                        (row.attemptCount > 0 ? `Attempt ${Math.min(row.attemptCount, maxAtt)} of ${maxAtt}` : `0 of ${maxAtt}`);
                      const callStatusKey = row.callingStatus || row.state || 'pending';
                      const emailStatusKey = row.emailStatus || 'pending';
                      const latestEmailTimestamp =
                        row.emailClickedAt ||
                        row.emailOpenedAt ||
                        row.emailDeliveredAt ||
                        row.emailBouncedAt ||
                        row.emailSentAt;
                      return (
                        <tr key={row.id} className="hover:bg-surface-elevated/50">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-on-surface">{row.lead.fullName}</div>
                            <div className="text-[11px] text-on-surface-variant">{row.lead.companyName}</div>
                          </td>
                          <td className="py-3 px-3 font-mono text-[11.5px] text-on-surface">
                            {row.lead.phone || '—'}
                          </td>
                          <td className="py-3 px-3 text-[11.5px] text-on-surface-variant">
                            {row.lead.email || <span className="italic text-on-surface-muted">No email</span>}
                          </td>
                          {showCalling && (
                            <td className="py-3 px-3 font-mono text-[11.5px] text-on-surface whitespace-nowrap">
                              {attemptText}
                            </td>
                          )}
                          {showCalling && (
                            <td className="py-3 px-3">
                              <div className="font-medium text-on-surface uppercase text-[11px]">
                                {(row.qualificationOutcome || row.outcome || '—').replace(/_/g, ' ')}
                              </div>
                            </td>
                          )}
                          {showCalling && (
                            <td className="py-3 px-3">
                              <span
                                className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium capitalize ${
                                  callStatusKey === 'exhausted'
                                    ? 'bg-warning-surface text-warning border-warning/30'
                                    : callStatusKey === 'qualified'
                                      ? 'bg-success-surface text-success border-success/30'
                                      : callStatusKey === 'answered_no_details'
                                        ? 'bg-primary/15 text-primary border-primary/30'
                                        : callStatusKey === 'blocked' || callStatusKey === 'failed'
                                          ? 'bg-error-surface text-error border-error/30'
                                          : 'bg-surface-elevated border-border text-on-surface'
                                }`}
                              >
                                {callStatusKey === 'exhausted'
                                  ? 'Calling Exhausted'
                                  : callStatusKey === 'answered_no_details'
                                    ? 'Answered (No Details)'
                                    : callStatusKey.replace(/_/g, ' ')}
                              </span>
                            </td>
                          )}
                          <td className="py-3 px-3">
                            <span
                              className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-semibold capitalize ${
                                ['delivered', 'opened', 'clicked'].includes(emailStatusKey)
                                  ? 'bg-success-surface text-success'
                                  : ['sent', 'queued', 'sending', 'processing'].includes(emailStatusKey)
                                    ? 'bg-primary/15 text-primary'
                                    : ['failed', 'bounced', 'complained'].includes(emailStatusKey)
                                      ? 'bg-error-surface text-error'
                                      : ['retry', 'retrying', 'skipped_no_email', 'skipped', 'suppressed'].includes(emailStatusKey)
                                        ? 'bg-warning-surface text-warning'
                                        : 'bg-surface-secondary text-on-surface-muted'
                              }`}
                            >
                              {emailStatusKey === 'skipped_no_email'
                                ? 'Skipped (No Email)'
                                : emailStatusKey === 'retrying' || emailStatusKey === 'retry'
                                  ? 'Awaiting Retry'
                                  : emailStatusKey.replace(/_/g, ' ')}
                            </span>
                            {(row.emailAttempts ?? 0) > 0 && (
                              <div className="mt-0.5 text-[10.5px] font-mono text-on-surface-muted">
                                Attempts: {row.emailAttempts}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-[11px] text-on-surface-muted whitespace-nowrap">
                            {latestEmailTimestamp ? new Date(latestEmailTimestamp).toLocaleString() : '—'}
                            {row.emailSubject && (
                              <div className="text-[10.5px] text-on-surface truncate max-w-[200px]" title={row.emailSubject}>
                                {row.emailSubject}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-[11px] max-w-[240px]">
                            {row.emailLastError ? (
                              <span className="text-error line-clamp-2" title={row.emailLastError}>
                                {row.emailLastError}
                              </span>
                            ) : row.lastError ? (
                              <span className="text-on-surface-variant line-clamp-2" title={row.lastError}>
                                {row.lastError}
                              </span>
                            ) : (
                              <span className="text-on-surface-muted">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface-elevated/40 px-4 py-2.5 text-xs text-on-surface-variant">
              <div>
                Showing {leads.length === 0 ? 0 : (page - 1) * PAGE_SIZE + 1}–
                {Math.min(page * PAGE_SIZE, totalLeadCount)} of {totalLeadCount} recipients
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1 || tableLoading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium text-on-surface hover:bg-surface-elevated disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> Prev
                </button>
                <span className="font-mono text-[11px]">
                  Page {page} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages || tableLoading}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium text-on-surface hover:bg-surface-elevated disabled:opacity-40"
                >
                  Next <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Lazy-Loaded Campaign Execution History */}
        {activeTab === 'history' && (
          <div className="rounded-xl border border-border bg-surface divide-y divide-border">
            {historyLoading ? (
              <div className="p-8 text-center text-xs text-on-surface-variant">Loading execution history...</div>
            ) : history.length === 0 ? (
              <div className="p-8 text-center text-xs text-on-surface-variant">
                No execution events recorded yet.
              </div>
            ) : (
              history.map((evt) => (
                <div key={evt.id} className="flex items-start justify-between gap-4 px-4 py-3 text-xs">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <span
                      className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${
                        evt.type === 'call'
                          ? 'bg-primary/15 text-primary'
                          : evt.type === 'email'
                            ? 'bg-success-surface text-success'
                            : 'bg-surface-elevated text-on-surface-variant'
                      }`}
                    >
                      {evt.type === 'call' ? (
                        <PhoneCall className="h-3.5 w-3.5" />
                      ) : evt.type === 'email' ? (
                        <Mail className="h-3.5 w-3.5" />
                      ) : (
                        <Clock className="h-3.5 w-3.5" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="font-semibold text-on-surface">{evt.title}</div>
                      <div className="text-[11.5px] text-on-surface-variant">{evt.description}</div>
                    </div>
                  </div>
                  <div className="shrink-0 text-[11px] font-mono text-on-surface-muted">
                    {new Date(evt.timestamp).toLocaleString()}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </PageShell>
  );
}
