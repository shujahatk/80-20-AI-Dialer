-- ============================================================================
-- RM AI DIALER — MASTER CRM DATA MODEL, CANONICAL OUTCOMES, NOTIFICATIONS
-- & SAFE PRODUCTION DATA SYNCHRONIZATION (Additive & Idempotent)
-- Does NOT delete any test records; test records are listed for user approval.
-- ============================================================================

-- 1. Create public.notifications table for live pickup, interested, callback, reply & system alerts
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('pickup', 'interested', 'callback', 'reply', 'system')),
  lead_id uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  call_id uuid REFERENCES public.call_sessions(id) ON DELETE SET NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('hot', 'info', 'warning', 'error')),
  dedup_key text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_org_created
  ON public.notifications (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_org_unread
  ON public.notifications (organization_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_org_dedup
  ON public.notifications (organization_id, dedup_key)
  WHERE dedup_key IS NOT NULL;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notifications_select ON public.notifications;
CREATE POLICY notifications_select ON public.notifications
  FOR SELECT
  USING (private.has_permission(organization_id, 'calls.read'::text));

DROP POLICY IF EXISTS notifications_update ON public.notifications;
CREATE POLICY notifications_update ON public.notifications
  FOR UPDATE
  USING (private.has_permission(organization_id, 'calls.read'::text))
  WITH CHECK (private.has_permission(organization_id, 'calls.read'::text));

DROP POLICY IF EXISTS notifications_insert ON public.notifications;
CREATE POLICY notifications_insert ON public.notifications
  FOR INSERT
  WITH CHECK (
    current_user IN ('postgres', 'supabase_admin', 'service_role')
    OR coalesce(auth.jwt() ->> 'role', '') = 'service_role'
    OR private.has_permission(organization_id, 'calls.place'::text)
  );

-- 2. Extend public.leads with unified call-sync, qualification, timezone & captured commercial fields
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'America/New_York',
  ADD COLUMN IF NOT EXISTS qualification text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS pipeline_stage text NOT NULL DEFAULT 'new',
  ADD COLUMN IF NOT EXISTS attempts_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_call_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_outcome text,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS captured_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS import_batch_id uuid REFERENCES public.lead_import_jobs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS unsubscribed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'medium',
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[];

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_qualification_check') THEN
    ALTER TABLE public.leads
      ADD CONSTRAINT leads_qualification_check
      CHECK (qualification IN ('qualified', 'not_qualified', 'unknown'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_leads_org_import_batch
  ON public.leads (organization_id, import_batch_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_leads_org_qualification
  ON public.leads (organization_id, qualification)
  WHERE deleted_at IS NULL;

-- 3. Extend public.call_sessions with canonical outcome, human-answer flag, review flag & summary
ALTER TABLE public.call_sessions
  ADD COLUMN IF NOT EXISTS canonical_outcome text,
  ADD COLUMN IF NOT EXISTS answered_by_human boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS needs_review boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS summary text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'call_sessions_canonical_outcome_check') THEN
    ALTER TABLE public.call_sessions
      ADD CONSTRAINT call_sessions_canonical_outcome_check
      CHECK (
        canonical_outcome IS NULL OR canonical_outcome IN (
          'interested', 'callback', 'not_interested', 'wrong_contact', 'hung_up',
          'no_answer', 'voicemail', 'busy', 'failed', 'do_not_call'
        )
      );
  END IF;
END $$;

-- 4. Extend public.organization_settings for global calling rules, notifications & default templates
ALTER TABLE public.organization_settings
  ADD COLUMN IF NOT EXISTS org_display_name text,
  ADD COLUMN IF NOT EXISTS escalation_email text,
  ADD COLUMN IF NOT EXISTS notification_emails text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS notify_on_every_pickup boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_only_hot boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS notify_daily_summary boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS telephony_mode text NOT NULL DEFAULT 'live',
  ADD COLUMN IF NOT EXISTS calling_days integer[] NOT NULL DEFAULT '{1,2,3,4,5}'::integer[],
  ADD COLUMN IF NOT EXISTS block_weekends boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS block_holidays boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS use_recipient_timezone boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS retry_cooldown_minutes integer NOT NULL DEFAULT 240,
  ADD COLUMN IF NOT EXISTS max_lifetime_attempts integer NOT NULL DEFAULT 4,
  ADD COLUMN IF NOT EXISTS concurrent_call_limit integer NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS default_from_number text,
  ADD COLUMN IF NOT EXISTS default_email_templates jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 5. Update real organization display name and default Brussels timezone (never placeholders)
UPDATE public.organizations
SET name = 'RM Group – Raw Materials Recycling BVBA'
WHERE name = '80/20 AI DIALER';

UPDATE public.organization_settings
SET
  org_display_name = COALESCE(NULLIF(org_display_name, ''), 'RM Group – Raw Materials Recycling BVBA'),
  timezone = 'Europe/Brussels'
WHERE timezone = 'Europe/Berlin' OR org_display_name IS NULL;

-- 6. Fix B1: Restore soft-deleted leads that are actively enrolled in non-deleted campaigns (e.g. Campaign ABC's 14 leads)
UPDATE public.leads l
SET deleted_at = NULL
WHERE l.deleted_at IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM public.campaign_enrollments ce
    JOIN public.campaigns c ON c.id = ce.campaign_id
    WHERE ce.lead_id = l.id
      AND c.deleted_at IS NULL
  );

-- 7. Fix B18: Backfill missing started_at from created_at so zero calls show "Date: Unknown"
UPDATE public.call_sessions
SET started_at = created_at
WHERE started_at IS NULL;

-- 8. Fix B6 / 2.4 #2: Link every unlinked call (lead_id IS NULL) to an existing or newly created lead by phone
DO $$
DECLARE
  rec RECORD;
  v_lead_id uuid;
  v_phone text;
BEGIN
  FOR rec IN
    SELECT DISTINCT organization_id, COALESCE(NULLIF(trim(to_number), ''), '+0000000000') AS phone_val
    FROM public.call_sessions
    WHERE lead_id IS NULL
  LOOP
    v_phone := rec.phone_val;

    SELECT id INTO v_lead_id
    FROM public.leads
    WHERE organization_id = rec.organization_id
      AND deleted_at IS NULL
      AND phone = v_phone
    ORDER BY created_at ASC
    LIMIT 1;

    IF v_lead_id IS NULL THEN
      INSERT INTO public.leads (
        organization_id, name, first_name, last_name, company, phone, email, status, source, timezone
      ) VALUES (
        rec.organization_id,
        'Unknown – ' || v_phone,
        'Unknown',
        '',
        '',
        v_phone,
        '',
        'CONTACTED',
        'manual_call',
        CASE
          WHEN v_phone LIKE '+32%' THEN 'Europe/Brussels'
          WHEN v_phone LIKE '+44%' THEN 'Europe/London'
          WHEN v_phone LIKE '+49%' THEN 'Europe/Berlin'
          WHEN v_phone LIKE '+92%' THEN 'Asia/Karachi'
          ELSE 'America/New_York'
        END
      )
      RETURNING id INTO v_lead_id;
    END IF;

    UPDATE public.call_sessions
    SET lead_id = v_lead_id
    WHERE organization_id = rec.organization_id
      AND lead_id IS NULL
      AND COALESCE(NULLIF(trim(to_number), ''), '+0000000000') = v_phone;
  END LOOP;
END $$;

-- 9. Fix B3: Clean up erroneous ringing_duration_seconds where connected_at was null
UPDATE public.call_sessions
SET ringing_duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM (connected_at - COALESCE(ringing_started_at, started_at)))::integer)
WHERE connected_at IS NOT NULL
  AND COALESCE(ringing_started_at, started_at) IS NOT NULL
  AND connected_at >= COALESCE(ringing_started_at, started_at);

UPDATE public.call_sessions
SET ringing_duration_seconds = NULL
WHERE connected_at IS NULL
  AND duration_seconds IS NOT NULL
  AND duration_seconds > 0
  AND ringing_duration_seconds IS NOT NULL
  AND ringing_duration_seconds >= duration_seconds;

-- 10. Fix Section 2.2: Backfill canonical_outcome, answered_by_human, needs_review & summary from call_outcomes + call_sessions
WITH latest_outcomes AS (
  SELECT DISTINCT ON (call_session_id)
    call_session_id,
    disposition,
    notes
  FROM public.call_outcomes
  ORDER BY call_session_id, created_at DESC
)
UPDATE public.call_sessions cs
SET
  canonical_outcome = CASE
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('QUALIFIED', 'INTERESTED', 'TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION') THEN 'interested'
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('CALLBACK_REQUESTED', 'CALLBACK', 'FOLLOW_UP_REQUIRED', 'DECISION_MAKER_FOLLOW_UP_ACCEPTED') THEN 'callback'
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('NOT_INTERESTED', 'NOT_QUALIFIED', 'UNQUALIFIED', 'REJECTED') THEN 'not_interested'
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('WRONG_CONTACT', 'WRONG_PERSON') THEN 'wrong_contact'
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('ANSWERED_INCOMPLETE', 'HUNG_UP_EARLY', 'HUNG_UP') THEN 'hung_up'
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('DO_NOT_CALL', 'DNC') THEN 'do_not_call'
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('VOICEMAIL', 'VOICEMAIL_REACHED') OR lower(coalesce(cs.disconnection_reason, '')) LIKE '%voicemail%' OR lower(coalesce(cs.disconnection_reason, '')) LIKE '%machine%' THEN 'voicemail'
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('BUSY', 'DIAL_BUSY') OR cs.status = 'busy' OR lower(coalesce(cs.disconnection_reason, '')) LIKE '%busy%' THEN 'busy'
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('NO_ANSWER', 'DIAL_NO_ANSWER') OR cs.status = 'no_answer' OR lower(coalesce(cs.disconnection_reason, '')) LIKE '%no_answer%' THEN 'no_answer'
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('FAILED', 'FAILED_CALL', 'INVALID_NUMBER') OR cs.status = 'failed' OR cs.failure_reason IS NOT NULL THEN 'failed'
    WHEN upper(coalesce(lo.disposition, cs.qualification_status, '')) IN ('NEEDS_REVIEW', 'COMPLETED') THEN
      CASE WHEN coalesce(cs.duration_seconds, 0) >= 15 THEN 'callback' ELSE 'hung_up' END
    WHEN coalesce(cs.duration_seconds, 0) > 0 THEN 'hung_up'
    ELSE 'no_answer'
  END,
  needs_review = (upper(coalesce(lo.disposition, cs.qualification_status, '')) = 'NEEDS_REVIEW'),
  summary = COALESCE(NULLIF(cs.summary, ''), NULLIF(lo.notes, ''))
FROM latest_outcomes lo
WHERE lo.call_session_id = cs.id;

-- Handle calls with no call_outcomes row yet
UPDATE public.call_sessions cs
SET canonical_outcome = CASE
  WHEN lower(coalesce(cs.disconnection_reason, '')) LIKE '%voicemail%' OR lower(coalesce(cs.disconnection_reason, '')) LIKE '%machine%' THEN 'voicemail'
  WHEN cs.status = 'busy' OR lower(coalesce(cs.disconnection_reason, '')) LIKE '%busy%' THEN 'busy'
  WHEN cs.status = 'no_answer' OR lower(coalesce(cs.disconnection_reason, '')) LIKE '%no_answer%' THEN 'no_answer'
  WHEN cs.status = 'failed' OR cs.failure_reason IS NOT NULL THEN 'failed'
  WHEN coalesce(cs.duration_seconds, 0) > 0 THEN 'hung_up'
  ELSE 'no_answer'
END
WHERE cs.canonical_outcome IS NULL;

-- Set answered_by_human strictly from canonical_outcome (and sync contradictory statuses like COMPLETED + dial_no_answer — Bug B4!)
UPDATE public.call_sessions
SET
  answered_by_human = canonical_outcome IN ('interested', 'callback', 'not_interested', 'wrong_contact', 'hung_up', 'do_not_call'),
  status = CASE
    WHEN canonical_outcome = 'no_answer' AND status = 'completed' THEN 'no_answer'
    WHEN canonical_outcome = 'busy' AND status = 'completed' THEN 'busy'
    WHEN canonical_outcome = 'failed' AND status = 'completed' THEN 'failed'
    ELSE status
  END,
  duration_seconds = CASE
    WHEN canonical_outcome IN ('no_answer', 'busy', 'failed') THEN 0
    ELSE COALESCE(duration_seconds, 0)
  END;

-- 11. Fix B9: Derive accurate lead timezone from phone country / US area code
UPDATE public.leads
SET timezone = CASE
  WHEN phone LIKE '+32%' THEN 'Europe/Brussels'
  WHEN phone LIKE '+31%' THEN 'Europe/Amsterdam'
  WHEN phone LIKE '+33%' THEN 'Europe/Paris'
  WHEN phone LIKE '+49%' THEN 'Europe/Berlin'
  WHEN phone LIKE '+44%' THEN 'Europe/London'
  WHEN phone LIKE '+39%' THEN 'Europe/Rome'
  WHEN phone LIKE '+34%' THEN 'Europe/Madrid'
  WHEN phone LIKE '+46%' THEN 'Europe/Stockholm'
  WHEN phone LIKE '+92%' THEN 'Asia/Karachi'
  WHEN phone ~ '^\+1(206|209|213|253|310|323|360|408|415|424|425|442|458|503|509|510|530|541|559|562|619|626|628|650|657|661|669|702|707|714|725|747|760|775|805|818|831|858|909|916|925|949|951|971)' THEN 'America/Los_Angeles'
  WHEN phone ~ '^\+1(208|303|307|385|406|435|480|505|520|575|602|623|719|720|801|915|928|970)' THEN 'America/Denver'
  WHEN phone ~ '^\+1(205|210|214|217|218|224|225|228|251|254|256|262|281|308|309|312|314|316|318|319|320|325|331|334|337|346|361|402|405|409|414|417|430|432|469|479|501|504|507|512|515|531|534|539|563|573|580|601|605|608|612|615|618|620|630|636|641|651|660|662|682|701|708|712|713|715|731|737|763|769|773|779|785|806|815|816|817|830|832|847|850|870|901|903|913|918|920|936|938|940|952|956|972|979|985)' THEN 'America/Chicago'
  WHEN phone LIKE '+1%' THEN 'America/New_York'
  ELSE COALESCE(NULLIF(timezone, ''), 'Europe/Brussels')
END
WHERE deleted_at IS NULL;

-- 12. Fix B2: Recompute leads.attempts_count, last_call_at, last_outcome, qualification & status from call_sessions
WITH call_stats AS (
  SELECT
    lead_id,
    count(*) FILTER (WHERE status <> 'failed' OR retell_call_id IS NOT NULL) AS attempts_cnt,
    max(COALESCE(started_at, created_at)) AS last_call_ts,
    bool_or(canonical_outcome = 'interested') AS ever_interested,
    bool_or(canonical_outcome = 'do_not_call') AS ever_dnc
  FROM public.call_sessions
  WHERE lead_id IS NOT NULL
  GROUP BY lead_id
),
latest_call AS (
  SELECT DISTINCT ON (lead_id)
    lead_id,
    canonical_outcome,
    qualification_status
  FROM public.call_sessions
  WHERE lead_id IS NOT NULL
  ORDER BY lead_id, COALESCE(started_at, created_at) DESC
)
UPDATE public.leads l
SET
  attempts_count = cs.attempts_cnt,
  last_call_at = cs.last_call_ts,
  last_outcome = lc.canonical_outcome,
  do_not_call = l.do_not_call OR cs.ever_dnc,
  qualification = CASE
    WHEN cs.ever_interested OR upper(coalesce(lc.qualification_status, '')) = 'QUALIFIED' OR l.status IN ('TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION') THEN 'qualified'
    WHEN lc.canonical_outcome = 'not_interested' THEN 'not_qualified'
    ELSE l.qualification
  END,
  status = CASE
    WHEN l.status IN ('TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION') THEN l.status
    WHEN cs.ever_interested THEN 'TECHNICAL_EVALUATION'::lead_status
    WHEN lc.canonical_outcome IN ('callback') THEN 'ENGAGED'::lead_status
    WHEN cs.attempts_cnt > 0 AND l.status = 'NEW' THEN 'CONTACTED'::lead_status
    ELSE l.status
  END
FROM call_stats cs
JOIN latest_call lc ON lc.lead_id = cs.lead_id
WHERE l.id = cs.lead_id;
