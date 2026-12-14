'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  FileText,
  Image as ImageIcon,
  RotateCcw,
  Save,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { authenticatedFetch } from '@/lib/api/client';
import {
  DEFAULT_CORPORATE_SIGNATURE_CONFIG,
  renderCorporateSignatureHtml,
  renderCorporateSignatureText,
  type CorporateSignatureConfig,
} from '@/services/email/corporate-signature-renderer';

export function CorporateSignaturePanel() {
  const [config, setConfig] = useState<CorporateSignatureConfig>({
    ...DEFAULT_CORPORATE_SIGNATURE_CONFIG,
  });
  const [addressText, setAddressText] = useState(
    DEFAULT_CORPORATE_SIGNATURE_CONFIG.addressLines.join('\n')
  );
  const [previewMode, setPreviewMode] = useState<'html' | 'text'>('html');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadSignature = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const res = await authenticatedFetch('/api/email/signature', { cache: 'no-store' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success || !json.data?.config) {
        setFeedback({
          type: 'error',
          text: json.error || 'Could not load corporate email signature settings.',
        });
        return;
      }
      const loaded = json.data.config as CorporateSignatureConfig;
      setConfig(loaded);
      setAddressText((loaded.addressLines || []).join('\n'));
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to load corporate email signature.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSignature();
  }, [loadSignature]);

  const liveConfig = useMemo<CorporateSignatureConfig>(() => {
    const parsedAddress = addressText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    return {
      ...config,
      addressLines: parsedAddress.length > 0 ? parsedAddress : DEFAULT_CORPORATE_SIGNATURE_CONFIG.addressLines,
    };
  }, [config, addressText]);

  const previewHtml = useMemo(() => {
    return renderCorporateSignatureHtml(liveConfig);
  }, [liveConfig]);

  const previewText = useMemo(() => {
    return renderCorporateSignatureText(liveConfig);
  }, [liveConfig]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await authenticatedFetch('/api/email/signature', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...liveConfig,
          addressText,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setFeedback({ type: 'error', text: json.error || 'Could not save corporate email signature.' });
        return;
      }
      if (json.data?.config) {
        setConfig(json.data.config);
        setAddressText((json.data.config.addressLines || []).join('\n'));
      }
      setFeedback({
        type: 'success',
        text: 'Global corporate email signature saved. All outgoing emails will use this signature.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save corporate email signature.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreDefault = async () => {
    setRestoring(true);
    setFeedback(null);
    try {
      const res = await authenticatedFetch('/api/email/signature', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore_default' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setFeedback({ type: 'error', text: json.error || 'Could not restore default signature.' });
        return;
      }
      if (json.data?.config) {
        setConfig(json.data.config);
        setAddressText((json.data.config.addressLines || []).join('\n'));
      }
      setConfirmRestore(false);
      setFeedback({
        type: 'success',
        text: 'Official RM Group corporate email signature and legal disclaimer restored.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to restore default signature.',
      });
    } finally {
      setRestoring(false);
    }
  };

  const handleBannerUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setFeedback(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await authenticatedFetch('/api/email/signature', {
        method: 'POST',
        body: formData,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setFeedback({ type: 'error', text: json.error || 'Could not upload signature banner image.' });
        return;
      }
      if (json.data?.config) {
        setConfig(json.data.config);
        setAddressText((json.data.config.addressLines || []).join('\n'));
      }
      setFeedback({
        type: 'success',
        text: 'Signature banner image uploaded and applied globally.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to upload banner image.',
      });
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-border bg-surface p-6 text-sm text-on-surface-variant">
        Loading global corporate email signature...
      </div>
    );
  }

  return (
    <div id="corporate-signature" className="rounded-xl border border-border bg-surface p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
            <ShieldCheck className="h-4.5 w-4.5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-on-surface">Corporate Signature</h3>
              <span
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  config.enabled
                    ? 'border-success/30 bg-success-surface text-success'
                    : 'border-warning/30 bg-warning-surface text-warning'
                }`}
              >
                {config.enabled ? 'Enabled Globally' : 'Disabled'}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-on-surface-variant">
              Automatically appended once to every outgoing manual, campaign, automated follow-up, and test email.
            </p>
          </div>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-on-surface">
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(e) => setConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
            className="h-4 w-4 accent-primary"
          />
          <span>Enable global corporate signature</span>
        </label>
      </div>

      {feedback && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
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

      {/* Live Preview */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-on-surface">Live Signature Preview</span>
          <div className="inline-flex rounded-lg border border-border bg-surface-elevated p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setPreviewMode('html')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                previewMode === 'html'
                  ? 'bg-primary text-on-primary'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <Eye className="h-3.5 w-3.5" />
              HTML Email View
            </button>
            <button
              type="button"
              onClick={() => setPreviewMode('text')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                previewMode === 'text'
                  ? 'bg-primary text-on-primary'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              Plain-Text Fallback
            </button>
          </div>
        </div>

        {!config.enabled ? (
          <div className="rounded-lg border border-dashed border-border bg-surface-elevated p-4 text-xs text-on-surface-variant">
            Global corporate signature is currently disabled. Enable the toggle above and save to append the RM Group signature to outgoing emails.
          </div>
        ) : previewMode === 'html' ? (
          <div className="overflow-x-auto rounded-lg border border-border bg-white p-5 text-[#111827]">
            <p className="mb-2 text-xs text-[#64748b]">
              [Personalized email body appears above]
            </p>
            <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
          </div>
        ) : (
          <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-border bg-surface-elevated p-4 font-mono text-[11px] leading-relaxed text-on-surface">
            {`[Personalized email body appears above]\n\n${previewText}`}
          </pre>
        )}
      </div>

      {/* Editable Form */}
      <form onSubmit={handleSave} className="space-y-4 border-t border-border pt-4">
        {/* Banner Image Controls */}
        <div className="rounded-lg border border-border bg-surface-elevated p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ImageIcon className="h-4 w-4 text-primary" />
              <span className="text-xs font-semibold text-on-surface">Official Signature Banner Image</span>
            </div>
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleBannerUpload}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-secondary disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                {uploading ? 'Uploading...' : 'Replace Signature Image'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-on-surface-variant">
                Public HTTPS Banner URL
              </label>
              <input
                type="url"
                value={config.bannerImageUrl}
                onChange={(e) => setConfig((prev) => ({ ...prev, bannerImageUrl: e.target.value }))}
                placeholder="https://80-20-ai-dialer.vercel.app/images/rm-group-signature-banner.jpg"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-on-surface-variant">
                Banner Alt Text
              </label>
              <input
                type="text"
                value={config.bannerAlt}
                onChange={(e) => setConfig((prev) => ({ ...prev, bannerAlt: e.target.value }))}
                placeholder="RM Group — EcoVadis Platinum Top 1% Sustainability Rating"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* Contact Details */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-on-surface">Company Name</label>
            <input
              type="text"
              required
              value={config.companyName}
              onChange={(e) => setConfig((prev) => ({ ...prev, companyName: e.target.value }))}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-on-surface">Website</label>
            <input
              type="text"
              value={config.website}
              onChange={(e) => setConfig((prev) => ({ ...prev, website: e.target.value }))}
              placeholder="http://www.rm-group.be"
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div className="md:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-on-surface">
              Company Address (one line per row)
            </label>
            <textarea
              rows={3}
              value={addressText}
              onChange={(e) => setAddressText(e.target.value)}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-on-surface">Phone</label>
            <input
              type="text"
              value={config.phone}
              onChange={(e) => setConfig((prev) => ({ ...prev, phone: e.target.value }))}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-on-surface">Phone Direct</label>
            <input
              type="text"
              value={config.phoneDirect}
              onChange={(e) => setConfig((prev) => ({ ...prev, phoneDirect: e.target.value }))}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-on-surface">Mobile</label>
            <input
              type="text"
              value={config.mobile}
              onChange={(e) => setConfig((prev) => ({ ...prev, mobile: e.target.value }))}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-on-surface">Fax</label>
            <input
              type="text"
              value={config.fax}
              onChange={(e) => setConfig((prev) => ({ ...prev, fax: e.target.value }))}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-on-surface">US Phone</label>
            <input
              type="text"
              value={config.usPhone}
              onChange={(e) => setConfig((prev) => ({ ...prev, usPhone: e.target.value }))}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
            />
          </div>
        </div>

        {/* Legal Disclaimer */}
        <div>
          <label className="mb-1 block text-xs font-semibold text-on-surface">
            Official Legal Disclaimer
          </label>
          <textarea
            rows={5}
            value={config.disclaimer}
            onChange={(e) => setConfig((prev) => ({ ...prev, disclaimer: e.target.value }))}
            className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs leading-relaxed text-on-surface focus:border-primary focus:outline-none"
          />
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <div className="flex items-center gap-2">
            {!confirmRestore ? (
              <button
                type="button"
                disabled={restoring || saving}
                onClick={() => setConfirmRestore(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-on-surface hover:bg-surface-secondary disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Restore Default Corporate Signature
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning-surface px-3 py-1.5 text-xs">
                <span className="font-medium text-warning">Reset banner, contacts, and legal disclaimer to official RM defaults?</span>
                <button
                  type="button"
                  disabled={restoring}
                  onClick={handleRestoreDefault}
                  className="rounded-md bg-warning px-2.5 py-1 text-[11px] font-semibold text-black hover:opacity-90 disabled:opacity-50"
                >
                  {restoring ? 'Restoring...' : 'Confirm Restore'}
                </button>
                <button
                  type="button"
                  disabled={restoring}
                  onClick={() => setConfirmRestore(false)}
                  className="rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-on-surface"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={saving || restoring}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-on-primary hover:bg-primary/90 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Corporate Signature'}
          </button>
        </div>
      </form>
    </div>
  );
}
