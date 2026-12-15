import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { sanitizeError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/**
 * GET /api/monitoring/health
 * Operational visibility into email queue depth, throughput, avg delivery time,
 * retry backlog, failed jobs, Resend 429/errors, background worker leases, and live DB latency.
 */
export async function GET(req: NextRequest) {
  const reqStarted = Date.now();
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager'] });
    if (!isAuthContext(auth)) return auth;

    const admin = createAdminClient() as any;
    const orgId = auth.organizationId;
    const oneHourAgoIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const oneDayAgoIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const dbStarted = Date.now();
    const [
      queuedRes,
      processingRes,
      retryingRes,
      failedRes,
      sentLastHourRes,
      recentTimingsRes,
      workerLocksRes,
      recentErrorsRes,
      rateLimitedJobsRes,
    ] = await Promise.all([
      admin
        .from('campaign_email_jobs')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('status', 'queued'),
      admin
        .from('campaign_email_jobs')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('status', 'processing'),
      admin
        .from('campaign_email_jobs')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('status', 'retrying'),
      admin
        .from('campaign_email_jobs')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('status', 'failed'),
      admin
        .from('campaign_email_jobs')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .gte('sent_at', oneHourAgoIso),
      admin
        .from('campaign_email_jobs')
        .select('processing_ms')
        .eq('organization_id', orgId)
        .not('processing_ms', 'is', null)
        .order('updated_at', { ascending: false })
        .limit(100),
      admin
        .from('background_worker_locks')
        .select('*')
        .order('updated_at', { ascending: false })
        .limit(10),
      admin
        .from('email_messages')
        .select('id, to_email, status, last_error, updated_at')
        .eq('organization_id', orgId)
        .in('status', ['failed', 'bounced'])
        .gte('updated_at', oneDayAgoIso)
        .order('updated_at', { ascending: false })
        .limit(10),
      admin
        .from('campaign_email_jobs')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('last_http_status', 429)
        .gte('updated_at', oneDayAgoIso),
    ]);
    const dbLatencyMs = Date.now() - dbStarted;

    const timingRows = ((recentTimingsRes.data as any[]) ?? [])
      .map((r) => Number(r.processing_ms))
      .filter((n) => Number.isFinite(n) && n > 0);
    const avgProcessingMs =
      timingRows.length > 0
        ? Math.round(timingRows.reduce((sum, ms) => sum + ms, 0) / timingRows.length)
        : 0;

    const workers = ((workerLocksRes.data as any[]) ?? []).map((w) => {
      const expiresMs = w.expires_at ? new Date(w.expires_at).getTime() : 0;
      const active = Boolean(w.locked_by && expiresMs > Date.now());
      return {
        workerKey: w.worker_key,
        state: active ? 'active' : 'idle',
        lastRunAt: w.last_run_at,
        lastDurationMs: Number(w.last_duration_ms ?? 0),
        lastProcessedCount: Number(w.last_processed_count ?? 0),
        rateLimitHits: Number(w.rate_limit_hits ?? 0),
        totalRuns: Number(w.total_runs ?? 0),
        lastError: w.last_error || null,
      };
    });

    const totalRateLimitHits =
      workers.reduce((sum, w) => sum + w.rateLimitHits, 0) + (rateLimitedJobsRes.count ?? 0);

    const queued = queuedRes.count ?? 0;
    const processing = processingRes.count ?? 0;
    const retrying = retryingRes.count ?? 0;
    const failed = failedRes.count ?? 0;
    const sentLastHour = sentLastHourRes.count ?? 0;
    const totalResponseMs = Date.now() - reqStarted;

    const payload = {
      status: failed > 25 || dbLatencyMs > 3000 ? 'degraded' : 'healthy',
      measuredAt: new Date().toISOString(),
      emailQueue: {
        queueSize: queued + processing + retrying,
        queued,
        processing,
        retryBacklog: retrying,
        failedJobs: failed,
        processingRatePerHour: sentLastHour,
        avgDeliveryProcessingMs: avgProcessingMs,
        resendRateLimitHits24h: totalRateLimitHits,
      },
      workers,
      recentEmailErrors: ((recentErrorsRes.data as any[]) ?? []).map((e) => ({
        id: e.id,
        toEmail: e.to_email,
        status: e.status,
        error: e.last_error,
        updatedAt: e.updated_at,
      })),
      performance: {
        dbLatencyMs,
        endpointResponseMs: totalResponseMs,
      },
    };

    const res = NextResponse.json({ success: true, data: payload });
    res.headers.set('X-Response-Time-Ms', String(totalResponseMs));
    return res;
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
