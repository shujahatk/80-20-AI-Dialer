import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { sanitizeError } from '@/lib/errors';
import { checkRateLimit, rateLimitExceededResponse } from '@/lib/security/rate-limit';
import { EmailCampaignService } from '@/services/email/email-campaign.service';

export const dynamic = 'force-dynamic';

/**
 * POST /api/email/campaigns/[id]/actions
 * Actions: launch | pause | resume | cancel | process | retry_failed | test_send
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const rate = await checkRateLimit(req, { limit: 30, windowMs: 60 * 1000, prefix: 'email_campaign_actions' });
    if (!rate.allowed) return rateLimitExceededResponse(rate);

    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager'] });
    if (!isAuthContext(auth)) return auth;

    const { id } = await params;
    const body = await req.json();
    const action = String(body?.action || '').trim();

    // Use service-role admin client strictly scoped to verified auth.organizationId so atomic queue RPCs execute cleanly
    const adminSupabase = createAdminClient();
    const service = new EmailCampaignService(adminSupabase as any);

    if (action === 'launch') {
      const batch = await service.launchCampaign(id, auth.organizationId, auth.user.id, {
        batchSize: typeof body.batchSize === 'number' ? body.batchSize : 50,
        concurrency: typeof body.concurrency === 'number' ? body.concurrency : 8,
      });
      return NextResponse.json({
        success: true,
        action: 'launch',
        data: batch,
      });
    }

    if (action === 'pause') {
      await service.pauseCampaign(id, auth.organizationId, auth.user.id);
      return NextResponse.json({ success: true, action: 'pause' });
    }

    if (action === 'resume') {
      const batch = await service.resumeCampaign(id, auth.organizationId, auth.user.id);
      return NextResponse.json({ success: true, action: 'resume', data: batch });
    }

    if (action === 'cancel') {
      await service.cancelCampaign(id, auth.organizationId, auth.user.id);
      return NextResponse.json({ success: true, action: 'cancel' });
    }

    if (action === 'process') {
      const batch = await service.processBatch(id, auth.organizationId, {
        batchSize: typeof body.batchSize === 'number' ? body.batchSize : 50,
        concurrency: typeof body.concurrency === 'number' ? body.concurrency : 8,
      });
      return NextResponse.json({ success: true, action: 'process', data: batch });
    }

    if (action === 'retry_failed') {
      const result = await service.retryFailed(id, auth.organizationId, auth.user.id);
      return NextResponse.json({ success: true, action: 'retry_failed', data: result });
    }

    if (action === 'test_send') {
      const toEmail = String(body.toEmail || '').trim();
      const subjectTemplate = String(body.subject || '').trim();
      const bodyTemplate = String(body.bodyText || '').trim();
      if (!toEmail || !subjectTemplate || !bodyTemplate) {
        return NextResponse.json(
          { success: false, error: 'toEmail, subject, and bodyText are required for a test send.' },
          { status: 400 }
        );
      }
      const res = await service.sendTestEmail(auth.organizationId, {
        toEmail,
        subjectTemplate,
        bodyTemplate,
        senderName: body.senderName,
        senderEmail: body.senderEmail,
        replyTo: body.replyTo,
        signature: body.signature,
        sampleLead: body.sampleLead,
      });
      if (!res.ok) {
        return NextResponse.json({ success: false, error: res.error || 'Test send failed.' }, { status: 400 });
      }
      return NextResponse.json({ success: true, action: 'test_send', data: res });
    }

    return NextResponse.json(
      { success: false, error: `Unsupported email campaign action: "${action}".` },
      { status: 400 }
    );
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
