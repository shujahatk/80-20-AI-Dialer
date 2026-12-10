'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { Icon } from '@/lib/ui/icons';
import { authenticatedFetch } from '@/lib/api/client';
import { formatBrusselsDateTime, formatLeadLocalTime } from '@/lib/telephony/timezone';
import { Badge } from '@/components/ui/badge';

interface CallbackRecord {
  id: string;
  lead_id: string | null;
  campaign_id: string | null;
  scheduled_at: string;
  status: string;
  notes: string | null;
  lead: {
    id: string;
    name: string;
    company: string;
    phone: string;
    email: string;
    timezone: string;
  } | null;
}

export const CallbacksQueueStudio: React.FC = () => {
  const [callbacks, setCallbacks] = useState<CallbackRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState<'pending' | 'all'>('pending');
  const [isLoading, setIsLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadCallbacks = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await authenticatedFetch(`/api/callbacks?status=${statusFilter}`);
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setCallbacks(json.data);
      } else {
        setCallbacks([]);
      }
    } catch {
      setCallbacks([]);
    } finally {
      setIsLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    loadCallbacks();
  }, [loadCallbacks]);

  const handleUpdateStatus = async (id: string, nextStatus: 'completed' | 'cancelled') => {
    setUpdatingId(id);
    try {
      const res = await authenticatedFetch('/api/callbacks', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status: nextStatus }),
      });
      const json = await res.json();
      if (json.success) {
        setFeedback(nextStatus === 'completed' ? 'Callback marked as done.' : 'Callback cancelled.');
        setTimeout(() => setFeedback(null), 3000);
        await loadCallbacks();
      }
    } catch {
      setFeedback('Could not update callback.');
      setTimeout(() => setFeedback(null), 3000);
    } finally {
      setUpdatingId(null);
    }
  };

  const pendingCount = callbacks.filter((c) => c.status === 'pending').length;

  return (
    <div className="flex w-full flex-col bg-background p-6">
      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <div className="flex flex-col gap-1">
            <Link
              href="/workstation"
              className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
            >
              <Icon name="arrow_back" size={16} />
              <span>Back to Workstation</span>
            </Link>
            <h1 className="flex items-center gap-2.5 text-xl font-bold tracking-tight text-on-surface">
              <Icon name="schedule" size={22} className="text-warning" />
              <span>Scheduled Callbacks</span>
              <Badge tone="warning">{pendingCount} pending</Badge>
            </h1>
            <p className="text-sm text-on-surface-variant">
              Callbacks requested by suppliers during calls. All times shown in Brussels time and the supplier&apos;s local time.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex rounded-lg border border-border bg-surface-secondary p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setStatusFilter('pending')}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  statusFilter === 'pending' ? 'bg-primary text-on-primary' : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                Pending
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  statusFilter === 'all' ? 'bg-primary text-on-primary' : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                All history
              </button>
            </div>
            <button
              type="button"
              onClick={loadCallbacks}
              className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-secondary"
            >
              Refresh
            </button>
          </div>
        </div>

        {feedback && (
          <div className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-2 text-xs font-medium text-primary">
            {feedback}
          </div>
        )}

        {isLoading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-44 animate-pulse rounded-xl border border-border bg-surface p-5" />
            ))}
          </div>
        ) : callbacks.length === 0 ? (
          <div className="rounded-xl border border-border bg-surface p-10 text-center">
            <p className="text-sm font-semibold text-on-surface">
              {statusFilter === 'pending' ? 'No pending callbacks' : 'No callbacks recorded yet'}
            </p>
            <p className="mt-1 text-xs text-on-surface-variant">
              When a supplier asks to be called back at a specific time, their callback appears here automatically.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {callbacks.map((cb) => {
              const isPending = cb.status === 'pending';
              const leadName = cb.lead?.name || 'Unknown contact';
              const company = cb.lead?.company || 'No company on file';
              const phone = cb.lead?.phone || 'No phone';
              const localTime = cb.lead?.timezone ? formatLeadLocalTime(cb.lead.timezone, new Date(cb.scheduled_at)) : null;

              return (
                <div
                  key={cb.id}
                  className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-surface p-5 shadow-xs transition-colors hover:border-primary/40"
                >
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded bg-warning/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-warning">
                        {formatBrusselsDateTime(cb.scheduled_at)} (Brussels)
                      </span>
                      <Badge tone={isPending ? 'warning' : cb.status === 'completed' ? 'success' : 'neutral'}>
                        {cb.status}
                      </Badge>
                    </div>
                    {localTime && (
                      <div className="text-[11px] text-on-surface-muted">
                        Supplier local time: {localTime}
                      </div>
                    )}

                    <div className="mt-1">
                      {cb.lead?.id ? (
                        <Link
                          href={`/leads?leadId=${encodeURIComponent(cb.lead.id)}`}
                          className="text-base font-bold text-on-surface hover:text-primary hover:underline"
                        >
                          {leadName}
                        </Link>
                      ) : (
                        <h3 className="text-base font-bold text-on-surface">{leadName}</h3>
                      )}
                      <p className="text-xs text-on-surface-variant">{company}</p>
                    </div>

                    {cb.notes && (
                      <div className="rounded-lg border border-border bg-surface-secondary/50 p-3 text-xs text-on-surface-variant">
                        {cb.notes}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                    <span className="font-mono text-xs font-medium text-on-surface">{phone}</span>
                    <div className="flex items-center gap-1.5">
                      {isPending && (
                        <>
                          <button
                            type="button"
                            disabled={updatingId === cb.id}
                            onClick={() => handleUpdateStatus(cb.id, 'completed')}
                            className="rounded-md border border-border bg-surface-secondary px-2.5 py-1.5 text-xs font-medium text-on-surface hover:border-success/50 hover:text-success disabled:opacity-50"
                          >
                            Mark done
                          </button>
                          {cb.lead?.phone && (
                            <Link
                              href={`/workstation?action=dial&phone=${encodeURIComponent(cb.lead.phone)}${cb.lead.id ? `&leadId=${encodeURIComponent(cb.lead.id)}` : ''}`}
                              className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary hover:bg-primary-hover"
                            >
                              <Icon name="phone" size={13} />
                              <span>Call Now</span>
                            </Link>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
