'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { Bell, CheckCheck, Flame, PhoneCall, AlertTriangle, CalendarClock } from 'lucide-react';
import { authenticatedFetch } from '@/lib/api/client';
import { formatBrusselsDateTime } from '@/lib/telephony/timezone';

interface AppNotification {
  id: string;
  type: 'pickup_live' | 'pickup_completed' | 'hot_lead' | 'callback_due' | 'system_alert';
  title: string;
  body: string;
  lead_id: string | null;
  call_id: string | null;
  campaign_id: string | null;
  is_hot: boolean;
  read_at: string | null;
  created_at: string;
}

interface NotificationsMenuProps {
  isOpen?: boolean;
  onToggle?: () => void;
  onClose?: () => void;
}

export function NotificationsMenu({ isOpen, onToggle, onClose }: NotificationsMenuProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = isOpen !== undefined ? isOpen : internalOpen;
  const setOpen = (next: boolean) => {
    if (onToggle && next !== open) {
      onToggle();
    } else if (onClose && !next) {
      onClose();
    } else {
      setInternalOpen(next);
    }
  };

  const [items, setItems] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await authenticatedFetch('/api/notifications?limit=20');
      const json = await res.json();
      if (json.success && json.data) {
        setItems(Array.isArray(json.data.items) ? json.data.items : []);
        setUnreadCount(Number(json.data.unreadCount || 0));
      }
    } catch {
      // Non-blocking poll
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadNotifications();
    const interval = window.setInterval(loadNotifications, 30_000);
    return () => window.clearInterval(interval);
  }, [loadNotifications]);

  const handleToggle = () => {
    const next = !open;
    if (next) {
      setLoading(true);
      void loadNotifications();
    }
    setOpen(next);
  };

  const handleMarkAllRead = async () => {
    try {
      await authenticatedFetch('/api/notifications', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ markAll: true }),
      });
      setUnreadCount(0);
      setItems((prev) => prev.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() })));
    } catch {
      // ignore
    }
  };

  const handleMarkRead = async (id: string) => {
    setOpen(false);
    try {
      await authenticatedFetch('/api/notifications', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [id] }),
      });
      setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: new Date().toISOString() } : n)));
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch {
      // ignore
    }
  };

  const getHref = (n: AppNotification) => {
    if (n.type === 'system_alert') return '/settings?tab=providers';
    if (n.call_id) return `/calls?callId=${encodeURIComponent(n.call_id)}`;
    if (n.lead_id) return `/leads?leadId=${encodeURIComponent(n.lead_id)}`;
    return '/dashboard';
  };

  const renderIcon = (n: AppNotification) => {
    if (n.is_hot || n.type === 'hot_lead') return <Flame className="h-3.5 w-3.5 shrink-0 text-warning" />;
    if (n.type === 'system_alert') return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-error" />;
    if (n.type === 'callback_due') return <CalendarClock className="h-3.5 w-3.5 shrink-0 text-primary" />;
    return <PhoneCall className="h-3.5 w-3.5 shrink-0 text-success" />;
  };

  return (
    <div className="relative">
      <button
        className="relative flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-on-surface-variant transition-colors duration-fast hover:bg-muted hover:text-on-surface"
        type="button"
        aria-label="Notifications"
        aria-expanded={open}
        onClick={handleToggle}
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-error px-1 text-[10px] font-semibold text-white">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 overflow-hidden rounded-lg border border-border bg-surface shadow-xl rm-panel sm:w-96">
          <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-on-surface">Notifications</span>
              {unreadCount > 0 && (
                <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                  {unreadCount} new
                </span>
              )}
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={handleMarkAllRead}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                <span>Mark all read</span>
              </button>
            )}
          </div>

          <div className="max-h-[380px] overflow-y-auto">
            {loading && items.length === 0 ? (
              <div className="px-3 py-6 text-center text-[12px] text-on-surface-variant">
                Loading notifications...
              </div>
            ) : items.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <p className="text-[13px] font-medium text-on-surface">No notifications yet</p>
                <p className="mt-1 text-[12px] text-on-surface-variant">
                  You&apos;ll be notified here immediately whenever someone picks up a call or asks for a callback.
                </p>
              </div>
            ) : (
              items.map((item) => (
                <Link
                  key={item.id}
                  href={getHref(item)}
                  className={`block border-b border-border px-3 py-2.5 last:border-b-0 hover:bg-surface-elevated ${
                    !item.read_at ? 'bg-primary/5' : ''
                  }`}
                  onClick={() => handleMarkRead(item.id)}
                >
                  <div className="flex items-start gap-2">
                    <div className="mt-0.5">{renderIcon(item)}</div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-medium text-on-surface">{item.title}</span>
                        {!item.read_at && <span className="h-2 w-2 shrink-0 rounded-full bg-primary" />}
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[12px] text-on-surface-variant">{item.body}</p>
                      <div className="mt-1 text-[11px] text-on-surface-muted">
                        {formatBrusselsDateTime(item.created_at)}
                      </div>
                    </div>
                  </div>
                </Link>
              ))
            )}
          </div>

          <div className="border-t border-border px-3 py-2 text-center">
            <Link
              href="/settings?tab=notifications"
              onClick={() => setOpen(false)}
              className="text-[11px] font-medium text-primary hover:underline"
            >
              Notification preferences
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
