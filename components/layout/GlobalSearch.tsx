'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Search, Users, Megaphone, PhoneCall, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { authenticatedFetch } from '@/lib/api/client';

interface SearchResultGroup {
  leads: Array<{ id: string; title: string; subtitle: string; href: string }>;
  campaigns: Array<{ id: string; title: string; subtitle: string; href: string }>;
  calls: Array<{ id: string; title: string; subtitle: string; href: string }>;
}

const EMPTY_RESULTS: SearchResultGroup = { leads: [], campaigns: [], calls: [] };

export function GlobalSearch() {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<SearchResultGroup>(EMPTY_RESULTS);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen(true);
        inputRef.current?.focus();
      }
      if (event.key === 'Escape') setOpen(false);
    };
    const onClickOutside = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults(EMPTY_RESULTS);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const handle = window.setTimeout(async () => {
      try {
        const res = await authenticatedFetch(`/api/search?q=${encodeURIComponent(trimmed)}`);
        const json = await res.json();
        if (!cancelled && json.success && json.data) {
          setResults({
            leads: Array.isArray(json.data.leads) ? json.data.leads : [],
            campaigns: Array.isArray(json.data.campaigns) ? json.data.campaigns : [],
            calls: Array.isArray(json.data.calls) ? json.data.calls : [],
          });
        }
      } catch {
        if (!cancelled) setResults(EMPTY_RESULTS);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [query]);

  const totalHits = results.leads.length + results.campaigns.length + results.calls.length;
  const firstHit = results.leads[0] || results.campaigns[0] || results.calls[0] || null;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const q = query.trim();
    setOpen(false);
    if (firstHit) {
      router.push(firstHit.href);
      return;
    }
    router.push(q ? `/leads?search=${encodeURIComponent(q)}` : '/leads');
  };

  const destinations = [
    { href: '/leads', label: 'Leads' },
    { href: '/campaigns', label: 'Campaigns' },
    { href: '/calls', label: 'Call History' },
    { href: '/workstation', label: 'Workstation' },
    { href: '/emails', label: 'Email Workspace' },
  ];

  return (
    <div ref={boxRef} className="relative w-full">
      <form onSubmit={submit}>
        <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-on-surface-muted">
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-4 w-4" />}
        </span>
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          placeholder="Search leads, campaigns, or calls..."
          className="h-8 w-full rounded-lg border border-border bg-muted/50 py-0 pl-9 pr-12 text-[13px] leading-5 text-on-surface placeholder:text-on-surface-muted transition-colors duration-fast focus:border-primary focus:bg-card focus:outline-none focus:ring-1 focus:ring-primary"
          aria-label="Search leads, campaigns, or calls"
        />
        <kbd className="pointer-events-none absolute inset-y-0 right-2 hidden items-center text-[10px] font-medium text-on-surface-muted sm:flex">
          ⌘K
        </kbd>
      </form>

      {open && (
        <div className="absolute z-50 mt-2 max-h-[420px] w-full overflow-y-auto rounded-lg border border-border bg-surface shadow-xl rm-panel">
          {query.trim().length < 2 ? (
            <>
              <div className="border-b border-border px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-on-surface-muted">
                Jump to
              </div>
              {destinations.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="block px-3 py-2 text-[13px] text-on-surface hover:bg-surface-elevated"
                  onClick={() => setOpen(false)}
                >
                  {item.label}
                </Link>
              ))}
            </>
          ) : loading ? (
            <div className="px-3 py-4 text-center text-[12px] text-on-surface-variant">
              Searching leads, campaigns and calls...
            </div>
          ) : totalHits === 0 ? (
            <div className="px-3 py-4 text-center text-[12px] text-on-surface-variant">
              No results found for &ldquo;{query.trim()}&rdquo;. Press Enter to search all leads.
            </div>
          ) : (
            <>
              {results.leads.length > 0 && (
                <div>
                  <div className="flex items-center gap-1.5 border-b border-border bg-surface-secondary/50 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-on-surface-muted">
                    <Users className="h-3 w-3" />
                    <span>Leads</span>
                  </div>
                  {results.leads.map((hit) => (
                    <Link
                      key={`lead-${hit.id}`}
                      href={hit.href}
                      className="block border-b border-border/50 px-3 py-2 last:border-b-0 hover:bg-surface-elevated"
                      onClick={() => setOpen(false)}
                    >
                      <div className="truncate text-[13px] font-medium text-on-surface">{hit.title}</div>
                      <div className="truncate text-[11px] text-on-surface-variant">{hit.subtitle}</div>
                    </Link>
                  ))}
                </div>
              )}

              {results.campaigns.length > 0 && (
                <div>
                  <div className="flex items-center gap-1.5 border-y border-border bg-surface-secondary/50 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-on-surface-muted">
                    <Megaphone className="h-3 w-3" />
                    <span>Campaigns</span>
                  </div>
                  {results.campaigns.map((hit) => (
                    <Link
                      key={`camp-${hit.id}`}
                      href={hit.href}
                      className="block border-b border-border/50 px-3 py-2 last:border-b-0 hover:bg-surface-elevated"
                      onClick={() => setOpen(false)}
                    >
                      <div className="truncate text-[13px] font-medium text-on-surface">{hit.title}</div>
                      <div className="truncate text-[11px] text-on-surface-variant">{hit.subtitle}</div>
                    </Link>
                  ))}
                </div>
              )}

              {results.calls.length > 0 && (
                <div>
                  <div className="flex items-center gap-1.5 border-y border-border bg-surface-secondary/50 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-on-surface-muted">
                    <PhoneCall className="h-3 w-3" />
                    <span>Calls</span>
                  </div>
                  {results.calls.map((hit) => (
                    <Link
                      key={`call-${hit.id}`}
                      href={hit.href}
                      className="block border-b border-border/50 px-3 py-2 last:border-b-0 hover:bg-surface-elevated"
                      onClick={() => setOpen(false)}
                    >
                      <div className="truncate text-[13px] font-medium text-on-surface">{hit.title}</div>
                      <div className="truncate text-[11px] text-on-surface-variant">{hit.subtitle}</div>
                    </Link>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
