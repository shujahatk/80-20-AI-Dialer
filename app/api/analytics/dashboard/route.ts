import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';

export async function GET(request: NextRequest) {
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
      startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    } else if (range === '7d') {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (range === '30d') {
      startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    } else if (range === 'month') {
      startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    } else if (range === 'custom' && customStart) {
      startDate = new Date(customStart);
      if (customEnd) endDate = new Date(customEnd);
    } else {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    }

    const startIso = startDate.toISOString();
    const endIso = endDate.toISOString();

    const supabase = await createServerClient();
    const orgId = auth.organizationId;

    // Fast path: 1 single Postgres aggregation RPC (avoids downloading all tables)
    if (orgId && typeof (supabase as any).rpc === 'function') {
      try {
        const { data: rpcData, error: rpcError } = await (supabase.rpc as any)('get_dashboard_analytics', {
          p_org_id: orgId,
          p_start: startIso,
          p_end: endIso,
        });
        if (!rpcError && rpcData && typeof rpcData === 'object' && (rpcData as any).kpis) {
          return NextResponse.json(
            {
              success: true,
              data: {
                ...(rpcData as any),
                range: {
                  type: range,
                  startDate: startIso,
                  endDate: endIso,
                },
              },
            },
            {
              headers: {
                'Cache-Control': 'private, max-age=15, stale-while-revalidate=30',
              },
            }
          );
        }
      } catch {
        // Fall back to parallelized queries below
      }
    }

    // Fallback: run independent queries in parallel instead of sequentially
    let leadsQuery = supabase.from('leads').select('id, status, do_not_call').is('deleted_at', null);
    let callsQuery = supabase
      .from('call_sessions')
      .select('id, status, started_at, connected_at, duration_seconds, disconnection_reason')
      .gte('started_at', startIso)
      .lte('started_at', endIso);
    let callbacksQuery = supabase.from('callbacks').select('id', { count: 'exact', head: true }).eq('status', 'pending');
    let campaignsQuery = supabase.from('campaigns').select('id, name, status').is('deleted_at', null);
    let enrollmentsQuery = supabase.from('campaign_enrollments').select('campaign_id, state');

    if (orgId) {
      leadsQuery = leadsQuery.eq('organization_id', orgId);
      callsQuery = callsQuery.eq('organization_id', orgId);
      callbacksQuery = callbacksQuery.eq('organization_id', orgId);
      campaignsQuery = campaignsQuery.eq('organization_id', orgId);
      enrollmentsQuery = enrollmentsQuery.eq('organization_id', orgId);
    }

    const [leadsRes, callsRes, callbacksRes, campaignsRes, enrollmentsRes] = await Promise.all([
      leadsQuery,
      callsQuery,
      callbacksQuery,
      campaignsQuery,
      enrollmentsQuery,
    ]);

    const leads = leadsRes.data || [];
    const callSessions = callsRes.data || [];
    const callbacksCount = callbacksRes.count ?? 0;
    const campaigns = campaignsRes.data || [];
    const enrollments = enrollmentsRes.data || [];

    const totalLeads = leads.length;
    let newLeads = 0;
    let contactedLeads = 0;
    let engagedLeads = 0;
    let techEvalLeads = 0;
    let commDiscussionLeads = 0;
    let dncLeads = 0;

    for (const l of leads) {
      if (l.do_not_call) {
        dncLeads++;
        continue;
      }
      const st = (l.status || '').toUpperCase();
      if (st === 'NEW') newLeads++;
      else if (st === 'CONTACTED') contactedLeads++;
      else if (st === 'ENGAGED') engagedLeads++;
      else if (st === 'TECHNICAL_EVALUATION') techEvalLeads++;
      else if (st === 'COMMERCIAL_DISCUSSION') commDiscussionLeads++;
      else newLeads++;
    }

    const qualifiedLeadsTotal = techEvalLeads + commDiscussionLeads;

    const callsMade = callSessions.length;
    const sessionIds = callSessions.map((c) => c.id);

    let connectedCalls = 0;
    let noAnswerCalls = 0;
    let busyCalls = 0;
    let failedCalls = 0;

    for (const c of callSessions) {
      const st = (c.status || '').toLowerCase();
      const isConnected =
        Boolean(c.connected_at) ||
        (st === 'completed' && Number(c.duration_seconds || 0) > 0) ||
        st === 'in_progress';

      if (isConnected) {
        connectedCalls++;
      } else if (st === 'no_answer' || (c.disconnection_reason || '').toLowerCase().includes('no_answer')) {
        noAnswerCalls++;
      } else if (st === 'busy' || (c.disconnection_reason || '').toLowerCase().includes('busy')) {
        busyCalls++;
      } else {
        failedCalls++;
      }
    }

    // 3. Query Call Outcomes for these calls
    let outcomes: Array<{ call_session_id: string; disposition: string; notes?: string | null }> = [];
    if (sessionIds.length > 0) {
      const { data: outcomesData } = await supabase
        .from('call_outcomes')
        .select('call_session_id, disposition, notes')
        .in('call_session_id', sessionIds);
      outcomes = outcomesData || [];
    }

    const outcomeCounts: Record<string, number> = {};
    const analyzedSessionIds = new Set<string>();

    for (const o of outcomes) {
      analyzedSessionIds.add(o.call_session_id);
      const disp = (o.disposition || 'UNKNOWN').toUpperCase();
      outcomeCounts[disp] = (outcomeCounts[disp] || 0) + 1;
    }

    const pendingAnalysis = Math.max(0, connectedCalls - analyzedSessionIds.size);

    // Qualified calls in range
    const qualifiedCallsCount =
      (outcomeCounts['QUALIFIED'] || 0) +
      (outcomeCounts['COMMERCIAL_DISCUSSION'] || 0) +
      (outcomeCounts['MEETING_BOOKED'] || 0);

    // 4 & 5. Active Campaigns & Enrollments (already fetched in parallel above)
    const activeCampaigns = campaigns.filter(
      (c) => (c.status as string) === 'running' || (c.status as string) === 'live' || c.status === 'scheduled'
    ).length;

    const totalCampaignLeads = enrollments.length;
    const completedCampaignLeads = enrollments.filter((e) => e.state === 'completed').length;
    const remainingCampaignLeads = Math.max(0, totalCampaignLeads - completedCampaignLeads);

    const enrollmentsByCamp: Record<string, { total: number; completed: number }> = {};
    for (const e of enrollments) {
      if (!enrollmentsByCamp[e.campaign_id]) {
        enrollmentsByCamp[e.campaign_id] = { total: 0, completed: 0 };
      }
      enrollmentsByCamp[e.campaign_id].total++;
      if (e.state === 'completed') {
        enrollmentsByCamp[e.campaign_id].completed++;
      }
    }

    // 6. Conversion Rate (% of connected calls resulting in qualification)
    const conversionRate =
      connectedCalls > 0
        ? Math.round((qualifiedCallsCount / connectedCalls) * 1000) / 10
        : 0;

    // 7. Data-viz Payloads for the 4 Donut Charts (MineTech design language color tokens)
    // Donut 1: Call Outcome Distribution
    const callOutcomeDistribution = [
      { key: 'qual', label: 'Qualified', value: outcomeCounts['QUALIFIED'] || 0, color: '#4E8B72' },
      { key: 'comm', label: 'Proposal / Comm', value: outcomeCounts['COMMERCIAL_DISCUSSION'] || outcomeCounts['MEETING_BOOKED'] || 0, color: '#5FA788' },
      { key: 'cb', label: 'Callback', value: outcomeCounts['CALLBACK_REQUESTED'] || outcomeCounts['CALLBACK'] || 0, color: '#D4A373' },
      { key: 'review', label: 'Needs Review', value: outcomeCounts['NEEDS_REVIEW'] || outcomeCounts['ENGAGED'] || outcomeCounts['INTERESTED'] || 0, color: '#3D5A80' },
      { key: 'dnc', label: 'Do Not Call', value: outcomeCounts['DO_NOT_CALL'] || outcomeCounts['DNC'] || 0, color: '#E07A5F' },
      { key: 'not_int', label: 'Not Interested', value: outcomeCounts['NOT_INTERESTED'] || 0, color: '#8D99AE' },
      { key: 'no_ans', label: 'No Answer', value: noAnswerCalls, color: '#6C757D' },
      { key: 'busy', label: 'Busy Line', value: busyCalls, color: '#495057' },
    ];

    // Donut 2: Lead Qualification Distribution
    const leadQualificationDistribution = [
      { key: 'tech', label: 'Technical Eval', value: techEvalLeads, color: '#4E8B72' },
      { key: 'comm', label: 'Commercial Disc', value: commDiscussionLeads, color: '#5FA788' },
      { key: 'engaged', label: 'Engaged / Review', value: engagedLeads, color: '#3D5A80' },
      { key: 'contacted', label: 'Contacted', value: contactedLeads, color: '#D4A373' },
      { key: 'new', label: 'New / Queued', value: newLeads, color: '#8D99AE' },
      { key: 'dnc', label: 'DNC Restricted', value: dncLeads, color: '#E07A5F' },
    ];

    // Donut 3: Campaign Completion Rate
    const campaignCompletionRate = [
      { key: 'done', label: 'Completed Leads', value: completedCampaignLeads, color: '#4E8B72' },
      { key: 'rem', label: 'Remaining in Queue', value: remainingCampaignLeads, color: '#1E2B25' },
    ];

    // Donut 4: Connected vs Unanswered Calls
    const connectedVsUnanswered = [
      { key: 'conn', label: 'Connected', value: connectedCalls, color: '#4E8B72' },
      { key: 'no_ans', label: 'No Answer', value: noAnswerCalls, color: '#6C757D' },
      { key: 'busy', label: 'Busy Line', value: busyCalls, color: '#495057' },
      { key: 'fail', label: 'Failed / Error', value: failedCalls, color: '#E07A5F' },
    ];

    return NextResponse.json({
      success: true,
      data: {
        kpis: {
          totalLeads,
          callsMade,
          connected: connectedCalls,
          qualified: qualifiedCallsCount,
          qualifiedLeadsTotal,
          callbacks: callbacksCount,
          pendingAnalysis,
          activeCampaigns,
          conversionRate,
        },
        charts: {
          callOutcomeDistribution,
          leadQualificationDistribution,
          campaignCompletionRate,
          connectedVsUnanswered,
        },
        range: {
          type: range,
          startDate: startIso,
          endDate: endIso,
        },
        campaignsSummary: campaigns.slice(0, 5).map((c) => {
          const stats = enrollmentsByCamp[c.id] || { total: 0, completed: 0 };
          return {
            id: c.id,
            name: c.name,
            status: c.status,
            totalLeads: stats.total,
            completedLeads: stats.completed,
            progressPercent:
              stats.total > 0
                ? Math.round((stats.completed / stats.total) * 100)
                : 0,
          };
        }),
      },
    });
  } catch (err: unknown) {
    console.error('[API /api/analytics/dashboard GET] Error:', err);
    return NextResponse.json(
      { success: false, error: { message: err instanceof Error ? err.message : 'Internal Server Error' } },
      { status: 500 }
    );
  }
}
