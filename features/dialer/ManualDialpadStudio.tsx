'use client';

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { authenticatedFetch } from '@/lib/api/client';
import { normalizePhone, formatDisplayPhone } from '@/lib/telephony/phone';
import { Icon } from '@/lib/ui/icons';
import { Badge } from '@/components/ui/badge';
import { ManualCallHistoryPanel } from '@/features/dialer/ManualCallHistoryPanel';
import { sanitizeUserError } from '@/lib/telephony/canonical-outcomes';

type ManualLifecycleState =
  | 'IDLE'
  | 'INITIATING'
  | 'RINGING'
  | 'CONNECTED'
  | 'COMPLETED'
  | 'NO_ANSWER'
  | 'BUSY'
  | 'FAILED'
  | 'CANCELLED';

interface AuthorizedCallerId {
  e164: string;
  label: string;
  provider: string;
  isDefault: boolean;
}

interface LinkedLeadContext {
  id: string;
  name: string;
  company: string;
  phone: string;
  email?: string;
  status?: string;
  isDnc?: boolean;
}

interface ActiveManualSession {
  callId: string;
  retellCallId: string | null;
  destinationNumber: string;
  callerId: string;
  leadId: string | null;
  connectedAt: string | null;
  ringingDurationSeconds: number | null;
  finalDurationSeconds: number;
  outcome: string | null;
  failureReason: string | null;
}

function mapServerStatusToLifecycle(rawStatus: string, hasConnectedAt: boolean): ManualLifecycleState {
  const s = String(rawStatus || '').toLowerCase();
  if (s === 'registered' || s === 'queued' || s === 'initiated') return 'INITIATING';
  if (s === 'ringing') return 'RINGING';
  if (s === 'in_progress' || s === 'connected') return hasConnectedAt ? 'CONNECTED' : 'RINGING';
  if (s === 'completed') return 'COMPLETED';
  if (s === 'no_answer') return 'NO_ANSWER';
  if (s === 'busy') return 'BUSY';
  if (s === 'failed') return 'FAILED';
  if (s === 'cancelled') return 'CANCELLED';
  return 'INITIATING';
}

function isTerminalLifecycle(state: ManualLifecycleState): boolean {
  return ['COMPLETED', 'NO_ANSWER', 'BUSY', 'FAILED', 'CANCELLED'].includes(state);
}

function formatTimer(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60).toString().padStart(2, '0');
  const s = (safe % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export const ManualDialpadStudio: React.FC = () => {
  const searchParams = useSearchParams();
  const leadIdParam = searchParams.get('leadId');
  const phoneParam = searchParams.get('phone') || searchParams.get('dial');

  const [phoneNumber, setPhoneNumber] = useState(phoneParam ? decodeURIComponent(phoneParam) : '');
  const [callerIds, setCallerIds] = useState<AuthorizedCallerId[]>([]);
  const [selectedCallerId, setSelectedCallerId] = useState<string>('');
  const [linkedLead, setLinkedLead] = useState<LinkedLeadContext | null>(null);
  const [loadingLead, setLoadingLead] = useState(false);
  const [leadSearchQuery, setLeadSearchQuery] = useState('');
  const [leadSearchResults, setLeadSearchResults] = useState<LinkedLeadContext[]>([]);
  const [showLeadSuggestions, setShowLeadSuggestions] = useState(false);

  // Call lifecycle state
  const [lifecycle, setLifecycle] = useState<ManualLifecycleState>('IDLE');
  const [activeSession, setActiveSession] = useState<ActiveManualSession | null>(null);
  const [connectedSeconds, setConnectedSeconds] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [conflictCallId, setConflictCallId] = useState<string | null>(null);
  const [isReconciling, setIsReconciling] = useState(false);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);

  const inFlightRef = useRef(false);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clockTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTimers = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (clockTimerRef.current) {
      clearInterval(clockTimerRef.current);
      clockTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => stopTimers();
  }, [stopTimers]);

  // Load authorized caller IDs from server configuration
  useEffect(() => {
    let mounted = true;
    authenticatedFetch('/api/calls/caller-ids', { cache: 'no-store' })
      .then((res) => res.json())
      .then((json) => {
        if (!mounted || !json.success || !json.data) return;
        const list = (json.data.callerIds || []) as AuthorizedCallerId[];
        setCallerIds(list);
        if (json.data.defaultCallerId) {
          setSelectedCallerId(json.data.defaultCallerId);
        } else if (list[0]?.e164) {
          setSelectedCallerId(list[0].e164);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  // Load linked lead when opened from Lead Analysis or Leads table ("Call")
  useEffect(() => {
    if (!leadIdParam) return;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(leadIdParam.trim());
    if (!isUuid) return;

    let cancelled = false;
    setLoadingLead(true);
    authenticatedFetch(`/api/leads/${leadIdParam}`, { cache: 'no-store' })
      .then((res) => res.json())
      .then((json) => {
        if (cancelled || !json.success || !json.data) return;
        const row = json.data;
        setLinkedLead({
          id: row.id,
          name: row.name,
          company: row.company,
          phone: row.phone,
          email: row.email,
          status: row.status,
          isDnc: Boolean(row.isDnc),
        });
        if (!phoneParam && row.phone) {
          setPhoneNumber(row.phone);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingLead(false);
      });

    return () => {
      cancelled = true;
    };
  }, [leadIdParam, phoneParam]);

  // Live lead search combobox (Section 5.8)
  useEffect(() => {
    const q = leadSearchQuery.trim();
    if (q.length < 2) {
      setLeadSearchResults([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await authenticatedFetch(`/api/leads?search=${encodeURIComponent(q)}&limit=6`);
        const json = await res.json();
        if (!cancelled && json.success && Array.isArray(json.data)) {
          setLeadSearchResults(
            json.data.map((row: any) => ({
              id: row.id,
              name: row.name || row.full_name || 'Unnamed contact',
              company: row.company || row.company_name || '',
              phone: row.phone || row.phone_e164 || '',
              email: row.email || '',
              status: row.status,
              isDnc: Boolean(row.isDnc || row.is_dnc),
            }))
          );
        }
      } catch {
        if (!cancelled) setLeadSearchResults([]);
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [leadSearchQuery]);

  // Live phone validation
  const phoneValidation = useMemo(() => {
    if (!phoneNumber.trim()) return null;
    return normalizePhone(phoneNumber, 'US');
  }, [phoneNumber]);

  const keypadKeys = [
    { num: '1', sub: '' },
    { num: '2', sub: 'ABC' },
    { num: '3', sub: 'DEF' },
    { num: '4', sub: 'GHI' },
    { num: '5', sub: 'JKL' },
    { num: '6', sub: 'MNO' },
    { num: '7', sub: 'PQRS' },
    { num: '8', sub: 'TUV' },
    { num: '9', sub: 'WXYZ' },
    { num: '+', sub: 'INTL' },
    { num: '0', sub: 'OPER' },
    { num: '#', sub: '' },
  ];

  const handleKeyPress = (char: string) => {
    setErrorMessage(null);
    setPhoneNumber((prev) => {
      if (char === '+' && prev.includes('+')) return prev;
      if (char === '+' && prev.length > 0) return '+' + prev.replace(/^\+/, '');
      return prev + char;
    });
  };

  const handleBackspace = () => {
    setErrorMessage(null);
    setPhoneNumber((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    setErrorMessage(null);
    setPhoneNumber('');
  };

  // Poll verified server call status — timer ONLY starts when connected_at is confirmed
  const startPollingCall = useCallback(
    (callId: string) => {
      stopTimers();
      const pollStartedAt = Date.now();
      let timerStarted = false;

      const pollOnce = async () => {
        if (Date.now() - pollStartedAt > 15 * 60 * 1000) {
          stopTimers();
          return;
        }
        try {
          const res = await authenticatedFetch(`/api/calls/${callId}`, { cache: 'no-store' });
          if (res.ok) {
            const json = await res.json();
            if (json.success && json.data) {
              const serverCall = json.data;
              const nextState = mapServerStatusToLifecycle(serverCall.status, Boolean(serverCall.connected_at));
              setLifecycle(nextState);
              setActiveSession((prev) =>
                prev
                  ? {
                      ...prev,
                      retellCallId: serverCall.retell_call_id || prev.retellCallId,
                      connectedAt: serverCall.connected_at || prev.connectedAt,
                      ringingDurationSeconds: serverCall.ringing_duration_seconds ?? prev.ringingDurationSeconds,
                      finalDurationSeconds: Number(serverCall.duration_seconds || 0),
                      outcome: serverCall.outcome || prev.outcome,
                      failureReason: serverCall.failure_reason || serverCall.disconnection_reason || prev.failureReason,
                    }
                  : prev
              );

              if (nextState === 'CONNECTED' && serverCall.connected_at && !timerStarted) {
                timerStarted = true;
                const connectMs = Date.parse(serverCall.connected_at);
                setConnectedSeconds(Math.max(0, Math.floor((Date.now() - connectMs) / 1000)));
                clockTimerRef.current = setInterval(() => {
                  setConnectedSeconds(Math.max(0, Math.floor((Date.now() - connectMs) / 1000)));
                }, 1000);
              }

              if (isTerminalLifecycle(nextState)) {
                stopTimers();
                const isNonConnected = ['NO_ANSWER', 'BUSY', 'FAILED', 'CANCELLED'].includes(nextState);
                setConnectedSeconds(isNonConnected ? 0 : Number(serverCall.duration_seconds || 0));
                setHistoryRefreshKey((k) => k + 1);
                return;
              }
            }
          }
        } catch {
          // retry on transient error
        }

        const intervalMs = Date.now() - pollStartedAt > 20_000 ? 3500 : 2000;
        pollTimerRef.current = setTimeout(pollOnce, intervalMs);
      };

      pollTimerRef.current = setTimeout(pollOnce, 1800);
    },
    [stopTimers]
  );

  const isCallInProgress = ['INITIATING', 'RINGING', 'CONNECTED'].includes(lifecycle);

  const handleStartCall = async () => {
    // Duplicate-click & active-call guard
    if (inFlightRef.current || isSubmitting || isCallInProgress) return;

    setErrorMessage(null);
    setConflictCallId(null);

    if (!phoneNumber.trim()) {
      setErrorMessage('Please enter a valid international phone number (e.g. +14155552671).');
      return;
    }

    const norm = normalizePhone(phoneNumber, 'US');
    if (!norm.isValid || !norm.e164) {
      setErrorMessage(norm.reason || 'Invalid phone number. Use E.164 format starting with + and country code.');
      return;
    }

    if (linkedLead?.isDnc) {
      setErrorMessage(`Cannot dial ${linkedLead.name}: this lead is marked Do Not Call (DNC).`);
      return;
    }

    inFlightRef.current = true;
    setIsSubmitting(true);
    setLifecycle('INITIATING');
    setConnectedSeconds(0);
    stopTimers();

    const idempotencyKey = `manual_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    try {
      const res = await authenticatedFetch('/api/calls/manual', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          phoneNumber: norm.e164,
          leadId: linkedLead?.id || null,
          callerId: selectedCallerId || undefined,
          idempotencyKey,
          recordCall: true,
        }),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success || !json.data) {
        const errMsg = json.error?.message || (typeof json.error === 'string' ? json.error : 'Failed to initiate manual call.');
        if (json.error?.activeCallId) {
          setConflictCallId(json.error.activeCallId);
        }
        setLifecycle('FAILED');
        setErrorMessage(errMsg);
        setHistoryRefreshKey((k) => k + 1);
        return;
      }

      const { call, destinationNumber, callerId, retellCallId } = json.data;
      setActiveSession({
        callId: call.id,
        retellCallId: retellCallId || call.retell_call_id || null,
        destinationNumber: destinationNumber || norm.e164,
        callerId: callerId || selectedCallerId || '',
        leadId: call.lead_id || linkedLead?.id || null,
        connectedAt: call.connected_at || null,
        ringingDurationSeconds: null,
        finalDurationSeconds: 0,
        outcome: null,
        failureReason: null,
      });

      // Provider accepted request — remain in INITIATING until verified webhook transitions to RINGING / CONNECTED
      setLifecycle(mapServerStatusToLifecycle(call.status || 'queued', Boolean(call.connected_at)));
      setHistoryRefreshKey((k) => k + 1);
      startPollingCall(call.id);
    } catch (err: unknown) {
      setLifecycle('FAILED');
      setErrorMessage(err instanceof Error ? err.message : 'Network error initiating outbound call.');
      setHistoryRefreshKey((k) => k + 1);
    } finally {
      inFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleReconcileConflict = async () => {
    if (!conflictCallId) return;
    setIsReconciling(true);
    try {
      const res = await authenticatedFetch(`/api/calls/${conflictCallId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reconcile' }),
      });
      const json = await res.json();
      if (json.success) {
        setConflictCallId(null);
        setErrorMessage(null);
        setLifecycle('IDLE');
        setHistoryRefreshKey((k) => k + 1);
      } else {
        setErrorMessage(json.error?.message || 'Could not reconcile active call.');
      }
    } catch {
      setErrorMessage('Failed to reconcile call with provider.');
    } finally {
      setIsReconciling(false);
    }
  };

  const handleResetDialer = () => {
    stopTimers();
    setLifecycle('IDLE');
    setActiveSession(null);
    setConnectedSeconds(0);
    setErrorMessage(null);
    setConflictCallId(null);
  };

  const handleRedialFromHistory = (phone: string, leadId?: string | null) => {
    handleResetDialer();
    setPhoneNumber(phone);
    if (leadId) {
      authenticatedFetch(`/api/leads/${leadId}`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => {
          if (j.success && j.data) {
            setLinkedLead({
              id: j.data.id,
              name: j.data.name,
              company: j.data.company,
              phone: j.data.phone,
              email: j.data.email,
              status: j.data.status,
              isDnc: Boolean(j.data.isDnc),
            });
          }
        })
        .catch(() => {});
    } else {
      setLinkedLead(null);
    }
  };

  const lifecycleTone =
    lifecycle === 'CONNECTED' || lifecycle === 'COMPLETED'
      ? 'success'
      : lifecycle === 'INITIATING' || lifecycle === 'RINGING'
        ? 'info'
        : lifecycle === 'NO_ANSWER' || lifecycle === 'BUSY'
          ? 'warning'
          : lifecycle === 'FAILED' || lifecycle === 'CANCELLED'
            ? 'error'
            : 'neutral';

  return (
    <div className="flex flex-col w-full bg-background min-h-[calc(100vh-4rem)] p-4 sm:p-6">
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-border">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-3 text-xs">
              <Link href="/workstation" className="inline-flex items-center gap-1 text-primary hover:underline font-medium">
                <Icon name="arrow_back" size={14} />
                <span>Workstation &amp; Active Call Console</span>
              </Link>
              <span className="text-on-surface-variant">·</span>
              <Link href="/leads" className="text-on-surface-variant hover:text-primary font-medium">
                Leads CRM
              </Link>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-on-surface flex items-center gap-2.5">
              <Icon name="phone" size={24} className="text-primary" />
              <span>Manual Dialpad</span>
            </h1>
            <p className="text-xs sm:text-sm text-on-surface-variant">
              Call a lead or any number. Every call is saved automatically.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={lifecycleTone}>{lifecycle}</Badge>
            {activeSession && (
              <span className="font-mono text-sm font-semibold tabular-nums px-2.5 py-1 rounded-lg bg-surface border border-border text-on-surface">
                {formatTimer(connectedSeconds)}
              </span>
            )}
          </div>
        </div>

        {/* Main 2-Column Responsive Grid: Left Dialpad Cockpit | Right Permanent Manual Call History */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Dialpad Column */}
          <div className="xl:col-span-4 bg-surface rounded-xl border border-border p-5 flex flex-col gap-4 shadow-xs">
            {/* Linked Lead Banner (when calling from a Lead record) */}
            {loadingLead ? (
              <div className="p-3 rounded-lg bg-surface-elevated border border-border text-xs text-on-surface-variant">
                Loading lead context...
              </div>
            ) : linkedLead ? (
              <div className="p-3 rounded-lg bg-primary/10 border border-primary/25 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-primary">Linked Lead</div>
                  <div className="text-sm font-semibold text-on-surface truncate">{linkedLead.name}</div>
                  <div className="text-xs text-on-surface-variant truncate">
                    {linkedLead.company} {linkedLead.email ? `· ${linkedLead.email}` : ''}
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <Link
                      href={`/leads?leadId=${encodeURIComponent(linkedLead.id)}`}
                      className="text-[11px] font-semibold text-primary hover:underline"
                    >
                      Open Lead Analysis
                    </Link>
                    {linkedLead.isDnc && <Badge tone="error">DNC BLOCKED</Badge>}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setLinkedLead(null)}
                  className="text-xs text-on-surface-variant hover:text-on-surface px-1.5 py-0.5 rounded border border-border bg-surface"
                  title="Unlink lead to dial an arbitrary number"
                >
                  Unlink
                </button>
              </div>
            ) : (
              <div className="relative flex flex-col gap-1">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">
                  Search lead (optional)
                </label>
                <input
                  type="search"
                  value={leadSearchQuery}
                  onChange={(e) => {
                    setLeadSearchQuery(e.target.value);
                    setShowLeadSuggestions(true);
                  }}
                  onFocus={() => setShowLeadSuggestions(true)}
                  onBlur={() => setTimeout(() => setShowLeadSuggestions(false), 180)}
                  placeholder="Type a contact name, company, or phone..."
                  className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none"
                />
                {showLeadSuggestions && leadSearchResults.length > 0 && (
                  <div className="absolute top-full left-0 right-0 z-30 mt-1 max-h-48 overflow-y-auto rounded-lg border border-border bg-surface shadow-lg">
                    {leadSearchResults.map((candidate) => (
                      <button
                        key={candidate.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setLinkedLead(candidate);
                          if (candidate.phone) setPhoneNumber(candidate.phone);
                          setLeadSearchQuery('');
                          setShowLeadSuggestions(false);
                        }}
                        className="flex w-full items-center justify-between border-b border-border/50 px-3 py-2 text-left text-xs last:border-b-0 hover:bg-surface-secondary"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-on-surface">{candidate.name}</div>
                          <div className="truncate text-[11px] text-on-surface-variant">{candidate.company || 'No company'}</div>
                        </div>
                        <span className="ml-2 shrink-0 font-mono text-[11px] text-primary">{candidate.phone}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Caller ID Selector */}
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">
                Call from
              </label>
              <select
                aria-label="Call from phone number"
                value={selectedCallerId}
                onChange={(e) => setSelectedCallerId(e.target.value)}
                disabled={isCallInProgress}
                className="w-full px-3 py-2 rounded-lg bg-surface-elevated border border-border text-xs font-mono font-semibold text-on-surface focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-60"
              >
                {callerIds.length === 0 ? (
                  <option value="">Default outbound number</option>
                ) : (
                  callerIds.map((c) => (
                    <option key={c.e164} value={c.e164}>
                      {c.label.replace(/\s*\(Primary Retell Trunk\)/i, '')}
                    </option>
                  ))
                )}
              </select>
            </div>

            {/* Phone Display & Keyboard/Paste Input */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-surface-elevated border border-border focus-within:border-primary">
                <input
                  type="tel"
                  inputMode="tel"
                  aria-label="Phone number to dial"
                  value={phoneNumber}
                  onChange={(e) => {
                    setErrorMessage(null);
                    setPhoneNumber(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !isCallInProgress && !isSubmitting) {
                      e.preventDefault();
                      handleStartCall();
                    }
                  }}
                  disabled={isCallInProgress}
                  placeholder="+1 (415) 555-2671"
                  className="bg-transparent text-xl font-mono font-bold text-on-surface tracking-wide focus:outline-none w-full disabled:opacity-60"
                />
                {phoneNumber && !isCallInProgress && (
                  <>
                    <button
                      type="button"
                      onClick={handleBackspace}
                      className="p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface transition-colors"
                      aria-label="Backspace"
                      title="Backspace"
                    >
                      <Icon name="backspace" size={18} />
                    </button>
                    <button
                      type="button"
                      onClick={handleClear}
                      className="px-2 py-1 rounded-lg text-[11px] font-semibold text-on-surface-variant hover:text-error hover:bg-surface transition-colors"
                      aria-label="Clear number"
                    >
                      Clear
                    </button>
                  </>
                )}
              </div>

              {/* Live E.164 Validation Readout */}
              <div className="min-h-[18px] text-[11px] font-mono px-1">
                {phoneValidation ? (
                  phoneValidation.isValid ? (
                    <span className="text-success">
                      Valid E.164: {formatDisplayPhone(phoneValidation.e164)} ({phoneValidation.e164} · {phoneValidation.country || 'Intl'})
                    </span>
                  ) : (
                    <span className="text-error">{phoneValidation.reason}</span>
                  )
                ) : (
                  <span className="text-on-surface-variant">Supports international numbers (+44, +49, +1, etc.)</span>
                )}
              </div>
            </div>

            {/* Keypad Grid (0-9, +, #) */}
            <div className="grid grid-cols-3 gap-2.5">
              {keypadKeys.map((k) => (
                <button
                  key={k.num}
                  type="button"
                  disabled={isCallInProgress}
                  onClick={() => handleKeyPress(k.num)}
                  className="h-14 rounded-xl bg-surface-elevated hover:bg-surface-secondary border border-border flex flex-col items-center justify-center transition-colors active:scale-[0.98] disabled:opacity-50"
                >
                  <span className="text-lg font-bold text-on-surface font-mono leading-none">{k.num}</span>
                  {k.sub && (
                    <span className="text-[9px] font-mono text-on-surface-variant tracking-widest uppercase mt-1">
                      {k.sub}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {/* Error Banner */}
            {errorMessage && (
              <div className="p-3 rounded-lg bg-error-surface border border-error/25 text-error text-xs flex flex-col gap-2">
                <div className="flex items-start gap-2">
                  <Icon name="error" size={16} className="shrink-0 mt-0.5" />
                  <span>{errorMessage}</span>
                </div>
                {conflictCallId && (
                  <button
                    type="button"
                    disabled={isReconciling}
                    onClick={handleReconcileConflict}
                    className="self-start px-3 py-1 rounded-md bg-surface text-on-surface border border-border text-[11px] font-semibold hover:bg-surface-elevated"
                  >
                    {isReconciling ? 'Reconciling...' : 'Sync / Release Stuck Call'}
                  </button>
                )}
              </div>
            )}

            {/* Primary Call Action */}
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={handleStartCall}
                disabled={isSubmitting || isCallInProgress || !phoneValidation?.isValid || Boolean(linkedLead?.isDnc)}
                className="w-full py-3.5 rounded-xl bg-primary text-on-primary text-sm font-bold hover:bg-primary/90 disabled:opacity-50 transition-colors flex items-center justify-center gap-2 shadow-sm"
              >
                <Icon name="phone" size={18} />
                <span>
                  {isSubmitting
                    ? 'Initiating Call...'
                    : lifecycle === 'INITIATING'
                      ? 'Calling...'
                      : lifecycle === 'RINGING'
                        ? 'Ringing (Timer starts on answer)...'
                        : lifecycle === 'CONNECTED'
                          ? `Connected (${formatTimer(connectedSeconds)})`
                          : 'Place Manual Outbound Call'}
                </span>
              </button>

              {lifecycle !== 'IDLE' && (
                <button
                  type="button"
                  onClick={handleResetDialer}
                  className="w-full py-2 rounded-lg bg-surface-elevated hover:bg-surface-secondary border border-border text-xs font-medium text-on-surface"
                >
                  {isCallInProgress ? 'Detach Live Monitor (Call Continues in Console)' : 'Ready for Next Call'}
                </button>
              )}
            </div>

            {/* Active Provider-Backed Session Status Card */}
            {activeSession && (
              <div className="p-3.5 rounded-xl bg-surface-elevated border border-border text-xs flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-on-surface">Live Provider Status</span>
                  <Badge tone={lifecycleTone}>{lifecycle}</Badge>
                </div>
                <div className="flex justify-between text-on-surface-variant">
                  <span>Destination</span>
                  <span className="font-mono text-on-surface">{activeSession.destinationNumber}</span>
                </div>
                <div className="flex justify-between text-on-surface-variant">
                  <span>Conversation Timer</span>
                  <span className="font-mono font-semibold text-on-surface tabular-nums">
                    {activeSession.connectedAt ? formatTimer(connectedSeconds) : '00:00 (Awaiting answer)'}
                  </span>
                </div>
                {activeSession.retellCallId && (
                  <div className="flex justify-between text-on-surface-variant">
                    <span>Provider Call ID</span>
                    <span className="font-mono text-[10px] text-on-surface truncate max-w-[160px]" title={activeSession.retellCallId}>
                      {activeSession.retellCallId}
                    </span>
                  </div>
                )}
                {activeSession.outcome && (
                  <div className="flex justify-between text-on-surface-variant">
                    <span>Outcome</span>
                    <span className="font-semibold text-on-surface">{activeSession.outcome}</span>
                  </div>
                )}
                <div className="pt-1.5 border-t border-border/70 flex items-center justify-between">
                  <Link href="/workstation" className="text-[11px] font-semibold text-primary hover:underline">
                    View in Active Call Console →
                  </Link>
                </div>
              </div>
            )}
          </div>

          {/* Permanent Manual Call History Column */}
          <div className="xl:col-span-8 min-w-0">
            <ManualCallHistoryPanel
              refreshTrigger={historyRefreshKey}
              onRedialNumber={handleRedialFromHistory}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
