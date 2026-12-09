-- ============================================================================
-- RM CRM — Manual Dialpad, Permanent Manual Call History, Webhook Reliability
-- & Individual Lead Creation Schema Upgrade (Additive & Idempotent)
-- ============================================================================

-- 1. Extend public.call_sessions with manual call history, ringing telemetry,
--    Claude analysis status, extracted data, qualification status, and updated_at.
ALTER TABLE public.call_sessions
  ADD COLUMN IF NOT EXISTS call_type text NOT NULL DEFAULT 'campaign',
  ADD COLUMN IF NOT EXISTS ringing_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS ringing_duration_seconds integer,
  ADD COLUMN IF NOT EXISTS ai_analysis_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS ai_analysis_error text,
  ADD COLUMN IF NOT EXISTS extracted_data jsonb,
  ADD COLUMN IF NOT EXISTS qualification_status text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Add CHECK constraints safely if not already present
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'call_sessions_call_type_check'
  ) THEN
    ALTER TABLE public.call_sessions
      ADD CONSTRAINT call_sessions_call_type_check
      CHECK (call_type IN ('manual_outbound', 'campaign', 'inbound'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'call_sessions_ringing_duration_check'
  ) THEN
    ALTER TABLE public.call_sessions
      ADD CONSTRAINT call_sessions_ringing_duration_check
      CHECK (ringing_duration_seconds IS NULL OR ringing_duration_seconds >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'call_sessions_ai_analysis_status_check'
  ) THEN
    ALTER TABLE public.call_sessions
      ADD CONSTRAINT call_sessions_ai_analysis_status_check
      CHECK (ai_analysis_status IN ('pending', 'queued', 'processing', 'completed', 'failed', 'skipped'));
  END IF;
END $$;

-- Update guard_call_session BEFORE backfilling call_type:
-- Allows postgres/service_role migrations & webhooks, allows linking a newly created lead
-- onto an unlinked manual call (old.lead_id IS NULL -> new.lead_id IS NOT NULL) without
-- altering status/provider/identity, and preserves all existing campaign & provider status protections.
CREATE OR REPLACE FUNCTION private.guard_call_session()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if current_user in ('postgres', 'supabase_admin', 'service_role')
     or coalesce(auth.jwt() ->> 'role', '') = 'service_role' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status is distinct from 'registered' or new.retell_call_id is not null then
      raise exception 'A requested call starts as registered';
    end if;
    return new;
  end if;

  if new.organization_id is distinct from old.organization_id
     or new.created_by is distinct from old.created_by then
    raise exception 'Call identity cannot change';
  end if;

  -- Allow linking an unlinked manual call (lead_id was NULL) to a verified lead UUID
  if old.lead_id is null
     and new.lead_id is not null
     and new.status is not distinct from old.status
     and new.retell_call_id is not distinct from old.retell_call_id
     and new.disconnection_reason is not distinct from old.disconnection_reason then
    return new;
  end if;

  if new.lead_id is distinct from old.lead_id then
    raise exception 'Call identity cannot change';
  end if;

  -- Allow dissociating campaign_id to NULL during safe campaign archive/deletion
  -- without modifying call status, provider ID, or disconnection reason.
  if old.campaign_id is not null
     and new.campaign_id is null
     and new.status is not distinct from old.status
     and new.retell_call_id is not distinct from old.retell_call_id
     and new.disconnection_reason is not distinct from old.disconnection_reason then
    return new;
  end if;

  if old.retell_call_id is null and new.retell_call_id is not null and new.status = 'registered' then
    return new;
  end if;

  if old.retell_call_id is null and new.retell_call_id is null and new.status in ('registered', 'error') then
    return new;
  end if;

  raise exception 'Call status is updated from verified provider events';
end;
$function$;

-- Backfill call_type for existing standalone calls (campaign_id IS NULL) without touching call status
UPDATE public.call_sessions
SET call_type = 'manual_outbound'
WHERE campaign_id IS NULL AND direction = 'outbound' AND call_type = 'campaign';

-- Keep updated_at current on call_sessions updates
DROP TRIGGER IF EXISTS call_sessions_updated ON public.call_sessions;
CREATE TRIGGER call_sessions_updated
  BEFORE UPDATE ON public.call_sessions
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

-- Indexes for fast Manual Call History search, filtering, and idempotency
CREATE INDEX IF NOT EXISTS idx_call_sessions_org_type_created
  ON public.call_sessions (organization_id, call_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_sessions_org_creator_created
  ON public.call_sessions (organization_id, created_by, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_sessions_org_to_number
  ON public.call_sessions (organization_id, to_number);

CREATE INDEX IF NOT EXISTS idx_call_sessions_org_status_created
  ON public.call_sessions (organization_id, status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_call_sessions_org_idempotency
  ON public.call_sessions (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Update calls_select RLS policy so operators can always view their own unlinked manual calls
DROP POLICY IF EXISTS calls_select ON public.call_sessions;
CREATE POLICY calls_select ON public.call_sessions
  FOR SELECT
  USING (
    private.has_permission(organization_id, 'calls.read'::text)
    AND (
      private.has_permission(organization_id, 'analytics.read'::text)
      OR private.has_permission(organization_id, 'leads.read_all'::text)
      OR created_by = (SELECT auth.uid() AS uid)
      OR lead_id IN (
        SELECT leads.id
        FROM public.leads
        WHERE leads.assigned_to = (SELECT auth.uid() AS uid)
          AND leads.deleted_at IS NULL
      )
    )
  );

-- 2. Extend public.webhook_events for durable processing status & strict idempotency
ALTER TABLE public.webhook_events
  ADD COLUMN IF NOT EXISTS processing_status text NOT NULL DEFAULT 'received',
  ADD COLUMN IF NOT EXISTS processing_error text,
  ADD COLUMN IF NOT EXISTS processed_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS uq_webhook_events_source_external_id
  ON public.webhook_events (source, external_id)
  WHERE external_id IS NOT NULL;

-- 3. Extend public.leads for full individual lead fields (country, material categories, polymers, source)
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS material_categories text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS polymer_types text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual_entry';
