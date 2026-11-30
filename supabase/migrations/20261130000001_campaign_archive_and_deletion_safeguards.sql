-- =============================================================================
-- RM AI DIALER — CAMPAIGN ARCHIVE & DELETION SAFEGUARDS MIGRATION
-- Migration: 20261130000001_campaign_archive_and_deletion_safeguards.sql
-- =============================================================================

-- 1. Safely add deleted_at column to public.campaigns for soft-delete / tombstone support
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

-- 2. Index for tenant-scoped active vs deleted campaign queries
CREATE INDEX IF NOT EXISTS idx_campaigns_deleted_at
  ON public.campaigns(organization_id, deleted_at);

-- 2b. Ensure email_jobs allows 'cancelled' status
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'email_jobs_status_check') THEN
    ALTER TABLE public.email_jobs DROP CONSTRAINT email_jobs_status_check;
    ALTER TABLE public.email_jobs ADD CONSTRAINT email_jobs_status_check 
      CHECK (status IN ('pending', 'queued', 'sending', 'retry', 'suppressed', 'accepted', 'delivered', 'bounced', 'complained', 'failed', 'cancelled'));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'email_messages_status_check') THEN
    ALTER TABLE public.email_messages DROP CONSTRAINT email_messages_status_check;
    ALTER TABLE public.email_messages ADD CONSTRAINT email_messages_status_check 
      CHECK (status IN ('queued', 'sending', 'delivered', 'bounced', 'not_delivered', 'accepted', 'cancelled'));
  END IF;
END $$;

-- 3. Update single active campaign check to explicitly ignore archived and deleted campaigns
CREATE OR REPLACE FUNCTION public.check_single_active_campaign()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_existing_id UUID;
  v_existing_name TEXT;
BEGIN
  -- Only enforce when transitioning into 'ready' status
  IF NEW.status = 'ready' AND (TG_OP = 'INSERT' OR OLD.status <> 'ready') THEN
    SELECT id, name INTO v_existing_id, v_existing_name
    FROM public.campaigns
    WHERE organization_id = NEW.organization_id
      AND status = 'ready'
      AND deleted_at IS NULL
      AND (TG_OP = 'INSERT' OR id <> NEW.id)
    LIMIT 1;

    IF v_existing_id IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot activate campaign "%": Another campaign ("%", ID: %) is already active in this organization. Only one active campaign is permitted at a time.',
        NEW.name, v_existing_name, v_existing_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 4. Atomic Campaign Deletion RPC with Complete Compliance & Operational Safeguards
CREATE OR REPLACE FUNCTION public.delete_campaign_with_safeguards(
  p_campaign_id UUID,
  p_org_id UUID,
  p_permanent BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_campaign RECORD;
  v_active_call RECORD;
  v_active_enrollment RECORD;
  v_cancelled_enrollments INT := 0;
  v_cancelled_callbacks INT := 0;
  v_cancelled_email_jobs INT := 0;
  v_cancelled_email_messages INT := 0;
  v_result JSONB;
BEGIN
  -- 1. Verify existence and tenant ownership with row-level lock
  SELECT * INTO v_campaign
  FROM public.campaigns
  WHERE id = p_campaign_id AND organization_id = p_org_id
  FOR UPDATE;

  IF v_campaign.id IS NULL THEN
    RAISE EXCEPTION 'Campaign % not found in organization %', p_campaign_id, p_org_id;
  END IF;

  -- 2. CRITICAL SAFEGUARD: Prevent deletion while active calls are in progress
  -- Check call_sessions
  SELECT id, status INTO v_active_call
  FROM public.call_sessions
  WHERE campaign_id = p_campaign_id
    AND status IN ('queued', 'registered', 'ringing', 'in_progress', 'initiated', 'calling')
    AND ended_at IS NULL
  LIMIT 1;

  IF v_active_call.id IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot delete campaign while active call is in progress (Call ID: %). Please wait for all calls to conclude.', v_active_call.id;
  END IF;

  -- Check calls table if present
  BEGIN
    SELECT id, status INTO v_active_call
    FROM public.calls
    WHERE campaign_id = p_campaign_id
      AND status IN ('queued', 'ringing', 'in_progress')
      AND ended_at IS NULL
    LIMIT 1;

    IF v_active_call.id IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot delete campaign while active call is in progress (Call ID: %). Please wait for all calls to conclude.', v_active_call.id;
    END IF;
  EXCEPTION WHEN undefined_table THEN
    -- Table calls does not exist in this environment, continue
    NULL;
  END;

  -- 3. CRITICAL SAFEGUARD: Check for active dispatch claims
  SELECT id INTO v_active_enrollment
  FROM public.campaign_enrollments
  WHERE campaign_id = p_campaign_id
    AND state = 'calling'
    AND claimed_at > NOW() - INTERVAL '5 minutes'
  LIMIT 1;

  IF v_active_enrollment.id IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot delete campaign while a lead is actively being dispatched (Enrollment ID: %).', v_active_enrollment.id;
  END IF;

  -- 4. Safely cancel pending campaign dispatches and retries
  UPDATE public.campaign_enrollments
  SET
    state = 'cancelled',
    next_attempt_at = NULL,
    claimed_by = NULL,
    claimed_at = NULL,
    updated_at = NOW()
  WHERE campaign_id = p_campaign_id
    AND state IN ('queued', 'calling');
  GET DIAGNOSTICS v_cancelled_enrollments = ROW_COUNT;

  -- 5. Cancel pending callbacks
  UPDATE public.callbacks
  SET status = 'cancelled', updated_at = NOW()
  WHERE campaign_id = p_campaign_id
    AND status = 'pending';
  GET DIAGNOSTICS v_cancelled_callbacks = ROW_COUNT;

  -- 6. Cancel unsent queued email jobs
  UPDATE public.email_jobs
  SET status = 'cancelled', updated_at = NOW()
  WHERE campaign_id = p_campaign_id
    AND status IN ('queued', 'draft');
  GET DIAGNOSTICS v_cancelled_email_jobs = ROW_COUNT;

  -- 7. Cancel unsent queued email messages (NEVER modify accepted or delivered emails)
  UPDATE public.email_messages
  SET status = 'cancelled', updated_at = NOW()
  WHERE campaign_id = p_campaign_id
    AND status IN ('queued', 'sending');
  GET DIAGNOSTICS v_cancelled_email_messages = ROW_COUNT;

  -- 8. Disassociate completed records to preserve compliance, audio, and audit history
  UPDATE public.call_sessions
  SET campaign_id = NULL
  WHERE campaign_id = p_campaign_id;

  BEGIN
    UPDATE public.calls
    SET campaign_id = NULL
    WHERE campaign_id = p_campaign_id;
  EXCEPTION WHEN undefined_table THEN NULL;
  END;

  UPDATE public.email_jobs
  SET campaign_id = NULL
  WHERE campaign_id = p_campaign_id;

  UPDATE public.email_messages
  SET campaign_id = NULL
  WHERE campaign_id = p_campaign_id;

  UPDATE public.callbacks
  SET campaign_id = NULL
  WHERE campaign_id = p_campaign_id;

  -- 9. Handle Archive vs Permanent Deletion
  IF p_permanent THEN
    -- Delete campaign-specific enrollments, events, and templates
    DELETE FROM public.campaign_enrollments WHERE campaign_id = p_campaign_id;
    
    BEGIN
      DELETE FROM public.campaign_events WHERE campaign_id = p_campaign_id;
    EXCEPTION WHEN undefined_table THEN NULL;
    END;

    BEGIN
      DELETE FROM public.email_templates WHERE campaign_id = p_campaign_id;
    EXCEPTION WHEN undefined_table THEN NULL;
    END;

    -- Physical row deletion from public.campaigns
    DELETE FROM public.campaigns WHERE id = p_campaign_id AND organization_id = p_org_id;

    v_result := jsonb_build_object(
      'action', 'deleted_permanently',
      'campaign_id', p_campaign_id,
      'campaign_name', v_campaign.name,
      'cancelled_enrollments', v_cancelled_enrollments,
      'cancelled_callbacks', v_cancelled_callbacks,
      'cancelled_email_jobs', v_cancelled_email_jobs,
      'cancelled_email_messages', v_cancelled_email_messages,
      'retained_calls', true,
      'retained_leads', true,
      'retained_audit_logs', true
    );
  ELSE
    -- Safe Archive (Tombstone state with full audit retention)
    UPDATE public.campaigns
    SET
      status = 'archived',
      deleted_at = NOW(),
      updated_at = NOW()
    WHERE id = p_campaign_id AND organization_id = p_org_id;

    v_result := jsonb_build_object(
      'action', 'archived',
      'campaign_id', p_campaign_id,
      'campaign_name', v_campaign.name,
      'cancelled_enrollments', v_cancelled_enrollments,
      'cancelled_callbacks', v_cancelled_callbacks,
      'cancelled_email_jobs', v_cancelled_email_jobs,
      'cancelled_email_messages', v_cancelled_email_messages,
      'retained_calls', true,
      'retained_leads', true,
      'retained_audit_logs', true
    );
  END IF;

  RETURN v_result;
END;
$$;

-- 5. Campaign Restore RPC
CREATE OR REPLACE FUNCTION public.restore_archived_campaign(
  p_campaign_id UUID,
  p_org_id UUID,
  p_target_status TEXT DEFAULT 'draft'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_campaign RECORD;
  v_status_to_set public.campaign_status := 'draft';
BEGIN
  SELECT * INTO v_campaign
  FROM public.campaigns
  WHERE id = p_campaign_id AND organization_id = p_org_id
  FOR UPDATE;

  IF v_campaign.id IS NULL THEN
    RAISE EXCEPTION 'Campaign % not found in organization %', p_campaign_id, p_org_id;
  END IF;

  IF v_campaign.status <> 'archived' AND v_campaign.deleted_at IS NULL THEN
    RAISE EXCEPTION 'Campaign % is not archived (current status: %)', p_campaign_id, v_campaign.status;
  END IF;

  IF p_target_status = 'ready' THEN
    v_status_to_set := 'ready';
  ELSE
    v_status_to_set := 'draft';
  END IF;

  UPDATE public.campaigns
  SET
    status = v_status_to_set,
    deleted_at = NULL,
    updated_at = NOW()
  WHERE id = p_campaign_id AND organization_id = p_org_id;

  RETURN jsonb_build_object(
    'action', 'restored',
    'campaign_id', p_campaign_id,
    'status', v_status_to_set
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_campaign_with_safeguards(UUID, UUID, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.restore_archived_campaign(UUID, UUID, TEXT) TO authenticated, service_role;
