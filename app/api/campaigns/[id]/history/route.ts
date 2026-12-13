import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { isValidUuid } from '@/lib/validation/uuid';
import { sanitizeError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/**
 * GET /api/campaigns/[id]/history
 * Returns chronological campaign execution history (lifecycle events, call dispatches, email sends/deliveries).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: 'Invalid campaign ID.' }, { status: 400 });
    }

    const supabase = await createServerClient(req);
    const orgId = auth.organizationId;

    const [auditRes, callsRes, emailsRes] = await Promise.all([
      supabase
        .from('audit_logs')
        .select('id, action, entity, entity_id, metadata, actor_id, created_at')
        .eq('organization_id', orgId)
        .eq('entity_id', id)
        .order('created_at', { ascending: false })
        .limit(80),
      supabase
        .from('call_sessions')
        .select('id, lead_id, to_number, status, duration_seconds, qualification_status, disconnection_reason, created_at, ended_at')
        .eq('organization_id', orgId)
        .eq('campaign_id', id)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('email_messages')
        .select('id, lead_id, to_email, subject, status, resend_id, sender_name, template_name, delivered_at, opened_at, clicked_at, last_error, created_at')
        .eq('organization_id', orgId)
        .eq('campaign_id', id)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);

    const events: Array<{
      id: string;
      type: 'lifecycle' | 'call' | 'email';
      title: string;
      description: string;
      status?: string;
      timestamp: string;
      metadata?: Record<string, unknown>;
    }> = [];

    for (const a of (auditRes.data as any[]) || []) {
      const actionLabel = String(a.action || 'event').replace(/^campaign\./, '').replace(/_/g, ' ');
      const meta = (a.metadata || {}) as Record<string, unknown>;
      events.push({
        id: `audit-${a.id}`,
        type: 'lifecycle',
        title: actionLabel.charAt(0).toUpperCase() + actionLabel.slice(1),
        description:
          typeof meta.reason === 'string'
            ? meta.reason
            : typeof meta.campaignName === 'string'
              ? `Campaign "${meta.campaignName}"`
              : 'Campaign state updated.',
        timestamp: a.created_at,
        metadata: meta,
      });
    }

    for (const c of (callsRes.data as any[]) || []) {
      const outcome = c.qualification_status || c.status || 'initiated';
      events.push({
        id: `call-${c.id}`,
        type: 'call',
        title: `Call ${String(outcome).toUpperCase()} — ${c.to_number || 'Lead'}`,
        description: [
          c.duration_seconds ? `Duration: ${c.duration_seconds}s` : 'Unanswered',
          c.disconnection_reason ? `Reason: ${c.disconnection_reason}` : null,
        ]
          .filter(Boolean)
          .join(' · '),
        status: String(c.status || ''),
        timestamp: c.ended_at || c.created_at,
        metadata: { callId: c.id, leadId: c.lead_id },
      });
    }

    for (const m of (emailsRes.data as any[]) || []) {
      const engagement = [
        m.delivered_at ? 'Delivered' : null,
        m.opened_at ? 'Opened' : null,
        m.clicked_at ? 'Clicked' : null,
      ]
        .filter(Boolean)
        .join(' · ');
      events.push({
        id: `email-${m.id}`,
        type: 'email',
        title: `Email ${String(m.status || 'sent').toUpperCase()} — ${m.subject || '(No Subject)'}`,
        description: `To: ${m.to_email}${engagement ? ` · ${engagement}` : ''}${m.last_error ? ` · ${m.last_error}` : ''}`,
        status: String(m.status || ''),
        timestamp: m.clicked_at || m.opened_at || m.delivered_at || m.created_at,
        metadata: { messageId: m.id, leadId: m.lead_id, resendId: m.resend_id, templateName: m.template_name },
      });
    }

    events.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    return NextResponse.json({
      success: true,
      data: {
        campaignId: id,
        events: events.slice(0, 120),
      },
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
