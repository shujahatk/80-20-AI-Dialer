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
  Sparkles,
  Percent,
  Clock,
  ArrowUpRight,
  RefreshCw,
} from 'lucide-react';
import { PageShell } from '@/components/ui/page-shell';
import type { DonutDataItem } from '@/components/charts/DonutChart';
import { Badge } from '@/components/ui/badge';
import { authenticatedFetch } from '@/lib/api/client';
import { getCachedValue, setCachedValue } from '@/lib/api/cache';

const DonutChart = dynamic(
  () => import('@/components/charts/DonutChart').then((m) => m.DonutChart),
  { ssr: false }
);
const CampaignIntelligencePanel = dynamic(
  () => import('@/features/analytics/CampaignIntelligencePanel').then((m) => m.CampaignIntelligencePanel),
  { ssr: false }
);

interface DashboardData {
  kpis: {
    totalLeads: number;
    callsMade: number;
    connected: number;
    qualified: number;
    qualifiedLeadsTotal: number;
    callbacks: number;
    pendingAnalysis: number;
    activeCampaigns: number;
    conversionRate: number;
  };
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
        console.error('Failed to load analytics dashboard data:', err);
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

  const kpiCards = [
    {
      title: 'Total Leads',
      value: isLoading ? '—' : (kpis?.totalLeads ?? 0).toLocaleString(),
      subtext: `${kpis?.qualifiedLeadsTotal ?? 0} qualified total`,
      icon: Users,
      href: '/leads',
      accent: 'text-white',
    },
    {
      title: 'Calls Made',
      value: isLoading ? '—' : (kpis?.callsMade ?? 0).toLocaleString(),
      subtext: `${range} period`,
      icon: PhoneCall,
      href: '/calls',
      accent: 'text-white',
    },
    {
      title: 'Calls Connected',
      value: isLoading ? '—' : (kpis?.connected ?? 0).toLocaleString(),
      subtext: kpis?.callsMade ? `${Math.round(((kpis.connected || 0) / kpis.callsMade) * 100)}% pickup rate` : '0% pickup rate',
      icon: PhoneCall,
      href: '/calls?status=completed',
      accent: 'text-[#4E8B72]',
    },
    {
      title: 'Qualified Leads',
      value: isLoading ? '—' : (kpis?.qualified ?? 0).toLocaleString(),
      subtext: 'Claude Intelligence verified',
      icon: BadgeCheck,
      href: '/leads?status=qualified',
      accent: 'text-[#5FA788]',
    },
    {
      title: 'Callbacks',
      value: isLoading ? '—' : (kpis?.callbacks ?? 0).toLocaleString(),
      subtext: 'Scheduled prospect follow-ups',
      icon: CalendarClock,
      href: '/workstation?tab=callbacks',
      accent: 'text-[#D4A373]',
    },
    {
      title: 'Pending Analysis',
      value: isLoading ? '—' : (kpis?.pendingAnalysis ?? 0).toLocaleString(),
      subtext: 'Awaiting webhook / processing',
      icon: Clock,
      href: '/calls',
      accent: 'text-zinc-300',
    },
    {
      title: 'Active Campaigns',
      value: isLoading ? '—' : (kpis?.activeCampaigns ?? 0).toLocaleString(),
      subtext: 'Autonomous calling active',
      icon: Megaphone,
      href: '/campaigns',
      accent: 'text-[#4E8B72]',
    },
    {
      title: 'Conversion Rate',
      value: isLoading ? '—' : `${kpis?.conversionRate ?? 0}%`,
      subtext: 'Qualified / Connected calls',
      icon: Percent,
      href: '/campaigns',
      accent: 'text-[#5FA788]',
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
      {/* Header with Date Range Filter */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-white">Operations &amp; Analytics Cockpit</h1>
          </div>
          <p className="mt-1 text-[12.5px] text-zinc-400">
            Real-time Supabase-backed intelligence telemetry, circular distributions, and autonomous campaign execution
            {updatedAt ? ` · Refreshed ${updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : ''}
          </p>
        </div>

        {/* Date Filter & Refresh Strip */}
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border bg-[#0E1412] p-1">
            {ranges.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setRange(r.id);
                  if (r.id === 'custom') setShowCustomPicker(true);
                  else setShowCustomPicker(false);
                }}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap ${
                  range === r.id
                    ? 'bg-[#192E25] text-[#5FA788] shadow-xs'
                    : 'text-zinc-400 hover:text-white'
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
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-[#0E1412] px-3 py-1.5 text-[12px] font-medium text-zinc-300 hover:bg-[#13241D] hover:text-white transition-colors disabled:opacity-50"
            title="Refresh analytics data"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Custom Date Range Sub-Picker */}
      {showCustomPicker && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-[#0E1412] p-3 text-[12px]">
          <span className="font-medium text-zinc-400">Start Date:</span>
          <input
            type="date"
            value={customStart}
            onChange={(e) => setCustomStart(e.target.value)}
            className="rounded border border-border bg-[#131916] px-2 py-1 text-white text-[12px] focus:border-[#4E8B72] focus:outline-hidden"
          />
          <span className="font-medium text-zinc-400">End Date:</span>
          <input
            type="date"
            value={customEnd}
            onChange={(e) => setCustomEnd(e.target.value)}
            className="rounded border border-border bg-[#131916] px-2 py-1 text-white text-[12px] focus:border-[#4E8B72] focus:outline-hidden"
          />
          <button
            type="button"
            onClick={() => fetchDashboardData()}
            className="rounded bg-[#4E8B72] px-3 py-1 font-semibold text-white hover:bg-[#5FA788] transition-colors"
          >
            Apply
          </button>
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
              className="group flex h-full min-w-0 flex-col justify-between rounded-lg border border-border bg-[#121815] p-3.5 transition-all hover:border-[#283B32] hover:-translate-y-px"
            >
              <div className="flex min-w-0 items-start justify-between gap-2 text-zinc-400">
                <span className="min-w-0 break-words text-[11.5px] font-medium leading-snug">{card.title}</span>
                <IconComp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500 transition-colors group-hover:text-[#4E8B72]" />
              </div>
              <div className="mt-2.5 min-w-0">
                <div className={`truncate font-mono text-[20px] font-bold leading-tight tabular-nums ${card.accent}`}>
                  {card.value}
                </div>
                <p className="mt-1 truncate text-[10.5px] text-zinc-500" title={card.subtext}>{card.subtext}</p>
              </div>
            </Link>
          );
        })}
      </div>

      {/* 4 Circular Visualizations Grid (Native SVG Donut Charts) */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-4">
        {/* Donut 1: Call Outcome Distribution */}
        <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-[#121815] p-4">
          <div className="mb-3 min-w-0 border-b border-border pb-2">
            <h3 className="text-[13px] font-semibold text-white">Call Outcome Distribution</h3>
            <p className="text-[11px] text-zinc-400">Breakdown of calls by Claude qualification outcome</p>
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

        {/* Donut 2: Lead Qualification Distribution */}
        <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-[#121815] p-4">
          <div className="mb-3 min-w-0 border-b border-border pb-2">
            <h3 className="text-[13px] font-semibold text-white">Lead Qualification Pipeline</h3>
            <p className="text-[11px] text-zinc-400">CRM pipeline stages &amp; lead distribution</p>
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

        {/* Donut 3: Campaign Completion Rate */}
        <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-[#121815] p-4">
          <div className="mb-3 min-w-0 border-b border-border pb-2">
            <h3 className="text-[13px] font-semibold text-white">Campaign Completion Rate</h3>
            <p className="text-[11px] text-zinc-400">Progress across active &amp; scheduled campaigns</p>
          </div>
          <div className="flex w-full min-w-0 flex-1 items-center justify-center py-2">
            <DonutChart
              data={charts?.campaignCompletionRate || []}
              size={150}
              thickness={15}
              centerLabel="Total Leads"
              ariaLabel="Campaign completion rate"
            />
          </div>
        </div>

        {/* Donut 4: Connected vs Unanswered Calls */}
        <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-[#121815] p-4">
          <div className="mb-3 min-w-0 border-b border-border pb-2">
            <h3 className="text-[13px] font-semibold text-white">Connected vs Unanswered</h3>
            <p className="text-[11px] text-zinc-400">Telephony carrier connection &amp; answer rates</p>
          </div>
          <div className="flex w-full min-w-0 flex-1 items-center justify-center py-2">
            <DonutChart
              data={charts?.connectedVsUnanswered || []}
              size={150}
              thickness={15}
              centerLabel="Total Attempts"
              ariaLabel="Connected versus unanswered calls"
            />
          </div>
        </div>
      </div>

      {/* Campaign Progress & Quick Workstation Action Strip */}
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-12">
        {/* Top Campaigns Table (8 cols) */}
        <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-[#121815] p-4 xl:col-span-8">
          <div className="mb-3 flex items-center justify-between border-b border-border pb-2.5">
            <div>
              <h2 className="text-[13.5px] font-semibold text-white">Campaign Execution Status</h2>
              <p className="text-[11.5px] text-zinc-400">
                Autonomous outbound calling throughput, completion, and qualification
              </p>
            </div>
            <Link
              href="/campaigns"
              className="inline-flex items-center gap-1 text-[12px] font-medium text-[#4E8B72] hover:text-[#5FA788] transition-colors"
            >
              <span>View All</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {isLoading ? (
            <div className="py-8 text-center text-[12.5px] text-zinc-500">Loading campaign metrics...</div>
          ) : !data?.campaignsSummary || data.campaignsSummary.length === 0 ? (
            <div className="py-8 text-center text-[12.5px] text-zinc-500">
              No active campaigns found. Launch a campaign to see live metrics.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="enterprise-table w-full min-w-[460px] text-left text-[12px]">
                <thead>
                  <tr className="border-b border-border text-zinc-400">
                    <th className="py-2 font-medium">Campaign</th>
                    <th className="py-2 font-medium">Status</th>
                    <th className="py-2 font-medium">Progress</th>
                    <th className="py-2 font-medium">Completed / Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.campaignsSummary.map((camp) => {
                    const isRunning = camp.status === 'running' || camp.status === 'live';
                    return (
                      <tr key={camp.id} className="hover:bg-surface-secondary/40 transition-colors">
                        <td className="py-2.5 font-medium text-white">{camp.name}</td>
                        <td className="py-2.5">
                          <Badge tone={isRunning ? 'success' : camp.status === 'scheduled' ? 'info' : 'neutral'}>
                            {camp.status}
                          </Badge>
                        </td>
                        <td className="py-2.5">
                          <div className="flex w-32 items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#192E25]">
                              <div
                                className="h-full rounded-full bg-[#4E8B72]"
                                style={{ width: `${Math.min(100, camp.progressPercent)}%` }}
                              />
                            </div>
                            <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                              {camp.progressPercent}%
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 font-mono text-zinc-300 tabular-nums">
                          {camp.completedLeads} / {camp.totalLeads}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Quick Operational Launch & Callbacks Panel (4 cols) */}
        <section className="flex min-w-0 flex-col gap-3 overflow-hidden rounded-xl border border-border bg-[#121815] p-4 xl:col-span-4">
          <div className="border-b border-border pb-2.5">
            <h2 className="text-[13.5px] font-semibold text-white">Operations Cockpit</h2>
            <p className="text-[11.5px] text-zinc-400">Direct workstation access and queue actions</p>
          </div>

          <div className="flex flex-col gap-2">
            <Link
              href="/workstation"
              className="flex items-center justify-between rounded-lg border border-border bg-[#0E1412] p-3 hover:border-[#4E8B72] transition-colors"
            >
              <div>
                <div className="font-semibold text-white text-[13px]">Open RM Workstation</div>
                <div className="text-[11px] text-zinc-400">Live AI dialer & telemetry cockpit</div>
              </div>
              <ArrowUpRight className="h-4 w-4 text-[#4E8B72]" />
            </Link>

            <Link
              href="/workstation?tab=callbacks"
              className="flex items-center justify-between rounded-lg border border-border bg-[#0E1412] p-3 hover:border-[#4E8B72] transition-colors"
            >
              <div>
                <div className="font-semibold text-white text-[13px]">Callbacks Queue</div>
                <div className="text-[11px] text-zinc-400">
                  {kpis?.callbacks ? `${kpis.callbacks} prospects waiting for follow-up` : 'No pending callbacks'}
                </div>
              </div>
              <span className="rounded-full bg-[#192E25] px-2 py-0.5 font-mono text-[11px] text-[#5FA788]">
                {kpis?.callbacks ?? 0}
              </span>
            </Link>

            <Link
              href="/leads?status=qualified"
              className="flex items-center justify-between rounded-lg border border-border bg-[#0E1412] p-3 hover:border-[#4E8B72] transition-colors"
            >
              <div>
                <div className="font-semibold text-white text-[13px]">Qualified Pipeline</div>
                <div className="text-[11px] text-zinc-400">Commercial negotiation & tech evaluation</div>
              </div>
              <span className="rounded-full bg-[#192E25] px-2 py-0.5 font-mono text-[11px] text-[#5FA788]">
                {kpis?.qualifiedLeadsTotal ?? 0}
              </span>
            </Link>
          </div>
        </section>
      </div>

      {/* Campaign & Material Intelligence Dashboard */}
      <div className="mt-5">
        <CampaignIntelligencePanel />
      </div>
    </PageShell>
  );
}
