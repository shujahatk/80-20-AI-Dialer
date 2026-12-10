'use client';

import React, { useState, useEffect } from 'react';
import { Icon } from '@/lib/ui/icons';
import { authenticatedFetch } from '@/lib/api/client';

const DAY_LABELS = [
  { id: 1, label: 'Mon' },
  { id: 2, label: 'Tue' },
  { id: 3, label: 'Wed' },
  { id: 4, label: 'Thu' },
  { id: 5, label: 'Fri' },
  { id: 6, label: 'Sat' },
  { id: 0, label: 'Sun' },
];

export function WorkingHoursPanel() {
  const [startHour, setStartHour] = useState(9);
  const [endHour, setEndHour] = useState(18);
  const [callingDays, setCallingDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [useRecipientTimezone, setUseRecipientTimezone] = useState(true);
  const [blockWeekends, setBlockWeekends] = useState(true);
  const [blockHolidays, setBlockHolidays] = useState(true);
  const [cooldownMinutes, setCooldownMinutes] = useState(120);
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    authenticatedFetch('/api/settings')
      .then((res) => res.json())
      .then((json) => {
        const s = json?.data?.settings;
        if (!s) return;
        if (typeof s.calling_hour_start === 'number') setStartHour(s.calling_hour_start);
        if (typeof s.calling_hour_end === 'number') setEndHour(s.calling_hour_end);
        if (Array.isArray(s.calling_days)) setCallingDays(s.calling_days);
        if (typeof s.use_recipient_timezone === 'boolean') setUseRecipientTimezone(s.use_recipient_timezone);
        if (typeof s.block_weekends === 'boolean') setBlockWeekends(s.block_weekends);
        if (typeof s.block_holidays === 'boolean') setBlockHolidays(s.block_holidays);
        if (typeof s.retry_cooldown_minutes === 'number') setCooldownMinutes(s.retry_cooldown_minutes);
        if (typeof s.max_lifetime_attempts === 'number') setMaxAttempts(s.max_lifetime_attempts);
      })
      .finally(() => setIsLoading(false));
  }, []);

  const toggleDay = (dayId: number) => {
    setCallingDays((prev) => (prev.includes(dayId) ? prev.filter((d) => d !== dayId) : [...prev, dayId]));
  };

  const handleSave = async () => {
    setIsSaving(true);
    setNotice(null);
    try {
      const effectiveDays = blockWeekends ? callingDays.filter((d) => d !== 0 && d !== 6) : callingDays;
      const res = await authenticatedFetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          calling_hour_start: startHour,
          calling_hour_end: endHour,
          calling_days: effectiveDays.length > 0 ? effectiveDays : [1, 2, 3, 4, 5],
          use_recipient_timezone: useRecipientTimezone,
          block_weekends: blockWeekends,
          block_holidays: blockHolidays,
          retry_cooldown_minutes: cooldownMinutes,
          max_lifetime_attempts: maxAttempts,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        setNotice({ type: 'error', message: json.error || 'Could not save working hours.' });
      } else {
        setNotice({ type: 'success', message: 'Calling hours and retry limits saved. Campaigns enforce these immediately.' });
      }
    } catch {
      setNotice({ type: 'error', message: 'Could not save working hours.' });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return <div className="rounded-xl border border-border bg-surface p-8 text-sm text-on-surface-variant">Loading working hours...</div>;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name="schedule" size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">Calling Hours &amp; Attempt Limits</h2>
              <p className="text-xs text-on-surface-variant">
                Enforced automatically before every campaign call so leads are never called too early, too late, or too many times.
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

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-on-surface">Earliest Call Hour (Local Time)</label>
            <select
              value={startHour}
              onChange={(e) => setStartHour(Number(e.target.value))}
              className="rounded-lg border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-on-surface focus:border-primary focus:outline-none"
            >
              {Array.from({ length: 14 }, (_, i) => i + 6).map((h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-on-surface">Latest Call Hour (Local Time)</label>
            <select
              value={endHour}
              onChange={(e) => setEndHour(Number(e.target.value))}
              className="rounded-lg border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-on-surface focus:border-primary focus:outline-none"
            >
              {Array.from({ length: 12 }, (_, i) => i + 12).map((h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Allowed Days */}
        <div className="flex flex-col gap-2">
          <label className="text-xs font-semibold text-on-surface">Allowed Calling Days</label>
          <div className="flex flex-wrap gap-2">
            {DAY_LABELS.map((d) => {
              const active = callingDays.includes(d.id);
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => toggleDay(d.id)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-primary bg-primary text-on-primary'
                      : 'border-border bg-surface-elevated text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {d.label}
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between rounded-xl border border-border bg-surface-elevated p-4">
          <div>
            <div className="text-xs font-semibold text-on-surface">Use each lead&apos;s local timezone</div>
            <div className="text-xs text-on-surface-variant">
              Calculates each supplier&apos;s local time from their phone area code and country before dialing.
            </div>
          </div>
          <input
            type="checkbox"
            checked={useRecipientTimezone}
            onChange={(e) => setUseRecipientTimezone(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
        </label>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-border bg-surface-elevated p-4">
            <div>
              <div className="text-xs font-semibold text-on-surface">Block Saturday &amp; Sunday calling</div>
              <div className="text-xs text-on-surface-variant">Automatically pause campaigns on weekends.</div>
            </div>
            <input
              type="checkbox"
              checked={blockWeekends}
              onChange={(e) => setBlockWeekends(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-border bg-surface-elevated p-4">
            <div>
              <div className="text-xs font-semibold text-on-surface">Respect public holidays</div>
              <div className="text-xs text-on-surface-variant">Avoid calling on major US and EU holidays.</div>
            </div>
            <input
              type="checkbox"
              checked={blockHolidays}
              onChange={(e) => setBlockHolidays(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-elevated p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-on-surface">Minimum gap between retries</span>
              <span className="font-mono text-xs font-bold text-primary">
                {cooldownMinutes >= 60 ? `${Math.round((cooldownMinutes / 60) * 10) / 10} hrs` : `${cooldownMinutes} mins`}
              </span>
            </div>
            <input
              type="range"
              min="30"
              max="720"
              step="30"
              value={cooldownMinutes}
              onChange={(e) => setCooldownMinutes(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-surface accent-primary"
            />
          </div>

          <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-elevated p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-on-surface">Maximum attempts per lead</span>
              <span className="font-mono text-xs font-bold text-primary">{maxAttempts} attempts</span>
            </div>
            <input
              type="range"
              min="1"
              max="8"
              value={maxAttempts}
              onChange={(e) => setMaxAttempts(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-surface accent-primary"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
