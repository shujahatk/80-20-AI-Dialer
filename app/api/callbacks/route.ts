import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { deriveTimezoneFromPhone, formatBrusselsDateTime, formatLeadLocalTime } from '@/lib/telephony/timezone';
import { isValidUuid } from '@/lib/validation/uuid';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/callbacks — Real pending/scheduled callbacks from public.callbacks joined with public.leads (fixes B13)
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const supabase = await createServerClient(req);
    const statusParam = req.nextUrl.searchParams.get('status') || 'pending';

    let query = supabase
      .from('callbacks')
      .select('id, lead_id, campaign_id, call_session_id, scheduled_at, timezone, status, priority, notes, completed_at, created_at')
      .eq('organization_id', auth.organizationId)
      .order('scheduled_at', { ascending: true })
      .limit(100);

    if (statusParam !== 'all') {
      query = query.eq('status', statusParam as any);
    }

    const { data: rows, error } = await query;
    if (error) throw error;

    const list = (rows || []) as any[];
    const leadIds = Array.from(new Set(list.map((r) => r.lead_id).filter(Boolean)));

    const leadMap = new Map<string, any>();
    if (leadIds.length > 0) {
      const { data: leadsData } = await supabase
        .from('leads')
        .select('id, name, company, title, phone, email, timezone, state, country, do_not_call, deleted_at')
        .eq('organization_id', auth.organizationId)
        .in('id', leadIds);
      for (const l of (leadsData || []) as any[]) {
        leadMap.set(l.id, l);
      }
    }

    const hydrated = list
      .map((cb) => {
        const lead = leadMap.get(cb.lead_id) || null;
        if (lead?.deleted_at || lead?.do_not_call) return null;
        const leadTz = deriveTimezoneFromPhone(lead?.phone, {
          state: lead?.state,
          country: lead?.country,
          explicitTimezone: lead?.timezone || cb.timezone,
        });
        const schedDate = cb.scheduled_at ? new Date(cb.scheduled_at) : new Date(cb.created_at);
        return {
          id: cb.id,
          leadId: cb.lead_id,
          campaignId: cb.campaign_id,
          callSessionId: cb.call_session_id,
          leadName: lead?.name || 'Unknown contact',
          leadTitle: lead?.title || '',
          company: lead?.company || '—',
          phone: lead?.phone || '—',
          email: lead?.email || '',
          scheduledAt: cb.scheduled_at,
          brusselsTime: formatBrusselsDateTime(cb.scheduled_at),
          leadTimezone: leadTz,
          leadLocalTime: formatLeadLocalTime(leadTz, schedDate),
          isOverdue: schedDate.getTime() < Date.now() && cb.status === 'pending',
          status: cb.status,
          priority: cb.priority || 'medium',
          notes: cb.notes || '',
          createdAt: cb.created_at,
        };
      })
      .filter(Boolean);

    return NextResponse.json(
      { success: true, data: hydrated, totalCount: hydrated.length },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load callbacks' },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const body = await req.json();
    const { id, status, notes } = body;
    if (!id || !isValidUuid(id)) {
      return NextResponse.json({ success: false, error: 'Valid callback ID is required' }, { status: 400 });
    }
    if (!['pending', 'completed', 'missed', 'cancelled'].includes(String(status))) {
      return NextResponse.json({ success: false, error: 'Invalid callback status' }, { status: 400 });
    }

    const supabase = await createServerClient(req);
    const updatePayload: Record<string, unknown> = {
      status,
      updated_at: new Date().toISOString(),
    };
    if (status === 'completed') updatePayload.completed_at = new Date().toISOString();
    if (typeof notes === 'string') updatePayload.notes = notes;

    const { data, error } = await supabase
      .from('callbacks')
      .update(updatePayload as any)
      .eq('id', id)
      .eq('organization_id', auth.organizationId)
      .select()
      .single();

    if (error) throw error;
    return NextResponse.json({ success: true, data });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to update callback' },
      { status: 500 }
    );
  }
}
