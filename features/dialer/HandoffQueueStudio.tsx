'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Icon } from '@/lib/ui/icons';
import { authenticatedFetch } from '@/lib/api/client';
import { formatBrusselsDateTime } from '@/lib/telephony/timezone';
import { Badge } from '@/components/ui/badge';

interface HandoffItem {
  id: string;
  title: string;
  body: string;
  lead_id: string | null;
  call_id: string | null;
  is_hot: boolean;
  created_at: string;
}

export const HandoffQueueStudio: React.FC = () => {
  const [items, setItems] = useState<HandoffItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let active = true;
    authenticatedFetch('/api/notifications?limit=30')
      .then((res) => res.json())
      .then((json) => {
        if (!active) return;
        const rows: HandoffItem[] = Array.isArray(json?.data?.items) ? json.data.items : [];
        setItems(rows.filter((n) => n.is_hot));
      })
      .catch(() => {
        if (active) setItems([]);
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="flex w-full flex-col bg-background p-6">
      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-5">
        <div className="flex items-center justify-between border-b border-border pb-4">
          <div className="flex flex-col gap-1">
            <Link
              href="/workstation"
              className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
            >
              <Icon name="arrow_back" size={16} />
              <span>Back to Workstation</span>
            </Link>
            <h1 className="flex items-center gap-2.5 text-xl font-bold tracking-tight text-on-surface">
              <Icon name="forum" size={22} className="text-primary" />
              <span>Hot Supplier Handoffs</span>
              <Badge tone="primary">{items.length} ready for follow-up</Badge>
            </h1>
            <p className="text-sm text-on-surface-variant">
              Interested suppliers and callback requests ready for commercial follow-up by your team.
            </p>
          </div>
        </div>

        {isLoading ? (
          <div className="h-32 animate-pulse rounded-xl border border-border bg-surface" />
        ) : items.length === 0 ? (
          <div className="rounded-xl border border-border bg-surface p-10 text-center">
            <p className="text-sm font-semibold text-on-surface">No hot handoffs waiting</p>
            <p className="mt-1 text-xs text-on-surface-variant">
              When a supplier expresses interest in selling material or asks to speak with your team, they will appear here immediately.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {items.map((item) => (
              <div
                key={item.id}
                className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-surface p-5 md:flex-row md:items-center"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <Badge tone="success">Interested / Callback</Badge>
                    <span className="text-xs text-on-surface-muted">{formatBrusselsDateTime(item.created_at)}</span>
                  </div>
                  <h3 className="mt-1.5 text-base font-bold text-on-surface">{item.title}</h3>
                  <p className="mt-1 text-xs text-on-surface-variant">{item.body}</p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {item.call_id && (
                    <Link
                      href={`/calls?callId=${encodeURIComponent(item.call_id)}`}
                      className="rounded-lg border border-border bg-surface-secondary px-3 py-2 text-xs font-semibold text-on-surface hover:border-primary/40"
                    >
                      View Call
                    </Link>
                  )}
                  {item.lead_id && (
                    <Link
                      href={`/leads?leadId=${encodeURIComponent(item.lead_id)}`}
                      className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-on-primary hover:bg-primary-hover"
                    >
                      Open Lead
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
