import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { createAdminClient } from '@/lib/supabase/admin';

export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator', 'agent', 'viewer'],
  });
  if (!isAuthContext(auth)) {
    return auth;
  }

  try {
    const { searchParams } = new URL(request.url);
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
    const limit = Math.min(100, Math.max(10, parseInt(searchParams.get('limit') || '25', 10)));
    const status = searchParams.get('status') || 'all';
    const campaignId = searchParams.get('campaignId');
    const search = (searchParams.get('search') || '').trim();

    const db = createAdminClient();

    // Query messages for this organization
    let query = db
      .from('email_messages')
      .select('id, to_email, from_email, subject, status, category, resend_id, accepted_at, delivered_at, last_error, created_at, lead_id, campaign_id', { count: 'exact' })
      .eq('organization_id', auth.organizationId);

    if (status !== 'all') {
      query = query.eq('status', status);
    }

    if (campaignId) {
      query = query.eq('campaign_id', campaignId);
    }

    if (search) {
      query = query.or(`to_email.ilike.%${search}%,subject.ilike.%${search}%`);
    }

    const fromIndex = (page - 1) * limit;
    const toIndex = fromIndex + limit - 1;

    const [{ data: messages, count: totalCount, error }, { data: countsData }] = await Promise.all([
      query.order('created_at', { ascending: false }).range(fromIndex, toIndex),
      db.from('email_messages').select('status').eq('organization_id', auth.organizationId),
    ]);

    if (error) {
      throw error;
    }

    // Fetch leads and campaigns in batch for joining
    const leadIds = Array.from(new Set((messages || []).map((m) => m.lead_id).filter(Boolean)));
    const campIds = Array.from(new Set((messages || []).map((m) => m.campaign_id).filter(Boolean)));

    const [{ data: leads }, { data: campaigns }] = await Promise.all([
      leadIds.length > 0
        ? db.from('leads').select('id, name, company').in('id', leadIds)
        : Promise.resolve({ data: [] }),
      campIds.length > 0
        ? db.from('campaigns').select('id, name').in('id', campIds)
        : Promise.resolve({ data: [] }),
    ]);

    const leadMap = new Map((leads || []).map((l) => [l.id, l]));
    const campMap = new Map((campaigns || []).map((c) => [c.id, c]));

    const enriched = (messages || []).map((m) => {
      const lead = m.lead_id ? leadMap.get(m.lead_id) : null;
      const campaign = m.campaign_id ? campMap.get(m.campaign_id) : null;
      return {
        id: m.id,
        toEmail: m.to_email,
        fromEmail: m.from_email,
        subject: m.subject,
        status: m.status,
        category: m.category,
        resendId: m.resend_id,
        acceptedAt: m.accepted_at,
        deliveredAt: m.delivered_at,
        bouncedAt: (m as any).bounced_at || null,
        lastError: m.last_error,
        createdAt: m.created_at,
        lead: lead ? { id: lead.id, name: lead.name, company: lead.company } : null,
        campaign: campaign ? { id: campaign.id, name: campaign.name } : null,
      };
    });

    // Aggregate counts (already fetched in parallel above)
    const counts = {
      total: countsData?.length || 0,
      delivered: countsData?.filter((m) => m.status === 'delivered').length || 0,
      sent: countsData?.filter((m) => m.status === 'accepted' || m.status === 'sending').length || 0,
      bounced: countsData?.filter((m) => m.status === 'bounced').length || 0,
      failed: countsData?.filter((m) => m.status === 'failed').length || 0,
      queued: countsData?.filter((m) => m.status === 'queued').length || 0,
    };

    return NextResponse.json({
      success: true,
      data: {
        items: enriched,
        pagination: {
          page,
          limit,
          total: totalCount || 0,
          totalPages: Math.ceil((totalCount || 0) / limit),
        },
        counts,
      },
    });
  } catch (error) {
    console.error('Error in /api/email/history:', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Failed to fetch email history.' },
      { status: 500 }
    );
  }
}
