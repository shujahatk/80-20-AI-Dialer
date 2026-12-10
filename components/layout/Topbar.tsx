'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Sun, Moon, Menu, PhoneCall, ChevronDown, Settings, LogOut } from 'lucide-react';
import { useAuth } from '@/lib/auth/auth-context';
import { useTheme, useThemeMounted } from '@/lib/theme/theme-context';
import { GlobalSearch } from './GlobalSearch';
import { NotificationsMenu } from './NotificationsMenu';

interface TopbarProps {
  onOpenMobile: () => void;
}

function getInitials(name?: string | null, email?: string | null): string {
  const source = (name || email || 'RM').trim();
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export const Topbar: React.FC<TopbarProps> = ({ onOpenMobile }) => {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const { resolvedTheme, toggleTheme } = useTheme();
  const themeReady = useThemeMounted();
  const dark = themeReady && resolvedTheme === 'dark';
  const [openMenu, setOpenMenu] = useState<'none' | 'notifications' | 'user'>('none');
  const controlsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenu('none');
      }
    };
    const onClickOutside = (event: MouseEvent) => {
      if (controlsRef.current && !controlsRef.current.contains(event.target as Node)) {
        setOpenMenu('none');
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, []);

  const getPageInfo = () => {
    if (pathname.includes('/workstation') || pathname.includes('/dialer')) {
      return { title: 'Workstation', subtitle: 'Live calls and callbacks' };
    }
    if (pathname.includes('/leads')) {
      return { title: 'Leads', subtitle: 'Contacts and pipeline' };
    }
    if (pathname.includes('/campaigns')) {
      return { title: 'Campaigns', subtitle: 'Automated calling lists' };
    }
    if (pathname.includes('/calls')) {
      return { title: 'Call History', subtitle: 'Recordings, transcripts and outcomes' };
    }
    if (pathname.includes('/analytics')) {
      return { title: 'Analytics', subtitle: 'Calling performance' };
    }
    if (pathname.includes('/emails') || pathname.includes('/email')) {
      return { title: 'Emails', subtitle: 'Templates, sends and supplier replies' };
    }
    if (pathname.includes('/settings')) {
      return { title: 'Settings', subtitle: 'Calling hours, notifications and connections' };
    }
    return { title: 'Dashboard', subtitle: 'Overview and live status' };
  };

  const handleLogout = async () => {
    setOpenMenu('none');
    await logout();
    window.location.href = '/login';
  };

  const displayName = user?.name || user?.email?.split('@')[0] || 'Admin';
  const displayEmail = user?.email || '';
  const displayRole = user?.role || 'admin';
  const initials = getInitials(displayName, displayEmail);
  const pageInfo = getPageInfo();

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border bg-card/95 px-4 backdrop-blur-md sm:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <button
          onClick={onOpenMobile}
          className="flex h-9 w-9 items-center justify-center rounded-xl text-on-surface-variant hover:bg-muted hover:text-on-surface lg:hidden"
          type="button"
          aria-label="Open navigation"
        >
          <Menu className="h-5 w-5" />
        </button>

        <div className="hidden items-center gap-2 text-[13px] font-medium leading-5 sm:flex">
          <span className="text-muted-foreground">RM Group</span>
          <span className="text-muted-foreground/50">/</span>
          <span className="truncate text-foreground" title={pageInfo.subtitle}>{pageInfo.title}</span>
        </div>
        <span className="text-sm font-semibold text-foreground sm:hidden">RM Dialer</span>
      </div>

      <div className="mx-4 hidden min-w-0 max-w-md flex-1 items-center md:flex">
        <GlobalSearch />
      </div>

      <div ref={controlsRef} className="flex shrink-0 items-center gap-2">
        <Link
          href="/workstation?action=dial"
          onClick={() => setOpenMenu('none')}
          className="hidden h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-medium leading-5 text-on-primary transition-colors hover:bg-primary-hover sm:inline-flex"
        >
          <PhoneCall className="h-3.5 w-3.5" />
          <span>Dial</span>
        </Link>

        <button
          onClick={toggleTheme}
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-on-surface-variant transition-colors hover:bg-muted hover:text-on-surface"
          type="button"
          title={`Switch to ${dark ? 'light' : 'dark'} mode`}
          aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {dark ? (
            <Sun className="h-4 w-4 text-primary" />
          ) : (
            <Moon className="h-4 w-4 text-on-surface-variant" />
          )}
        </button>

        <NotificationsMenu
          isOpen={openMenu === 'notifications'}
          onToggle={() => setOpenMenu((prev) => (prev === 'notifications' ? 'none' : 'notifications'))}
          onClose={() => setOpenMenu('none')}
        />

        <div className="relative">
          <button
            onClick={() => setOpenMenu((prev) => (prev === 'user' ? 'none' : 'user'))}
            className="flex h-8 items-center gap-2 rounded-lg px-1.5 transition-colors duration-fast hover:bg-muted focus:outline-none"
            type="button"
            aria-expanded={openMenu === 'user'}
            aria-label="User account menu"
          >
            <div
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-primary/30 bg-primary/15 text-[11px] font-semibold text-primary"
              aria-hidden="true"
            >
              {initials}
            </div>
            <div className="hidden flex-col text-left xl:flex">
              <span className="max-w-[120px] truncate text-[13px] font-medium leading-5 text-on-surface">
                {displayName}
              </span>
              <span className="text-[11px] capitalize leading-4 text-on-surface-muted">{displayRole}</span>
            </div>
            <ChevronDown className="hidden h-4 w-4 text-on-surface-variant xl:inline" />
          </button>

          {openMenu === 'user' && (
            <div className="absolute right-0 z-50 mt-2 w-56 rounded-lg border border-border bg-surface p-1 shadow-xl rm-panel">
              <div className="flex flex-col border-b border-border p-3">
                <span className="truncate text-[14px] font-semibold text-on-surface">{displayName}</span>
                {displayEmail && (
                  <span className="truncate text-[12px] text-on-surface-variant">{displayEmail}</span>
                )}
              </div>

              <div className="flex flex-col py-1">
                <Link
                  href="/settings"
                  onClick={() => setOpenMenu('none')}
                  className="flex items-center gap-2.5 rounded px-3 py-2 text-[14px] text-on-surface transition-colors hover:bg-surface-high"
                >
                  <Settings className="h-4 w-4 text-on-surface-variant" />
                  <span>Settings</span>
                </Link>
                <Link
                  href="/workstation?action=dial"
                  onClick={() => setOpenMenu('none')}
                  className="flex items-center gap-2.5 rounded px-3 py-2 text-[14px] text-on-surface transition-colors hover:bg-surface-high"
                >
                  <PhoneCall className="h-4 w-4 text-primary" />
                  <span>Manual Dialpad</span>
                </Link>
              </div>

              <div className="border-t border-border pt-1">
                <button
                  onClick={handleLogout}
                  type="button"
                  className="flex w-full items-center gap-2.5 rounded px-3 py-2 text-[14px] text-error transition-colors hover:bg-error-surface"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
