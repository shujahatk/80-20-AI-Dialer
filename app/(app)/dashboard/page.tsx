'use client';

import React, { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {
  PhoneCall,
  Users,
  Megaphone,
  BadgeCheck,
  CalendarClock,
  Percent,
  Clock,
  ArrowUpRight,
  RefreshCw,
  Mail,
  Flame,
  AlertTriangle,
  Radio,
} from 'lucide-react';
import { PageShell } from '@/components/ui/page-shell';
import type { DonutDataItem } from '@/components/charts/DonutChart';
import { Badge } from '@/components/ui/badge';
import { authenticatedFetch } from '@/lib/api/client';
import { getCachedValue, setCachedValue } from '@/lib/api/cache';
import { formatBrusselsDateTime } from '@/lib/telephony/timezone';

const DonutChart = dynamic(
  () => import('@/components/charts/DonutChart').then((m) => m.DonutChart),
  { ssr: false }
);
const CampaignIntelligencePanel = dynamic(
  () => import('@/features/analytics/CampaignIntelligencePanel').then((m) => m.CampaignIntelligencePanel),
  { ssr: false }
);
const CampaignCapacitySection = dynamic(
  () => import('@/features/dashboard/CampaignCapacitySection').then((m) => m.CampaignCapacitySection),
  { ssr: false }
);

interface DashboardData {
  kpis: {
    totalLeads: number;
    callsMade: number;
    connected: number;
    pickedUpToday?: number;
    qualified: number;
    qualifiedLeadsTotal: number;
    callbacks: number;
    pendingAnalysis: number;
    activeCampaigns: number;
    conversionRate: number;
    pickupRate?: number;
    noAnswerEmailsSent?: number;
    avgCallLengthSeconds?: number;
  };
  liveNow?: Array<{
    id: string;
    leadId: string | null;
    leadName: string;
    company: string;
    phone: string;
    status: string;
    startedAt: string;
  }>;
  hotLeadsToday?: Array<{
    callId: string;
    leadId: string | null;
    leadName: string;
    company: string;
    outcomeLabel: string;
    summary: string;
    createdAt: string;
  }>;
  systemAlerts?: Array<{
    code: string;
    message: string;
    href: string;
  }>;
  charts: {
    callOutcomeDistribution: DonutDataItem[];
    leadQualificationDistribution: DonutDataItem[];
    campaignCompletionRate: DonutDataItem[];
    connectedVsUnanswered: DonutDataItem[];
  };
  range: {
    type: string;
    startDate: string;
    endDate: string;
  };
  campaignsSummary: Array<{
    id: string;
    name: string;
    status: string;
    totalLeads: number;
    completedLeads: number;
    progressPercent: number;
  }>;
}

export default function DashboardPage() {
  const [range, setRange] = useState<'today' | '7d' | '30d' | 'month' | 'custom'>('7d');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [showCustomPicker, setShowCustomPicker] = useState<boolean>(false);
  const [data, setData] = useState<DashboardData | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const fetchDashboardData = useCallback(async () => {
    let url = `/api/analytics/dashboard?range=${range}`;
    if (range === 'custom' && customStart) {
      url += `&startDate=${encodeURIComponent(customStart)}`;
      if (customEnd) url += `&endDate=${encodeURIComponent(customEnd)}`;
    }

    const cached = getCachedValue<DashboardData>(url, 25_000);
    if (cached) {
      setData(cached);
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }

    try {
      const res = await authenticatedFetch(url);
      const json = await res.json();
      if (json.success && json.data) {
        setData(json.data);
        setCachedValue(url, json.data);
        setUpdatedAt(new Date());
      }
    } catch (err) {
      if (!cached) {
        console.error('Failed to load dashboard data:', err);
      }
    } finally {
      setIsLoading(false);
    }
  }, [range, customStart, customEnd]);

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData]);

  const kpis = data?.kpis;
  const charts = data?.charts;
  const liveNow = data?.liveNow || [];
  const hotLeadsToday = data?.hotLeadsToday || [];
  const systemAlerts = data?.systemAlerts || [];

  const rangeLabel =
    range === 'today'
      ? 'Today'
      : range === '7d'
        ? 'Last 7 days'
        : range === '30d'
          ? 'Last 30 days'
          : range === 'month'
            ? 'This month'
            : 'Custom range';

  const kpiCards = [
    {
      title: 'Total Leads',
      value: (kpis?.totalLeads ?? 0).toLocaleString(),
      subtext: `${kpis?.qualifiedLeadsTotal ?? 0} interested total`,
      icon: Users,
      href: '/leads',
      accent: 'text-on-surface',
    },
    {
      title: 'Calls Made',
      value: (kpis?.callsMade ?? 0).toLocaleString(),
      subtext: rangeLabel,
      icon: PhoneCall,
      href: '/calls',
      accent: 'text-on-surface',
    },
    {
      title: 'Picked Up',
      value: (kpis?.connected ?? 0).toLocaleString(),
      subtext: `${kpis?.pickupRate ?? 0}% pickup rate`,
      icon: PhoneCall,
      href: '/calls?outcome=picked_up',
      accent: 'text-primary',
    },
    {
      title: 'Interested / Qualified',
      value: (kpis?.qualified ?? 0).toLocaleString(),
      subtext: 'Has material or callback',
      icon: BadgeCheck,
      href: '/leads?status=qualified',
      accent: 'text-success',
    },
    {
      title: 'Callbacks Due',
      value: (kpis?.callbacks ?? 0).toLocaleString(),
      subtext: 'Scheduled follow-ups',
      icon: CalendarClock,
      href: '/workstation?tab=callbacks',
      accent: 'text-warning',
    },
    {
      title: 'No-Answer Emails',
      value: (kpis?.noAnswerEmailsSent ?? 0).toLocaleString(),
      subtext: 'Sent automatically',
      icon: Mail,
      href: '/emails',
      accent: 'text-primary',
    },
    {
      title: 'Active Campaigns',
      value: (kpis?.activeCampaigns ?? 0).toLocaleString(),
      subtext: 'Currently running',
      icon: Megaphone,
      href: '/campaigns',
      accent: 'text-primary',
    },
    {
      title: 'Conversion Rate',
      value: `${kpis?.conversionRate ?? 0}%`,
      subtext: `${kpis?.pendingAnalysis ?? 0} waiting for summary`,
      icon: Percent,
      href: '/calls',
      accent: 'text-success',
    },
  ];

  const ranges: Array<{ id: 'today' | '7d' | '30d' | 'month' | 'custom'; label: string }> = [
    { id: 'today', label: 'Today' },
    { id: '7d', label: 'Last 7d' },
    { id: '30d', label: 'Last 30d' },
    { id: 'month', label: 'This Month' },
    { id: 'custom', label: 'Custom' },
  ];

  return (
    <PageShell wide>
      {/* System Health Alert Banner (B46) */}
      {systemAlerts.length > 0 && (
        <div className="mb-4 flex flex-col gap-2 rounded-xl border border-error/40 bg-error-surface p-3.5 text-error">
          {systemAlerts.map((alert) => (
            <div key={alert.code} className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{alert.message}</span>
              </div>
              <Link
                href={alert.href}
                className="inline-flex items-center gap-1 rounded-md border border-error/30 bg-surface px-2.5 py-1 text-[12px] font-semibold text-error hover:bg-error hover:text-white transition-colors"
              >
                <span>Open Settings</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          ))}
        </div>
      )}

      {/* Header with Date Range Filter */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-on-surface">Dashboard</h1>
          <p className="mt-1 text-[12.5px] text-on-surface-variant">
            Live overview of your calling campaigns, supplier pipeline and call activity (Brussels time)
            {updatedAt ? ` · Updated ${updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
          </p>
        </div>

        {/* Date Filter & Refresh Strip */}
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border bg-surface-secondary p-1">
            {ranges.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setRange(r.id);
                  if (r.id === 'custom') setShowCustomPicker(true);
                  else setShowCustomPicker(false);
                }}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${range === r.id
                  ? 'bg-primary text-on-primary shadow-xs'
                  : 'text-on-surface-variant hover:text-on-surface'
                  }`}
              >
                {r.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => fetchDashboardData()}
            disabled={isLoading}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-[12px] font-medium text-on-surface hover:bg-surface-secondary transition-colors disabled:opacity-50"
            title="Refresh dashboard"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Custom Date Range Sub-Picker */}
      {showCustomPicker && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface p-3 text-[12px]">
          <span className="font-medium text-on-surface-variant">Start date:</span>
          <input
            type="date"
            value={customStart}
            onChange={(e) => setCustomStart(e.target.value)}
            className="rounded border border-border bg-surface-secondary px-2 py-1 text-[12px] text-on-surface focus:border-primary focus:outline-none"
          />
          <span className="font-medium text-on-surface-variant">End date:</span>
          <input
            type="date"
            value={customEnd}
            onChange={(e) => setCustomEnd(e.target.value)}
            className="rounded border border-border bg-surface-secondary px-2 py-1 text-[12px] text-on-surface focus:border-primary focus:outline-none"
          />
          <button
            type="button"
            onClick={() => fetchDashboardData()}
            className="rounded bg-primary px-3 py-1 font-semibold text-on-primary hover:bg-primary-hover transition-colors"
          >
            Apply
          </button>
        </div>
      )}

      {/* Live Now Strip (Section 4) */}
      {liveNow.length > 0 && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-primary">
              <Radio className="h-4 w-4 animate-pulse" />
              <span>Live now ({liveNow.length} {liveNow.length === 1 ? 'call' : 'calls'} in progress)</span>
            </div>
            <Link href="/workstation" className="text-[12px] font-medium text-primary hover:underline">
              Open Workstation →
            </Link>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {liveNow.map((call) => (
              <Link
                key={call.id}
                href="/workstation"
                className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-[12px] text-on-surface hover:border-primary/40"
              >
                <span className="h-2 w-2 rounded-full bg-success animate-pulse" />
                <span className="font-medium">{call.leadName}</span>
                {call.company && <span className="text-on-surface-variant">({call.company})</span>}
                <Badge tone="info">{call.status}</Badge>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* 8 Operational KPIs Grid */}
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 sm:grid-cols-4 2xl:grid-cols-8">
        {kpiCards.map((card) => {
          const IconComp = card.icon;
          return (
            <Link
              key={card.title}
              href={card.href}
              className="group flex h-full min-w-0 flex-col justify-between rounded-lg border border-border bg-surface p-3.5 transition-all hover:border-primary/40 hover:-translate-y-px"
            >
              <div className="flex min-w-0 items-start justify-between gap-2 text-on-surface-variant">
                <span className="min-w-0 break-words text-[11.5px] font-medium leading-snug">{card.title}</span>
                <IconComp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-on-surface-muted transition-colors group-hover:text-primary" />
              </div>
              <div className="mt-2.5 min-w-0">
                {isLoading && !data ? (
                  <div className="h-6 w-14 animate-pulse rounded bg-surface-high" />
                ) : (
                  <div className={`truncate font-mono text-[20px] font-bold leading-tight tabular-nums ${card.accent}`}>
                    {card.value}
                  </div>
                )}
                <p className="mt-1 truncate text-[10.5px] text-on-surface-muted" title={card.subtext}>{card.subtext}</p>
              </div>
            </Link>
          );
        })}
      </div>

      {/* Live Campaign Capacity & Retell Call Concurrency Section */}
      <CampaignCapacitySection />

      {/* Hot Leads Today (Section 4) */}
      {hotLeadsToday.length > 0 && (
        <section className="rounded-xl border border-warning/30 bg-surface p-4">
          <div className="mb-3 flex items-center justify-between border-b border-border pb-2">
            <div className="flex items-center gap-2">
              <Flame className="h-4 w-4 text-warning" />
              <h2 className="text-[13.5px] font-semibold text-on-surface">Hot Leads Today</h2>
            </div>
            <Link href="/leads?status=qualified" className="text-[12px] font-medium text-primary hover:underline">
              Open Qualified Pipeline →
            </Link>
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {hotLeadsToday.slice(0, 6).map((item) => (
              <Link
                key={item.callId}
                href={`/calls?callId=${encodeURIComponent(item.callId)}`}
                className="flex flex-col justify-between rounded-lg border border-border bg-surface-secondary/50 p-3 hover:border-primary/40 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13px] font-semibold text-on-surface">
                    {item.leadName}
                    {item.company ? ` · ${item.company}` : ''}
                  </span>
                  <Badge tone="success">{item.outcomeLabel}</Badge>
                </div>
                {item.summary && (
                  <p className="mt-1.5 line-clamp-2 text-[12px] text-on-surface-variant">{item.summary}</p>
                )}
                <span className="mt-2 text-[11px] text-on-surface-muted">
                  {formatBrusselsDateTime(item.createdAt)}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* 4 Circular Visualizations Grid (Native SVG Donut Charts) */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-4">
        <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface p-4">
          <div className="mb-3 min-w-0 border-b border-border pb-2">
            <h3 className="text-[13px] font-semibold text-on-surface">Call Outcome Distribution</h3>
            <p className="text-[11px] text-on-surface-variant">Breakdown of calls by outcome ({rangeLabel})</p>
          </div>
          <div className="flex w-full min-w-0 flex-1 items-center justify-center py-2">
            <DonutChart
              data={charts?.callOutcomeDistribution || []}
              size={150}
              thickness={15}
              centerLabel="Total Calls"
              ariaLabel="Call outcome distribution"
            />
          </div>
        </div>

        <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface p-4">
          <div className="mb-3 min-w-0 border-b border-border pb-2">
            <h3 className="text-[13px] font-semibold text-on-surface">Lead Qualification Pipeline</h3>
            <p className="text-[11px] text-on-surface-variant">All active leads by current stage</p>
          </div>
          <div className="flex w-full min-w-0 flex-1 items-center justify-center py-2">
            <DonutChart
              data={charts?.leadQualificationDistribution || []}
              size={150}
              thickness={15}
              centerLabel="Total Leads"
              ariaLabel="Lead qualification pipeline"
            />
          </div>
        </div>

        <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface p-4">
          <div className="mb-3 min-w-0 border-b border-border pb-2">
            <h3 className="text-[13px] font-semibold text-on-surface">Campaign Completion Rate</h3>
            <p className="text-[11px] text-on-surface-variant">Progress across active &amp; scheduled campaigns</p>
          </div>
          <div className="flex w-full min-w-0 flex-1 items-center justify-center py-2">
            <DonutChart
              data={charts?.campaignCompletionRate || []}
              size={150}
              thickness={15}
              centerLabel="Enrolled"
              ariaLabel="Campaign completion rate"
            />
          </div>
        </div>

        <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface p-4">
          <div className="mb-3 min-w-0 border-b border-border pb-2">
            <h3 className="text-[13px] font-semibold text-on-surface">Picked Up vs Unanswered</h3>
            <p className="text-[11px] text-on-surface-variant">Human pickup rate ({rangeLabel})</p>
          </div>
          <div className="flex w-full min-w-0 flex-1 items-center justify-center py-2">
            <DonutChart
              data={charts?.connectedVsUnanswered || []}
              size={150}
              thickness={15}
              centerLabel="Total Calls"
              ariaLabel="Picked up versus unanswered calls"
            />
          </div>
        </div>
      </div>

      {/* Campaign Progress & Quick Workstation Action Strip */}
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-12">
        <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface p-4 xl:col-span-8">
          <div className="mb-3 flex items-center justify-between border-b border-border pb-2.5">
            <div>
              <h2 className="text-[13.5px] font-semibold text-on-surface">Campaign Execution Status</h2>
              <p className="text-[11.5px] text-on-surface-variant">
                Calling progress across your campaigns
              </p>
            </div>
            <Link
              href="/campaigns"
              className="inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline"
            >
              <span>View All</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {isLoading && !data ? (
            <div className="space-y-2 py-4">
              <div className="h-8 animate-pulse rounded bg-surface-secondary" />
              <div className="h-8 animate-pulse rounded bg-surface-secondary" />
            </div>
          ) : !data?.campaignsSummary || data.campaignsSummary.length === 0 ? (
            <div className="py-8 text-center text-[12.5px] text-on-surface-variant">
              No active campaigns found. Create a campaign to start calling leads.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="enterprise-table w-full min-w-[460px] text-left text-[12px]">
                <thead>
                  <tr className="border-b border-border text-on-surface-variant">
                    <th className="py-2 font-medium">Campaign</th>
                    <th className="py-2 font-medium">Status</th>
                    <th className="py-2 font-medium">Progress</th>
                    <th className="py-2 font-medium">Completed / Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.campaignsSummary.map((camp) => {
                    const isRunning = camp.status === 'running' || camp.status === 'live';
                    const safeCompleted = Math.min(camp.completedLeads, camp.totalLeads);
                    return (
                      <tr key={camp.id} className="hover:bg-surface-secondary/50 transition-colors">
                        <td className="py-2.5 font-medium text-on-surface">
                          <Link href={`/campaigns?campaignId=${encodeURIComponent(camp.id)}`} className="hover:text-primary hover:underline">
                            {camp.name}
                          </Link>
                        </td>
                        <td className="py-2.5">
                          <Badge tone={isRunning ? 'success' : camp.status === 'scheduled' ? 'info' : 'neutral'}>
                            {camp.status}
                          </Badge>
                        </td>
                        <td className="py-2.5">
                          <div className="flex w-32 items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-high">
                              <div
                                className="h-full rounded-full bg-primary"
                                style={{ width: `${Math.min(100, camp.progressPercent)}%` }}
                              />
                            </div>
                            <span className="font-mono text-[11px] tabular-nums text-on-surface-variant">
                              {Math.min(100, camp.progressPercent)}%
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 font-mono text-on-surface tabular-nums">
                          {safeCompleted} / {camp.totalLeads}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Quick Operational Actions (4 cols) */}
        <section className="flex min-w-0 flex-col gap-3 overflow-hidden rounded-xl border border-border bg-surface p-4 xl:col-span-4">
          <div className="border-b border-border pb-2.5">
            <h2 className="text-[13.5px] font-semibold text-on-surface">Quick Actions</h2>
            <p className="text-[11.5px] text-on-surface-variant">Jump directly into active calling and queues</p>
          </div>

          <div className="flex flex-col gap-2">
            <Link
              href="/workstation"
              className="flex items-center justify-between rounded-lg border border-border bg-surface-secondary/50 p-3 hover:border-primary/50 transition-colors"
            >
              <div>
                <div className="text-[13px] font-semibold text-on-surface">Open Workstation</div>
                <div className="text-[11px] text-on-surface-variant">Live calls, queue and today&apos;s activity</div>
              </div>
              <ArrowUpRight className="h-4 w-4 text-primary" />
            </Link>

            <Link
              href="/workstation?tab=callbacks"
              className="flex items-center justify-between rounded-lg border border-border bg-surface-secondary/50 p-3 hover:border-primary/50 transition-colors"
            >
              <div>
                <div className="text-[13px] font-semibold text-on-surface">Callbacks Queue</div>
                <div className="text-[11px] text-on-surface-variant">
                  {kpis?.callbacks ? `${kpis.callbacks} suppliers waiting for a callback` : 'No pending callbacks'}
                </div>
              </div>
              <span className="rounded-full bg-primary/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary">
                {kpis?.callbacks ?? 0}
              </span>
            </Link>

            <Link
              href="/leads?status=qualified"
              className="flex items-center justify-between rounded-lg border border-border bg-surface-secondary/50 p-3 hover:border-primary/50 transition-colors"
            >
              <div>
                <div className="text-[13px] font-semibold text-on-surface">Qualified Pipeline</div>
                <div className="text-[11px] text-on-surface-variant">Interested suppliers and material opportunities</div>
              </div>
              <span className="rounded-full bg-primary/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary">
                {kpis?.qualifiedLeadsTotal ?? 0}
              </span>
            </Link>

            <Link
              href="/calls"
              className="flex items-center justify-between rounded-lg border border-border bg-surface-secondary/50 p-3 hover:border-primary/50 transition-colors"
            >
              <div>
                <div className="text-[13px] font-semibold text-on-surface">Call History &amp; Export</div>
                <div className="text-[11px] text-on-surface-variant">Listen to recordings, read transcripts and export CSV</div>
              </div>
              <Clock className="h-4 w-4 text-on-surface-variant" />
            </Link>
          </div>
        </section>
      </div>

      {/* Campaign & Material Intelligence Dashboard (kept & connected to live data) */}
      <div className="mt-5">
        <CampaignIntelligencePanel />
      </div>
    </PageShell>
  );
}
