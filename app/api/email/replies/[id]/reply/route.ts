import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { isValidUuid } from '@/lib/validation/uuid';
import { SupplierReplyService } from '@/services/email/inbound-reply.service';
import { sanitizeError } from '@/lib/errors';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/email/replies/[id]/reply
 * Explicit human-initiated manual reply inside a supplier email thread.
 * Never auto-sends AI drafts without explicit operator submission.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: 'Invalid reply thread ID.' }, { status: 400 });
    }

    const body = await req.json();
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    const textBody = typeof body.textBody === 'string' ? body.textBody.trim() : '';

    if (subject.length < 2 || textBody.length < 5) {
      return NextResponse.json(
        { success: false, error: 'Subject and reply message body are required.' },
        { status: 400 }
      );
    }

    const supabase = await createServerClient(req);
    const svc = new SupplierReplyService(supabase);
    const result = await svc.sendManualThreadReply({
      organizationId: auth.organizationId,
      replyId: id,
      subject,
      textBody,
      actorId: auth.user.id,
    });

    return NextResponse.json({ success: true, data: result });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
