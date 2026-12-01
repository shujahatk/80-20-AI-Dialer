'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { CheckCircle2, AlertCircle, Mail, Eye, Save, Sparkles } from 'lucide-react';
import { authenticatedFetch } from '@/lib/api/client';
import {
  DEFAULT_OUTCOME_EMAIL_TEMPLATES,
  mergeOutcomeTemplates,
  renderOutcomeEmailTemplate,
  type OutcomeEmailTemplates,
  type OutcomeTemplateKey,
} from '@/services/email/outcome-templates';
import type { Campaign, Lead } from '@/types';

const OUTCOME_META: Array<{
  key: OutcomeTemplateKey;
  title: string;
  subtitle: string;
  badgeColor: string;
}> = [
  {
    key: 'no_answer',
    title: 'No Answer Template',
    subtitle: 'Sent automatically via Resend when a call ends with No Answer / Busy / Unreachable.',
    badgeColor: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  },
  {
    key: 'qualified',
    title: 'Qualified Template',
    subtitle: 'Sent automatically via Resend when a prospect is qualified during the call.',
    badgeColor: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  },
  {
    key: 'rejected',
    title: 'Rejected / Polite Closing Template',
    subtitle: 'Sent automatically via Resend when a prospect declines, with a polite closing message.',
    badgeColor: 'border-zinc-500/30 bg-zinc-500/10 text-zinc-300',
  },
];

const DYNAMIC_FIELDS = [
  { label: 'First Name', token: '{{first_name}}' },
  { label: 'Last Name', token: '{{last_name}}' },
  { label: 'Title', token: '{{title}}' },
  { label: 'Company', token: '{{company_name}}' },
  { label: 'Website', token: '{{website}}' },
  { label: 'City', token: '{{city}}' },
  { label: 'State', token: '{{state}}' },
];

export function OutcomeTemplatesEditor() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string>('');
  const [templates, setTemplates] = useState<OutcomeEmailTemplates>(DEFAULT_OUTCOME_EMAIL_TEMPLATES);
  const [activeOutcome, setActiveOutcome] = useState<OutcomeTemplateKey>('qualified');
  const [leads, setLeads] = useState<Lead[]>([]);
  const [previewLeadId, setPreviewLeadId] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    Promise.all([
      authenticatedFetch('/api/campaigns?status=active&limit=100').then((r) => r.json()),
      authenticatedFetch('/api/leads?limit=25').then((r) => r.json()),
    ])
      .then(([campRes, leadRes]) => {
        if (campRes.success && Array.isArray(campRes.data)) {
          setCampaigns(campRes.data);
          if (campRes.data.length > 0) {
            const first = campRes.data[0] as Campaign;
            setSelectedCampaignId(first.id);
            setTemplates(
              mergeOutcomeTemplates(first.outcomeTemplates as any, {
                emailSubject: first.emailSubject,
                emailBody: first.emailBody,
                companySignature: first.companySignature,
                attachments: first.attachments,
              })
            );
          }
        }
        if (leadRes.success && Array.isArray(leadRes.data)) {
          setLeads(leadRes.data);
          if (leadRes.data.length > 0) {
            setPreviewLeadId(leadRes.data[0].id);
          }
        }
      })
      .finally(() => setIsLoading(false));
  }, []);

  const handleSelectCampaign = (id: string) => {
    setSelectedCampaignId(id);
    const camp = campaigns.find((c) => c.id === id);
    if (camp) {
      setTemplates(
        mergeOutcomeTemplates(camp.outcomeTemplates as any, {
          emailSubject: camp.emailSubject,
          emailBody: camp.emailBody,
          companySignature: camp.companySignature,
          attachments: camp.attachments,
        })
      );
    }
  };

  const updateTemplate = (key: OutcomeTemplateKey, patch: Partial<OutcomeEmailTemplates[OutcomeTemplateKey]>) => {
    setTemplates((prev) => ({
      ...prev,
      [key]: { ...prev[key], ...patch },
    }));
  };

  const insertToken = (token: string) => {
    const current = templates[activeOutcome];
    updateTemplate(activeOutcome, {
      body: `${current.body}${current.body.endsWith(' ') || current.body.endsWith('\n') ? '' : ' '}${token}`,
    });
  };

  const previewLead = useMemo(() => {
    return leads.find((l) => l.id === previewLeadId) || null;
  }, [leads, previewLeadId]);

  const renderedPreview = useMemo(() => {
    return renderOutcomeEmailTemplate(templates[activeOutcome], {
      firstName: previewLead?.firstName || 'Alex',
      lastName: previewLead?.lastName || 'Morgan',
      fullName: previewLead?.name || 'Alex Morgan',
      title: previewLead?.title || 'VP of Operations',
      companyName: previewLead?.company || 'Apex Logistics',
      website: previewLead?.website || 'https://apexlogistics.com',
      city: previewLead?.city || 'Chicago',
      state: previewLead?.state || 'IL',
      email: previewLead?.email || 'alex@apexlogistics.com',
    });
  }, [templates, activeOutcome, previewLead]);

  const handleSave = async () => {
    if (!selectedCampaignId) return;
    setIsSaving(true);
    setNotice(null);
    try {
      const anyEnabled = Object.values(templates).some((t) => t.enabled);
      const res = await authenticatedFetch(`/api/campaigns/${selectedCampaignId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outcomeTemplates: templates,
          emailFollowupEnabled: anyEnabled,
          emailSubject: templates.qualified.subject,
          emailBody: templates.qualified.body,
          companySignature: templates.qualified.signature || null,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        setNotice({ type: 'error', message: json.error || 'Failed to save templates.' });
        return;
      }
      setCampaigns((prev) =>
        prev.map((c) => (c.id === selectedCampaignId ? { ...c, outcomeTemplates: templates, emailFollowupEnabled: anyEnabled } : c))
      );
      setNotice({ type: 'success', message: 'Outcome email templates saved to campaign.' });
    } catch (err: unknown) {
      setNotice({ type: 'error', message: err instanceof Error ? err.message : 'Save failed' });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="mt-6 rounded-xl border border-border bg-[#0E1412] p-8 text-center text-sm text-zinc-400">
        Loading campaign outcome templates...
      </div>
    );
  }

  const meta = OUTCOME_META.find((m) => m.key === activeOutcome)!;
  const activeTpl = templates[activeOutcome];

  return (
    <div className="mt-6 flex flex-col gap-6">
      {/* Top Bar: Campaign Selector + Save */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-[#0E1412] p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Target Campaign
          </label>
          <select
            value={selectedCampaignId}
            onChange={(e) => handleSelectCampaign(e.target.value)}
            className="rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
          >
            {campaigns.length === 0 ? (
              <option value="">No active campaigns found</option>
            ) : (
              campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.status})
                </option>
              ))
            )}
          </select>
        </div>

        <button
          type="button"
          onClick={handleSave}
          disabled={isSaving || !selectedCampaignId}
          className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
        >
          <Save className="h-4 w-4" />
          <span>{isSaving ? 'Saving...' : 'Save Outcome Templates'}</span>
        </button>
      </div>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded-lg border p-3 text-sm ${
            notice.type === 'success'
              ? 'border-[#283B32] bg-[#13241D] text-[#5FA788]'
              : 'border-red-900/50 bg-red-950/40 text-red-300'
          }`}
        >
          {notice.type === 'success' ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
          <span>{notice.message}</span>
        </div>
      )}

      {/* 3 Outcome Template Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {OUTCOME_META.map((item) => {
          const tpl = templates[item.key];
          const isSelected = activeOutcome === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setActiveOutcome(item.key)}
              className={`flex flex-col gap-2 rounded-xl border p-4 text-left transition-all ${
                isSelected
                  ? 'border-primary bg-[#13241D]/60 shadow-sm'
                  : 'border-border bg-[#0E1412] hover:border-primary/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-on-surface">{item.title}</span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                    tpl.enabled ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                  }`}
                >
                  {tpl.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
              <p className="text-xs text-zinc-400">{item.subtitle}</p>
            </button>
          );
        })}
      </div>

      {/* Editor + Live Preview Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="flex flex-col gap-4 rounded-xl border border-border bg-[#0E1412] p-5 lg:col-span-7">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div>
              <h3 className="text-base font-bold text-on-surface">{meta.title}</h3>
              <p className="text-xs text-zinc-400">{meta.subtitle}</p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-on-surface">
              <input
                type="checkbox"
                checked={activeTpl.enabled}
                onChange={(e) => updateTemplate(activeOutcome, { enabled: e.target.checked })}
                className="h-4 w-4 accent-primary"
              />
              <span>Auto-send on {activeOutcome.replace('_', ' ')}</span>
            </label>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-zinc-300">Email Subject</label>
            <input
              type="text"
              value={activeTpl.subject}
              onChange={(e) => updateTemplate(activeOutcome, { subject: e.target.value })}
              className="rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-zinc-300">Email Body</label>
              <div className="flex flex-wrap items-center gap-1">
                {DYNAMIC_FIELDS.map((f) => (
                  <button
                    key={f.token}
                    type="button"
                    onClick={() => insertToken(f.token)}
                    className="rounded border border-border bg-surface-elevated px-2 py-0.5 text-[11px] font-medium text-zinc-300 hover:border-primary/50 hover:text-primary"
                  >
                    + {f.label}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              rows={8}
              value={activeTpl.body}
              onChange={(e) => updateTemplate(activeOutcome, { body: e.target.value })}
              className="rounded-lg border border-border bg-surface-elevated p-3 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-zinc-300">Signature (Optional)</label>
            <textarea
              rows={2}
              value={activeTpl.signature || ''}
              onChange={(e) => updateTemplate(activeOutcome, { signature: e.target.value })}
              placeholder="Best regards,&#10;RM Group Commercial Team"
              className="rounded-lg border border-border bg-surface-elevated p-2.5 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>
        </div>

        {/* Live Preview */}
        <div className="flex flex-col gap-4 rounded-xl border border-border bg-[#0E1412] p-5 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2 text-sm font-bold text-on-surface">
              <Eye className="h-4 w-4 text-primary" />
              <span>Live Template Preview</span>
            </div>
            <select
              value={previewLeadId}
              onChange={(e) => setPreviewLeadId(e.target.value)}
              className="max-w-[180px] rounded border border-border bg-surface-elevated px-2 py-1 text-xs text-on-surface"
            >
              {leads.length === 0 ? (
                <option value="">Sample Lead (Alex Morgan)</option>
              ) : (
                leads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} — {l.company}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4 text-sm">
            <div>
              <span className="text-[11px] uppercase tracking-wider text-zinc-500">Subject</span>
              <div className="font-semibold text-on-surface">{renderedPreview.subject || '—'}</div>
            </div>
            <div className="border-t border-border pt-3">
              <span className="text-[11px] uppercase tracking-wider text-zinc-500">Rendered Body</span>
              <pre className="mt-1 whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-zinc-200">
                {renderedPreview.textBody}
              </pre>
            </div>
          </div>

          <div className="rounded-lg border border-[#283B32] bg-[#13241D]/40 p-3 text-xs text-[#9BA7A1]">
            <div className="flex items-center gap-1.5 font-semibold text-[#5FA788]">
              <Mail className="h-3.5 w-3.5" />
              <span>Deterministic Resend Dispatch</span>
            </div>
            <p className="mt-1">
              Emails are sent directly from these templates via Resend on terminal call outcomes without AI rewriting, with full idempotency and bounce/suppression protection.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
