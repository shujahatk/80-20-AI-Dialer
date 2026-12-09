'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { authenticatedFetch } from '@/lib/api/client';
import { Badge } from '@/components/ui/badge';
import { Icon } from '@/lib/ui/icons';

interface SupplierRepliesInboxProps {
  leadId?: string;
  compact?: boolean;
}

const CLASS_TONE: Record<string, 'success' | 'info' | 'warning' | 'error' | 'neutral'> = {
  STOCKLIST_PROVIDED: 'success',
  OFFER_RECEIVED: 'success',
  PRICE_NEGOTIATION: 'success',
  INTERESTED: 'info',
  TECHNICAL_INFORMATION: 'info',
  REQUEST_FOR_INFORMATION: 'warning',
  REFERRED_TO_ANOTHER_CONTACT: 'warning',
  OUT_OF_OFFICE: 'neutral',
  AUTOMATED_REPLY: 'neutral',
  NOT_INTERESTED: 'error',
  UNSUBSCRIBE: 'error',
  UNKNOWN: 'neutral',
};

export const SupplierRepliesInbox: React.FC<SupplierRepliesInboxProps> = ({
  leadId,
  compact = false,
}) => {
  const [replies, setReplies] = useState<any[]>([]);
  const [unmatchedCount, setUnmatchedCount] = useState(0);
  const [viewFilter, setViewFilter] = useState<'all' | 'unmatched'>('all');
  const [loading, setLoading] = useState(true);
  const [selectedReplyId, setSelectedReplyId] = useState<string | null>(null);
  const [replySubject, setReplySubject] = useState('');
  const [replyBody, setReplyBody] = useState('');
  const [assignLeadId, setAssignLeadId] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadReplies = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (leadId) params.set('leadId', leadId);
      else if (viewFilter === 'unmatched') params.set('matchStatus', 'unmatched');
      const res = await authenticatedFetch(`/api/email/replies?${params.toString()}`);
      const json = await res.json();
      if (json.success) {
        setReplies(Array.isArray(json.data) ? json.data : []);
        setUnmatchedCount(Number(json.unmatchedCount ?? 0));
      }
    } catch {
      // non-blocking
    } finally {
      setLoading(false);
    }
  }, [leadId, viewFilter]);

  useEffect(() => {
    void loadReplies();
  }, [loadReplies]);

  const handleStatusChange = async (replyId: string, replyStatus: string) => {
    setBusy(true);
    try {
      const res = await authenticatedFetch(`/api/email/replies/${replyId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ replyStatus }),
      });
      if ((await res.json()).success) {
        await loadReplies();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleManualAssign = async (replyId: string) => {
    if (!assignLeadId.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await authenticatedFetch(`/api/email/replies/${replyId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assignLeadId: assignLeadId.trim() }),
      });
      const json = await res.json();
      if (json.success) {
        setAssignLeadId('');
        setFeedback('Unmatched reply assigned to lead and opportunity score recalculated.');
        await loadReplies();
      } else {
        setFeedback(json.error || 'Assignment failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSendManualReply = async (e: React.FormEvent, reply: any) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await authenticatedFetch(`/api/email/replies/${reply.id}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject: replySubject || `Re: ${reply.subject || 'Material Sourcing Inquiry — RM Group'}`,
          textBody: replyBody,
        }),
      });
      const json = await res.json();
      if (json.success) {
        setReplyBody('');
        setSelectedReplyId(null);
        setFeedback(`Manual reply sent via Resend (ID: ${json.data?.resendId || 'accepted'}).`);
        await loadReplies();
      } else {
        setFeedback(json.error || 'Reply could not be sent.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 text-xs">
      {!compact && (
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setViewFilter('all')}
              className={`px-3 py-1.5 rounded-lg border text-xs font-medium ${
                viewFilter === 'all'
                  ? 'bg-primary text-on-primary border-primary'
                  : 'bg-surface-elevated text-on-surface border-border'
              }`}
            >
              All Supplier Replies ({replies.length})
            </button>
            <button
              type="button"
              onClick={() => setViewFilter('unmatched')}
              className={`px-3 py-1.5 rounded-lg border text-xs font-medium ${
                viewFilter === 'unmatched'
                  ? 'bg-warning/20 text-warning border-warning/40'
                  : 'bg-surface-elevated text-on-surface border-border'
              }`}
            >
              Unmatched Queue ({unmatchedCount})
            </button>
          </div>
          <button
            type="button"
            onClick={() => void loadReplies()}
            className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
          >
            <Icon name="refresh" size={13} />
            <span>Refresh</span>
          </button>
        </div>
      )}

      {feedback && (
        <div className="p-2.5 rounded-lg bg-primary/10 border border-primary/25 text-primary font-medium">
          {feedback}
        </div>
      )}

      {loading ? (
        <div className="py-5 text-center text-on-surface-variant">Loading supplier email conversations...</div>
      ) : replies.length === 0 ? (
        <div className="p-4 rounded-xl bg-surface-container-low border border-outline-variant/10 text-center text-on-surface-variant">
          {viewFilter === 'unmatched'
            ? 'No unmatched supplier replies awaiting manual assignment.'
            : 'No inbound supplier email replies recorded yet. Configure Resend Inbound Receiving webhook (`email.received` → `/api/webhooks/resend`) to capture live replies.'}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {replies.map((reply) => {
            const mat = (reply.extracted_material || {}) as Record<string, any>;
            const atts = Array.isArray(reply.attachments) ? reply.attachments : [];
            const isReplying = selectedReplyId === reply.id;

            return (
              <div
                key={reply.id}
                className="rounded-xl border border-border bg-surface-elevated p-3.5 flex flex-col gap-2.5"
              >
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div className="min-w-0">
                    <div className="font-semibold text-sm text-on-surface truncate">
                      {reply.subject || '(No Subject)'}
                    </div>
                    <div className="text-[11px] text-on-surface-variant">
                      From: <span className="font-mono text-on-surface">{reply.from_email}</span>
                      {reply.leads?.company ? ` · ${reply.leads.company}` : ''}
                      {reply.campaigns?.name ? ` · Campaign: ${reply.campaigns.name}` : ''}
                      {' · '}
                      {reply.received_at ? new Date(reply.received_at).toLocaleString() : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <Badge tone={CLASS_TONE[reply.classification] || 'neutral'}>
                      {reply.classification}
                    </Badge>
                    {reply.match_status === 'unmatched' && <Badge tone="warning">Unmatched</Badge>}
                    <select
                      value={reply.reply_status || 'new'}
                      disabled={busy}
                      onChange={(e) => void handleStatusChange(reply.id, e.target.value)}
                      className="px-2 py-0.5 rounded border border-border bg-surface-container text-[11px] text-on-surface"
                    >
                      <option value="new">New</option>
                      <option value="read">Read</option>
                      <option value="awaiting_response">Awaiting Response</option>
                      <option value="resolved">Resolved</option>
                    </select>
                  </div>
                </div>

                {reply.ai_summary && (
                  <div className="p-2 rounded bg-primary/5 border border-primary/20 text-on-surface">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-primary block">
                      Claude Reply Summary
                    </span>
                    {reply.ai_summary}
                  </div>
                )}

                <div className="p-2.5 rounded-lg bg-surface-container-low border border-outline-variant/10 whitespace-pre-wrap text-on-surface max-h-40 overflow-y-auto leading-relaxed">
                  {reply.text_body || '(Empty message body)'}
                </div>

                {(mat.polymer || mat.quantity || mat.price || mat.incoterms || mat.warehouse_location || mat.referred_department) && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2 rounded bg-surface-container-lowest border border-outline-variant/15 text-[11px]">
                    <div>
                      <span className="text-[10px] text-on-surface-variant block">Material / Polymer</span>
                      <span className="font-medium text-on-surface">{mat.polymer || mat.available_material || '—'}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-on-surface-variant block">Quantity</span>
                      <span className="font-medium text-on-surface">{mat.quantity || '—'}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-on-surface-variant block">Price &amp; Incoterms</span>
                      <span className="font-medium text-on-surface">
                        {[mat.price, mat.incoterms].filter(Boolean).join(' ') || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-on-surface-variant block">TDS / Photos / Stocklist</span>
                      <span className="font-medium text-on-surface">
                        {[
                          mat.tds_available ? 'TDS' : null,
                          mat.photos_available ? 'Photos' : null,
                          mat.stocklist_available ? 'Stocklist' : null,
                        ]
                          .filter(Boolean)
                          .join(', ') || '—'}
                      </span>
                    </div>
                  </div>
                )}

                {atts.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {atts.map((a: any, i: number) => (
                      <span
                        key={i}
                        className="px-2 py-0.5 rounded bg-surface-container border border-border text-[11px] font-mono text-on-surface"
                      >
                        {a.filename} ({a.contentType})
                      </span>
                    ))}
                  </div>
                )}

                {reply.suggested_next_action && (
                  <div className="text-[11px] text-on-surface-variant">
                    <strong className="text-on-surface">Suggested Next Action:</strong> {reply.suggested_next_action}
                  </div>
                )}

                {reply.match_status === 'unmatched' && (
                  <div className="flex items-center gap-2 pt-1 border-t border-border">
                    <input
                      value={assignLeadId}
                      onChange={(e) => setAssignLeadId(e.target.value)}
                      placeholder="Enter Lead UUID to manually assign..."
                      className="flex-1 px-2.5 py-1 rounded bg-surface-container border border-border text-xs font-mono text-on-surface"
                    />
                    <button
                      type="button"
                      disabled={busy || !assignLeadId.trim()}
                      onClick={() => void handleManualAssign(reply.id)}
                      className="px-3 py-1 rounded bg-primary text-on-primary text-xs font-semibold"
                    >
                      Assign Lead
                    </button>
                  </div>
                )}

                {reply.classification !== 'UNSUBSCRIBE' && (
                  <div className="pt-1 border-t border-border flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-on-surface-variant">
                        Manual reply only (AI never auto-sends supplier responses)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedReplyId(isReplying ? null : reply.id);
                          setReplySubject(`Re: ${reply.subject || 'Material Sourcing Inquiry — RM Group'}`);
                        }}
                        className="px-2.5 py-1 rounded bg-surface-container-high hover:bg-surface-bright text-on-surface text-[11px] font-medium border border-border"
                      >
                        {isReplying ? 'Cancel Reply' : 'Manual Reply'}
                      </button>
                    </div>

                    {isReplying && (
                      <form onSubmit={(e) => void handleSendManualReply(e, reply)} className="flex flex-col gap-2">
                        <input
                          value={replySubject}
                          onChange={(e) => setReplySubject(e.target.value)}
                          placeholder="Reply subject"
                          className="w-full px-2.5 py-1 rounded bg-surface-container border border-border text-xs text-on-surface"
                          required
                        />
                        <textarea
                          rows={3}
                          value={replyBody}
                          onChange={(e) => setReplyBody(e.target.value)}
                          placeholder="Write your manual reply to this supplier..."
                          className="w-full px-2.5 py-1.5 rounded bg-surface-container border border-border text-xs text-on-surface"
                          required
                        />
                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={busy}
                            className="px-3 py-1 rounded bg-primary text-on-primary text-xs font-semibold"
                          >
                            {busy ? 'Sending...' : 'Send Manual Reply via Resend'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
