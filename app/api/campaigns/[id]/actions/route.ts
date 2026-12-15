import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { CampaignsService } from '@/services/campaigns/campaigns.service';
import { EmailCampaignService } from '@/services/email/email-campaign.service';
import { campaignActionSchema } from '@/lib/validation';
import { sanitizeError } from '@/lib/errors';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { checkRateLimit, rateLimitExceededResponse } from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const rate = await checkRateLimit(req, { limit: 20, windowMs: 60 * 1000, prefix: 'campaign_actions' });
    if (!rate.allowed) return rateLimitExceededResponse(rate);

    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager'] });
    if (!isAuthContext(auth)) return auth;

    const { id } = await params;
    const supabase = await createServerClient();
    const adminSupabase = createAdminClient();
    const service = new CampaignsService(supabase);
    const emailService = new EmailCampaignService(adminSupabase as any);

    const body = await req.json();
    const { action, scheduledAt } = campaignActionSchema.parse(body);

    const existingCampaign = await service.getCampaignById(id, auth.organizationId);
    const isStandaloneEmail = existingCampaign?.campaignType === 'email';
    const isCombined = existingCampaign?.campaignType === 'combined';

    if (isStandaloneEmail && ['start', 'pause', 'resume', 'cancel'].includes(action)) {
      let emailBatch = null;
      if (action === 'start') {
        emailBatch = await emailService.launchCampaign(id, auth.organizationId, auth.user.id, { batchSize: 50, concurrency: 8 });
      } else if (action === 'pause') {
        await emailService.pauseCampaign(id, auth.organizationId, auth.user.id);
      } else if (action === 'resume') {
        emailBatch = await emailService.resumeCampaign(id, auth.organizationId, auth.user.id);
      } else if (action === 'cancel') {
        await emailService.cancelCampaign(id, auth.organizationId, auth.user.id);
      }
      const refreshed = await service.getCampaignById(id, auth.organizationId);
      return NextResponse.json({
        success: true,
        message: `Email campaign successfully ${action}ed`,
        data: refreshed,
        emailBatch,
        warning: emailBatch?.errors?.length ? emailBatch.errors[0] : null,
      });
    }

    // For combined campaigns, emails are event-driven per finalized call outcome (never prematurely bulk-enqueued before calls happen)
    // unless the administrator explicitly enabled upfront bulk sending via automationRules.sendImmediateEmail === true.
    const shouldRunUpfrontCombinedEmailBlast = Boolean(
      isCombined && Boolean((existingCampaign?.automationRules as any)?.sendImmediateEmail)
    );

    let updated;
    let dispatchResult = null;
    let emailBatch = null;
    switch (action) {
      case 'start': {
        updated = await service.startCampaign(id, auth.organizationId, auth.user.id);
        if (isCombined && !shouldRunUpfrontCombinedEmailBlast) {
          await (adminSupabase as any)
            .from('campaigns')
            .update({ email_campaign_status: 'running', updated_at: new Date().toISOString() })
            .eq('id', id)
            .eq('organization_id', auth.organizationId);
        }
        const [callRes, emailRes] = await Promise.allSettled([
          service.dispatchCampaignBatch(id, `start_${auth.user.id}`, auth.organizationId, auth.user.id),
          shouldRunUpfrontCombinedEmailBlast
            ? emailService.launchCampaign(id, auth.organizationId, auth.user.id, { batchSize: 50, concurrency: 8 })
            : Promise.resolve(null),
        ]);
        dispatchResult =
          callRes.status === 'fulfilled'
            ? callRes.value
            : {
                dispatchedCount: 0,
                blockedReason: null,
                lastError: (callRes.reason as any)?.message || 'Initial dispatch failed',
                results: [],
              };
        if (emailRes.status === 'fulfilled') {
          emailBatch = emailRes.value;
        }
        break;
      }
      case 'schedule':
        if (!scheduledAt) {
          return NextResponse.json(
            { success: false, error: 'scheduledAt timestamp is required to schedule a campaign' },
            { status: 400 }
          );
        }
        updated = await service.scheduleCampaign(id, scheduledAt, auth.organizationId, auth.user.id);
        break;
      case 'pause':
        updated = await service.pauseCampaign(id, auth.organizationId, auth.user.id);
        if (isCombined) {
          await emailService.pauseCampaign(id, auth.organizationId, auth.user.id).catch(() => {});
        }
        break;
      case 'resume': {
        updated = await service.resumeCampaign(id, auth.organizationId, auth.user.id);
        if (isCombined && !shouldRunUpfrontCombinedEmailBlast) {
          await (adminSupabase as any)
            .from('campaigns')
            .update({ email_campaign_status: 'running', updated_at: new Date().toISOString() })
            .eq('id', id)
            .eq('organization_id', auth.organizationId);
        }
        const [callRes, emailRes] = await Promise.allSettled([
          service.dispatchCampaignBatch(id, `resume_${auth.user.id}`, auth.organizationId, auth.user.id),
          shouldRunUpfrontCombinedEmailBlast
            ? emailService.resumeCampaign(id, auth.organizationId, auth.user.id)
            : isCombined
              ? emailService.processBatch(id, auth.organizationId, { batchSize: 50, concurrency: 8 })
              : Promise.resolve(null),
        ]);
        dispatchResult =
          callRes.status === 'fulfilled'
            ? callRes.value
            : {
                dispatchedCount: 0,
                blockedReason: null,
                lastError: (callRes.reason as any)?.message || 'Resume dispatch failed',
                results: [],
              };
        if (emailRes.status === 'fulfilled') {
          emailBatch = emailRes.value;
        }
        break;
      }
      case 'complete':
        updated = await service.completeCampaign(id, auth.organizationId, auth.user.id);
        break;
      case 'cancel':
        updated = await service.cancelCampaign(id, auth.organizationId, auth.user.id);
        if (isCombined) {
          await emailService.cancelCampaign(id, auth.organizationId, auth.user.id).catch(() => {});
        }
        break;
      case 'archive':
        updated = await service.archiveCampaign(id, auth.organizationId, auth.user.id);
        break;
      case 'restore':
        updated = await service.restoreCampaign(id, 'draft', auth.organizationId, auth.user.id);
        break;
    }

    return NextResponse.json({
      success: true,
      message: `Campaign successfully transitioned to ${action}ed state`,
      data: updated,
      dispatch: dispatchResult,
      emailBatch,
      warning: (dispatchResult as any)?.lastError || (dispatchResult as any)?.blockedReason || (emailBatch as any)?.errors?.[0] || null,
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
