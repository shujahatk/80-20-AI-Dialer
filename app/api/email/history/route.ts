import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { sanitizeUserError } from '@/lib/telephony/canonical-outcomes';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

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
    const search = (searchParams.get('search') || '').trim().toLowerCase();

    const db = createAdminClient();

    // Fetch email_messages AND suppressed/failed/retry email_jobs so users see BOTH sent and blocked emails (Section 5.6)
    const [messagesRes, jobsRes] = await Promise.all([
      db
        .from('email_messages')
        .select('id, to_email, from_email, subject, status, category, resend_id, sender_name, template_name, accepted_at, delivered_at, opened_at, clicked_at, complained_at, last_error, created_at, lead_id, campaign_id')
        .eq('organization_id', auth.organizationId)
        .order('created_at', { ascending: false })
        .limit(300),
      db
        .from('email_jobs')
        .select('id, status, last_error, eligibility_reasons, created_at, updated_at, lead_id, campaign_id, call_id')
        .eq('organization_id', auth.organizationId)
        .in('status', ['suppressed', 'failed', 'retry', 'sending', 'queued', 'pending'])
        .order('created_at', { ascending: false })
        .limit(200),
    ]);

    if (messagesRes.error) throw messagesRes.error;
    const rawMessages = (messagesRes.data || []) as any[];
    const rawJobs = (jobsRes.data || []) as any[];

    // Batch fetch leads and campaigns for both messages and jobs
    const leadIds = Array.from(
      new Set([
        ...rawMessages.map((m) => m.lead_id),
        ...rawJobs.map((j) => j.lead_id),
      ].filter(Boolean))
    );
    const campIds = Array.from(
      new Set([
        ...rawMessages.map((m) => m.campaign_id),
        ...rawJobs.map((j) => j.campaign_id),
      ].filter(Boolean))
    );

    const [{ data: leads }, { data: campaigns }] = await Promise.all([
      leadIds.length > 0
        ? db.from('leads').select('id, name, company, email').in('id', leadIds)
        : Promise.resolve({ data: [] }),
      campIds.length > 0
        ? db.from('campaigns').select('id, name').in('id', campIds)
        : Promise.resolve({ data: [] }),
    ]);

    const leadMap = new Map((leads || []).map((l: any) => [l.id, l]));
    const campMap = new Map((campaigns || []).map((c: any) => [c.id, c]));

    const messageItems = rawMessages.map((m) => {
      const lead = m.lead_id ? leadMap.get(m.lead_id) : null;
      const campaign = m.campaign_id ? campMap.get(m.campaign_id) : null;
      return {
        id: m.id,
        recordType: 'message' as const,
        toEmail: m.to_email,
        fromEmail: m.from_email,
        subject: m.subject,
        status: m.status,
        category: m.category,
        resendId: m.resend_id,
        senderName: m.sender_name || null,
        templateName: m.template_name || null,
        acceptedAt: m.accepted_at,
        deliveredAt: m.delivered_at,
        openedAt: m.opened_at || null,
        clickedAt: m.clicked_at || null,
        complainedAt: m.complained_at || null,
        bouncedAt: m.bounced_at || null,
        lastError: sanitizeUserError(m.last_error),
        createdAt: m.created_at,
        lead: lead ? { id: lead.id, name: lead.name, company: lead.company } : null,
        campaign: campaign ? { id: campaign.id, name: campaign.name } : null,
        canRetry: m.status === 'failed' || m.status === 'bounced',
      };
    });

    const jobItems = rawJobs.map((j) => {
      const lead = j.lead_id ? leadMap.get(j.lead_id) : null;
      const campaign = j.campaign_id ? campMap.get(j.campaign_id) : null;
      const rawReason =
        j.last_error ||
        (Array.isArray(j.eligibility_reasons) && j.eligibility_reasons.length > 0
          ? j.eligibility_reasons.map((r: any) => r?.message || r?.code).filter(Boolean).join('; ')
          : null);
      const isStaleSending =
        j.status === 'sending' && Date.now() - new Date(j.updated_at || j.created_at).getTime() > 10 * 60 * 1000;
      return {
        id: j.id,
        recordType: 'job' as const,
        toEmail: lead?.email || 'No email on file',
        fromEmail: '',
        subject: j.status === 'suppressed' ? 'Automatic follow-up (blocked)' : 'Automatic follow-up',
        status: isStaleSending ? 'failed' : j.status === 'suppressed' ? 'blocked' : j.status,
        category: 'follow_up',
        resendId: null,
        acceptedAt: null,
        deliveredAt: null,
        bouncedAt: null,
        lastError: isStaleSending
          ? 'Email delivery timed out while sending. Click Retry to send again.'
          : sanitizeUserError(rawReason) || 'Blocked by email rules.',
        createdAt: j.created_at,
        lead: lead ? { id: lead.id, name: lead.name, company: lead.company } : null,
        campaign: campaign ? { id: campaign.id, name: campaign.name } : null,
        canRetry: j.status === 'failed' || j.status === 'retry' || isStaleSending,
      };
    });

    const allItems = [...messageItems, ...jobItems].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    const counts = {
      total: allItems.length,
      delivered: allItems.filter((m) => m.status === 'delivered').length,
      sent: allItems.filter((m) => m.status === 'accepted' || m.status === 'sending').length,
      bounced: allItems.filter((m) => m.status === 'bounced').length,
      failed: allItems.filter((m) => m.status === 'failed').length,
      blocked: allItems.filter((m) => m.status === 'blocked' || m.status === 'suppressed').length,
      queued: allItems.filter((m) => m.status === 'queued' || m.status === 'pending' || m.status === 'retry').length,
    };

    const filtered = allItems.filter((item) => {
      if (status !== 'all') {
        if (status === 'blocked' || status === 'suppressed') {
          if (item.status !== 'blocked' && item.status !== 'suppressed') return false;
        } else if (status === 'sent') {
          if (item.status !== 'accepted' && item.status !== 'sending') return false;
        } else if (item.status !== status) {
          return false;
        }
      }
      if (campaignId && item.campaign?.id !== campaignId) return false;
      if (search) {
        const hay = [item.toEmail, item.subject, item.lead?.name, item.lead?.company, item.lastError]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const fromIndex = (page - 1) * limit;
    const paged = filtered.slice(fromIndex, fromIndex + limit);

    return NextResponse.json({
      success: true,
      data: {
        items: paged,
        pagination: {
          page,
          limit,
          total: filtered.length,
          totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
        },
        counts,
      },
    });
  } catch (error) {
    console.error('Error in /api/email/history:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to load email history.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/email/history — Retry a stuck/failed email job
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const body = await request.json().catch(() => ({}));
    const jobId = typeof body?.jobId === 'string' ? body.jobId.trim() : '';
    if (!jobId) {
      return NextResponse.json({ success: false, error: 'jobId is required.' }, { status: 400 });
    }

    const db = createAdminClient();
    const now = new Date().toISOString();
    const { error } = await db
      .from('email_jobs')
      .update({
        status: 'retry',
        next_attempt_at: now,
        locked_at: null,
        last_error: null,
        updated_at: now,
      })
      .eq('id', jobId)
      .eq('organization_id', auth.organizationId);

    if (error) throw error;

    return NextResponse.json({ success: true, message: 'Email scheduled for retry.' });
  } catch (error) {
    console.error('Error in /api/email/history POST:', error);
    return NextResponse.json({ success: false, error: 'Could not retry email.' }, { status: 500 });
  }
}
