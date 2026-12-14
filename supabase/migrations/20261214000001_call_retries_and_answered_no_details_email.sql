-- ============================================================================
-- RM DIALER — TWO CALL RETRIES (MAX 3 ATTEMPTS) & ANSWERED_NO_DETAILS EMAIL
-- Safe, additive, reversible migration preserving all existing production data.
-- ============================================================================

-- 1. Campaigns: explicit retry & answered_no_details email automation columns
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS auto_retry_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS max_retries INTEGER NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS answered_no_details_email_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS answered_no_details_template_id UUID REFERENCES public.email_templates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS answered_no_details_subject TEXT;

-- 2. Campaign Enrollments: retry status, idempotency key & automation event tracking
ALTER TABLE public.campaign_enrollments
  ADD COLUMN IF NOT EXISTS retry_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS last_attempt_idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS email_automation_event_id TEXT;

CREATE INDEX IF NOT EXISTS idx_campaign_enrollments_retry_status
  ON public.campaign_enrollments (campaign_id, state, retry_status, next_attempt_at);

-- 3. Email Messages: automation_event_id tracking, answered_no_details category & strict once-per-campaign-lead index
ALTER TABLE public.email_messages
  ADD COLUMN IF NOT EXISTS automation_event_id TEXT;

ALTER TABLE public.email_messages
  DROP CONSTRAINT IF EXISTS email_messages_category_check;

ALTER TABLE public.email_messages
  ADD CONSTRAINT email_messages_category_check
  CHECK (
    category = ANY (
      ARRAY[
        'qualification_follow_up'::text,
        'requested_information'::text,
        'general_follow_up'::text,
        'email_campaign'::text,
        'combined_follow_up'::text,
        'answered_no_details'::text,
        'test_email'::text,
        'manual_send'::text
      ]
    )
  );

-- Database-level idempotency: at most ONE active/sent answered_no_details email per (org, campaign, lead)
-- Failed/bounced emails are excluded so controlled recovery remains possible.
CREATE UNIQUE INDEX IF NOT EXISTS uq_email_messages_answered_no_details_once
  ON public.email_messages (organization_id, campaign_id, lead_id)
  WHERE category = 'answered_no_details'
    AND campaign_id IS NOT NULL
    AND lead_id IS NOT NULL
    AND status IN ('queued', 'sending', 'accepted', 'delivered');

CREATE INDEX IF NOT EXISTS idx_email_messages_automation_event_id
  ON public.email_messages (automation_event_id)
  WHERE automation_event_id IS NOT NULL;
