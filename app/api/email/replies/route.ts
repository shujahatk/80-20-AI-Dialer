import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { isValidUuid } from '@/lib/validation/uuid';
import { sanitizeError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const { searchParams } = new URL(req.url);
    const leadId = searchParams.get('leadId');
    const campaignId = searchParams.get('campaignId');
    const matchStatus = searchParams.get('matchStatus');
    const replyStatus = searchParams.get('replyStatus');
    const classification = searchParams.get('classification');
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '60', 10) || 60));

    const supabase = await createServerClient(req);
    let query = (supabase.from('supplier_email_replies' as any) as any)
      .select('*, leads(id, name, company, email), campaigns(id, name)')
      .eq('organization_id', auth.organizationId)
      .order('received_at', { ascending: false })
      .limit(limit);

    if (leadId) {
      if (!isValidUuid(leadId)) {
        return NextResponse.json({ success: true, data: [], unmatchedCount: 0 });
      }
      query = query.eq('lead_id', leadId);
    }
    if (campaignId && isValidUuid(campaignId)) {
      query = query.eq('campaign_id', campaignId);
    }
    if (matchStatus && ['matched', 'unmatched', 'manually_assigned'].includes(matchStatus)) {
      query = query.eq('match_status', matchStatus);
    }
    if (replyStatus && ['new', 'read', 'awaiting_response', 'resolved'].includes(replyStatus)) {
      query = query.eq('reply_status', replyStatus);
    }
    if (classification && classification !== 'all') {
      query = query.eq('classification', classification);
    }

    const [{ data, error }, { count: unmatchedCount }] = await Promise.all([
      query,
      (supabase.from('supplier_email_replies' as any) as any)
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', auth.organizationId)
        .eq('match_status', 'unmatched'),
    ]);

    if (error) throw error;

    return NextResponse.json({
      success: true,
      data: data ?? [],
      unmatchedCount: unmatchedCount ?? 0,
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
