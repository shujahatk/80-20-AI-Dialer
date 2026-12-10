import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { getCanonicalOutcomeMeta } from '@/lib/telephony/canonical-outcomes';
import { formatBrusselsDateTime } from '@/lib/telephony/timezone';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/search?q=... — Global search across Leads, Campaigns, and Calls (fixes B42)
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const q = (req.nextUrl.searchParams.get('q') || '').trim();
    if (!q) {
      return NextResponse.json({
        success: true,
        data: { leads: [], campaigns: [], calls: [] },
      });
    }

    const supabase = await createServerClient(req);
    const orgId = auth.organizationId;
    const safeTerm = `%${q.replace(/[%_,]/g, '')}%`;

    const [leadsRes, campaignsRes, callsRes] = await Promise.all([
      supabase
        .from('leads')
        .select('id, name, first_name, last_name, company, title, phone, email, status')
        .eq('organization_id', orgId)
        .is('deleted_at', null)
        .or(`name.ilike.${safeTerm},first_name.ilike.${safeTerm},last_name.ilike.${safeTerm},company.ilike.${safeTerm},phone.ilike.${safeTerm},email.ilike.${safeTerm}`)
        .order('updated_at', { ascending: false })
        .limit(8),
      supabase
        .from('campaigns')
        .select('id, name, status, created_at')
        .eq('organization_id', orgId)
        .is('deleted_at', null)
        .ilike('name', safeTerm)
        .order('created_at', { ascending: false })
        .limit(5),
      supabase
        .from('call_sessions')
        .select('id, lead_id, to_number, status, canonical_outcome, duration_seconds, started_at, created_at')
        .eq('organization_id', orgId)
        .ilike('to_number', safeTerm)
        .order('created_at', { ascending: false })
        .limit(5),
    ]);

    const matchedLeads = (leadsRes.data || []) as any[];
    const leadIdsFromSearch = matchedLeads.map((l) => l.id);

    // Also include recent calls for matched leads
    let extraCalls: any[] = [];
    if (leadIdsFromSearch.length > 0) {
      const { data: leadCalls } = await supabase
        .from('call_sessions')
        .select('id, lead_id, to_number, status, canonical_outcome, duration_seconds, started_at, created_at')
        .eq('organization_id', orgId)
        .in('lead_id', leadIdsFromSearch)
        .order('created_at', { ascending: false })
        .limit(5);
      extraCalls = (leadCalls || []) as any[];
    }

    const callSeen = new Set<string>();
    const combinedCalls = [...((callsRes.data || []) as any[]), ...extraCalls].filter((c) => {
      if (callSeen.has(c.id)) return false;
      callSeen.add(c.id);
      return true;
    }).slice(0, 6);

    const leadById = new Map<string, any>();
    for (const l of matchedLeads) leadById.set(l.id, l);

    return NextResponse.json(
      {
        success: true,
        data: {
          leads: matchedLeads.map((l) => ({
            id: l.id,
            name: l.name || 'Unnamed lead',
            company: l.company || '',
            title: l.title || '',
            phone: l.phone || '',
            email: l.email || '',
            status: l.status,
            href: `/leads?leadId=${encodeURIComponent(l.id)}`,
          })),
          campaigns: ((campaignsRes.data || []) as any[]).map((c) => ({
            id: c.id,
            name: c.name,
            status: c.status,
            href: `/campaigns?campaignId=${encodeURIComponent(c.id)}`,
          })),
          calls: combinedCalls.map((c) => {
            const lead = c.lead_id ? leadById.get(c.lead_id) : null;
            const meta = getCanonicalOutcomeMeta(c.canonical_outcome, {
              status: c.status,
              durationSeconds: c.duration_seconds,
            });
            return {
              id: c.id,
              leadId: c.lead_id,
              leadName: lead?.name || c.to_number || 'Call',
              phone: c.to_number || lead?.phone || '—',
              outcome: meta.shortLabel,
              date: formatBrusselsDateTime(c.started_at || c.created_at),
              href: `/calls?callId=${encodeURIComponent(c.id)}`,
            };
          }),
        },
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Search failed' },
      { status: 500 }
    );
  }
}
