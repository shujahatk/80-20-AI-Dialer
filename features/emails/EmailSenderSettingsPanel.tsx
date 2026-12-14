'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Save,
  ShieldCheck,
  Mail,
} from 'lucide-react';
import { authenticatedFetch } from '@/lib/api/client';
import { CorporateSignaturePanel } from '@/features/settings/CorporateSignaturePanel';

interface EmailSettingsData {
  sender_name: string;
  sender_email: string;
  reply_to_email: string;
  default_subject: string;
  default_template_id: string | null;
  company_signature: string;
  hourly_send_limit: number;
  enabled: boolean;
  paused: boolean;
  sender_domain_verified: boolean;
}

interface VerifiedDomain {
  name: string;
  status: string;
  region?: string;
}

interface TemplateOption {
  id: string;
  name: string;
  is_default: boolean;
}

export function EmailSenderSettingsPanel() {
  const [settings, setSettings] = useState<EmailSettingsData>({
    sender_name: 'RM GROUP',
    sender_email: '',
    reply_to_email: '',
    default_subject: '',
    default_template_id: null,
    company_signature: '',
    hourly_send_limit: 60,
    enabled: true,
    paused: false,
    sender_domain_verified: false,
  });
  const [verifiedDomains, setVerifiedDomains] = useState<VerifiedDomain[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const [settingsRes, templatesRes] = await Promise.all([
        authenticatedFetch('/api/email/settings', { cache: 'no-store' }),
        authenticatedFetch('/api/email/templates', { cache: 'no-store' }),
      ]);
      const settingsJson = await settingsRes.json();
      const templatesJson = await templatesRes.json();

      if (settingsJson.success && settingsJson.data) {
        const s = settingsJson.data.settings || settingsJson.data;
        setSettings((prev) => ({
          ...prev,
          sender_name: s.senderName ?? s.sender_name ?? prev.sender_name,
          sender_email: s.senderEmail ?? s.sender_email ?? prev.sender_email,
          reply_to_email: s.replyToEmail ?? s.reply_to_email ?? prev.reply_to_email,
          default_subject: s.defaultSubject ?? s.default_subject ?? prev.default_subject,
          default_template_id: s.defaultTemplateId ?? s.default_template_id ?? prev.default_template_id,
          company_signature: s.companySignature ?? s.company_signature ?? prev.company_signature,
          hourly_send_limit: s.hourlySendLimit ?? s.hourly_send_limit ?? prev.hourly_send_limit,
          enabled: s.enabled ?? prev.enabled,
          paused: s.paused ?? prev.paused,
        }));
        const domains = settingsJson.data.resend?.domains || settingsJson.verifiedDomains || [];
        setVerifiedDomains(Array.isArray(domains) ? domains : []);
      } else if (settingsJson.error) {
        setFeedback({ type: 'error', text: settingsJson.error });
      }

      if (templatesJson.success && Array.isArray(templatesJson.data)) {
        setTemplates(
          templatesJson.data.map((t: any) => ({
            id: t.id,
            name: t.name,
            is_default: Boolean(t.is_default),
          }))
        );
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Failed to load email settings.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await authenticatedFetch('/api/email/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderName: settings.sender_name,
          senderEmail: settings.sender_email,
          replyToEmail: settings.reply_to_email || null,
          defaultSubject: settings.default_subject,
          defaultTemplateId: settings.default_template_id || null,
          companySignature: settings.company_signature,
          hourlySendLimit: Number(settings.hourly_send_limit) || 60,
          enabled: settings.enabled,
          paused: settings.paused,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        setFeedback({ type: 'error', text: json.error || 'Could not save email settings.' });
        return;
      }
      if (json.data) {
        setSettings((prev) => ({ ...prev, ...json.data }));
      }
      setFeedback({ type: 'success', text: 'Email sender settings saved and verified against Resend.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Failed to save settings.' });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-border bg-surface p-8 text-center text-sm text-on-surface-variant">
        Loading Resend email settings...
      </div>
    );
  }

  return (
    <div className="space-y-5">
    <form onSubmit={handleSave} className="space-y-4">
      <div className="rounded-xl border border-border bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-lg bg-primary/15 text-primary flex items-center justify-center">
              <Mail className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-on-surface">Email Sender & Domain Configuration</h2>
              <p className="text-xs text-on-surface-variant">
                Configure your verified Resend sender identity, reply-to address, defaults, and rate limits.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {verifiedDomains.length > 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success-surface px-3 py-1 text-xs font-medium text-success">
                <ShieldCheck className="h-3.5 w-3.5" />
                Verified Resend Domains: {verifiedDomains.map((d) => d.name).join(', ')}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-warning/30 bg-warning-surface px-3 py-1 text-xs font-medium text-warning">
                <AlertCircle className="h-3.5 w-3.5" />
                Checking Resend verified domains...
              </span>
            )}
            <button
              type="button"
              onClick={loadData}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-secondary"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`mb-4 flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
              feedback.type === 'success'
                ? 'border-success/30 bg-success-surface text-success'
                : 'border-error/30 bg-error-surface text-error'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-on-surface mb-1">
              Sender Display Name <span className="text-error">*</span>
            </label>
            <input
              type="text"
              required
              value={settings.sender_name}
              onChange={(e) => setSettings({ ...settings, sender_name: e.target.value })}
              placeholder="e.g. RM Group"
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-on-surface-muted">
              Displayed as the &quot;From&quot; name in recipient inboxes (never hardcoded).
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface mb-1">
              Verified Sender Email Address <span className="text-error">*</span>
            </label>
            <input
              type="email"
              required
              value={settings.sender_email}
              onChange={(e) => setSettings({ ...settings, sender_email: e.target.value })}
              placeholder={verifiedDomains[0] ? `sales@${verifiedDomains[0].name}` : 'sales@rmrg.be'}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-on-surface-muted">
              Must belong to a verified Resend domain ({verifiedDomains.map((d) => `@${d.name}`).join(', ') || 'e.g. @rmrg.be'}).
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface mb-1">
              Reply-To Email Address
            </label>
            <input
              type="email"
              value={settings.reply_to_email || ''}
              onChange={(e) => setSettings({ ...settings, reply_to_email: e.target.value })}
              placeholder="trading@rmrg.be"
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface mb-1">
              Hourly Send Limit (Rate-Limit Guard)
            </label>
            <input
              type="number"
              min={1}
              max={1000}
              value={settings.hourly_send_limit}
              onChange={(e) => setSettings({ ...settings, hourly_send_limit: Number(e.target.value) || 60 })}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface mb-1">
              Default Email Subject
            </label>
            <input
              type="text"
              value={settings.default_subject || ''}
              onChange={(e) => setSettings({ ...settings, default_subject: e.target.value })}
              placeholder="Material Sourcing Inquiry — {{company_name}}"
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface mb-1">
              Default Email Template
            </label>
            <select
              value={settings.default_template_id || ''}
              onChange={(e) => setSettings({ ...settings, default_template_id: e.target.value || null })}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
            >
              <option value="">None (use campaign template)</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} {t.is_default ? '(Default)' : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-4">
          <label className="block text-xs font-semibold text-on-surface mb-1">
            Company Signature
          </label>
          <textarea
            rows={3}
            value={settings.company_signature || ''}
            onChange={(e) => setSettings({ ...settings, company_signature: e.target.value })}
            placeholder={'Best regards,\nRM Group — Raw Materials Recycling BVBA\nsales@rmrg.be'}
            className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-border">
          <div className="flex items-center gap-5">
            <label className="inline-flex items-center gap-2 text-xs text-on-surface cursor-pointer">
              <input
                type="checkbox"
                checked={settings.enabled}
                onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}
                className="h-4 w-4 accent-primary"
              />
              <span>Email automation enabled</span>
            </label>
            <label className="inline-flex items-center gap-2 text-xs text-on-surface cursor-pointer">
              <input
                type="checkbox"
                checked={settings.paused}
                onChange={(e) => setSettings({ ...settings, paused: e.target.checked })}
                className="h-4 w-4 accent-warning"
              />
              <span>Pause all outbound campaign emails</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-on-primary hover:bg-primary/90 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Email Settings'}
          </button>
        </div>
      </div>
    </form>
    <CorporateSignaturePanel />
    </div>
  );
}
