'use client';

import React, { Suspense, useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { authenticatedFetch } from '@/lib/api/client';

interface AppShellProps {
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isSandboxMode, setIsSandboxMode] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem('rm_sidebar_collapsed') === '1') {
        setCollapsed(true);
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    let active = true;
    authenticatedFetch('/api/settings')
      .then((res) => res.json())
      .then((json) => {
        if (active && json?.success && json?.data?.settings?.telephony_mode === 'sandbox') {
          setIsSandboxMode(true);
        }
      })
      .catch(() => {
        /* non-blocking */
      });
    return () => {
      active = false;
    };
  }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('rm_sidebar_collapsed', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.key === '[') {
        e.preventDefault();
        toggleCollapsed();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleCollapsed]);

  return (
    <div className="flex min-h-screen w-full overflow-x-hidden bg-background text-on-surface">
      <a href="#main-content" className="fixed left-4 top-4 z-[100] -translate-y-24 rounded-lg bg-primary px-4 py-3 text-on-primary focus:translate-y-0">
        Skip to content
      </a>
      <Suspense fallback={null}>
        <Sidebar
          collapsed={collapsed}
          onToggleCollapse={toggleCollapsed}
          mobileOpen={mobileOpen}
          onCloseMobile={() => setMobileOpen(false)}
        />
      </Suspense>
      <div className="flex min-w-0 flex-1 flex-col">
        {isSandboxMode && (
          <div className="flex items-center justify-center gap-2 border-b border-warning/30 bg-warning-surface px-4 py-1.5 text-[12px] font-medium text-warning">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>TEST MODE – no real calls will be placed.</span>
            <Link href="/settings?tab=general" className="underline hover:opacity-80">
              Switch to Live in Settings
            </Link>
          </div>
        )}
        <Topbar onOpenMobile={() => setMobileOpen(true)} />
        <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
          <div className="page-enter">{children}</div>
        </main>
      </div>
    </div>
  );
};
