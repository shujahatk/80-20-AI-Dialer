import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { CampaignSchedulerService } from '@/services/campaigns/campaign-scheduler.service';
import { EmailCampaignService } from '@/services/email/email-campaign.service';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { sanitizeError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

const lastOrgTickMap = new Map<string, number>();
const TICK_COOLDOWN_MS = 20_000;

/**
 * Lightweight authenticated background tick for running campaigns.
 * Reconciles stale calls, dispatches due queued/retry leads, and auto-completes
 * finished campaigns without waiting for the daily Vercel Cron.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      allowedRoles: ['admin', 'manager', 'operator', 'agent'],
    });
    if (!isAuthContext(auth)) return auth;

    const now = Date.now();
    const lastTick = lastOrgTickMap.get(auth.organizationId) ?? 0;
    if (now - lastTick < TICK_COOLDOWN_MS) {
      return NextResponse.json({
        success: true,
        throttled: true,
        nextTickInMs: TICK_COOLDOWN_MS - (now - lastTick),
      });
    }
    lastOrgTickMap.set(auth.organizationId, now);

    const supabase = await createServerClient(req);
    const scheduler = new CampaignSchedulerService(supabase);
    const summary = await scheduler.runCycle({
      organizationId: auth.organizationId,
      operatorId: auth.user.id,
      maxDispatchesPerCampaign: 2,
    });

    const emailCampaignService = new EmailCampaignService(supabase as any);
    const emailCampaigns = await emailCampaignService.processAllRunningEmailCampaigns({
      organizationId: auth.organizationId,
      batchSize: 15,
    });

    return NextResponse.json({
      success: true,
      throttled: false,
      data: {
        ...summary,
        emailCampaigns,
      },
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
