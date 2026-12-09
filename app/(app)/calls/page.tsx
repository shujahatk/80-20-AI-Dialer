'use client';

import React, { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { getCachedValue, setCachedValue } from '@/lib/api/cache';
import { CallAuditHeader } from '@/features/calls/CallAuditHeader';
import { PageShell } from '@/components/ui/page-shell';

const CallDetailDrawer = dynamic(
  () => import('@/features/calls/CallDetailDrawer').then((m) => m.CallDetailDrawer),
  { ssr: false }
);
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { TableSkeleton } from '@/components/ui/skeleton';
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { callOutcomeLabel, callOutcomeTone } from '@/lib/ui/status';
import type { Call, CallOutcome, CallStatus, TranscriptEntry } from '@/types';

function mapCall(c: Record<string, unknown>): Call & { callType: 'manual_outbound' | 'campaign'; isUnlinked: boolean } {
  const durationSec = Number(c.duration_seconds) || 0;
  const mins = Math.floor(durationSec / 60);
  const secs = durationSec % 60;
  const lead = c.lead as Record<string, unknown> | undefined;
  const startedAt = c.started_at ? String(c.started_at) : undefined;
  const sentiment = typeof c.sentiment === 'string' ? c.sentiment : '';
  const isManual = c.call_type === 'manual_outbound' || !c.campaign_id;
  const isUnlinked = !c.lead_id;
  return {
    id: String(c.id),
    sessionId: String(c.provider_call_id || c.retell_call_id || c.id),
    leadId: String(c.lead_id || ''),
    leadName: lead ? String(lead.full_name || lead.name || 'Direct Contact') : 'Unlinked Direct Dial',
    leadTitle: lead ? String(lead.job_title || lead.title || 'Contact') : 'Manual Call',
    company: lead ? String(lead.company_name || lead.company || '—') : 'Unlinked Number',
    phone: String(c.to_number || (lead ? lead.phone_e164 || lead.phone : '') || '—'),
    campaignId: String(c.campaign_id || 'manual'),
    campaignName: isManual ? 'Manual Outbound' : String(c.campaign_name || 'Campaign'),
    agentId: String(c.operator_id || c.agent_id || 'operator'),
    agentName: String((c.initiator as any)?.name || c.agent_name || 'RM AI Assistant'),
    status: (c.status || 'completed') as CallStatus,
    outcome: (c.outcome || 'completed') as CallOutcome,
    outcomeLabel: String(c.outcome || 'Completed'),
    durationSeconds: durationSec,
    durationFormatted: `${mins}:${secs.toString().padStart(2, '0')}`,
    timestamp: startedAt
      ? new Date(startedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : 'Unknown',
    sentimentScore: 0,
    sentimentLabel: sentiment && sentiment !== '—' ? sentiment : '',
    audioUrl: typeof c.recording_url === 'string' ? c.recording_url : undefined,
    transcript: [],
    callType: isManual ? 'manual_outbound' : 'campaign',
    isUnlinked,
  };
}

export default function CallsPage() {
  const [calls, setCalls] = useState<Array<Call & { callType: 'manual_outbound' | 'campaign'; isUnlinked: boolean }>>([]);
  const [callTypeTab, setCallTypeTab] = useState<'all' | 'manual_outbound' | 'campaign'>('all');
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null);
  const [selectedCallTranscripts, setSelectedCallTranscripts] = useState<TranscriptEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('All');
  const [dateFilter, setDateFilter] = useState('All');
  const [startedAtById, setStartedAtById] = useState<Record<string, string>>({});

  useEffect(() => {
    async function loadCalls() {
      const cacheKey = `/api/calls?limit=100&callType=${callTypeTab}`;
      const cached = getCachedValue<{ calls: Array<Call & { callType: 'manual_outbound' | 'campaign'; isUnlinked: boolean }>; timestamps: Record<string, string> }>(cacheKey, 25_000);
      if (cached) {
        setCalls(cached.calls);
        setStartedAtById(cached.timestamps);
        setIsLoading(false);
      }

      try {
        const res = await fetch(cacheKey, { cache: 'no-store' });
        const json = await res.json();
        if (json.success && json.data && json.data.length > 0) {
          const timestamps: Record<string, string> = {};
          const mapped = json.data.map((c: Record<string, unknown>) => {
            const mappedCall = mapCall(c);
            if (c.started_at) timestamps[mappedCall.id] = String(c.started_at);
            return mappedCall;
          });
          setCalls(mapped);
          setStartedAtById(timestamps);
          setCachedValue(cacheKey, { calls: mapped, timestamps });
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

  useEffect(() => {
    async function loadTranscripts() {
      if (!selectedCallId) return;
      const tCacheKey = `/api/calls/${selectedCallId}/transcripts`;
      const cached = getCachedValue<TranscriptEntry[]>(tCacheKey, 60_000);
      if (cached) {
        setSelectedCallTranscripts(cached);
        return;
      }

      try {
        const res = await fetch(tCacheKey);
        const json = await res.json();
        if (json.success && json.data && json.data.length > 0) {
          const mapped: TranscriptEntry[] = json.data.map((t: Record<string, unknown>, idx: number) => ({
            id: String(t.id || `tr_${idx}`),
            speaker: t.speaker === 'ai' ? 'ai' : 'prospect',
            speakerName: t.speaker === 'ai' ? 'RM AI Assistant' : 'Prospect',
            text: String(t.text || ''),
            timestamp: new Date(Number(t.started_at_ms) || Date.now()).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }),
            timeSeconds: Math.floor((Number(t.started_at_ms) || 0) / 1000),
          }));
          setSelectedCallTranscripts(mapped);
          setCachedValue(tCacheKey, mapped);
        } else {
          setSelectedCallTranscripts([]);
        }
      } catch {
        setSelectedCallTranscripts([]);
      }
    }
    loadTranscripts();
  }, [selectedCallId]);

  const filteredCalls = useMemo(() => {
    const now = Date.now();
    const q = search.trim().toLowerCase();
    return calls.filter((call) => {
      if (q) {
        const haystack = `${call.leadName} ${call.company} ${call.phone} ${call.outcomeLabel}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (outcomeFilter !== 'All') {
        const label = callOutcomeLabel(call.outcome, call.outcomeLabel).toLowerCase();
        if (!label.includes(outcomeFilter.toLowerCase()) && !String(call.outcome).toLowerCase().includes(outcomeFilter.toLowerCase())) {
          return false;
        }
      }
      if (dateFilter !== 'All') {
        const started = startedAtById[call.id];
        if (!started) return false;
        const ts = new Date(started).getTime();
        if (Number.isNaN(ts)) return false;
        const days = dateFilter === 'Today' ? 1 : dateFilter === 'Last 7d' ? 7 : 31;
        if (now - ts > days * 24 * 60 * 60 * 1000) return false;
      }
      return true;
    });
  }, [calls, search, outcomeFilter, dateFilter, startedAtById]);

  const selectedCall = calls.find((call) => call.id === selectedCallId) ?? null;
  const outcomeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    filteredCalls.forEach((call) => {
      const label = callOutcomeLabel(call.outcome, call.outcomeLabel);
      counts.set(label, (counts.get(label) || 0) + 1);
    });
    return Array.from(counts.entries());
  }, [filteredCalls]);
  const outcomeMax = Math.max(...outcomeCounts.map(([, count]) => count), 1);

  return (
    <PageShell>
      <CallAuditHeader
        onSearchChange={setSearch}
        onFilterOutcome={setOutcomeFilter}
        onDateChange={setDateFilter}
      />
      {/* Explicit Manual vs Campaign Call Separation Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'all', label: 'All Calls' },
            { id: 'manual_outbound', label: 'Manual Outbound Calls' },
            { id: 'campaign', label: 'Campaign Calls' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setCallTypeTab(tab.id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
              callTypeTab === tab.id
                ? 'bg-primary text-on-primary border-primary'
                : 'bg-surface text-on-surface-variant border-border hover:text-on-surface'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {outcomeCounts.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {outcomeCounts.map(([label, count]) => (
            <div key={label} className="rounded-xl border border-black/[0.07] bg-white p-3 dark:border-white/[0.08] dark:bg-[#121614]">
              <div className="text-[11.5px] text-neutral-500 dark:text-neutral-400">{label}</div>
              <div className="mt-1 font-mono text-[20px] tabular-nums text-[#1c3128] dark:text-neutral-50">{count}</div>
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-surface-secondary">
                <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${Math.round((count / outcomeMax) * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="overflow-hidden rounded-xl border border-border bg-surface shadow-xs">
        <div className="max-h-[70vh] overflow-auto">
          <Table className="min-w-[980px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Lead</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Number</TableHead>
                <TableHead>Agent</TableHead>
                <TableHead>Duration</TableHead>
                <TableHead>Outcome</TableHead>
                <TableHead>Date</TableHead>
              </TableRow>
            </TableHeader>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={7}>
                    <TableSkeleton rows={8} cols={7} />
                  </td>
                </tr>
              ) : filteredCalls.length === 0 ? (
                <tr>
                  <td colSpan={7}>
                    <EmptyState title="No matching calls" description="Completed calls, transcripts, and recordings will appear here." />
                  </td>
                </tr>
              ) : (
                filteredCalls.map((call) => (
                  <TableRow
                    key={call.id}
                    className={`cursor-pointer transition-colors duration-150 hover:bg-primary/[0.04] ${selectedCallId === call.id ? 'bg-primary/[0.07]' : ''}`}
                    onClick={() => setSelectedCallId(call.id)}
                  >
                    <TableCell>
                      <div className="font-semibold text-on-surface">{call.leadName}</div>
                      <div className="text-[12px] text-on-surface-variant">{call.company}</div>
                    </TableCell>
                    <TableCell>
                      <Badge tone={call.callType === 'manual_outbound' ? 'info' : 'neutral'}>
                        {call.callType === 'manual_outbound' ? 'Manual' : call.campaignName}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">{call.phone}</TableCell>
                    <TableCell>{call.agentName}</TableCell>
                    <TableCell className="font-mono tabular-nums">{call.durationFormatted}</TableCell>
                    <TableCell>
                      <Badge tone={callOutcomeTone(call.outcome)}>{callOutcomeLabel(call.outcome, call.outcomeLabel)}</Badge>
                    </TableCell>
                    <TableCell>{call.timestamp}</TableCell>
                  </TableRow>
                ))
              )}
            </tbody>
          </Table>
        </div>
      </div>
      <CallDetailDrawer
        call={selectedCall || null}
        transcripts={selectedCallTranscripts}
        open={Boolean(selectedCallId && selectedCall)}
        onClose={() => setSelectedCallId(null)}
      />
    </PageShell>
  );
}
