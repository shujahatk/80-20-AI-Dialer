import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { CampaignSchedulerService } from '@/services/campaigns/campaign-scheduler.service';
import { EmailCampaignService } from '@/services/email/email-campaign.service';
import { sanitizeError } from '@/lib/errors';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';

export const dynamic = 'force-dynamic';

/**
 * Automated Campaign Scheduler & Queue Runner Endpoint.
 * Invoked by Vercel Cron or authenticated CRM operators to:
 * 1. Start scheduled campaigns whose scheduledAt <= now
 * 2. Dispatch queued & retry-eligible leads for running campaigns
 * 3. Reconcile stale active calls
 * 4. Auto-complete finished campaigns
 */
export async function GET(req: NextRequest) {
  return handleCronOrAuth(req);
}

export async function POST(req: NextRequest) {
  return handleCronOrAuth(req);
}

async function handleCronOrAuth(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;
    const isCronAuthorized = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);

    let organizationId: string | undefined;
    let operatorId: string | undefined;

    if (!isCronAuthorized) {
      const auth = await authenticateRequest(req);
      if (isAuthContext(auth)) {
        organizationId = auth.organizationId;
        operatorId = auth.user.id;
      } else if (process.env.NODE_ENV === 'production' && cronSecret) {
        return auth;
      }
    }

    const supabase = isCronAuthorized ? createAdminClient() : await createServerClient(req);
    const adminSupabase = createAdminClient();
    const workerId = `cron_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const callLeaseKey = organizationId ? `worker:calling:${organizationId}` : 'worker:calling:global';
    const emailLeaseKey = organizationId ? `worker:email:${organizationId}` : 'worker:email:global';

    // Run calling queue and email queue independently in parallel, each guarded by its own DB lease
    const runCalling = async () => {
      const started = Date.now();
      let acquired = true;
      try {
        const { data } = await (adminSupabase as any).rpc('acquire_worker_lease', {
          p_worker_key: callLeaseKey,
          p_worker_id: workerId,
          p_ttl_seconds: 120,
        });
        if (data === false) acquired = false;
      } catch {
        acquired = true;
      }
      if (!acquired) {
        return { skipped: true, reason: 'calling_worker_lease_active' };
      }
      try {
        const scheduler = new CampaignSchedulerService(supabase as any);
        const summary = await scheduler.runCycle({ organizationId, operatorId });
        await (adminSupabase as any).rpc('release_worker_lease', {
          p_worker_key: callLeaseKey,
          p_worker_id: workerId,
          p_duration_ms: Date.now() - started,
          p_processed: Number((summary as any)?.dispatchedCount ?? 0),
          p_error: null,
          p_rate_limits: 0,
        }).catch(() => {});
        return summary;
      } catch (err: any) {
        await (adminSupabase as any).rpc('release_worker_lease', {
          p_worker_key: callLeaseKey,
          p_worker_id: workerId,
          p_duration_ms: Date.now() - started,
          p_processed: 0,
          p_error: err?.message || 'Calling cycle error',
          p_rate_limits: 0,
        }).catch(() => {});
        throw err;
      }
    };

    const runEmail = async () => {
      const started = Date.now();
      let acquired = true;
      try {
        const { data } = await (adminSupabase as any).rpc('acquire_worker_lease', {
          p_worker_key: emailLeaseKey,
          p_worker_id: workerId,
          p_ttl_seconds: 120,
        });
        if (data === false) acquired = false;
      } catch {
        acquired = true;
      }
      if (!acquired) {
        return { skipped: true, reason: 'email_worker_lease_active', campaignsChecked: 0, totalProcessed: 0, totalSent: 0, totalFailed: 0, totalRetried: 0, totalRateLimited: 0, reclaimedStale: 0 };
      }
      try {
        const emailCampaignService = new EmailCampaignService(adminSupabase as any);
        const emailSummary = await emailCampaignService.processAllRunningEmailCampaigns({
          organizationId,
          batchSize: 100,
          concurrency: 8,
          workerId,
        });
        await (adminSupabase as any).rpc('release_worker_lease', {
          p_worker_key: emailLeaseKey,
          p_worker_id: workerId,
          p_duration_ms: Date.now() - started,
          p_processed: emailSummary.totalProcessed,
          p_error: null,
          p_rate_limits: emailSummary.totalRateLimited,
        }).catch(() => {});
        return emailSummary;
      } catch (err: any) {
        await (adminSupabase as any).rpc('release_worker_lease', {
          p_worker_key: emailLeaseKey,
          p_worker_id: workerId,
          p_duration_ms: Date.now() - started,
          p_processed: 0,
          p_error: err?.message || 'Email cycle error',
          p_rate_limits: 0,
        }).catch(() => {});
        throw err;
      }
    };

    const [callingRes, emailRes] = await Promise.allSettled([runCalling(), runEmail()]);
    const summary = callingRes.status === 'fulfilled' ? callingRes.value : { error: (callingRes.reason as any)?.message };
    const emailCampaigns = emailRes.status === 'fulfilled' ? emailRes.value : { error: (emailRes.reason as any)?.message };

    return NextResponse.json({
      success: true,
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
