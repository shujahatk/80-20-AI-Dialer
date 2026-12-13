'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import {
  Mail,
  Play,
  Pause,
  RotateCcw,
  Plus,
  ExternalLink,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  XCircle,
} from 'lucide-react';
import { authenticatedFetch } from '@/lib/api/client';
import type { Campaign } from '@/types';

export function EmailCampaignsTab({
  onCreateEmailCampaign,
}: {
  onCreateEmailCampaign: () => void;
}) {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadCampaigns = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authenticatedFetch('/api/campaigns?status=all&limit=100', { cache: 'no-store' });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        const emailRelated = json.data.filter(
          (c: Campaign) =>
            c.status !== 'archived' &&
            (c.campaignType === 'email' || c.campaignType === 'combined' || c.emailFollowupEnabled)
        );
        setCampaigns(emailRelated);
      }
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Failed to load email campaigns.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCampaigns();
  }, [loadCampaigns]);

  const runAction = async (
    campaignId: string,
    action: 'launch' | 'pause' | 'resume' | 'cancel' | 'retry_failed'
  ) => {
    setBusyId(campaignId);
    setNotice(null);
    try {
      const res = await authenticatedFetch(`/api/email/campaigns/${campaignId}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!json.success) {
        setNotice({ type: 'error', text: json.error || `Failed to ${action} email campaign.` });
        return;
      }
      const sentCount = json.data?.sent ?? json.data?.batch?.sent;
      setNotice({
        type: 'success',
        text:
          typeof sentCount === 'number'
            ? `Action "${action}" completed — ${sentCount} email(s) sent via Resend.`
            : `Email campaign ${action}ed successfully.`,
      });
      await loadCampaigns();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4">
        <div>
          <h2 className="text-sm font-semibold text-on-surface">Email & Combined Campaigns</h2>
          <p className="text-xs text-on-surface-variant">
            Every lead receives an individualized email through Resend with full delivery, open, click, and bounce tracking.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadCampaigns}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-secondary"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={onCreateEmailCampaign}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-on-primary hover:bg-primary/90"
          >
            <Plus className="h-3.5 w-3.5" />
            New Email Campaign
          </button>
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

      {loading ? (
        <div className="rounded-xl border border-border bg-surface p-8 text-center text-xs text-on-surface-variant">
          Loading email campaigns...
        </div>
      ) : campaigns.length === 0 ? (
        <div className="rounded-xl border border-border bg-surface p-10 text-center space-y-2">
          <Mail className="h-8 w-8 text-primary mx-auto opacity-80" />
          <p className="text-sm font-semibold text-on-surface">No Email Campaigns Yet</p>
          <p className="text-xs text-on-surface-variant">
            Create an Email Campaign or Combined Calling + Email Campaign to send personalized emails to selected leads.
          </p>
          <button
            type="button"
            onClick={onCreateEmailCampaign}
            className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-on-primary hover:bg-primary/90"
          >
            <Plus className="h-3.5 w-3.5" />
            Create Email Campaign
          </button>
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-surface overflow-x-auto">
          <table className="w-full text-left text-xs min-w-[820px]">
            <thead>
              <tr className="border-b border-border bg-surface-elevated text-[11px] uppercase tracking-wider text-on-surface-variant">
                <th className="py-3 px-4">Campaign</th>
                <th className="py-3 px-3">Type</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-3">Leads</th>
                <th className="py-3 px-3">Sent / Delivered</th>
                <th className="py-3 px-3">Opened / Clicked</th>
                <th className="py-3 px-3">Failed / Bounced</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {campaigns.map((camp) => {
                const isBusy = busyId === camp.id;
                const sent = camp.emailsSent ?? 0;
                const delivered = camp.emailsDelivered ?? 0;
                const opened = camp.emailsOpened ?? 0;
                const clicked = camp.emailsClicked ?? 0;
                const failed = (camp.emailsFailed ?? 0) + (camp.emailsBounced ?? 0);
                return (
                  <tr key={camp.id} className="hover:bg-surface-elevated/60">
                    <td className="py-3 px-4">
                      <Link
                        href={`/campaigns/${camp.id}`}
                        className="font-semibold text-on-surface hover:text-primary inline-flex items-center gap-1"
                      >
                        {camp.name}
                        <ExternalLink className="h-3 w-3 opacity-60" />
                      </Link>
                      {camp.emailSenderAddress && (
                        <div className="text-[11px] text-on-surface-muted">
                          From: {camp.emailSenderName || 'RM Group'} &lt;{camp.emailSenderAddress}&gt;
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <span className="rounded bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary capitalize">
                        {camp.campaignType || 'email'}
                      </span>
                    </td>
                    <td className="py-3 px-3 capitalize font-medium text-on-surface">{camp.status}</td>
                    <td className="py-3 px-3 font-mono">{camp.leadCount}</td>
                    <td className="py-3 px-3 font-mono text-success">
                      {sent} / {delivered}
                    </td>
                    <td className="py-3 px-3 font-mono text-on-surface">
                      {opened} / {clicked}
                    </td>
                    <td className="py-3 px-3 font-mono text-error">{failed}</td>
                    <td className="py-3 px-4">
                      <div className="flex items-center justify-end gap-1.5">
                        {camp.status === 'draft' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => runAction(camp.id, 'launch')}
                            className="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-[11px] font-semibold text-on-primary hover:bg-primary/90 disabled:opacity-50"
                          >
                            <Play className="h-3 w-3" /> Launch
                          </button>
                        )}
                        {camp.status === 'running' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => runAction(camp.id, 'pause')}
                            className="inline-flex items-center gap-1 rounded border border-warning/40 bg-warning-surface px-2.5 py-1 text-[11px] font-semibold text-warning disabled:opacity-50"
                          >
                            <Pause className="h-3 w-3" /> Pause
                          </button>
                        )}
                        {camp.status === 'paused' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => runAction(camp.id, 'resume')}
                            className="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-[11px] font-semibold text-on-primary disabled:opacity-50"
                          >
                            <Play className="h-3 w-3" /> Resume
                          </button>
                        )}
                        {failed > 0 && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => runAction(camp.id, 'retry_failed')}
                            className="inline-flex items-center gap-1 rounded border border-border bg-surface-elevated px-2 py-1 text-[11px] font-medium text-on-surface hover:bg-surface-secondary disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" /> Retry Failed
                          </button>
                        )}
                        {['running', 'paused', 'scheduled'].includes(camp.status) && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => runAction(camp.id, 'cancel')}
                            className="inline-flex items-center gap-1 rounded border border-error/30 bg-error-surface px-2 py-1 text-[11px] font-medium text-error disabled:opacity-50"
                          >
                            <XCircle className="h-3 w-3" /> Cancel
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
