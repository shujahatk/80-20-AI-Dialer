'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { CheckCircle2, AlertCircle, Mail, Eye, Save, AlertTriangle } from 'lucide-react';
import { authenticatedFetch } from '@/lib/api/client';
import {
  DEFAULT_OUTCOME_EMAIL_TEMPLATES,
  mergeOutcomeTemplates,
  renderOutcomeEmailTemplate,
  validateRenderedEmail,
  type OutcomeEmailTemplates,
  type OutcomeTemplateKey,
} from '@/services/email/outcome-templates';
import type { Campaign, Lead } from '@/types';

const OUTCOME_META: Array<{
  key: OutcomeTemplateKey;
  title: string;
  subtitle: string;
}> = [
  {
    key: 'no_answer',
    title: 'No-Answer Email',
    subtitle: 'Sent automatically once when a call ends with No Answer, Voicemail, or Busy.',
  },
  {
    key: 'qualified',
    title: 'Qualified Email',
    subtitle: 'Optional follow-up email when a supplier expresses interest during a call.',
  },
  {
    key: 'rejected',
    title: 'Not Interested / Closing Email',
    subtitle: 'Optional polite closing email when a contact declines.',
  },
];

const DYNAMIC_FIELDS = [
  { label: 'First name', token: '{{first_name}}' },
  { label: 'Last name', token: '{{last_name}}' },
  { label: 'Company', token: '{{company}}' },
  { label: 'Job title', token: '{{title}}' },
  { label: 'City', token: '{{city}}' },
  { label: 'State', token: '{{state}}' },
  { label: 'Website', token: '{{website}}' },
  { label: 'Sender name', token: '{{sender_name}}' },
];

const NON_NAME_PREFIXES = new Set(['mr', 'mr.', 'mrs', 'mrs.', 'ms', 'ms.', 'dr', 'dr.', 'info', 'sales', 'admin']);

export function OutcomeTemplatesEditor() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [selectedScope, setSelectedScope] = useState<string>('default');
  const [defaultTemplates, setDefaultTemplates] = useState<OutcomeEmailTemplates>(DEFAULT_OUTCOME_EMAIL_TEMPLATES);
  const [templates, setTemplates] = useState<OutcomeEmailTemplates>(DEFAULT_OUTCOME_EMAIL_TEMPLATES);
  const [activeOutcome, setActiveOutcome] = useState<OutcomeTemplateKey>('no_answer');
  const [leads, setLeads] = useState<Lead[]>([]);
  const [previewLeadId, setPreviewLeadId] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    Promise.all([
      authenticatedFetch('/api/settings').then((r) => r.json()).catch(() => ({})),
      authenticatedFetch('/api/campaigns?status=active&limit=100').then((r) => r.json()).catch(() => ({})),
      authenticatedFetch('/api/leads?limit=50').then((r) => r.json()).catch(() => ({})),
    ])
      .then(([settingsRes, campRes, leadRes]) => {
        const savedDefault = settingsRes?.data?.settings?.default_email_templates;
        const mergedDefault = mergeOutcomeTemplates(savedDefault || null);
        setDefaultTemplates(mergedDefault);
        setTemplates(mergedDefault);

        if (campRes.success && Array.isArray(campRes.data)) {
          setCampaigns(campRes.data);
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

  const handleSelectScope = (scopeId: string) => {
    setSelectedScope(scopeId);
    setNotice(null);
    if (scopeId === 'default') {
      setTemplates(defaultTemplates);
      return;
    }
    const camp = campaigns.find((c) => c.id === scopeId);
    if (camp) {
      setTemplates(
        mergeOutcomeTemplates((camp.outcomeTemplates as any) || defaultTemplates, {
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

  const leadQualityWarnings = useMemo(() => {
    const noEmailCount = leads.filter((l) => !l.email || !l.email.includes('@')).length;
    const genericGreetingCount = leads.filter((l) => {
      const fn = (l.firstName || l.name?.split(/\s+/)[0] || '').trim().toLowerCase();
      return !fn || fn.length <= 1 || NON_NAME_PREFIXES.has(fn);
    }).length;
    return { noEmailCount, genericGreetingCount };
  }, [leads]);

  const renderedPreview = useMemo(() => {
    return renderOutcomeEmailTemplate(templates[activeOutcome], {
      firstName: previewLead?.firstName || '',
      lastName: previewLead?.lastName || '',
      fullName: previewLead?.name || '',
      title: previewLead?.title || '',
      companyName: previewLead?.company || '',
      website: previewLead?.website || '',
      city: previewLead?.city || '',
      state: previewLead?.state || '',
      email: previewLead?.email || '',
    });
  }, [templates, activeOutcome, previewLead]);

  const previewValidation = useMemo(
    () => validateRenderedEmail(renderedPreview.subject, renderedPreview.textBody),
    [renderedPreview]
  );

  const handleSave = async () => {
    setIsSaving(true);
    setNotice(null);
    try {
      if (selectedScope === 'default') {
        const res = await authenticatedFetch('/api/settings', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ default_email_templates: templates }),
        });
        const json = await res.json();
        if (!json.success) {
          setNotice({ type: 'error', message: json.error || 'Could not save default templates.' });
          return;
        }
        setDefaultTemplates(templates);
        setNotice({ type: 'success', message: 'Default email templates saved for all campaigns.' });
      } else {
        const anyEnabled = Object.values(templates).some((t) => t.enabled);
        const res = await authenticatedFetch(`/api/campaigns/${selectedScope}`, {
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
          setNotice({ type: 'error', message: json.error || 'Could not save campaign templates.' });
          return;
        }
        setCampaigns((prev) =>
          prev.map((c) => (c.id === selectedScope ? { ...c, outcomeTemplates: templates, emailFollowupEnabled: anyEnabled } : c))
        );
        setNotice({ type: 'success', message: 'Email templates saved for this campaign.' });
      }
    } catch (err: unknown) {
      setNotice({ type: 'error', message: err instanceof Error ? err.message : 'Save failed' });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="mt-6 rounded-xl border border-border bg-surface p-8 text-center text-sm text-on-surface-variant">
        Loading email templates...
      </div>
    );
  }

  const meta = OUTCOME_META.find((m) => m.key === activeOutcome)!;
  const activeTpl = templates[activeOutcome];

  return (
    <div className="mt-5 flex flex-col gap-5">
      {/* Top Bar: Scope Selector + Save */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant">
            Applies to
          </label>
          <select
            value={selectedScope}
            onChange={(e) => handleSelectScope(e.target.value)}
            className="rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
          >
            <option value="default">All campaigns (default templates)</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                Override: {c.name} ({c.status})
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={handleSave}
          disabled={isSaving}
          className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
        >
          <Save className="h-4 w-4" />
          <span>{isSaving ? 'Saving...' : 'Save Templates'}</span>
        </button>
      </div>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded-lg border p-3 text-sm ${
            notice.type === 'success'
              ? 'border-success/30 bg-success-surface text-success'
              : 'border-error/30 bg-error-surface text-error'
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
                  ? 'border-primary bg-primary/10 shadow-xs'
                  : 'border-border bg-surface hover:border-primary/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-on-surface">{item.title}</span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                    tpl.enabled
                      ? 'border-success/30 bg-success-surface text-success'
                      : 'border-border bg-surface-secondary text-on-surface-variant'
                  }`}
                >
                  {tpl.enabled ? 'Enabled' : 'Off'}
                </span>
              </div>
              <p className="text-xs text-on-surface-variant">{item.subtitle}</p>
            </button>
          );
        })}
      </div>

      {/* Editor + Live Preview Split */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <div>
              <h3 className="text-base font-bold text-on-surface">{meta.title}</h3>
              <p className="text-xs text-on-surface-variant">{meta.subtitle}</p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-on-surface">
              <input
                type="checkbox"
                checked={activeTpl.enabled}
                onChange={(e) => updateTemplate(activeOutcome, { enabled: e.target.checked })}
                className="h-4 w-4 accent-primary"
              />
              <span>Send automatically</span>
            </label>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-on-surface">Subject</label>
            <input
              type="text"
              value={activeTpl.subject}
              onChange={(e) => updateTemplate(activeOutcome, { subject: e.target.value })}
              className="rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-on-surface">Email Body</label>
              <div className="flex flex-wrap items-center gap-1">
                {DYNAMIC_FIELDS.map((f) => (
                  <button
                    key={f.token}
                    type="button"
                    onClick={() => insertToken(f.token)}
                    className="rounded border border-border bg-surface-secondary px-2 py-0.5 text-[11px] font-medium text-on-surface hover:border-primary hover:text-primary transition-colors"
                  >
                    + {f.label}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              rows={9}
              value={activeTpl.body}
              onChange={(e) => updateTemplate(activeOutcome, { body: e.target.value })}
              className="rounded-lg border border-border bg-surface-secondary p-3 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-on-surface">Signature (Optional)</label>
            <textarea
              rows={2}
              value={activeTpl.signature || ''}
              onChange={(e) => updateTemplate(activeOutcome, { signature: e.target.value })}
              placeholder={'Best regards,\nRM Group Commercial Team'}
              className="rounded-lg border border-border bg-surface-secondary p-2.5 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>
        </div>

        {/* Live Preview */}
        <div className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 lg:col-span-5">
          <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
            <div className="flex items-center gap-2 text-sm font-bold text-on-surface">
              <Eye className="h-4 w-4 text-primary" />
              <span>Live Preview</span>
            </div>
            <select
              value={previewLeadId}
              onChange={(e) => setPreviewLeadId(e.target.value)}
              aria-label="Choose a lead to preview"
              className="max-w-[200px] rounded border border-border bg-surface-secondary px-2 py-1 text-xs text-on-surface"
            >
              {leads.length === 0 ? (
                <option value="">No leads yet</option>
              ) : (
                leads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} — {l.company || 'No company'}
                  </option>
                ))
              )}
            </select>
          </div>

          {!previewValidation.valid && (
            <div className="flex items-center gap-2 rounded-lg border border-error/30 bg-error-surface p-3 text-xs text-error">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{previewValidation.reason}</span>
            </div>
          )}

          {(leadQualityWarnings.noEmailCount > 0 || leadQualityWarnings.genericGreetingCount > 0) && (
            <div className="rounded-lg border border-warning/30 bg-warning-surface/50 p-3 text-xs text-on-surface">
              <div className="font-semibold text-warning">Merge-field safety check</div>
              <ul className="mt-1 list-disc pl-4 text-on-surface-variant">
                {leadQualityWarnings.noEmailCount > 0 && (
                  <li>{leadQualityWarnings.noEmailCount} of your recent leads have no email address and will be skipped automatically.</li>
                )}
                {leadQualityWarnings.genericGreetingCount > 0 && (
                  <li>
                    {leadQualityWarnings.genericGreetingCount} leads have a title or missing first name and will receive &ldquo;Dear Sir or Madam,&rdquo; instead of &ldquo;Hello Mr.&rdquo;.
                  </li>
                )}
              </ul>
            </div>
          )}

          <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface-secondary/50 p-4 text-sm">
            <div>
              <span className="text-[11px] font-medium uppercase tracking-wider text-on-surface-muted">Subject</span>
              <div className="mt-0.5 font-semibold text-on-surface">{renderedPreview.subject || '—'}</div>
            </div>
            <div className="border-t border-border pt-3">
              <span className="text-[11px] font-medium uppercase tracking-wider text-on-surface-muted">Message</span>
              <pre className="mt-1 whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-on-surface">
                {renderedPreview.textBody}
              </pre>
            </div>
          </div>

          <div className="rounded-lg border border-primary/25 bg-primary/5 p-3 text-xs text-on-surface-variant">
            <div className="flex items-center gap-1.5 font-semibold text-primary">
              <Mail className="h-3.5 w-3.5" />
              <span>Safe automatic sending</span>
            </div>
            <p className="mt-1">
              Each lead receives the no-answer email at most once per campaign. Any email with an unfilled merge field is blocked before sending.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
