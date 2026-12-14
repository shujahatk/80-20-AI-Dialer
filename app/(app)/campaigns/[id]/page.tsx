'use client';

import React, { useEffect, useState, useCallback } from 'react';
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
} from 'lucide-react';
import { PageShell } from '@/components/ui/page-shell';
import { authenticatedFetch } from '@/lib/api/client';
import type { Campaign } from '@/types';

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

export default function CampaignDetailPage() {
  const params = useParams();
  const campaignId = String(params?.id || '');

  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [leads, setLeads] = useState<CampaignLeadRow[]>([]);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [activeTab, setActiveTab] = useState<'leads' | 'history'>('leads');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadAll = useCallback(async () => {
    if (!campaignId) return;
    setLoading(true);
    try {
      const [campRes, leadsRes, histRes] = await Promise.all([
        authenticatedFetch(`/api/campaigns/${campaignId}`, { cache: 'no-store' }),
        authenticatedFetch(`/api/campaigns/${campaignId}/leads?limit=200`, { cache: 'no-store' }),
        authenticatedFetch(`/api/campaigns/${campaignId}/history`, { cache: 'no-store' }),
      ]);
      const [campJson, leadsJson, histJson] = await Promise.all([
        campRes.json(),
        leadsRes.json(),
        histRes.json(),
      ]);

      if (campJson.success && campJson.data) setCampaign(campJson.data);
      if (leadsJson.success && Array.isArray(leadsJson.data)) setLeads(leadsJson.data);
      if (histJson.success && Array.isArray(histJson.data?.events)) setHistory(histJson.data.events);
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Failed to load campaign details.' });
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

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
      setNotice({ type: 'success', text: json.warning || `Campaign ${action.replace('_', ' ')} completed.` });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  if (loading && !campaign) {
    return (
      <PageShell wide>
        <div className="rounded-xl border border-border bg-surface p-12 text-center text-sm text-on-surface-variant">
          Loading campaign workspace...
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
  const emailFailedTotal = (campaign.emailsFailed ?? 0) + (campaign.emailsBounced ?? 0);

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
            </div>
            {campaign.description && (
              <p className="text-xs text-on-surface-variant">{campaign.description}</p>
            )}
            <div className="text-[11px] text-on-surface-muted font-mono">
              ID: {campaign.id} · Created: {campaign.createdAt ? new Date(campaign.createdAt).toLocaleString() : '—'}
              {campaign.emailSenderAddress && ` · Sender: ${campaign.emailSenderName || 'RM Group'} <${campaign.emailSenderAddress}>`}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-elevated"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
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
            {showEmail && emailFailedTotal > 0 && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runCampaignAction('retry_failed')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-secondary disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Retry Failed Emails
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

        {/* Metrics Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
          <div className="rounded-xl border border-border bg-surface p-3.5">
            <div className="text-[11px] uppercase text-on-surface-variant flex items-center gap-1">
              <Users className="h-3.5 w-3.5" /> Total Leads
            </div>
            <div className="mt-1 text-2xl font-bold font-mono text-on-surface">{campaign.leadCount}</div>
            <div className="text-[11px] text-on-surface-muted">{campaign.progressPercent}% complete</div>
          </div>

          {showCalling && (
            <>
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
                <div className="text-[11px] text-on-surface-muted">{campaign.failedLeads} failed / no answer</div>
              </div>
            </>
          )}

          {showEmail && (
            <>
              <div className="rounded-xl border border-border bg-surface p-3.5">
                <div className="text-[11px] uppercase text-on-surface-variant flex items-center gap-1">
                  <Mail className="h-3.5 w-3.5" /> Emails Sent
                </div>
                <div className="mt-1 text-2xl font-bold font-mono text-primary">{campaign.emailsSent ?? 0}</div>
                <div className="text-[11px] text-on-surface-muted">{campaign.emailsQueued ?? 0} queued</div>
              </div>
              <div className="rounded-xl border border-border bg-surface p-3.5">
                <div className="text-[11px] uppercase text-on-surface-variant">Delivered / Opened</div>
                <div className="mt-1 text-2xl font-bold font-mono text-success">
                  {campaign.emailsDelivered ?? 0} / {campaign.emailsOpened ?? 0}
                </div>
                <div className="text-[11px] text-on-surface-muted">{campaign.emailsClicked ?? 0} clicked</div>
              </div>
              <div className="rounded-xl border border-border bg-surface p-3.5">
                <div className="text-[11px] uppercase text-on-surface-variant">Failed / Bounced</div>
                <div className="mt-1 text-2xl font-bold font-mono text-error">{emailFailedTotal}</div>
                <div className="text-[11px] text-on-surface-muted">{campaign.emailsSuppressed ?? 0} suppressed</div>
              </div>
            </>
          )}
        </div>

        {/* Tab Switcher */}
        <div className="flex items-center gap-2 border-b border-border pb-2">
          <button
            type="button"
            onClick={() => setActiveTab('leads')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold ${
              activeTab === 'leads'
                ? 'bg-primary text-on-primary'
                : 'bg-surface border border-border text-on-surface-variant hover:text-on-surface'
            }`}
          >
            Lead Tracking ({leads.length})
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
            Execution History ({history.length})
          </button>
        </div>

        {/* Lead-Level Independent Calling & Email Tracking Table */}
        {activeTab === 'leads' && (
          <div className="rounded-xl border border-border bg-surface overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[1040px]">
              <thead>
                <tr className="border-b border-border bg-surface-elevated text-[11px] uppercase tracking-wider text-on-surface-variant">
                  <th className="py-3 px-4">Lead</th>
                  <th className="py-3 px-3">Phone</th>
                  <th className="py-3 px-3">Email</th>
                  {showCalling && <th className="py-3 px-3">Attempts</th>}
                  {showCalling && <th className="py-3 px-3">Last Outcome</th>}
                  {showCalling && <th className="py-3 px-3">Next Retry</th>}
                  {showCalling && <th className="py-3 px-3">Calling Status</th>}
                  <th className="py-3 px-3">Email Status</th>
                  <th className="py-3 px-3">Email Sent</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {leads.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-on-surface-variant">
                      No leads enrolled in this campaign.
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
                          <td className="py-3 px-3 text-[11px] text-on-surface-variant whitespace-nowrap">
                            {row.retryStatus === 'exhausted' || callStatusKey === 'exhausted' ? (
                              <span className="font-semibold text-warning">Exhausted</span>
                            ) : row.nextAttemptAt ? (
                              new Date(row.nextAttemptAt).toLocaleString()
                            ) : (
                              '—'
                            )}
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
                            {row.lastError && (
                              <div className="mt-1 text-[10.5px] text-error max-w-[200px] truncate" title={row.lastError}>
                                {row.lastError}
                              </div>
                            )}
                          </td>
                        )}
                        <td className="py-3 px-3">
                          <span
                            className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-semibold capitalize ${
                              ['delivered', 'opened', 'clicked'].includes(emailStatusKey)
                                ? 'bg-success-surface text-success'
                                : ['sent', 'queued', 'sending'].includes(emailStatusKey)
                                  ? 'bg-primary/15 text-primary'
                                  : ['failed', 'bounced', 'complained'].includes(emailStatusKey)
                                    ? 'bg-error-surface text-error'
                                    : emailStatusKey === 'skipped_no_email'
                                      ? 'bg-warning-surface text-warning'
                                      : 'bg-surface-secondary text-on-surface-muted'
                            }`}
                          >
                            {emailStatusKey === 'skipped_no_email'
                              ? 'Skipped (No Email)'
                              : emailStatusKey.replace(/_/g, ' ')}
                          </span>
                          {row.emailLastError && (
                            <div className="mt-1 text-[10.5px] text-error max-w-[220px] truncate" title={row.emailLastError}>
                              {row.emailLastError}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-[11px] text-on-surface-muted whitespace-nowrap">
                          {row.emailSentAt ? new Date(row.emailSentAt).toLocaleString() : '—'}
                          {row.emailSubject && (
                            <div className="text-[10.5px] text-on-surface truncate max-w-[200px]" title={row.emailSubject}>
                              {row.emailSubject}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Campaign Execution History */}
        {activeTab === 'history' && (
          <div className="rounded-xl border border-border bg-surface divide-y divide-border">
            {history.length === 0 ? (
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
