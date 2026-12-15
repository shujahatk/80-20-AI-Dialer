import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { CampaignSchedulerService } from '@/services/campaigns/campaign-scheduler.service';
import { EmailCampaignService } from '@/services/email/email-campaign.service';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { sanitizeError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

const lastOrgTickMap = new Map<string, number>();
const TICK_COOLDOWN_MS = 20_000;

/**
 * Lightweight authenticated background tick for running campaigns.
 * Uses DB worker leases to prevent overlapping runs and processes calling & email queues in parallel.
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
    const adminSupabase = createAdminClient();
    const workerId = `tick_${auth.user.id}_${Date.now()}`;
    const callLeaseKey = `worker:calling:${auth.organizationId}`;
    const emailLeaseKey = `worker:email:${auth.organizationId}`;

    const runCalling = async () => {
      const started = Date.now();
      let acquired = true;
      try {
        const { data } = await (adminSupabase as any).rpc('acquire_worker_lease', {
          p_worker_key: callLeaseKey,
          p_worker_id: workerId,
          p_ttl_seconds: 60,
        });
        if (data === false) acquired = false;
      } catch {
        acquired = true;
      }
      if (!acquired) return { skipped: true, reason: 'calling_worker_lease_active' };
      try {
        const scheduler = new CampaignSchedulerService(supabase);
        const res = await scheduler.runCycle({
          organizationId: auth.organizationId,
          operatorId: auth.user.id,
          maxDispatchesPerCampaign: 4,
        });
        await (adminSupabase as any).rpc('release_worker_lease', {
          p_worker_key: callLeaseKey,
          p_worker_id: workerId,
          p_duration_ms: Date.now() - started,
          p_processed: Number((res as any)?.dispatchedCount ?? 0),
          p_error: null,
          p_rate_limits: 0,
        }).catch(() => {});
        return res;
      } catch (err: any) {
        await (adminSupabase as any).rpc('release_worker_lease', {
          p_worker_key: callLeaseKey,
          p_worker_id: workerId,
          p_duration_ms: Date.now() - started,
          p_processed: 0,
          p_error: err?.message || 'Tick calling error',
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
          p_ttl_seconds: 60,
        });
        if (data === false) acquired = false;
      } catch {
        acquired = true;
      }
      if (!acquired) return { skipped: true, reason: 'email_worker_lease_active', campaignsChecked: 0, totalProcessed: 0, totalSent: 0, totalFailed: 0, totalRetried: 0, totalRateLimited: 0, reclaimedStale: 0 };
      try {
        const emailCampaignService = new EmailCampaignService(adminSupabase as any);
        const res = await emailCampaignService.processAllRunningEmailCampaigns({
          organizationId: auth.organizationId,
          batchSize: 50,
          concurrency: 8,
          workerId,
        });
        await (adminSupabase as any).rpc('release_worker_lease', {
          p_worker_key: emailLeaseKey,
          p_worker_id: workerId,
          p_duration_ms: Date.now() - started,
          p_processed: res.totalProcessed,
          p_error: null,
          p_rate_limits: res.totalRateLimited,
        }).catch(() => {});
        return res;
      } catch (err: any) {
        await (adminSupabase as any).rpc('release_worker_lease', {
          p_worker_key: emailLeaseKey,
          p_worker_id: workerId,
          p_duration_ms: Date.now() - started,
          p_processed: 0,
          p_error: err?.message || 'Tick email error',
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
