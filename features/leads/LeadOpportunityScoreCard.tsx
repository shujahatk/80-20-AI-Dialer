'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { authenticatedFetch } from '@/lib/api/client';
import { Badge } from '@/components/ui/badge';
import { Icon } from '@/lib/ui/icons';

interface LeadOpportunityScoreCardProps {
  leadId: string;
  onScoreChanged?: () => void;
}

const CATEGORY_META: Record<string, { label: string; tone: 'success' | 'info' | 'warning' | 'neutral' }> = {
  HIGH_PRIORITY: { label: 'HIGH PRIORITY', tone: 'success' },
  STRONG_OPPORTUNITY: { label: 'STRONG OPPORTUNITY', tone: 'info' },
  NEEDS_EVALUATION: { label: 'NEEDS EVALUATION', tone: 'warning' },
  LOW_INFORMATION: { label: 'LOW INFORMATION', tone: 'neutral' },
};

export const LeadOpportunityScoreCard: React.FC<LeadOpportunityScoreCardProps> = ({
  leadId,
  onScoreChanged,
}) => {
  const [current, setCurrent] = useState<any | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showOverride, setShowOverride] = useState(false);
  const [overrideScore, setOverrideScore] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadScore = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authenticatedFetch(`/api/leads/${leadId}/opportunity-score`);
      const json = await res.json();
      if (json.success && json.data) {
        setCurrent(json.data.current || null);
        setHistory(Array.isArray(json.data.history) ? json.data.history : []);
      }
    } catch {
      // non-blocking
    } finally {
      setLoading(false);
    }
  }, [leadId]);

  useEffect(() => {
    void loadScore();
  }, [loadScore]);

  const handleRecalculate = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await authenticatedFetch(`/api/leads/${leadId}/opportunity-score`, { method: 'POST' });
      const json = await res.json();
      if (json.success) {
        setFeedback('Material opportunity score recalculated from latest CRM evidence.');
        await loadScore();
        onScoreChanged?.();
      } else {
        setFeedback(json.error || 'Recalculation failed.');
      }
    } catch {
      setFeedback('Recalculation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await authenticatedFetch(`/api/leads/${leadId}/opportunity-score`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          score: Number(overrideScore),
          reason: overrideReason.trim(),
        }),
      });
      const json = await res.json();
      if (json.success) {
        setShowOverride(false);
        setOverrideScore('');
        setOverrideReason('');
        setFeedback('Manual score override applied and recorded in audit trail.');
        await loadScore();
        onScoreChanged?.();
      } else {
        setFeedback(json.error || 'Override could not be applied.');
      }
    } catch {
      setFeedback('Override could not be applied.');
    } finally {
      setBusy(false);
    }
  };

  const catMeta = CATEGORY_META[current?.category || 'LOW_INFORMATION'] || CATEGORY_META.LOW_INFORMATION;
  const dims = current?.dimensions ? Object.values(current.dimensions as Record<string, any>) : [];
  const missingInfo: string[] = Array.isArray(current?.missing_information) ? current.missing_information : [];

  return (
    <div className="flex flex-col gap-3 p-3.5 rounded-xl border border-border bg-surface-elevated text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-primary">
            Material Opportunity Score
          </span>
          {current && <Badge tone={catMeta.tone}>{catMeta.label}</Badge>}
          {current?.is_manual_override && <Badge tone="warning">Manual Override</Badge>}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleRecalculate}
            className="px-2.5 py-1 rounded bg-surface-container-high hover:bg-surface-bright text-[11px] font-medium text-on-surface border border-outline-variant/15 flex items-center gap-1"
          >
            <Icon name="refresh" size={12} />
            <span>{busy ? 'Scoring...' : 'Recalculate'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowOverride(!showOverride)}
            className="px-2.5 py-1 rounded bg-surface-container-low hover:bg-surface-container-high text-[11px] font-medium text-on-surface-variant border border-outline-variant/15"
          >
            Override
          </button>
        </div>
      </div>

      {feedback && (
        <div className="p-2 rounded bg-primary/10 border border-primary/25 text-primary text-[11px] font-medium">
          {feedback}
        </div>
      )}

      {showOverride && (
        <form onSubmit={handleOverride} className="p-2.5 rounded-lg bg-surface-container-lowest border border-border flex flex-col gap-2">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label className="text-[10px] text-on-surface-variant block mb-0.5">Score (0–100)</label>
              <input
                type="number"
                min={0}
                max={100}
                required
                value={overrideScore}
                onChange={(e) => setOverrideScore(e.target.value)}
                className="w-full px-2 py-1 rounded bg-surface-container text-on-surface border border-border text-xs"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="text-[10px] text-on-surface-variant block mb-0.5">Audited Override Reason</label>
              <input
                type="text"
                required
                minLength={5}
                placeholder="e.g. Verified 60 MT BOPP stocklist received directly by trading desk"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                className="w-full px-2 py-1 rounded bg-surface-container text-on-surface border border-border text-xs"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowOverride(false)} className="px-2.5 py-1 rounded border border-border text-[11px]">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="px-2.5 py-1 rounded bg-primary text-on-primary text-[11px] font-semibold">
              Save Audited Override
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="py-3 text-on-surface-variant">Loading opportunity score...</div>
      ) : !current ? (
        <div className="p-2.5 rounded-lg bg-surface-container-low border border-outline-variant/10 text-on-surface-variant">
          No opportunity score calculated yet. Click <strong>Recalculate</strong> to score this supplier from verified CRM, call, and email evidence.
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-4 p-3 rounded-lg bg-surface-container-lowest border border-outline-variant/15">
            <div>
              <div className="text-2xl font-bold tabular-nums text-on-surface">
                {current.total_score} <span className="text-xs font-normal text-on-surface-variant">/ 100</span>
              </div>
              <div className="text-[10px] text-on-surface-variant">
                Last scored: {current.scored_at ? new Date(current.scored_at).toLocaleString() : '—'} · Trigger: {current.trigger_source}
              </div>
            </div>
            <div className="text-right max-w-xs">
              <span className="text-[10px] uppercase text-on-surface-variant block">Recommended Next Action</span>
              <span className="text-xs font-medium text-primary">{current.recommended_next_action || '—'}</span>
            </div>
          </div>

          {dims.length > 0 && (
            <div className="flex flex-col gap-2">
              {dims.map((d: any) => {
                const pct = d.maxPoints > 0 ? Math.min(100, Math.round((d.awarded / d.maxPoints) * 100)) : 0;
                return (
                  <div key={d.key} className="p-2 rounded bg-surface-container-low border border-outline-variant/10 flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-on-surface">{d.label}</span>
                      <span className="font-mono font-semibold text-on-surface tabular-nums">
                        {d.awarded} / {d.maxPoints}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-surface-container-high overflow-hidden">
                      <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="text-[11px] text-on-surface-variant">{d.explanation}</div>
                    {Array.isArray(d.evidence) && d.evidence.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {d.evidence.map((ev: any, idx: number) => (
                          <span
                            key={idx}
                            className={`px-1.5 py-0.5 rounded text-[10px] border ${
                              ev.source === 'verified'
                                ? 'bg-primary/10 border-primary/30 text-primary'
                                : 'bg-surface-container border-outline-variant/20 text-on-surface-variant'
                            }`}
                          >
                            {ev.source === 'verified' ? 'Verified' : ev.source === 'ai_extracted' ? 'AI' : 'Imported'}: {ev.value}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {missingInfo.length > 0 && (
            <div className="p-2.5 rounded-lg bg-surface-container-low border border-outline-variant/10">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant block mb-1">
                Missing Information (Not Counted as Positive Evidence)
              </span>
              <ul className="list-disc list-inside text-[11px] text-on-surface-variant space-y-0.5">
                {missingInfo.slice(0, 6).map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          {history.length > 1 && (
            <div>
              <button
                type="button"
                onClick={() => setShowHistory(!showHistory)}
                className="text-[11px] font-medium text-primary hover:underline flex items-center gap-1"
              >
                <Icon name={showHistory ? 'expand_less' : 'expand_more'} size={14} />
                <span>Score History ({history.length} snapshots)</span>
              </button>
              {showHistory && (
                <div className="mt-1.5 flex flex-col gap-1 max-h-40 overflow-y-auto">
                  {history.map((h) => (
                    <div
                      key={h.id}
                      className="px-2 py-1.5 rounded bg-surface-container-lowest border border-outline-variant/10 flex items-center justify-between text-[11px]"
                    >
                      <span className="font-mono font-semibold text-on-surface">
                        {h.total_score}/100 ({h.category})
                      </span>
                      <span className="text-on-surface-variant">
                        {h.is_manual_override ? `Override: ${h.override_reason}` : h.trigger_source} ·{' '}
                        {new Date(h.scored_at).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
