import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { toCanonicalOutcome, CANONICAL_OUTCOMES } from '@/lib/telephony/canonical-outcomes';
import { formatBrusselsDateTime } from '@/lib/telephony/timezone';
import { getServerEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function getBrusselsDayStartIso(now: Date = new Date()): string {
  // Compute today's 00:00 in Europe/Brussels cleanly
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Brussels',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value || String(now.getUTCFullYear());
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  // CET is +01:00 in winter / +02:00 in summer — approximate midnight UTC adjusted cleanly
  const probe = new Date(`${y}-${m}-${d}T00:00:00Z`);
  return new Date(probe.getTime() - 2 * 3600 * 1000).toISOString();
}

export async function GET(request: NextRequest) {
  const reqStarted = Date.now();
  try {
    const auth = await authenticateRequest(request);
    if (!isAuthContext(auth)) return auth;

    const { searchParams } = new URL(request.url);
    const range = (searchParams.get('range') || '7d').toLowerCase();
    const customStart = searchParams.get('startDate');
    const customEnd = searchParams.get('endDate');

    const now = new Date();
    let startDate: Date;
    let endDate: Date = now;

    if (range === 'today') {
      startDate = new Date(getBrusselsDayStartIso(now));
    } else if (range === '7d') {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (range === '30d') {
      startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    } else if (range === 'month') {
      startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    } else if (range === 'all') {
      startDate = new Date('2020-01-01T00:00:00Z');
    } else if (range === 'custom' && customStart) {
      startDate = new Date(customStart);
      if (customEnd) endDate = new Date(customEnd);
    } else {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    }

    const startIso = startDate.toISOString();
    const endIso = endDate.toISOString();
    const todayStartIso = getBrusselsDayStartIso(now);

    const supabase = await createServerClient(request);
    const orgId = auth.organizationId;

    // Fast SQL-aggregated queries (eliminates full-table leads transfer to Node.js!)
    const [pipelineRpcRes, callsRes, liveCallsRes, callbacksRes, campaignsRes, enrollmentsRes, emailsRes] = await Promise.all([
      (supabase as any).rpc('get_dashboard_lead_pipeline_counts', { p_organization_id: orgId }),
      supabase
        .from('call_sessions')
        .select('id, lead_id, campaign_id, status, canonical_outcome, answered_by_human, needs_review, started_at, connected_at, ended_at, duration_seconds, disconnection_reason, retell_call_id, to_number, summary, created_at')
        .eq('organization_id', orgId)
        .gte('started_at', startIso)
        .lte('started_at', endIso)
        .order('started_at', { ascending: false })
        .limit(2000),
      supabase
        .from('call_sessions')
        .select('id, lead_id, campaign_id, status, to_number, started_at, connected_at, created_at')
        .eq('organization_id', orgId)
        .in('status', ['queued', 'ringing', 'in_progress'] as any)
        .is('ended_at', null)
        .order('created_at', { ascending: false })
        .limit(10),
      supabase
        .from('callbacks')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('status', 'pending'),
      supabase
        .from('campaigns')
        .select('id, name, status')
        .eq('organization_id', orgId)
        .is('deleted_at', null)
        .limit(200),
      supabase
        .from('campaign_enrollments')
        .select('campaign_id, state')
        .eq('organization_id', orgId)
        .limit(10000),
      supabase
        .from('email_messages')
        .select('status')
        .eq('organization_id', orgId)
        .gte('created_at', startIso)
        .lte('created_at', endIso)
        .limit(5000),
    ]);

    const callSessions = (callsRes.data || []) as any[];
    const liveCallsRaw = (liveCallsRes.data || []) as any[];
    const callbacksCount = callbacksRes.count ?? 0;
    const campaigns = (campaignsRes.data || []) as any[];
    const enrollments = (enrollmentsRes.data || []) as any[];
    const emails = (emailsRes.data || []) as any[];

    // 1. Lead Pipeline Counts (O(1) SQL RPC with fallback if RPC unavailable)
    let totalLeads = 0;
    let newLeads = 0;
    let contactedLeads = 0;
    let engagedLeads = 0;
    let techEvalLeads = 0;
    let commDiscussionLeads = 0;
    let dncLeads = 0;

    if (!pipelineRpcRes.error && pipelineRpcRes.data && typeof pipelineRpcRes.data === 'object') {
      const p = pipelineRpcRes.data as Record<string, unknown>;
      totalLeads = Number(p.totalLeads ?? 0);
      newLeads = Number(p.newLeads ?? 0);
      contactedLeads = Number(p.contactedLeads ?? 0);
      engagedLeads = Number(p.engagedLeads ?? 0);
      techEvalLeads = Number(p.techEvalLeads ?? 0);
      commDiscussionLeads = Number(p.commDiscussionLeads ?? 0);
      dncLeads = Number(p.dncLeads ?? 0);
    } else {
      const { data: fallbackLeads } = await supabase
        .from('leads')
        .select('status, qualification, do_not_call, attempts_count')
        .eq('organization_id', orgId)
        .is('deleted_at', null);
      const leadsArr = (fallbackLeads || []) as any[];
      totalLeads = leadsArr.length;
      for (const l of leadsArr) {
        if (l.do_not_call) {
          dncLeads++;
          continue;
        }
        const st = String(l.status || 'NEW').toUpperCase();
        if (st === 'COMMERCIAL_DISCUSSION') commDiscussionLeads++;
        else if (st === 'TECHNICAL_EVALUATION' || l.qualification === 'qualified') techEvalLeads++;
        else if (st === 'ENGAGED') engagedLeads++;
        else if (st === 'CONTACTED' || Number(l.attempts_count || 0) > 0) contactedLeads++;
        else newLeads++;
      }
    }

    // Only fetch call_outcomes for sessions missing canonical_outcome (avoids giant IN lists & extra scans)
    const sessionsMissingCanonical = callSessions
      .filter((c) => !c.canonical_outcome)
      .slice(0, 200)
      .map((c) => c.id);

    // Only fetch lead names/companies for live calls + candidate hot leads (<= 30 IDs instead of all leads!)
    const candidateLeadIds = Array.from(
      new Set([
        ...liveCallsRaw.map((lc) => lc.lead_id).filter(Boolean),
        ...callSessions
          .filter((c) => c.lead_id && (c.canonical_outcome === 'interested' || c.canonical_outcome === 'callback' || !c.canonical_outcome))
          .slice(0, 30)
          .map((c) => c.lead_id),
      ])
    ) as string[];

    const [outcomesRes, targetedLeadsRes] = await Promise.all([
      sessionsMissingCanonical.length > 0
        ? supabase
            .from('call_outcomes')
            .select('call_session_id, disposition, notes')
            .in('call_session_id', sessionsMissingCanonical)
            .order('created_at', { ascending: false })
        : Promise.resolve({ data: [] as any[] }),
      candidateLeadIds.length > 0
        ? supabase
            .from('leads')
            .select('id, name, company, phone')
            .eq('organization_id', orgId)
            .in('id', candidateLeadIds)
        : Promise.resolve({ data: [] as any[] }),
    ]);

    const outcomeByCall = new Map<string, { disposition: string; notes: string | null }>();
    for (const o of ((outcomesRes.data || []) as any[])) {
      if (!outcomeByCall.has(o.call_session_id)) {
        outcomeByCall.set(o.call_session_id, { disposition: o.disposition, notes: o.notes });
      }
    }
    const leadById = new Map<string, any>(((targetedLeadsRes.data || []) as any[]).map((l) => [l.id, l]));

    // 2. Call Metrics (strict Section 4 definitions)
    const canonicalCounts: Record<string, number> = {
      interested: 0,
      callback: 0,
      not_interested: 0,
      wrong_contact: 0,
      hung_up: 0,
      no_answer: 0,
      voicemail: 0,
      busy: 0,
      failed: 0,
      do_not_call: 0,
    };

    let callsMade = 0;
    let pickedUp = 0;
    let pickedUpToday = 0;
    let pickedUpDurationSum = 0;
    let pendingAnalysis = 0;
    const leadsCalledSet = new Set<string>();
    const interestedLeadsInPeriod = new Set<string>();
    const hotLeadsToday: Array<{
      callId: string;
      leadId: string | null;
      leadName: string;
      company: string;
      phone: string;
      outcome: string;
      outcomeLabel: string;
      summary: string;
      timestamp: string;
    }> = [];

    for (const c of callSessions) {
      const isFailedBeforeDial = c.status === 'failed' && !c.retell_call_id;
      if (!isFailedBeforeDial) {
        callsMade++;
      }
      if (c.lead_id) leadsCalledSet.add(c.lead_id);

      const outRec = outcomeByCall.get(c.id);
      const code = toCanonicalOutcome({
        canonicalOutcome: c.canonical_outcome,
        outcome: outRec?.disposition,
        status: c.status,
        disconnectionReason: c.disconnection_reason,
        durationSeconds: c.duration_seconds,
      });

      if (!isFailedBeforeDial) {
        canonicalCounts[code] = (canonicalCounts[code] || 0) + 1;
      }

      const answeredHuman =
        typeof c.answered_by_human === 'boolean'
          ? c.answered_by_human
          : CANONICAL_OUTCOMES[code].answeredByHuman;

      if (answeredHuman) {
        pickedUp++;
        pickedUpDurationSum += Number(c.duration_seconds || 0);
        const ts = c.started_at || c.created_at;
        if (ts && ts >= todayStartIso) {
          pickedUpToday++;
        }
        if (!outRec && !c.summary && !c.canonical_outcome) {
          pendingAnalysis++;
        }
      }

      if (code === 'interested' && c.lead_id) {
        interestedLeadsInPeriod.add(c.lead_id);
      }

      if ((code === 'interested' || code === 'callback') && hotLeadsToday.length < 8) {
        const lead = c.lead_id ? leadById.get(c.lead_id) : null;
        hotLeadsToday.push({
          callId: c.id,
          leadId: c.lead_id,
          leadName: lead?.name || c.to_number || 'Contact',
          company: lead?.company || '—',
          phone: c.to_number || lead?.phone || '—',
          outcome: code,
          outcomeLabel: CANONICAL_OUTCOMES[code].label,
          summary: c.summary || outRec?.notes || 'Answered call — open lead for details.',
          timestamp: formatBrusselsDateTime(c.started_at || c.created_at),
        });
      }
    }

    const qualifiedLeadsTotal = Math.max(techEvalLeads + commDiscussionLeads, interestedLeadsInPeriod.size);
    const pickupRate = callsMade > 0 ? Math.round((pickedUp / callsMade) * 1000) / 10 : 0;
    const avgCallLengthSeconds = pickedUp > 0 ? Math.round(pickedUpDurationSum / pickedUp) : 0;
    const conversionRate = pickedUp > 0 ? Math.round((interestedLeadsInPeriod.size / pickedUp) * 1000) / 10 : 0;

    // 3. Emails sent in period
    const emailsSent = emails.filter((e) => ['sent', 'accepted', 'delivered'].includes(String(e.status || '').toLowerCase())).length;
    const emailsDelivered = emails.filter((e) => String(e.status || '').toLowerCase() === 'delivered').length;
    const emailsBounced = emails.filter((e) => ['bounced', 'complained'].includes(String(e.status || '').toLowerCase())).length;

    // 4. Campaigns & Enrollments
    const activeCampaigns = campaigns.filter((c) => ['running', 'live', 'scheduled'].includes(String(c.status))).length;
    const totalCampaignLeads = enrollments.length;
    const completedCampaignLeads = enrollments.filter((e) => e.state === 'completed' || e.state === 'exhausted').length;
    const remainingCampaignLeads = Math.max(0, totalCampaignLeads - completedCampaignLeads);

    const enrollmentsByCamp: Record<string, { total: number; completed: number }> = {};
    for (const e of enrollments) {
      if (!enrollmentsByCamp[e.campaign_id]) enrollmentsByCamp[e.campaign_id] = { total: 0, completed: 0 };
      enrollmentsByCamp[e.campaign_id].total++;
      if (e.state === 'completed' || e.state === 'exhausted') enrollmentsByCamp[e.campaign_id].completed++;
    }

    // 5. Canonical Donut Charts (sum of Call Outcome Distribution === callsMade)
    const callOutcomeDistribution = [
      { key: 'interested', label: 'Interested', value: canonicalCounts.interested, color: '#2F6F54' },
      { key: 'callback', label: 'Callback requested', value: canonicalCounts.callback, color: '#D4A373' },
      { key: 'not_interested', label: 'Not interested', value: canonicalCounts.not_interested, color: '#8D99AE' },
      { key: 'wrong_contact', label: 'Wrong contact', value: canonicalCounts.wrong_contact, color: '#4A7C9B' },
      { key: 'hung_up', label: 'Hung up early', value: canonicalCounts.hung_up, color: '#7D8A82' },
      { key: 'no_answer', label: 'No answer', value: canonicalCounts.no_answer, color: '#6C757D' },
      { key: 'voicemail', label: 'Voicemail', value: canonicalCounts.voicemail, color: '#5A6772' },
      { key: 'busy', label: 'Busy', value: canonicalCounts.busy, color: '#495057' },
      { key: 'do_not_call', label: 'Asked not to call', value: canonicalCounts.do_not_call, color: '#C85A4A' },
      { key: 'failed', label: 'Call failed', value: canonicalCounts.failed, color: '#9B2C2C' },
    ];

    const leadQualificationPipeline = [
      { key: 'new', label: 'New', value: newLeads, color: '#6C757D' },
      { key: 'contacted', label: 'Contacted', value: contactedLeads, color: '#3D5A80' },
      { key: 'engaged', label: 'Needs review / Callback', value: engagedLeads, color: '#D4A373' },
      { key: 'tech', label: 'Qualified', value: techEvalLeads, color: '#4E8B72' },
      { key: 'comm', label: 'Commercial discussion', value: commDiscussionLeads, color: '#2F6F54' },
      { key: 'dnc', label: 'Do not call', value: dncLeads, color: '#E07A5F' },
    ];

    const campaignCompletion = [
      { key: 'completed', label: 'Finished', value: completedCampaignLeads, color: '#4E8B72' },
      { key: 'remaining', label: 'Remaining', value: remainingCampaignLeads, color: '#2B3630' },
    ];

    const unansweredCalls = canonicalCounts.no_answer + canonicalCounts.voicemail + canonicalCounts.busy + canonicalCounts.failed;
    const connectedVsUnanswered = [
      { key: 'connected', label: 'Picked up', value: pickedUp, color: '#4E8B72' },
      { key: 'no_answer', label: 'No answer / Voicemail', value: canonicalCounts.no_answer + canonicalCounts.voicemail, color: '#6C757D' },
      { key: 'busy', label: 'Busy', value: canonicalCounts.busy, color: '#D4A373' },
      { key: 'failed', label: 'Failed', value: canonicalCounts.failed, color: '#E07A5F' },
    ];

    const liveNow = liveCallsRaw.map((lc) => {
      const lead = lc.lead_id ? leadById.get(lc.lead_id) : null;
      return {
        callId: lc.id,
        leadId: lc.lead_id,
        leadName: lead?.name || lc.to_number || 'Contact',
        company: lead?.company || '—',
        phone: lc.to_number || lead?.phone || '—',
        status: lc.status === 'in_progress' && lc.connected_at ? 'On call' : lc.status === 'ringing' ? 'Ringing' : 'Calling',
        startedAt: lc.started_at || lc.created_at,
      };
    });

    const env = getServerEnv();
    const systemAlerts: string[] = [];
    if (!env.RETELL_API_KEY) systemAlerts.push('Calling is not connected. Open Settings → Connections to fix.');
    if (!env.RESEND_API_KEY) systemAlerts.push('Email sending is not connected. Open Settings → Connections to fix.');

    return NextResponse.json(
      {
        success: true,
        data: {
          range: { type: range, startDate: startIso, endDate: endIso, timezone: 'Europe/Brussels' },
          kpis: {
            totalLeads,
            leadsCalled: leadsCalledSet.size,
            callsMade,
            callsConnected: pickedUp,
            pickedUpToday,
            pickupRate,
            unansweredCalls,
            qualifiedLeads: qualifiedLeadsTotal,
            interestedLeads: interestedLeadsInPeriod.size,
            callbacksDue: callbacksCount,
            pendingAnalysis,
            activeCampaigns,
            conversionRate,
            noAnswerEmailsSent: emailsSent,
            emailsDelivered,
            emailsBounced,
            avgCallLengthSeconds,
          },
          liveNow,
          hotLeadsToday,
          systemAlerts,
          charts: {
            callOutcomeDistribution,
            leadQualificationPipeline,
            campaignCompletion,
            connectedVsUnanswered,
          },
          campaigns: campaigns.map((c) => {
            const stats = enrollmentsByCamp[c.id] || { total: 0, completed: 0 };
            return {
              id: c.id,
              name: c.name,
              status: c.status,
              totalLeads: stats.total,
              completedLeads: stats.completed,
              completionPercent: stats.total > 0 ? Math.min(100, Math.round((stats.completed / stats.total) * 100)) : 0,
            };
          }),
        },
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'X-Response-Time-Ms': String(Date.now() - reqStarted),
        },
      }
    );
  } catch (err: unknown) {
    console.error('[API /api/analytics/dashboard GET] Error:', err);
    return NextResponse.json(
      { success: false, error: { message: err instanceof Error ? err.message : 'Failed to load dashboard metrics' } },
      { status: 500 }
    );
  }
}
