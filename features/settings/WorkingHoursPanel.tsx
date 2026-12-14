'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Icon } from '@/lib/ui/icons';
import { authenticatedFetch } from '@/lib/api/client';

const DAY_LABELS = [
  { id: 1, label: 'Mon' },
  { id: 2, label: 'Tue' },
  { id: 3, label: 'Wed' },
  { id: 4, label: 'Thu' },
  { id: 5, label: 'Fri' },
  { id: 6, label: 'Sat' },
  { id: 7, label: 'Sun' },
];

interface DestinationPolicySummary {
  countryCode: string;
  label: string;
  is24x7LegallyPermitted: boolean;
  blockPublicHolidays: boolean;
  summary: string;
}

export function WorkingHoursPanel() {
  const [callingEnabled, setCallingEnabled] = useState(true);
  const [continuousExecution, setContinuousExecution] = useState(true);
  const [enforceManualCallingHours, setEnforceManualCallingHours] = useState(false);
  const [callingHourStart, setCallingHourStart] = useState('09:00');
  const [callingHourEnd, setCallingHourEnd] = useState('18:00');
  const [callingDays, setCallingDays] = useState<number[]>([1, 2, 3, 4, 5, 6, 7]);
  const [blockWeekends, setBlockWeekends] = useState(false);
  const [blockHolidays, setBlockHolidays] = useState(false);
  const [cooldownMinutes, setCooldownMinutes] = useState(60);
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [destinationPolicies, setDestinationPolicies] = useState<DestinationPolicySummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadSettings = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await authenticatedFetch('/api/settings', { cache: 'no-store' });
      const json = await res.json().catch(() => ({}));
      const wh = json?.data?.workingHours;
      if (!wh) {
        setNotice({ type: 'error', message: json?.error || 'Could not load working hours settings.' });
        return;
      }
      setCallingEnabled(wh.callingEnabled !== false);
      setContinuousExecution(wh.continuousExecution !== false);
      setEnforceManualCallingHours(Boolean(wh.enforceManualCallingHours));
      if (typeof wh.callingHourStart === 'string') setCallingHourStart(wh.callingHourStart.slice(0, 5));
      if (typeof wh.callingHourEnd === 'string') setCallingHourEnd(wh.callingHourEnd.slice(0, 5));
      if (Array.isArray(wh.callingDays)) {
        setCallingDays(wh.callingDays.map((d: number) => (d === 0 ? 7 : d)));
      }
      setBlockWeekends(Boolean(wh.blockWeekends));
      setBlockHolidays(Boolean(wh.blockHolidays));
      if (typeof wh.retryCooldownMinutes === 'number') setCooldownMinutes(wh.retryCooldownMinutes);
      if (typeof wh.maxLifetimeAttempts === 'number') setMaxAttempts(wh.maxLifetimeAttempts);
      if (Array.isArray(wh.destinationLegalPolicies)) {
        setDestinationPolicies(wh.destinationLegalPolicies);
      }
    } catch {
      setNotice({ type: 'error', message: 'Failed to load calling schedule settings.' });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const toggleDay = (dayId: number) => {
    setCallingDays((prev) =>
      prev.includes(dayId) ? prev.filter((d) => d !== dayId) : [...prev, dayId].sort((a, b) => a - b)
    );
  };

  const handleSave = async () => {
    setIsSaving(true);
    setNotice(null);
    try {
      const effectiveDays =
        !continuousExecution && blockWeekends
          ? callingDays.filter((d) => d !== 6 && d !== 7)
          : callingDays;

      const res = await authenticatedFetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workingHours: {
            callingEnabled,
            continuousExecution,
            enforceDestinationCompliance: true,
            enforceManualCallingHours,
            callingHourStart,
            callingHourEnd,
            callingDays: effectiveDays.length > 0 ? effectiveDays : [1, 2, 3, 4, 5, 6, 7],
            useRecipientTimezone: true,
            blockWeekends: continuousExecution ? false : blockWeekends,
            blockHolidays: continuousExecution ? false : blockHolidays,
            retryCooldownMinutes: cooldownMinutes,
            maxLifetimeAttempts: maxAttempts,
          },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setNotice({ type: 'error', message: json.error || 'Could not save working hours.' });
        return;
      }

      const saved = json?.data?.workingHours;
      if (saved) {
        setCallingEnabled(saved.callingEnabled !== false);
        setContinuousExecution(saved.continuousExecution !== false);
        setEnforceManualCallingHours(Boolean(saved.enforceManualCallingHours));
        setCallingHourStart(saved.callingHourStart);
        setCallingHourEnd(saved.callingHourEnd);
        setCallingDays(saved.callingDays);
        setBlockWeekends(Boolean(saved.blockWeekends));
        setBlockHolidays(Boolean(saved.blockHolidays));
        setCooldownMinutes(saved.retryCooldownMinutes);
        setMaxAttempts(saved.maxLifetimeAttempts);
      }

      setNotice({
        type: 'success',
        message: continuousExecution
          ? 'Saved. Continuous campaign execution is active with per-lead destination legal compliance.'
          : `Saved. Campaigns enforce ${callingHourStart}–${callingHourEnd} recipient local time plus destination legal compliance.`,
      });
    } catch {
      setNotice({ type: 'error', message: 'Could not save working hours.' });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="rounded-xl border border-border bg-surface p-8 text-sm text-on-surface-variant">
        Loading calling hours and destination compliance settings...
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name="schedule" size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">
                Calling Schedule, Continuous Execution &amp; Legal Compliance
              </h2>
              <p className="text-xs text-on-surface-variant">
                Every toggle below is persisted in Supabase and enforced centrally by the Campaign Dispatcher, Scheduler, and Manual Dialer.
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
            className={`rounded-lg border p-3 text-xs font-medium ${
              notice.type === 'success'
                ? 'border-success/30 bg-success-surface text-success'
                : 'border-error/30 bg-error-surface text-error'
            }`}
          >
            {notice.message}
          </div>
        )}

        {/* Master Outbound Calling Switch */}
        <label className="flex cursor-pointer items-center justify-between rounded-xl border border-border bg-surface-elevated p-4">
          <div className="pr-4">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-on-surface">Automated Campaign Calling Enabled</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                  callingEnabled
                    ? 'bg-success-surface text-success'
                    : 'bg-error-surface text-error'
                }`}
              >
                {callingEnabled ? 'Active' : 'Paused Globally'}
              </span>
            </div>
            <div className="mt-0.5 text-xs text-on-surface-variant">
              When enabled, running campaigns automatically dispatch eligible leads via Retell without waiting for manual triggers.
            </div>
          </div>
          <input
            type="checkbox"
            checked={callingEnabled}
            onChange={(e) => setCallingEnabled(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
        </label>

        {/* Continuous Execution Mode */}
        <label className="flex cursor-pointer items-center justify-between rounded-xl border border-primary/30 bg-primary/5 p-4">
          <div className="pr-4">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-on-surface">
                Continuous Campaign Execution (24/7 Where Legally Permitted)
              </span>
              <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10.5px] font-semibold text-primary">
                Recommended
              </span>
            </div>
            <div className="mt-0.5 text-xs text-on-surface-variant">
              Campaigns start immediately on launch and run continuously across nights, weekends, and holidays wherever legally permitted. Leads in restricted destination windows are deferred individually to their exact next legal opening time without pausing the campaign.
            </div>
          </div>
          <input
            type="checkbox"
            checked={continuousExecution}
            onChange={(e) => setContinuousExecution(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
        </label>

        {/* Optional Custom Office-Hours Window (Only active when Continuous Execution is OFF) */}
        <div
          className={`flex flex-col gap-4 rounded-xl border border-border p-4 transition-opacity ${
            continuousExecution ? 'bg-surface-elevated/50 opacity-60' : 'bg-surface-elevated'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-on-surface">
                Optional Office-Hours Restriction (Recipient Local Time)
              </h3>
              <p className="text-[11.5px] text-on-surface-variant">
                {continuousExecution
                  ? 'Inactive while Continuous Execution is enabled (destination country legal rules apply directly per lead).'
                  : 'Enforced in each lead’s phone-derived local timezone in addition to destination legal rules.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">Earliest Call Hour (Lead Local Time)</label>
              <select
                disabled={continuousExecution}
                value={callingHourStart}
                onChange={(e) => setCallingHourStart(e.target.value)}
                className="rounded-lg border border-border bg-surface px-3.5 py-2 text-sm text-on-surface focus:border-primary focus:outline-none disabled:cursor-not-allowed"
              >
                {Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`).map((val) => (
                  <option key={val} value={val}>
                    {val}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">Latest Call Hour (Lead Local Time)</label>
              <select
                disabled={continuousExecution}
                value={callingHourEnd}
                onChange={(e) => setCallingHourEnd(e.target.value)}
                className="rounded-lg border border-border bg-surface px-3.5 py-2 text-sm text-on-surface focus:border-primary focus:outline-none disabled:cursor-not-allowed"
              >
                {[...Array.from({ length: 23 }, (_, i) => `${String(i + 1).padStart(2, '0')}:00`), '23:59'].map((val) => (
                  <option key={val} value={val}>
                    {val}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <label className="text-xs font-semibold text-on-surface">Allowed Calling Days</label>
            <div className="flex flex-wrap gap-2">
              {DAY_LABELS.map((d) => {
                const active = callingDays.includes(d.id);
                return (
                  <button
                    key={d.id}
                    type="button"
                    disabled={continuousExecution}
                    onClick={() => toggleDay(d.id)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed ${
                      active
                        ? 'border-primary bg-primary text-on-primary'
                        : 'border-border bg-surface text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-border bg-surface p-3">
              <div>
                <div className="text-xs font-semibold text-on-surface">Block Saturday &amp; Sunday</div>
                <div className="text-[11px] text-on-surface-variant">
                  Defer weekend calls to Monday (only when Continuous Execution is off).
                </div>
              </div>
              <input
                type="checkbox"
                disabled={continuousExecution}
                checked={blockWeekends}
                onChange={(e) => setBlockWeekends(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-border bg-surface p-3">
              <div>
                <div className="text-xs font-semibold text-on-surface">Block US &amp; EU Public Holidays</div>
                <div className="text-[11px] text-on-surface-variant">
                  Defer leads in countries observing a public holiday (mandatory countries like FR/DE always enforce holidays).
                </div>
              </div>
              <input
                type="checkbox"
                disabled={continuousExecution}
                checked={blockHolidays}
                onChange={(e) => setBlockHolidays(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
            </label>
          </div>
        </div>

        {/* Manual Dialpad Optional Hours Enforcement */}
        <label className="flex cursor-pointer items-center justify-between rounded-xl border border-border bg-surface-elevated p-4">
          <div className="pr-4">
            <div className="text-xs font-semibold text-on-surface">
              Also apply office-hours window to Manual Dialpad calls
            </div>
            <div className="mt-0.5 text-xs text-on-surface-variant">
              Destination country legal quiet hours and DNC always apply to manual calls. Turn this on only if manual calls should also be restricted to office hours.
            </div>
          </div>
          <input
            type="checkbox"
            checked={enforceManualCallingHours}
            onChange={(e) => setEnforceManualCallingHours(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
        </label>

        {/* Retry Policy Controls */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-elevated p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-on-surface">Minimum Gap Between Retries</span>
              <span className="font-mono text-xs font-bold text-primary">
                {cooldownMinutes >= 60 ? `${Math.round((cooldownMinutes / 60) * 10) / 10} hrs` : `${cooldownMinutes} mins`}
              </span>
            </div>
            <input
              type="range"
              min="15"
              max="720"
              step="15"
              value={cooldownMinutes}
              onChange={(e) => setCooldownMinutes(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-surface accent-primary"
            />
          </div>

          <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-elevated p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-on-surface">Maximum Total Attempts per Lead</span>
              <span className="font-mono text-xs font-bold text-primary">{maxAttempts} attempts</span>
            </div>
            <input
              type="range"
              min="1"
              max="5"
              value={maxAttempts}
              onChange={(e) => setMaxAttempts(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-surface accent-primary"
            />
            <span className="text-[11px] text-on-surface-muted">
              Default: 3 total attempts (1 initial call + 2 automatic retries).
            </span>
          </div>
        </div>
      </div>

      {/* Destination-Specific Legal Calling Compliance Matrix (Always Enforced) */}
      {destinationPolicies.length > 0 && (
        <div className="rounded-xl border border-border bg-surface p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
            <div>
              <h3 className="text-sm font-semibold text-on-surface">
                Destination-Specific Legal Calling Compliance (Always Enforced)
              </h3>
              <p className="text-xs text-on-surface-variant">
                Resolved per lead from destination phone country &amp; area code (DST-aware). Server timezone is never used as a lead’s local time.
              </p>
            </div>
            <span className="rounded-full border border-success/30 bg-success-surface px-2.5 py-0.5 text-[11px] font-medium text-success">
              Mandatory Safeguard Active
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] text-on-surface-variant">
                  <th className="py-2 pr-3 font-medium">Destination</th>
                  <th className="py-2 pr-3 font-medium">24/7 Permitted</th>
                  <th className="py-2 pr-3 font-medium">Public Holidays</th>
                  <th className="py-2 font-medium">Enforced Calling Window</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {destinationPolicies.map((p) => (
                  <tr key={p.countryCode}>
                    <td className="py-2 pr-3 font-medium text-on-surface">{p.label}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                          p.is24x7LegallyPermitted
                            ? 'bg-success-surface text-success'
                            : 'bg-surface-elevated text-on-surface-variant border border-border'
                        }`}
                      >
                        {p.is24x7LegallyPermitted ? 'Yes (24/7)' : 'Quiet Hours Enforced'}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-on-surface-variant">
                      {p.blockPublicHolidays ? 'Blocked' : 'Permitted'}
                    </td>
                    <td className="py-2 text-on-surface-variant">{p.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
