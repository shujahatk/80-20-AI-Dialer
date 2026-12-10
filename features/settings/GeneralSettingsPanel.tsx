'use client';

import React, { useState, useEffect } from 'react';
import { Icon } from '@/lib/ui/icons';
import { authenticatedFetch } from '@/lib/api/client';

export function GeneralSettingsPanel() {
  const [orgName, setOrgName] = useState('RM Group – Raw Materials Recycling BVBA');
  const [primaryTimezone, setPrimaryTimezone] = useState('Europe/Brussels');
  const [environment, setEnvironment] = useState<'live' | 'sandbox'>('live');
  const [escalationEmail, setEscalationEmail] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    authenticatedFetch('/api/settings')
      .then((res) => res.json())
      .then((json) => {
        const org = json?.data?.organization;
        const s = json?.data?.settings;
        if (org?.name || s?.org_display_name) {
          setOrgName(s?.org_display_name || org?.name || 'RM Group – Raw Materials Recycling BVBA');
        }
        if (s?.timezone) setPrimaryTimezone(s.timezone);
        if (s?.escalation_email) setEscalationEmail(s.escalation_email);
        if (s?.telephony_mode === 'sandbox') setEnvironment('sandbox');
        else setEnvironment('live');
      })
      .finally(() => setIsLoading(false));
  }, []);

  const handleSave = async () => {
    setIsSaving(true);
    setNotice(null);
    try {
      const res = await authenticatedFetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          org_display_name: orgName.trim(),
          timezone: primaryTimezone,
          escalation_email: escalationEmail.trim() || null,
          telephony_mode: environment,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        setNotice({ type: 'error', message: json.error || 'Could not save settings.' });
      } else {
        setNotice({ type: 'success', message: 'General settings saved.' });
      }
    } catch {
      setNotice({ type: 'error', message: 'Could not save settings.' });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return <div className="rounded-xl border border-border bg-surface p-8 text-sm text-on-surface-variant">Loading organization settings...</div>;
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Workspace Identity */}
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name="business" size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">Organization &amp; Workspace</h2>
              <p className="text-xs text-on-surface-variant">
                Your organization name, display timezone, and alert email address.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
          >
            {isSaving ? 'Saving...' : 'Save changes'}
          </button>
        </div>

        {notice && (
          <div
            className={`rounded-lg border p-3 text-xs font-medium ${notice.type === 'success'
              ? 'border-success/30 bg-success-surface text-success'
              : 'border-error/30 bg-error-surface text-error'
              }`}
          >
            {notice.message}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-on-surface">Organization Name</label>
            <input
              type="text"
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              className="rounded-lg border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-on-surface">Primary Timezone (Display &amp; Daily Reports)</label>
            <select
              value={primaryTimezone}
              onChange={(e) => setPrimaryTimezone(e.target.value)}
              className="rounded-lg border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-on-surface focus:border-primary focus:outline-none"
            >
              <option value="Europe/Brussels">Europe/Brussels (CET / CEST)</option>
              <option value="Europe/London">Europe/London (GMT / BST)</option>
              <option value="America/New_York">America/New_York (Eastern)</option>
              <option value="America/Chicago">America/Chicago (Central)</option>
              <option value="America/Los_Angeles">America/Los_Angeles (Pacific)</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5 md:col-span-2">
            <label className="text-xs font-semibold text-on-surface">Escalation &amp; System Alert Email</label>
            <input
              type="email"
              value={escalationEmail}
              onChange={(e) => setEscalationEmail(e.target.value)}
              placeholder="Enter an email address for urgent alerts"
              className="rounded-lg border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Calling Mode: Live vs Test Sandbox */}
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6 shadow-xs">
        <div className="border-b border-border pb-3">
          <h2 className="text-base font-bold text-on-surface">Calling Mode</h2>
          <p className="text-xs text-on-surface-variant">
            Switch between live outbound calling and safe test mode (test mode shows a banner across the app and suppresses real calls).
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <button
            type="button"
            onClick={() => setEnvironment('live')}
            className={`flex flex-col gap-2 rounded-xl border-2 p-4 text-left transition-all ${environment === 'live'
              ? 'border-primary bg-primary/5 shadow-xs'
              : 'border-border bg-surface hover:border-primary/40'
              }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-success" />
                <span className="text-sm font-bold text-on-surface">Live Calling Mode</span>
              </div>
              {environment === 'live' && (
                <span className="rounded bg-success/15 px-2 py-0.5 text-[11px] font-bold text-success">ACTIVE</span>
              )}
            </div>
            <p className="text-xs text-on-surface-variant">
              Places real outbound calls to eligible leads within configured working hours.
            </p>
          </button>

          <button
            type="button"
            onClick={() => setEnvironment('sandbox')}
            className={`flex flex-col gap-2 rounded-xl border-2 p-4 text-left transition-all ${environment === 'sandbox'
              ? 'border-warning bg-warning-surface/40 shadow-xs'
              : 'border-border bg-surface hover:border-warning/40'
              }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-warning" />
                <span className="text-sm font-bold text-on-surface">Test Mode (Sandbox)</span>
              </div>
              {environment === 'sandbox' && (
                <span className="rounded bg-warning/15 px-2 py-0.5 text-[11px] font-bold text-warning">ACTIVE</span>
              )}
            </div>
            <p className="text-xs text-on-surface-variant">
              Simulates campaign dispatch safely without placing real phone calls.
            </p>
          </button>
        </div>
      </div>
    </div>
  );
}
