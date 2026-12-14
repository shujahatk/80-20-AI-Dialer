-- =============================================================================
-- RM DIALER — ACCOUNT-WIDE CALL CONCURRENCY LOCK & LIVE CAPACITY MANAGEMENT
-- Migration: 20261214000003_account_call_concurrency_capacity.sql
--
-- Guarantees:
-- 1. Shared database-backed account-wide concurrency lock across all campaigns.
-- 2. Atomic slot acquisition via pg_advisory_xact_lock prevents race conditions
--    and over-dispatch when multiple campaigns or workers tick simultaneously.
-- 3. Never counts queued calls as active calls; never counts ringing calls as connected.
-- 4. Safe automatic release on call end/failure and stale lease recovery.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.call_concurrency_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  campaign_id UUID REFERENCES public.campaigns(id) ON DELETE SET NULL,
  enrollment_id UUID REFERENCES public.campaign_enrollments(id) ON DELETE SET NULL,
  call_session_id UUID REFERENCES public.call_sessions(id) ON DELETE SET NULL,
  provider_call_id TEXT,
  worker_id TEXT,
  state TEXT NOT NULL DEFAULT 'reserved'
    CHECK (state IN ('reserved', 'dialing', 'ringing', 'connected', 'released', 'expired')),
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '10 minutes'),
  released_at TIMESTAMPTZ,
  release_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_call_concurrency_slots_org_active
  ON public.call_concurrency_slots (organization_id, state, expires_at)
  WHERE released_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_call_concurrency_slots_campaign_active
  ON public.call_concurrency_slots (campaign_id, state)
  WHERE released_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_call_concurrency_slots_call_session
  ON public.call_concurrency_slots (call_session_id)
  WHERE call_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_call_concurrency_slots_provider_call
  ON public.call_concurrency_slots (provider_call_id)
  WHERE provider_call_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_call_concurrency_slots_enrollment_active
  ON public.call_concurrency_slots (enrollment_id)
  WHERE enrollment_id IS NOT NULL AND released_at IS NULL;

ALTER TABLE public.call_concurrency_slots ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'call_concurrency_slots'
      AND policyname = 'call_concurrency_slots_org_read'
  ) THEN
    CREATE POLICY call_concurrency_slots_org_read
      ON public.call_concurrency_slots
      FOR SELECT
      USING (
        organization_id IN (
          SELECT organization_id FROM public.organization_memberships WHERE user_id = auth.uid()
        )
      );
  END IF;
END $$;

-- =============================================================================
-- 1. Reclaim stale / terminal concurrency slots safely
-- =============================================================================
CREATE OR REPLACE FUNCTION public.reclaim_stale_call_concurrency_slots(
  p_organization_id UUID DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reclaimed_terminal INTEGER := 0;
  v_reclaimed_expired INTEGER := 0;
BEGIN
  -- Release slots whose linked call_session has already ended or reached a terminal state
  UPDATE public.call_concurrency_slots s
  SET
    state = 'released',
    released_at = now(),
    release_reason = COALESCE(s.release_reason, 'reconciled_terminal_call'),
    updated_at = now()
  FROM public.call_sessions cs
  WHERE s.released_at IS NULL
    AND (p_organization_id IS NULL OR s.organization_id = p_organization_id)
    AND (
      (s.call_session_id IS NOT NULL AND cs.id = s.call_session_id)
      OR (s.provider_call_id IS NOT NULL AND cs.retell_call_id = s.provider_call_id)
    )
    AND (
      cs.ended_at IS NOT NULL
      OR cs.status IN ('completed', 'failed', 'no_answer', 'busy', 'cancelled', 'voicemail', 'rejected', 'ended')
    );
  GET DIAGNOSTICS v_reclaimed_terminal = ROW_COUNT;

  -- Expire orphaned or timed-out leases whose TTL has passed
  UPDATE public.call_concurrency_slots s
  SET
    state = 'expired',
    released_at = now(),
    release_reason = COALESCE(s.release_reason, 'stale_lease_expired'),
    updated_at = now()
  WHERE s.released_at IS NULL
    AND (p_organization_id IS NULL OR s.organization_id = p_organization_id)
    AND s.expires_at < now();
  GET DIAGNOSTICS v_reclaimed_expired = ROW_COUNT;

  RETURN COALESCE(v_reclaimed_terminal, 0) + COALESCE(v_reclaimed_expired, 0);
END;
$$;

-- =============================================================================
-- 2. Atomically acquire an account-wide + per-campaign call concurrency slot
-- =============================================================================
CREATE OR REPLACE FUNCTION public.acquire_call_concurrency_slot(
  p_organization_id UUID,
  p_campaign_id UUID DEFAULT NULL,
  p_enrollment_id UUID DEFAULT NULL,
  p_worker_id TEXT DEFAULT 'scheduler',
  p_max_account_concurrency INTEGER DEFAULT 10,
  p_max_campaign_concurrency INTEGER DEFAULT 10,
  p_lease_ttl_seconds INTEGER DEFAULT 600
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_limit INTEGER;
  v_campaign_limit INTEGER;
  v_account_active INTEGER := 0;
  v_campaign_active INTEGER := 0;
  v_slot_id UUID;
  v_existing_enrollment_slot UUID;
  v_ttl_seconds INTEGER;
BEGIN
  IF p_organization_id IS NULL THEN
    RETURN jsonb_build_object(
      'acquired', false,
      'reason', 'missing_organization_id'
    );
  END IF;

  -- Serialize concurrent slot acquisitions for this organization across all campaigns/workers
  PERFORM pg_advisory_xact_lock(hashtext('rm_call_concurrency:' || p_organization_id::text));

  -- Always reclaim finished or expired leases before checking capacity
  PERFORM public.reclaim_stale_call_concurrency_slots(p_organization_id);

  v_account_limit := GREATEST(1, COALESCE(p_max_account_concurrency, 1));
  v_campaign_limit := LEAST(v_account_limit, GREATEST(1, COALESCE(p_max_campaign_concurrency, v_account_limit)));
  v_ttl_seconds := GREATEST(60, LEAST(1800, COALESCE(p_lease_ttl_seconds, 600)));

  -- Prevent duplicate active slot for the same campaign enrollment
  IF p_enrollment_id IS NOT NULL THEN
    SELECT id INTO v_existing_enrollment_slot
    FROM public.call_concurrency_slots
    WHERE enrollment_id = p_enrollment_id
      AND released_at IS NULL
      AND expires_at > now()
    LIMIT 1;

    IF v_existing_enrollment_slot IS NOT NULL THEN
      RETURN jsonb_build_object(
        'acquired', false,
        'reason', 'enrollment_already_active',
        'existing_slot_id', v_existing_enrollment_slot
      );
    END IF;
  END IF;

  -- Count total account-wide active calls (active leases UNION active live call_sessions).
  -- Explicitly EXCLUDES 'queued' calls so queued leads never consume active slots.
  WITH active_entries AS (
    SELECT COALESCE('cs:' || call_session_id::text, 'slot:' || id::text) AS k, campaign_id
    FROM public.call_concurrency_slots
    WHERE organization_id = p_organization_id
      AND released_at IS NULL
      AND expires_at > now()
      AND state IN ('reserved', 'dialing', 'ringing', 'connected')
    UNION
    SELECT 'cs:' || id::text AS k, campaign_id
    FROM public.call_sessions
    WHERE organization_id = p_organization_id
      AND ended_at IS NULL
      AND status IN ('initiated', 'registered', 'dialing', 'ringing', 'in_progress', 'answered', 'ai_active')
      AND created_at > now() - interval '30 minutes'
  )
  SELECT
    COUNT(*)::INTEGER,
    COUNT(*) FILTER (WHERE p_campaign_id IS NOT NULL AND campaign_id = p_campaign_id)::INTEGER
  INTO v_account_active, v_campaign_active
  FROM active_entries;

  IF v_account_active >= v_account_limit THEN
    RETURN jsonb_build_object(
      'acquired', false,
      'reason', 'account_concurrency_limit_reached',
      'account_active', v_account_active,
      'account_limit', v_account_limit,
      'available_slots', 0,
      'campaign_active', v_campaign_active,
      'campaign_limit', v_campaign_limit
    );
  END IF;

  IF p_campaign_id IS NOT NULL AND v_campaign_active >= v_campaign_limit THEN
    RETURN jsonb_build_object(
      'acquired', false,
      'reason', 'campaign_concurrency_limit_reached',
      'account_active', v_account_active,
      'account_limit', v_account_limit,
      'available_slots', GREATEST(0, v_account_limit - v_account_active),
      'campaign_active', v_campaign_active,
      'campaign_limit', v_campaign_limit
    );
  END IF;

  INSERT INTO public.call_concurrency_slots (
    organization_id,
    campaign_id,
    enrollment_id,
    worker_id,
    state,
    acquired_at,
    expires_at,
    created_at,
    updated_at
  )
  VALUES (
    p_organization_id,
    p_campaign_id,
    p_enrollment_id,
    COALESCE(p_worker_id, 'scheduler'),
    'reserved',
    now(),
    now() + make_interval(secs => v_ttl_seconds),
    now(),
    now()
  )
  RETURNING id INTO v_slot_id;

  RETURN jsonb_build_object(
    'acquired', true,
    'slot_id', v_slot_id,
    'account_active', v_account_active + 1,
    'account_limit', v_account_limit,
    'available_slots', GREATEST(0, v_account_limit - (v_account_active + 1)),
    'campaign_active', v_campaign_active + 1,
    'campaign_limit', v_campaign_limit
  );
END;
$$;

-- =============================================================================
-- 3. Attach created call_session & provider_call_id to an acquired slot
-- =============================================================================
CREATE OR REPLACE FUNCTION public.attach_call_to_concurrency_slot(
  p_slot_id UUID,
  p_call_session_id UUID,
  p_provider_call_id TEXT DEFAULT NULL,
  p_state TEXT DEFAULT 'dialing'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_safe_state TEXT;
BEGIN
  IF p_slot_id IS NULL THEN
    RETURN FALSE;
  END IF;

  v_safe_state := CASE
    WHEN p_state IN ('reserved', 'dialing', 'ringing', 'connected') THEN p_state
    ELSE 'dialing'
  END;

  UPDATE public.call_concurrency_slots
  SET
    call_session_id = COALESCE(p_call_session_id, call_session_id),
    provider_call_id = COALESCE(p_provider_call_id, provider_call_id),
    state = v_safe_state,
    expires_at = GREATEST(expires_at, now() + interval '15 minutes'),
    updated_at = now()
  WHERE id = p_slot_id
    AND released_at IS NULL;

  RETURN FOUND;
END;
$$;

-- =============================================================================
-- 4. Release concurrency slot immediately on call end / failure / disconnect
-- =============================================================================
CREATE OR REPLACE FUNCTION public.release_call_concurrency_slot(
  p_organization_id UUID,
  p_slot_id UUID DEFAULT NULL,
  p_call_session_id UUID DEFAULT NULL,
  p_provider_call_id TEXT DEFAULT NULL,
  p_enrollment_id UUID DEFAULT NULL,
  p_reason TEXT DEFAULT 'call_ended'
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_released INTEGER := 0;
BEGIN
  IF p_slot_id IS NULL AND p_call_session_id IS NULL AND p_provider_call_id IS NULL AND p_enrollment_id IS NULL THEN
    RETURN 0;
  END IF;

  UPDATE public.call_concurrency_slots
  SET
    state = 'released',
    released_at = now(),
    release_reason = COALESCE(p_reason, 'call_ended'),
    updated_at = now()
  WHERE organization_id = p_organization_id
    AND released_at IS NULL
    AND (
      (p_slot_id IS NOT NULL AND id = p_slot_id)
      OR (p_call_session_id IS NOT NULL AND call_session_id = p_call_session_id)
      OR (p_provider_call_id IS NOT NULL AND provider_call_id = p_provider_call_id)
      OR (p_enrollment_id IS NOT NULL AND enrollment_id = p_enrollment_id)
    );

  GET DIAGNOSTICS v_released = ROW_COUNT;
  RETURN COALESCE(v_released, 0);
END;
$$;

GRANT EXECUTE ON FUNCTION public.reclaim_stale_call_concurrency_slots(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.acquire_call_concurrency_slot(UUID, UUID, UUID, TEXT, INTEGER, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.attach_call_to_concurrency_slot(UUID, UUID, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_call_concurrency_slot(UUID, UUID, UUID, TEXT, UUID, TEXT) TO service_role;
