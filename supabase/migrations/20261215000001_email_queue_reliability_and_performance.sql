-- =============================================================================
-- RM DIALER — ATOMIC CAMPAIGN EMAIL QUEUE, WORKER LEASES & PERFORMANCE INDEXES
-- Migration: 20261215000001_email_queue_reliability_and_performance.sql
--
-- Preserves ALL existing production leads, campaigns, email history & events.
-- Guarantees:
-- 1. Campaign-scoped delivery identity: (organization_id, campaign_id, lead_id, email_action).
--    A lead in Campaign A, B, and C receives independent emails from each campaign.
-- 2. Atomic FOR UPDATE SKIP LOCKED claiming prevents duplicate sends across concurrent
--    workers and overlapping cron runs.
-- 3. Automatic stuck-job recovery never resends emails already accepted by Resend.
-- 4. Set-based SQL enqueue & SQL stats aggregation scale cleanly to 5,000+ lead campaigns.
-- =============================================================================

-- 1. Campaign-scoped durable email job queue
CREATE TABLE IF NOT EXISTS public.campaign_email_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  campaign_id UUID NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  enrollment_id UUID REFERENCES public.campaign_enrollments(id) ON DELETE SET NULL,
  email_action TEXT NOT NULL DEFAULT 'campaign_send',
  idempotency_key TEXT NOT NULL,
  recipient_email TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN (
      'queued', 'processing', 'sent', 'delivered', 'opened', 'clicked',
      'bounced', 'complained', 'failed', 'retrying', 'cancelled', 'skipped'
    )),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at TIMESTAMPTZ,
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  lock_expires_at TIMESTAMPTZ,
  resend_id TEXT,
  email_message_id UUID REFERENCES public.email_messages(id) ON DELETE SET NULL,
  processing_ms INTEGER,
  last_error TEXT,
  last_http_status INTEGER,
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ,
  clicked_at TIMESTAMPTZ,
  bounced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_campaign_email_jobs_identity UNIQUE (organization_id, campaign_id, lead_id, email_action)
);

CREATE INDEX IF NOT EXISTS idx_campaign_email_jobs_claimable
  ON public.campaign_email_jobs (organization_id, status, next_attempt_at, created_at)
  WHERE status IN ('queued', 'retrying');

CREATE INDEX IF NOT EXISTS idx_campaign_email_jobs_campaign_status
  ON public.campaign_email_jobs (campaign_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_campaign_email_jobs_processing_lock
  ON public.campaign_email_jobs (lock_expires_at)
  WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS idx_campaign_email_jobs_resend_id
  ON public.campaign_email_jobs (resend_id)
  WHERE resend_id IS NOT NULL;

ALTER TABLE public.campaign_email_jobs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaign_email_jobs' AND policyname = 'campaign_email_jobs_org_read'
  ) THEN
    CREATE POLICY campaign_email_jobs_org_read
      ON public.campaign_email_jobs FOR SELECT
      USING (
        organization_id IN (
          SELECT organization_id FROM public.organization_memberships WHERE user_id = auth.uid()
        )
      );
  END IF;
END $$;

-- 2. Background worker lease & operational health metrics table
CREATE TABLE IF NOT EXISTS public.background_worker_locks (
  worker_key TEXT PRIMARY KEY,
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_duration_ms INTEGER,
  last_processed_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  rate_limit_hits INTEGER NOT NULL DEFAULT 0,
  total_runs INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Additional performance indexes on existing hot tables
CREATE INDEX IF NOT EXISTS idx_campaign_enrollments_camp_email_created
  ON public.campaign_enrollments (campaign_id, email_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_campaign_enrollments_org_camp_state
  ON public.campaign_enrollments (organization_id, campaign_id, state);

CREATE INDEX IF NOT EXISTS idx_email_messages_camp_status
  ON public.email_messages (campaign_id, status)
  WHERE campaign_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_call_outcomes_session_created
  ON public.call_outcomes (call_session_id, created_at DESC);

-- 4. Ensure campaign_enrollments supports 'processing' / 'retrying' / 'cancelled' email statuses cleanly
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campaign_enrollments_email_status_check') THEN
    ALTER TABLE public.campaign_enrollments DROP CONSTRAINT campaign_enrollments_email_status_check;
    ALTER TABLE public.campaign_enrollments ADD CONSTRAINT campaign_enrollments_email_status_check
      CHECK (email_status IN (
        'pending','queued','sending','processing','sent','delivered','opened','clicked',
        'bounced','complained','failed','retry','retrying','suppressed','skipped','skipped_no_email','cancelled'
      ));
  END IF;
END $$;

-- 5. Raise legacy 30/hr default hourly_send_limit so large campaigns are not artificially choked
UPDATE public.email_automation_settings
SET hourly_send_limit = 1000, updated_at = now()
WHERE hourly_send_limit <= 30;

-- =============================================================================
-- RPC 1: Set-based atomic enqueue of all campaign leads (scales to 5,000+ leads)
-- Never globally deduplicates across different campaigns!
-- =============================================================================
CREATE OR REPLACE FUNCTION public.enqueue_campaign_email_jobs(
  p_organization_id UUID,
  p_campaign_id UUID,
  p_email_action TEXT DEFAULT 'campaign_send'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_action TEXT := COALESCE(NULLIF(trim(p_email_action), ''), 'campaign_send');
  v_enqueued INTEGER := 0;
  v_skipped_invalid INTEGER := 0;
  v_skipped_suppressed INTEGER := 0;
  v_total_assigned INTEGER := 0;
BEGIN
  SELECT COUNT(*)::INTEGER INTO v_total_assigned
  FROM public.campaign_enrollments
  WHERE organization_id = p_organization_id
    AND campaign_id = p_campaign_id;

  -- Insert one job per assigned lead in this campaign (campaign-scoped identity!)
  WITH candidate_leads AS (
    SELECT
      e.id AS enrollment_id,
      e.lead_id,
      lower(trim(COALESCE(l.email, ''))) AS clean_email,
      COALESCE(l.do_not_call, false) AS is_dnc,
      EXISTS (
        SELECT 1 FROM public.email_suppressions s
        WHERE s.organization_id = p_organization_id
          AND lower(trim(s.email)) = lower(trim(COALESCE(l.email, '')))
      ) AS is_suppressed
    FROM public.campaign_enrollments e
    JOIN public.leads l ON l.id = e.lead_id AND l.organization_id = p_organization_id
    WHERE e.organization_id = p_organization_id
      AND e.campaign_id = p_campaign_id
      AND l.deleted_at IS NULL
  ),
  classified AS (
    SELECT
      enrollment_id,
      lead_id,
      NULLIF(clean_email, '') AS recipient_email,
      CASE
        WHEN is_dnc THEN 'skipped'
        WHEN clean_email = '' OR clean_email !~ '^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$' THEN 'skipped'
        WHEN is_suppressed THEN 'skipped'
        ELSE 'queued'
      END AS initial_status,
      CASE
        WHEN is_dnc THEN 'Skipped: Lead is on Do Not Call / Do Not Contact list.'
        WHEN clean_email = '' THEN 'Skipped: Lead has no email address.'
        WHEN clean_email !~ '^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$' THEN 'Skipped: Invalid email address format (' || clean_email || ').'
        WHEN is_suppressed THEN 'Skipped: Email address is on suppression list.'
        ELSE NULL
      END AS skip_reason
    FROM candidate_leads
  ),
  inserted AS (
    INSERT INTO public.campaign_email_jobs (
      organization_id,
      campaign_id,
      lead_id,
      enrollment_id,
      email_action,
      idempotency_key,
      recipient_email,
      status,
      last_error,
      created_at,
      updated_at
    )
    SELECT
      p_organization_id,
      p_campaign_id,
      c.lead_id,
      c.enrollment_id,
      v_action,
      'camp_email:' || p_campaign_id::text || ':' || c.lead_id::text || ':' || v_action,
      c.recipient_email,
      c.initial_status,
      c.skip_reason,
      now(),
      now()
    FROM classified c
    ON CONFLICT (organization_id, campaign_id, lead_id, email_action) DO NOTHING
    RETURNING status, last_error
  )
  SELECT
    COUNT(*) FILTER (WHERE status = 'queued')::INTEGER,
    COUNT(*) FILTER (WHERE status = 'skipped' AND last_error LIKE '%email address%')::INTEGER,
    COUNT(*) FILTER (WHERE status = 'skipped' AND (last_error LIKE '%suppression%' OR last_error LIKE '%Do Not Call%'))::INTEGER
  INTO v_enqueued, v_skipped_invalid, v_skipped_suppressed
  FROM inserted;

  -- Sync enrollment email_status for newly queued/skipped rows without overwriting sent/delivered rows
  UPDATE public.campaign_enrollments e
  SET
    email_status = CASE
      WHEN j.status = 'queued' THEN 'queued'
      WHEN j.status = 'skipped' AND j.last_error LIKE '%no email address%' THEN 'skipped_no_email'
      WHEN j.status = 'skipped' AND j.last_error LIKE '%suppression%' THEN 'suppressed'
      WHEN j.status = 'skipped' THEN 'skipped'
      ELSE e.email_status
    END,
    email_queued_at = CASE WHEN j.status = 'queued' THEN COALESCE(e.email_queued_at, now()) ELSE e.email_queued_at END,
    email_last_error = CASE WHEN j.status = 'skipped' THEN j.last_error ELSE e.email_last_error END,
    updated_at = now()
  FROM public.campaign_email_jobs j
  WHERE j.enrollment_id = e.id
    AND j.campaign_id = p_campaign_id
    AND j.email_action = v_action
    AND e.email_status IN ('pending', 'skipped', 'queued');

  RETURN jsonb_build_object(
    'totalAssigned', v_total_assigned,
    'enqueued', COALESCE(v_enqueued, 0),
    'skippedInvalid', COALESCE(v_skipped_invalid, 0),
    'skippedSuppressed', COALESCE(v_skipped_suppressed, 0)
  );
END;
$$;

-- =============================================================================
-- RPC 2: Reclaim stuck email jobs safely (never resends accepted emails!)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.reclaim_stale_campaign_email_jobs(
  p_organization_id UUID DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reconciled_sent INTEGER := 0;
  v_requeued INTEGER := 0;
  v_failed INTEGER := 0;
BEGIN
  -- 1. If a worker crashed AFTER Resend returned a resend_id, mark sent (NEVER resend!)
  UPDATE public.campaign_email_jobs
  SET
    status = 'sent',
    sent_at = COALESCE(sent_at, updated_at, now()),
    locked_by = NULL,
    locked_at = NULL,
    lock_expires_at = NULL,
    updated_at = now()
  WHERE status = 'processing'
    AND (p_organization_id IS NULL OR organization_id = p_organization_id)
    AND lock_expires_at < now()
    AND resend_id IS NOT NULL;
  GET DIAGNOSTICS v_reconciled_sent = ROW_COUNT;

  -- 2. Requeue expired processing jobs that still have retries remaining
  UPDATE public.campaign_email_jobs
  SET
    status = 'retrying',
    next_attempt_at = now(),
    locked_by = NULL,
    locked_at = NULL,
    lock_expires_at = NULL,
    last_error = COALESCE(last_error, 'Recovered from interrupted worker lease.'),
    updated_at = now()
  WHERE status = 'processing'
    AND (p_organization_id IS NULL OR organization_id = p_organization_id)
    AND lock_expires_at < now()
    AND resend_id IS NULL
    AND attempts < max_attempts;
  GET DIAGNOSTICS v_requeued = ROW_COUNT;

  -- 3. Mark permanently failed if max_attempts exhausted
  UPDATE public.campaign_email_jobs
  SET
    status = 'failed',
    locked_by = NULL,
    locked_at = NULL,
    lock_expires_at = NULL,
    last_error = COALESCE(last_error, 'Worker lease expired after maximum retry attempts.'),
    updated_at = now()
  WHERE status = 'processing'
    AND (p_organization_id IS NULL OR organization_id = p_organization_id)
    AND lock_expires_at < now()
    AND resend_id IS NULL
    AND attempts >= max_attempts;
  GET DIAGNOSTICS v_failed = ROW_COUNT;

  RETURN COALESCE(v_reconciled_sent, 0) + COALESCE(v_requeued, 0) + COALESCE(v_failed, 0);
END;
$$;

-- =============================================================================
-- RPC 3: Atomic FOR UPDATE SKIP LOCKED batch claim for concurrent workers
-- =============================================================================
CREATE OR REPLACE FUNCTION public.claim_campaign_email_jobs(
  p_organization_id UUID DEFAULT NULL,
  p_campaign_id UUID DEFAULT NULL,
  p_worker_id TEXT DEFAULT 'email_worker',
  p_batch_size INTEGER DEFAULT 50,
  p_lease_seconds INTEGER DEFAULT 180
)
RETURNS SETOF public.campaign_email_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_batch_size, 50), 200));
  v_lease INTEGER := GREATEST(30, LEAST(COALESCE(p_lease_seconds, 180), 900));
BEGIN
  PERFORM public.reclaim_stale_campaign_email_jobs(p_organization_id);

  RETURN QUERY
  WITH due_jobs AS (
    SELECT j.id
    FROM public.campaign_email_jobs j
    JOIN public.campaigns c ON c.id = j.campaign_id
    WHERE j.status IN ('queued', 'retrying')
      AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= now())
      AND (p_organization_id IS NULL OR j.organization_id = p_organization_id)
      AND (p_campaign_id IS NULL OR j.campaign_id = p_campaign_id)
      AND c.status = 'running'
      AND c.email_campaign_status = 'running'
      AND c.deleted_at IS NULL
    ORDER BY j.next_attempt_at NULLS FIRST, j.created_at ASC
    LIMIT v_limit
    FOR UPDATE OF j SKIP LOCKED
  )
  UPDATE public.campaign_email_jobs j
  SET
    status = 'processing',
    locked_by = COALESCE(p_worker_id, 'email_worker'),
    locked_at = now(),
    lock_expires_at = now() + make_interval(secs => v_lease),
    updated_at = now()
  FROM due_jobs d
  WHERE j.id = d.id
  RETURNING j.*;
END;
$$;

-- =============================================================================
-- RPC 4: Worker lease acquisition & release (prevents overlapping cron/tick runs)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.acquire_worker_lease(
  p_worker_key TEXT,
  p_worker_id TEXT,
  p_ttl_seconds INTEGER DEFAULT 120
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ttl INTEGER := GREATEST(15, LEAST(COALESCE(p_ttl_seconds, 120), 600));
  v_acquired BOOLEAN := FALSE;
BEGIN
  INSERT INTO public.background_worker_locks (worker_key, locked_by, locked_at, expires_at, updated_at)
  VALUES (p_worker_key, p_worker_id, now(), now() + make_interval(secs => v_ttl), now())
  ON CONFLICT (worker_key) DO UPDATE
    SET
      locked_by = EXCLUDED.locked_by,
      locked_at = now(),
      expires_at = now() + make_interval(secs => v_ttl),
      updated_at = now()
    WHERE public.background_worker_locks.expires_at IS NULL
       OR public.background_worker_locks.expires_at < now()
       OR public.background_worker_locks.locked_by = EXCLUDED.locked_by;

  GET DIAGNOSTICS v_acquired = ROW_COUNT;
  RETURN v_acquired;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_worker_lease(
  p_worker_key TEXT,
  p_worker_id TEXT,
  p_duration_ms INTEGER DEFAULT 0,
  p_processed INTEGER DEFAULT 0,
  p_error TEXT DEFAULT NULL,
  p_rate_limits INTEGER DEFAULT 0
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.background_worker_locks
  SET
    locked_by = NULL,
    expires_at = NULL,
    last_run_at = now(),
    last_duration_ms = COALESCE(p_duration_ms, 0),
    last_processed_count = COALESCE(p_processed, 0),
    last_error = p_error,
    rate_limit_hits = rate_limit_hits + COALESCE(p_rate_limits, 0),
    total_runs = total_runs + 1,
    updated_at = now()
  WHERE worker_key = p_worker_key
    AND (locked_by = p_worker_id OR locked_by IS NULL);
END;
$$;

-- =============================================================================
-- RPC 5: Fast 12-metric Campaign Email Delivery Stats (O(1) SQL aggregation)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.get_campaign_email_delivery_stats(
  p_organization_id UUID,
  p_campaign_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_assigned INTEGER := 0;
  v_valid_emails INTEGER := 0;
  v_queued INTEGER := 0;
  v_processing INTEGER := 0;
  v_sent INTEGER := 0;
  v_delivered INTEGER := 0;
  v_opened INTEGER := 0;
  v_clicked INTEGER := 0;
  v_bounced INTEGER := 0;
  v_failed INTEGER := 0;
  v_retrying INTEGER := 0;
  v_skipped INTEGER := 0;
  v_has_jobs BOOLEAN := FALSE;
BEGIN
  SELECT
    COUNT(*)::INTEGER,
    COUNT(*) FILTER (
      WHERE l.email IS NOT NULL
        AND trim(l.email) <> ''
        AND lower(trim(l.email)) ~ '^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$'
    )::INTEGER
  INTO v_total_assigned, v_valid_emails
  FROM public.campaign_enrollments e
  LEFT JOIN public.leads l ON l.id = e.lead_id
  WHERE e.organization_id = p_organization_id
    AND e.campaign_id = p_campaign_id;

  SELECT EXISTS (
    SELECT 1 FROM public.campaign_email_jobs
    WHERE organization_id = p_organization_id AND campaign_id = p_campaign_id
  ) INTO v_has_jobs;

  IF v_has_jobs THEN
    SELECT
      COUNT(*) FILTER (WHERE status = 'queued')::INTEGER,
      COUNT(*) FILTER (WHERE status = 'processing')::INTEGER,
      COUNT(*) FILTER (WHERE status IN ('sent','delivered','opened','clicked'))::INTEGER,
      COUNT(*) FILTER (WHERE status IN ('delivered','opened','clicked') OR delivered_at IS NOT NULL)::INTEGER,
      COUNT(*) FILTER (WHERE status IN ('opened','clicked') OR opened_at IS NOT NULL)::INTEGER,
      COUNT(*) FILTER (WHERE status = 'clicked' OR clicked_at IS NOT NULL)::INTEGER,
      COUNT(*) FILTER (WHERE status IN ('bounced','complained') OR bounced_at IS NOT NULL)::INTEGER,
      COUNT(*) FILTER (WHERE status = 'failed')::INTEGER,
      COUNT(*) FILTER (WHERE status = 'retrying')::INTEGER,
      COUNT(*) FILTER (WHERE status IN ('skipped','cancelled'))::INTEGER
    INTO v_queued, v_processing, v_sent, v_delivered, v_opened, v_clicked, v_bounced, v_failed, v_retrying, v_skipped
    FROM public.campaign_email_jobs
    WHERE organization_id = p_organization_id
      AND campaign_id = p_campaign_id;
  ELSE
    SELECT
      COUNT(*) FILTER (WHERE email_status IN ('pending','queued'))::INTEGER,
      COUNT(*) FILTER (WHERE email_status IN ('sending','processing'))::INTEGER,
      COUNT(*) FILTER (WHERE email_status IN ('sent','delivered','opened','clicked') OR email_sent_at IS NOT NULL)::INTEGER,
      COUNT(*) FILTER (WHERE email_status IN ('delivered','opened','clicked') OR email_delivered_at IS NOT NULL)::INTEGER,
      COUNT(*) FILTER (WHERE email_status IN ('opened','clicked') OR email_opened_at IS NOT NULL)::INTEGER,
      COUNT(*) FILTER (WHERE email_status = 'clicked' OR email_clicked_at IS NOT NULL)::INTEGER,
      COUNT(*) FILTER (WHERE email_status IN ('bounced','complained') OR email_bounced_at IS NOT NULL)::INTEGER,
      COUNT(*) FILTER (WHERE email_status = 'failed')::INTEGER,
      COUNT(*) FILTER (WHERE email_status IN ('retry','retrying'))::INTEGER,
      COUNT(*) FILTER (WHERE email_status IN ('skipped','skipped_no_email','suppressed','cancelled'))::INTEGER
    INTO v_queued, v_processing, v_sent, v_delivered, v_opened, v_clicked, v_bounced, v_failed, v_retrying, v_skipped
    FROM public.campaign_enrollments
    WHERE organization_id = p_organization_id
      AND campaign_id = p_campaign_id;
  END IF;

  RETURN jsonb_build_object(
    'totalAssignedLeads', COALESCE(v_total_assigned, 0),
    'validEmailAddresses', COALESCE(v_valid_emails, 0),
    'queued', COALESCE(v_queued, 0),
    'processing', COALESCE(v_processing, 0),
    'sent', COALESCE(v_sent, 0),
    'delivered', COALESCE(v_delivered, 0),
    'opened', COALESCE(v_opened, 0),
    'clicked', COALESCE(v_clicked, 0),
    'bounced', COALESCE(v_bounced, 0),
    'failed', COALESCE(v_failed, 0),
    'awaitingRetry', COALESCE(v_retrying, 0),
    'skippedOrSuppressed', COALESCE(v_skipped, 0),
    'remaining', COALESCE(v_queued, 0) + COALESCE(v_processing, 0) + COALESCE(v_retrying, 0),
    'emailComplete', (COALESCE(v_queued, 0) + COALESCE(v_processing, 0) + COALESCE(v_retrying, 0) = 0 AND COALESCE(v_total_assigned, 0) > 0)
  );
END;
$$;

-- =============================================================================
-- RPC 6: Fast Dashboard Lead Pipeline & Campaign Summary Aggregation (no full scan to JS)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.get_dashboard_lead_pipeline_counts(
  p_organization_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total INTEGER := 0;
  v_new INTEGER := 0;
  v_contacted INTEGER := 0;
  v_engaged INTEGER := 0;
  v_tech_eval INTEGER := 0;
  v_comm_disc INTEGER := 0;
  v_dnc INTEGER := 0;
BEGIN
  SELECT
    COUNT(*)::INTEGER,
    COUNT(*) FILTER (WHERE COALESCE(do_not_call, false) = true)::INTEGER,
    COUNT(*) FILTER (WHERE COALESCE(do_not_call, false) = false AND upper(COALESCE(status, 'NEW')) = 'COMMERCIAL_DISCUSSION')::INTEGER,
    COUNT(*) FILTER (
      WHERE COALESCE(do_not_call, false) = false
        AND upper(COALESCE(status, 'NEW')) <> 'COMMERCIAL_DISCUSSION'
        AND (upper(COALESCE(status, 'NEW')) = 'TECHNICAL_EVALUATION' OR lower(COALESCE(qualification, '')) = 'qualified')
    )::INTEGER,
    COUNT(*) FILTER (
      WHERE COALESCE(do_not_call, false) = false
        AND upper(COALESCE(status, 'NEW')) = 'ENGAGED'
        AND lower(COALESCE(qualification, '')) <> 'qualified'
    )::INTEGER,
    COUNT(*) FILTER (
      WHERE COALESCE(do_not_call, false) = false
        AND upper(COALESCE(status, 'NEW')) NOT IN ('COMMERCIAL_DISCUSSION','TECHNICAL_EVALUATION','ENGAGED')
        AND lower(COALESCE(qualification, '')) <> 'qualified'
        AND (upper(COALESCE(status, 'NEW')) = 'CONTACTED' OR COALESCE(attempts_count, 0) > 0)
    )::INTEGER
  INTO v_total, v_dnc, v_comm_disc, v_tech_eval, v_engaged, v_contacted
  FROM public.leads
  WHERE organization_id = p_organization_id
    AND deleted_at IS NULL;

  v_new := GREATEST(0, v_total - v_dnc - v_comm_disc - v_tech_eval - v_engaged - v_contacted);

  RETURN jsonb_build_object(
    'totalLeads', COALESCE(v_total, 0),
    'newLeads', COALESCE(v_new, 0),
    'contactedLeads', COALESCE(v_contacted, 0),
    'engagedLeads', COALESCE(v_engaged, 0),
    'techEvalLeads', COALESCE(v_tech_eval, 0),
    'commDiscussionLeads', COALESCE(v_comm_disc, 0),
    'dncLeads', COALESCE(v_dnc, 0)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.enqueue_campaign_email_jobs(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.reclaim_stale_campaign_email_jobs(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_campaign_email_jobs(UUID, UUID, TEXT, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.acquire_worker_lease(TEXT, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_worker_lease(TEXT, TEXT, INTEGER, INTEGER, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_campaign_email_delivery_stats(UUID, UUID) TO service_role, authenticated;
GRANT EXECUTE ON FUNCTION public.get_dashboard_lead_pipeline_counts(UUID) TO service_role, authenticated;
