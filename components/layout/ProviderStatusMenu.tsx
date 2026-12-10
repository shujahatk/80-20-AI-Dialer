'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Activity, CheckCircle2, AlertTriangle, CircleDashed } from 'lucide-react';

type ServiceKey = 'retell' | 'twilio' | 'supabase' | 'anthropic' | 'resend';

interface StatusPayload {
  mode?: string;
  providers?: Record<string, string>;
  retellHealth?: { status?: string; configured?: boolean };
}

function displayStatus(raw?: string, live?: string) {
  if (live === 'healthy') return { label: 'Connected', tone: 'success' as const };
  if (live === 'degraded') return { label: 'Slow', tone: 'warning' as const };
  if (live === 'unreachable') return { label: 'Disconnected', tone: 'error' as const };
  const value = (raw || '').toLowerCase();
  if (value === 'configured') return { label: 'Connected', tone: 'success' as const };
  if (value === 'untested') return { label: 'Not checked', tone: 'neutral' as const };
  if (value === 'missing' || value === 'invalid') return { label: 'Needs setup', tone: 'error' as const };
  return { label: 'Unknown', tone: 'neutral' as const };
}

function toneClass(tone: 'success' | 'warning' | 'error' | 'neutral') {
  if (tone === 'success') return 'text-success';
  if (tone === 'warning') return 'text-warning';
  if (tone === 'error') return 'text-error';
  return 'text-on-surface-variant';
}

export function ProviderStatusMenu({ collapsed }: { collapsed: boolean }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [payload, setPayload] = useState<StatusPayload | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, []);

  const rows: Array<{ key: ServiceKey; name: string; live?: string }> = [
    { key: 'retell', name: 'Calling', live: payload?.retellHealth?.status },
    { key: 'twilio', name: 'Phone line' },
    { key: 'supabase', name: 'Database' },
    { key: 'anthropic', name: 'AI analysis' },
    { key: 'resend', name: 'Email' },
  ];

  const summary = (() => {
    if (!loaded) return { label: 'System status', dot: 'bg-on-surface-muted' };
    const statuses = rows.map((row) => displayStatus(payload?.providers?.[row.key], row.live));
    if (statuses.some((item) => item.tone === 'error')) {
      return { label: 'Check connections', dot: 'bg-error' };
    }
    if (statuses.some((item) => item.tone === 'warning')) {
      return { label: 'Degraded service', dot: 'bg-warning' };
    }
    return { label: 'All systems ready', dot: 'bg-success' };
  })();

  const load = async () => {
    setOpen((prev) => !prev);
    if (loaded) return;
    try {
      const res = await fetch('/api/providers/status');
      const json = await res.json();
      setPayload(json.success ? json.data : null);
    } catch {
      setPayload(null);
    } finally {
      setLoaded(true);
    }
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={load}
        className={`flex w-full items-center rounded text-[12px] text-sidebar-text/75 transition-colors duration-fast hover:bg-sidebar-hover hover:text-sidebar-text ${
          collapsed ? 'justify-center p-2' : 'justify-between px-2.5 py-1.5'
        }`}
        title="System connection status"
        aria-label="System connection status"
        aria-expanded={open}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${summary.dot}`} />
          {!collapsed && (
            <span className="truncate text-[11px] font-medium text-sidebar-text/80">{summary.label}</span>
          )}
        </div>
        {!collapsed && <Activity className="h-3.5 w-3.5 shrink-0 text-sidebar-text/40" />}
      </button>

      {open && (
        <div
          className={`absolute bottom-full z-50 mb-2 rounded-lg border border-border bg-surface p-3 text-on-surface shadow-xl rm-panel ${
            collapsed ? 'left-16 w-64' : 'left-0 right-0'
          }`}
        >
          <div className="flex items-center justify-between border-b border-border pb-2">
            <span className="text-[12px] font-semibold">System connections</span>
          </div>
          <div className="flex flex-col gap-1.5 py-2 text-[11px]">
            {rows.map((row) => {
              const status = displayStatus(payload?.providers?.[row.key], row.live);
              const Icon =
                status.tone === 'success'
                  ? CheckCircle2
                  : status.tone === 'warning' || status.tone === 'error'
                    ? AlertTriangle
                    : CircleDashed;
              return (
                <div key={row.key} className="flex items-center justify-between gap-2">
                  <span className="text-on-surface-muted">{row.name}</span>
                  <span className={`inline-flex items-center gap-1 font-medium ${toneClass(status.tone)}`}>
                    <Icon className="h-3 w-3" />
                    {loaded ? status.label : 'Checking'}
                  </span>
                </div>
              );
            })}
          </div>
          <Link
            href="/settings?tab=providers"
            onClick={() => setOpen(false)}
            className="mt-1 block border-t border-border pt-2 text-center text-[11px] font-medium text-primary hover:underline"
          >
            Manage connections
          </Link>
        </div>
      )}
    </div>
  );
}
