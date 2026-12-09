import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { isValidUuid } from '@/lib/validation/uuid';
import { SupplierReplyService } from '@/services/email/inbound-reply.service';
import { sanitizeError } from '@/lib/errors';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: 'Invalid reply ID.' }, { status: 400 });
    }

    const body = await req.json();
    const { replyStatus, assignLeadId, assignCampaignId } = body as {
      replyStatus?: 'new' | 'read' | 'awaiting_response' | 'resolved';
      assignLeadId?: string;
      assignCampaignId?: string | null;
    };

    const supabase = await createServerClient(req);

    if (assignLeadId) {
      if (!isValidUuid(assignLeadId)) {
        return NextResponse.json({ success: false, error: 'assignLeadId must be a valid UUID.' }, { status: 400 });
      }
      if (assignCampaignId && !isValidUuid(assignCampaignId)) {
        return NextResponse.json({ success: false, error: 'assignCampaignId must be a valid UUID.' }, { status: 400 });
      }
      const svc = new SupplierReplyService(supabase);
      const updated = await svc.assignUnmatchedReply({
        organizationId: auth.organizationId,
        replyId: id,
        leadId: assignLeadId,
        campaignId: assignCampaignId || null,
        actorId: auth.user.id,
      });
      return NextResponse.json({ success: true, data: updated });
    }

    if (replyStatus && ['new', 'read', 'awaiting_response', 'resolved'].includes(replyStatus)) {
      const { data, error } = await (supabase.from('supplier_email_replies' as any) as any)
        .update({ reply_status: replyStatus, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('organization_id', auth.organizationId)
        .select('*')
        .single();
      if (error) throw error;
      return NextResponse.json({ success: true, data });
    }

    return NextResponse.json({ success: false, error: 'Provide replyStatus or assignLeadId.' }, { status: 400 });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
