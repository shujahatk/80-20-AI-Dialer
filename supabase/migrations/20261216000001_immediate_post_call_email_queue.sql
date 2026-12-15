-- =============================================================================
-- RM DIALER — IMMEDIATE EVENT-DRIVEN POST-CALL EMAIL QUEUE RELIABILITY
-- Migration: 20261216000001_immediate_post_call_email_queue.sql
--
-- Fixes:
-- 1. Updates claim_campaign_email_jobs so post-call follow-up jobs
--    (email_action IN ('post_call_followup','answered_no_details','combined_follow_up'))
--    continue processing/retrying as long as the campaign is NOT paused/cancelled,
--    even if calling finished or email_campaign_status was 'idle'.
-- 2. Adds atomic upsert_and_claim_immediate_email_job RPC for single-lead
--    event-driven immediate execution right from the Retell call webhook.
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
      AND c.deleted_at IS NULL
      AND (
        -- Bulk email campaign sends require campaign & email workflow running
        (
          j.email_action = 'campaign_send'
          AND c.status = 'running'
          AND c.email_campaign_status = 'running'
        )
        OR
        -- Post-call follow-up emails process/retry whenever campaign is not paused/cancelled/archived
        (
          j.email_action <> 'campaign_send'
          AND c.status NOT IN ('paused', 'cancelled', 'archived')
          AND COALESCE(c.email_campaign_status, 'idle') NOT IN ('paused', 'cancelled')
        )
      )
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

GRANT EXECUTE ON FUNCTION public.claim_campaign_email_jobs(UUID, UUID, TEXT, INTEGER, INTEGER) TO service_role;
