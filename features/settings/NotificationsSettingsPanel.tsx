'use client';

import React, { useEffect, useState } from 'react';
import { Bell, Plus, X, Save, CheckCircle2, AlertCircle } from 'lucide-react';
import { authenticatedFetch } from '@/lib/api/client';

export function NotificationsSettingsPanel() {
  const [emails, setEmails] = useState<string[]>([]);
  const [newEmail, setNewEmail] = useState('');
  const [notifyOnEveryPickup, setNotifyOnEveryPickup] = useState(true);
  const [notifyOnlyHot, setNotifyOnlyHot] = useState(false);
  const [notifyDailySummary, setNotifyDailySummary] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    authenticatedFetch('/api/settings')
      .then((res) => res.json())
      .then((json) => {
        const s = json?.data?.settings;
        if (s) {
          setEmails(Array.isArray(s.notification_emails) ? s.notification_emails : []);
          setNotifyOnEveryPickup(s.notify_on_every_pickup !== false);
          setNotifyOnlyHot(Boolean(s.notify_only_hot));
          setNotifyDailySummary(s.notify_daily_summary !== false);
        }
      })
      .finally(() => setIsLoading(false));
  }, []);

  const handleAddEmail = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newEmail.trim().toLowerCase();
    if (!cleaned || !cleaned.includes('@')) return;
    if (!emails.includes(cleaned)) {
      setEmails((prev) => [...prev, cleaned]);
    }
    setNewEmail('');
  };

  const handleRemoveEmail = (target: string) => {
    setEmails((prev) => prev.filter((item) => item !== target));
  };

  const handleSave = async () => {
    setIsSaving(true);
    setNotice(null);
    try {
      const res = await authenticatedFetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          notification_emails: emails,
          notify_on_every_pickup: notifyOnEveryPickup,
          notify_only_hot: notifyOnlyHot,
          notify_daily_summary: notifyDailySummary,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        setNotice({ type: 'error', message: json.error || 'Could not save notification preferences.' });
      } else {
        setNotice({ type: 'success', message: 'Notification settings saved.' });
      }
    } catch {
      setNotice({ type: 'error', message: 'Could not save notification preferences.' });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return <div className="rounded-xl border border-border bg-surface p-8 text-sm text-on-surface-variant">Loading notification settings...</div>;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Bell className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">Pickup &amp; Lead Alerts</h2>
              <p className="text-xs text-on-surface-variant">
                Receive instant in-app and email alerts whenever a supplier picks up a call or requests a callback.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{isSaving ? 'Saving...' : 'Save changes'}</span>
          </button>
        </div>

        {notice && (
          <div
            className={`flex items-center gap-2 rounded-lg border p-3 text-xs ${
              notice.type === 'success'
                ? 'border-success/30 bg-success-surface text-success'
                : 'border-error/30 bg-error-surface text-error'
            }`}
          >
            {notice.type === 'success' ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
            <span>{notice.message}</span>
          </div>
        )}

        {/* Recipient Email Addresses */}
        <div className="flex flex-col gap-2.5">
          <label className="text-xs font-semibold text-on-surface">Alert recipient email addresses</label>
          <p className="text-xs text-on-surface-variant">
            Who should receive email alerts when a supplier picks up? Leave empty to receive in-app notifications only.
          </p>

          <form onSubmit={handleAddEmail} className="flex flex-wrap gap-2">
            <input
              type="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="name@company.com"
              className="min-w-[240px] flex-1 rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-secondary px-3 py-2 text-xs font-semibold text-on-surface hover:border-primary hover:text-primary"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add recipient</span>
            </button>
          </form>

          {emails.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-2">
              {emails.map((email) => (
                <span
                  key={email}
                  className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-medium text-primary"
                >
                  <span>{email}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${email}`}
                    onClick={() => handleRemoveEmail(email)}
                    className="hover:text-error"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Toggle Preferences */}
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-border bg-surface-elevated p-4">
            <div>
              <div className="text-xs font-semibold text-on-surface">Email me on every human pickup</div>
              <div className="text-xs text-on-surface-variant">
                Sends a summary email right after any call where a real person answers (voicemail is skipped).
              </div>
            </div>
            <input
              type="checkbox"
              checked={notifyOnEveryPickup}
              onChange={(e) => setNotifyOnEveryPickup(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-border bg-surface-elevated p-4">
            <div>
              <div className="text-xs font-semibold text-on-surface">Only email for Interested or Callback Requested</div>
              <div className="text-xs text-on-surface-variant">
                Limit email alerts to high-priority suppliers (all pickups still appear in the bell menu).
              </div>
            </div>
            <input
              type="checkbox"
              checked={notifyOnlyHot}
              onChange={(e) => setNotifyOnlyHot(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-border bg-surface-elevated p-4">
            <div>
              <div className="text-xs font-semibold text-on-surface">Daily summary email at 18:00 Brussels time</div>
              <div className="text-xs text-on-surface-variant">
                Daily digest of calls made, pickups, interested suppliers, and no-answer emails sent.
              </div>
            </div>
            <input
              type="checkbox"
              checked={notifyDailySummary}
              onChange={(e) => setNotifyDailySummary(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
          </label>
        </div>
      </div>
    </div>
  );
}
