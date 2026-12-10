'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Icon } from '@/lib/ui/icons';
import { authenticatedFetch } from '@/lib/api/client';

interface CallerIdOption {
  e164: string;
  label: string;
}

export function CallingServicePanel() {
  const [channels, setChannels] = useState(2);
  const [callerIds, setCallerIds] = useState<CallerIdOption[]>([]);
  const [callerId, setCallerId] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [settingsRes, callerRes] = await Promise.all([
        authenticatedFetch('/api/settings').then((r) => r.json()).catch(() => ({})),
        authenticatedFetch('/api/calls/caller-ids', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({})),
      ]);
      const realList: CallerIdOption[] = Array.isArray(callerRes?.data?.callerIds)
        ? callerRes.data.callerIds.map((c: any) => ({
          e164: c.e164,
          label: String(c.label || c.e164).replace(/\s*\(Primary Retell Trunk\)/i, ''),
        }))
        : [];
      setCallerIds(realList);

      const s = settingsRes?.data?.settings;
      if (typeof s?.concurrent_call_limit === 'number') setChannels(s.concurrent_call_limit);
      setCallerId(s?.default_from_number || callerRes?.data?.defaultCallerId || realList[0]?.e164 || '');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSave = async () => {
    setIsSaving(true);
    setNotice(null);
    try {
      const res = await authenticatedFetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          default_from_number: callerId || null,
          concurrent_call_limit: channels,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        setNotice({ type: 'error', message: json.error || 'Could not save calling settings.' });
      } else {
        setNotice({ type: 'success', message: 'Calling settings saved.' });
      }
    } catch {
      setNotice({ type: 'error', message: 'Could not save calling settings.' });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return <div className="rounded-xl border border-border bg-surface p-8 text-sm text-on-surface-variant">Loading calling settings...</div>;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name="phone_in_talk" size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">Outbound Calling Numbers &amp; Capacity</h2>
              <p className="text-xs text-on-surface-variant">
                Choose the verified phone number used for outbound calls and set simultaneous call limits.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadData}
              className="rounded-lg border border-border bg-surface-secondary px-3 py-1.5 text-xs font-medium text-on-surface hover:border-primary/40"
            >
              Refresh numbers
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
            >
              {isSaving ? 'Saving...' : 'Save changes'}
            </button>
          </div>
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

        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-semibold text-on-surface">Default Outbound Phone Number</label>
          <select
            value={callerId}
            onChange={(e) => setCallerId(e.target.value)}
            className="rounded-lg border border-border bg-surface-elevated px-3.5 py-2.5 text-sm font-mono text-on-surface focus:border-primary focus:outline-none"
          >
            {callerIds.length === 0 ? (
              <option value="">No verified outbound numbers found</option>
            ) : (
              callerIds.map((item) => (
                <option key={item.e164} value={item.e164}>
                  {item.label}
                </option>
              ))
            )}
          </select>
          <p className="text-[11px] text-on-surface-variant">
            Only numbers verified on your phone account are listed here.
          </p>
        </div>

        <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-elevated p-4">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-sm font-semibold text-on-surface">Simultaneous Outbound Calls</span>
              <p className="text-xs text-on-surface-variant">
                Maximum number of calls running at the same time across active campaigns.
              </p>
            </div>
            <div className="rounded border border-border bg-surface px-3 py-1 font-mono text-sm font-bold text-primary">
              {channels} {channels === 1 ? 'Call' : 'Calls'}
            </div>
          </div>
          <input
            type="range"
            min="1"
            max="20"
            value={channels}
            onChange={(e) => setChannels(Number(e.target.value))}
            className="mt-2 h-2 w-full cursor-pointer appearance-none rounded-lg bg-surface accent-primary"
          />
          <div className="flex justify-between pt-1 font-mono text-xs text-on-surface-variant">
            <span>1 call</span>
            <span>5 standard</span>
            <span>20 max</span>
          </div>
        </div>
      </div>
    </div>
  );
}
