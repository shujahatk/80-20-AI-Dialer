'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { getCachedValue, setCachedValue } from '@/lib/api/cache';
import { CallAuditHeader } from '@/features/calls/CallAuditHeader';
import { PageShell } from '@/components/ui/page-shell';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { TableSkeleton } from '@/components/ui/skeleton';
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  CANONICAL_OUTCOME_LIST,
  getCanonicalOutcomeMeta,
  toCanonicalOutcome,
  type CanonicalOutcomeCode,
} from '@/lib/telephony/canonical-outcomes';
import { formatBrusselsDateTime } from '@/lib/telephony/timezone';
import type { Call, CallOutcome, CallStatus, TranscriptEntry } from '@/types';

const CallDetailDrawer = dynamic(
  () => import('@/features/calls/CallDetailDrawer').then((m) => m.CallDetailDrawer),
  { ssr: false }
);

type HydratedCallItem = Call & {
  callType: 'manual_outbound' | 'campaign';
  isUnlinked: boolean;
  canonicalOutcome: CanonicalOutcomeCode;
  canonicalLabel: string;
  answeredByHuman: boolean;
  startedAtIso: string;
  summary: string | null;
  transcriptTurns: TranscriptEntry[];
  extractedData: Record<string, unknown> | null;
};

function parseTranscriptTurns(raw: Record<string, unknown>): TranscriptEntry[] {
  const turns = Array.isArray(raw.transcript_turns) ? (raw.transcript_turns as Array<Record<string, unknown>>) : [];
  if (turns.length > 0) {
    return turns
      .map((t, idx) => {
        const text = String(t.body || t.text || '').trim();
        if (!text) return null;
        const isAi = /^(agent|ai|rachel|assistant)\s*:/i.test(text) || t.speaker === 'ai';
        return {
          id: String(t.id || `tr_${idx}`),
          speaker: isAi ? ('ai' as const) : ('prospect' as const),
          speakerName: isAi ? 'AI Agent' : 'Supplier',
          text: text.replace(/^(agent|ai|rachel|assistant|user|prospect|lead)\s*:\s*/i, ''),
          timestamp: t.created_at ? formatBrusselsDateTime(String(t.created_at)) : '',
          timeSeconds: idx * 5,
        };
      })
      .filter(Boolean) as TranscriptEntry[];
  }
  const plain = typeof raw.transcript === 'string' ? raw.transcript.trim() : '';
  if (!plain) return [];
  return plain
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, idx) => {
      const isAi = /^(agent|ai|rachel|assistant)\s*:/i.test(line);
      return {
        id: `tr_line_${idx}`,
        speaker: isAi ? ('ai' as const) : ('prospect' as const),
        speakerName: isAi ? 'AI Agent' : 'Supplier',
        text: line.replace(/^(agent|ai|rachel|assistant|user|prospect|lead)\s*:\s*/i, ''),
        timestamp: '',
        timeSeconds: idx * 5,
      };
    });
}

function mapCall(c: Record<string, unknown>): HydratedCallItem {
  const durationSec = Number(c.duration_seconds) || 0;
  const mins = Math.floor(durationSec / 60);
  const secs = durationSec % 60;
  const lead = c.lead as Record<string, unknown> | undefined;
  const startedAtIso = String(c.started_at || c.created_at || '');
  const isManual = c.call_type === 'manual_outbound' || !c.campaign_id;
  const isUnlinked = !c.lead_id;

  const canonicalOutcome: CanonicalOutcomeCode =
    (c.canonical_outcome as CanonicalOutcomeCode) ||
    toCanonicalOutcome({
      outcome: String(c.outcome || c.qualification_status || ''),
      status: String(c.status || ''),
      disconnectionReason: c.disconnection_reason ? String(c.disconnection_reason) : undefined,
      durationSeconds: durationSec,
    });
  const meta = getCanonicalOutcomeMeta(canonicalOutcome);
  const answeredByHuman =
    typeof c.answered_by_human === 'boolean' ? c.answered_by_human : meta.answeredByHuman;

  // Show real AI agent name for AI calls (never "admin")
  const callerLabel =
    (typeof c.agent_name === 'string' && c.agent_name.trim()) ||
    (!isManual ? 'AI Agent (Rachel)' : (c.initiator as any)?.name || 'AI Agent (Rachel)');

  return {
    id: String(c.id),
    sessionId: String(c.id),
    leadId: String(c.lead_id || ''),
    leadName: lead ? String(lead.full_name || lead.name || 'Unnamed contact') : `Unknown – ${String(c.to_number || '')}`,
    leadTitle: lead ? String(lead.job_title || lead.title || '') : '',
    company: lead ? String(lead.company_name || lead.company || '—') : '—',
    phone: String(c.to_number || (lead ? lead.phone_e164 || lead.phone : '') || '—'),
    campaignId: String(c.campaign_id || 'manual'),
    campaignName: isManual ? 'Manual Dialpad' : String(c.campaign_name || 'Campaign'),
    agentId: String(c.agent_id || 'ai_agent'),
    agentName: callerLabel,
    status: (c.status || 'completed') as CallStatus,
    outcome: canonicalOutcome as unknown as CallOutcome,
    outcomeLabel: meta.shortLabel,
    canonicalOutcome,
    canonicalLabel: meta.shortLabel,
    answeredByHuman,
    durationSeconds: durationSec,
    durationFormatted: `${mins}:${secs.toString().padStart(2, '0')}`,
    timestamp: startedAtIso ? formatBrusselsDateTime(startedAtIso) : 'Unknown',
    startedAtIso,
    sentimentScore: 0,
    sentimentLabel: '',
    audioUrl: typeof c.recording_url === 'string' && c.recording_url ? c.recording_url : undefined,
    transcript: [],
    transcriptTurns: parseTranscriptTurns(c),
    summary: (typeof c.summary === 'string' && c.summary) || (typeof c.outcome_notes === 'string' ? c.outcome_notes : null),
    extractedData: (c.extracted_data as Record<string, unknown>) || null,
    callType: isManual ? 'manual_outbound' : 'campaign',
    isUnlinked,
  };
}

function CallsPageInner() {
  const searchParams = useSearchParams();
  const initialOutcome = searchParams.get('outcome') || (searchParams.get('status') === 'completed' ? 'picked_up' : 'all');
  const initialCallId = searchParams.get('callId');
  const initialSearch = searchParams.get('search') || '';

  const [calls, setCalls] = useState<HydratedCallItem[]>([]);
  const [callTypeTab, setCallTypeTab] = useState<'all' | 'manual_outbound' | 'campaign'>('all');
  const [selectedCallId, setSelectedCallId] = useState<string | null>(initialCallId);
  const [selectedCallTranscripts, setSelectedCallTranscripts] = useState<TranscriptEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState(initialSearch);
  const [outcomeFilter, setOutcomeFilter] = useState<string>(initialOutcome.toLowerCase());
  const [dateFilter, setDateFilter] = useState('All');

  useEffect(() => {
    if (initialCallId) setSelectedCallId(initialCallId);
  }, [initialCallId]);

  useEffect(() => {
    async function loadCalls() {
      const cacheKey = `/api/calls?limit=200&callType=${callTypeTab}`;
      const cached = getCachedValue<HydratedCallItem[]>(cacheKey, 20_000);
      if (cached) {
        setCalls(cached);
        setIsLoading(false);
      } else {
        setIsLoading(true);
      }

      try {
        const res = await fetch(cacheKey, { cache: 'no-store' });
        const json = await res.json();
        if (json.success && Array.isArray(json.data)) {
          const mapped = json.data.map((c: Record<string, unknown>) => mapCall(c));
          setCalls(mapped);
          setCachedValue(cacheKey, mapped);
        } else {
          setCalls([]);
        }
      } catch {
        if (!cached) setCalls([]);
      } finally {
        setIsLoading(false);
      }
    }
    loadCalls();
  }, [callTypeTab]);

  // Hydrate transcript from already-fetched call turns first, with fallback to /api/calls/:id/transcripts (fixes B17)
  useEffect(() => {
    if (!selectedCallId) {
      setSelectedCallTranscripts([]);
      return;
    }
    const existing = calls.find((c) => c.id === selectedCallId);
    if (existing && existing.transcriptTurns.length > 0) {
      setSelectedCallTranscripts(existing.transcriptTurns);
      return;
    }

    let cancelled = false;
    fetch(`/api/calls/${selectedCallId}/transcripts`)
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        if (json.success && Array.isArray(json.data) && json.data.length > 0) {
          const mapped: TranscriptEntry[] = json.data.map((t: Record<string, unknown>, idx: number) => ({
            id: String(t.id || `tr_${idx}`),
            speaker: t.speaker === 'ai' ? 'ai' : 'prospect',
            speakerName: t.speaker === 'ai' ? 'AI Agent' : 'Supplier',
            text: String(t.text || t.body || ''),
            timestamp: t.created_at ? formatBrusselsDateTime(String(t.created_at)) : '',
            timeSeconds: Math.floor((Number(t.started_at_ms) || idx * 5000) / 1000),
          }));
          setSelectedCallTranscripts(mapped);
        } else {
          setSelectedCallTranscripts([]);
        }
      })
      .catch(() => {
        if (!cancelled) setSelectedCallTranscripts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCallId, calls]);

  const filteredCalls = useMemo(() => {
    const now = Date.now();
    const q = search.trim().toLowerCase();
    return calls.filter((call) => {
      if (q) {
        const haystack = `${call.leadName} ${call.company} ${call.phone} ${call.canonicalLabel} ${call.campaignName}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (outcomeFilter && outcomeFilter !== 'all') {
        if (outcomeFilter === 'picked_up' || outcomeFilter === 'connected') {
          if (!call.answeredByHuman) return false;
        } else if (outcomeFilter === 'qualified') {
          if (call.canonicalOutcome !== 'interested' && call.canonicalOutcome !== 'callback') return false;
        } else {
          // Strict exact match on canonicalOutcome — "qualified" NEVER matches "not_interested" (B14/B15/B16)
          if (call.canonicalOutcome !== outcomeFilter) return false;
        }
      }
      if (dateFilter !== 'All') {
        const ts = new Date(call.startedAtIso).getTime();
        if (Number.isNaN(ts)) return false;
        const days = dateFilter === 'Today' ? 1 : dateFilter === 'Last 7d' ? 7 : 31;
        if (now - ts > days * 24 * 60 * 60 * 1000) return false;
      }
      return true;
    });
  }, [calls, search, outcomeFilter, dateFilter]);

  const selectedCall = calls.find((call) => call.id === selectedCallId) ?? null;

  // Compact canonical outcome summary chips (fixes B19)
  const canonicalChips = useMemo(() => {
    const countMap = new Map<CanonicalOutcomeCode, number>();
    for (const c of calls) {
      countMap.set(c.canonicalOutcome, (countMap.get(c.canonicalOutcome) || 0) + 1);
    }
    return CANONICAL_OUTCOME_LIST.map((meta) => ({
      code: meta.code,
      label: meta.shortLabel,
      tone: meta.tone,
      count: countMap.get(meta.code) || 0,
    })).filter((item) => item.count > 0);
  }, [calls]);

  const handleExportCsv = () => {
    const params = new URLSearchParams();
    if (callTypeTab !== 'all') params.set('callType', callTypeTab);
    if (outcomeFilter && outcomeFilter !== 'all') params.set('outcome', outcomeFilter);
    if (search.trim()) params.set('search', search.trim());
    const qs = params.toString();
    window.location.href = qs ? `/api/calls/export?${qs}` : '/api/calls/export';
  };

  return (
    <PageShell wide>
      <CallAuditHeader
        search={search}
        activeOutcome={outcomeFilter}
        activeDate={dateFilter}
        onSearchChange={setSearch}
        onFilterOutcome={setOutcomeFilter}
        onDateChange={setDateFilter}
        onExportCsv={handleExportCsv}
      />

      {/* Manual vs Campaign Call Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'all', label: 'All Calls' },
              { id: 'campaign', label: 'Campaign Calls' },
              { id: 'manual_outbound', label: 'Manual Dialpad Calls' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCallTypeTab(tab.id)}
              className={`rounded-lg border px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                callTypeTab === tab.id
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-border bg-surface text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <span className="text-[12px] text-on-surface-variant">
          Showing {filteredCalls.length} of {calls.length} calls
        </span>
      </div>

      {/* Clickable Canonical Outcome Count Chips (fixes B19) */}
      {canonicalChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {canonicalChips.map((chip) => {
            const active = outcomeFilter === chip.code;
            return (
              <button
                key={chip.code}
                type="button"
                onClick={() => setOutcomeFilter(active ? 'all' : chip.code)}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[12px] transition-colors ${
                  active
                    ? 'border-primary bg-primary/15 text-primary font-semibold'
                    : 'border-border bg-surface text-on-surface hover:border-primary/40'
                }`}
              >
                <span>{chip.label}</span>
                <span className="rounded-full bg-surface-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold">
                  {chip.count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-xs">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Contact</TableHead>
              <TableHead>Campaign / Source</TableHead>
              <TableHead>Caller</TableHead>
              <TableHead>Outcome</TableHead>
              <TableHead>Duration</TableHead>
              <TableHead>Date &amp; Time (Brussels)</TableHead>
              <TableHead className="text-right">Details</TableHead>
            </TableRow>
          </TableHeader>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={7}>
                  <TableSkeleton rows={6} cols={6} />
                </td>
              </tr>
            ) : filteredCalls.length === 0 ? (
              <tr>
                <td colSpan={7}>
                  <EmptyState
                    title="No matching calls"
                    description="Adjust the date, outcome filter, or search term to view other calls."
                  />
                </td>
              </tr>
            ) : (
              filteredCalls.map((call) => {
                const meta = getCanonicalOutcomeMeta(call.canonicalOutcome);
                return (
                  <TableRow
                    key={call.id}
                    className="cursor-pointer hover:bg-surface-secondary/40"
                    onClick={() => setSelectedCallId(call.id)}
                  >
                    <TableCell>
                      <div className="font-medium text-on-surface">{call.leadName}</div>
                      <div className="text-[12px] text-on-surface-variant">
                        {call.company !== '—' ? `${call.company} · ` : ''}
                        <span className="font-mono">{call.phone}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <Badge tone={call.callType === 'manual_outbound' ? 'info' : 'neutral'}>
                          {call.callType === 'manual_outbound' ? 'Manual' : 'Campaign'}
                        </Badge>
                        <span className="truncate text-[12.5px] text-on-surface-variant">{call.campaignName}</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-[12.5px] text-on-surface-variant">{call.agentName}</TableCell>
                    <TableCell>
                      <Badge tone={meta.tone}>{meta.shortLabel}</Badge>
                    </TableCell>
                    <TableCell className="font-mono text-[12.5px] tabular-nums text-on-surface">
                      {call.durationFormatted}
                    </TableCell>
                    <TableCell className="font-mono text-[12px] text-on-surface-variant">{call.timestamp}</TableCell>
                    <TableCell className="text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedCallId(call.id);
                        }}
                        className="rounded-md border border-border bg-surface-secondary px-2.5 py-1 text-[11.5px] font-medium text-on-surface hover:border-primary/40 hover:text-primary"
                      >
                        {call.audioUrl ? 'Listen & view' : 'View'}
                      </button>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </tbody>
        </Table>
      </div>

      {selectedCall && (
        <CallDetailDrawer
          open={Boolean(selectedCall)}
          call={selectedCall}
          transcripts={selectedCallTranscripts}
          onClose={() => setSelectedCallId(null)}
        />
      )}
    </PageShell>
  );
}

export default function CallsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-on-surface-variant">Loading Call History...</div>}>
      <CallsPageInner />
    </Suspense>
  );
}
