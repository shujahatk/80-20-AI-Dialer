-- =============================================================================
-- RM DIALER — COMPLETE CAMPAIGN MANAGEMENT, EMAIL TEMPLATES, RESEND CAMPAIGN
-- ENGINE & COMBINED CALLING + EMAIL AUTOMATION RULES
-- Strictly additive & idempotent. Preserves all existing production records.
-- =============================================================================

-- 1. Extend public.email_templates with active flag, category, description, created_by & RLS
ALTER TABLE public.email_templates
  ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Allow standalone org-wide templates (campaign_id IS NULL) to coexist cleanly
CREATE INDEX IF NOT EXISTS idx_email_templates_org_active
  ON public.email_templates (organization_id, is_active, is_default);

DROP POLICY IF EXISTS "org_members_email_templates_select" ON public.email_templates;
CREATE POLICY "org_members_email_templates_select"
  ON public.email_templates FOR SELECT TO authenticated
  USING (organization_id IN (SELECT organization_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "org_members_email_templates_write" ON public.email_templates;
CREATE POLICY "org_members_email_templates_write"
  ON public.email_templates FOR ALL TO authenticated
  USING (organization_id IN (SELECT organization_id FROM public.profiles WHERE id = auth.uid()))
  WITH CHECK (organization_id IN (SELECT organization_id FROM public.profiles WHERE id = auth.uid()));

-- 2. Extend public.email_automation_settings for full Email Sender Settings
ALTER TABLE public.email_automation_settings
  ADD COLUMN IF NOT EXISTS sender_email TEXT,
  ADD COLUMN IF NOT EXISTS reply_to_email TEXT,
  ADD COLUMN IF NOT EXISTS default_subject TEXT DEFAULT 'Material Sourcing Inquiry — RM Group',
  ADD COLUMN IF NOT EXISTS default_template_id UUID REFERENCES public.email_templates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS company_signature TEXT DEFAULT E'Kind regards,\nRM Group (Raw Materials Recycling BVBA)';

-- 3. Extend public.campaigns with campaign_type ('calling' | 'email' | 'combined'),
--    email sender/template fields, email execution status, and outcome automation rules
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS campaign_type TEXT NOT NULL DEFAULT 'calling',
  ADD COLUMN IF NOT EXISTS email_template_id UUID REFERENCES public.email_templates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS email_sender_name TEXT,
  ADD COLUMN IF NOT EXISTS email_sender_address TEXT,
  ADD COLUMN IF NOT EXISTS email_reply_to TEXT,
  ADD COLUMN IF NOT EXISTS email_campaign_status TEXT NOT NULL DEFAULT 'idle',
  ADD COLUMN IF NOT EXISTS automation_rules JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'campaigns_campaign_type_check'
  ) THEN
    ALTER TABLE public.campaigns
      ADD CONSTRAINT campaigns_campaign_type_check
      CHECK (campaign_type IN ('calling', 'email', 'combined'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_campaigns_org_type_status
  ON public.campaigns (organization_id, campaign_type, status, created_at DESC);

-- 4. Extend public.campaign_enrollments so calling status and email status are tracked independently per lead
ALTER TABLE public.campaign_enrollments
  ADD COLUMN IF NOT EXISTS email_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS email_message_id UUID,
  ADD COLUMN IF NOT EXISTS email_resend_id TEXT,
  ADD COLUMN IF NOT EXISTS email_subject TEXT,
  ADD COLUMN IF NOT EXISTS email_template_id UUID REFERENCES public.email_templates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS email_queued_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_opened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_clicked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_bounced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_complained_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS email_next_attempt_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_last_error TEXT;

CREATE INDEX IF NOT EXISTS idx_campaign_enrollments_email_queue
  ON public.campaign_enrollments (organization_id, campaign_id, email_status, email_next_attempt_at);

-- 5. Extend public.email_messages with open/click/complaint timestamps, sender_name, template_name
ALTER TABLE public.email_messages
  ADD COLUMN IF NOT EXISTS opened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS clicked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS complained_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sender_name TEXT,
  ADD COLUMN IF NOT EXISTS template_name TEXT;

-- Ensure email_messages.call_session_id and email_jobs.call_id allow NULL for standalone Email Campaigns
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'email_messages' AND column_name = 'call_session_id' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.email_messages ALTER COLUMN call_session_id DROP NOT NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'email_messages' AND column_name = 'job_id' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.email_messages ALTER COLUMN job_id DROP NOT NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'email_jobs' AND column_name = 'call_id' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.email_jobs ALTER COLUMN call_id DROP NOT NULL;
  END IF;
END $$;

-- Unique idempotency constraint per (organization_id, campaign_id, lead_id, category) on email_messages
-- so standalone email campaigns can NEVER send duplicate emails to the same lead in the same campaign
CREATE UNIQUE INDEX IF NOT EXISTS uq_email_messages_campaign_lead_category
  ON public.email_messages (organization_id, campaign_id, lead_id, category)
  WHERE campaign_id IS NOT NULL AND lead_id IS NOT NULL AND category = 'email_campaign';

CREATE INDEX IF NOT EXISTS idx_email_messages_resend_id
  ON public.email_messages (resend_id)
  WHERE resend_id IS NOT NULL;
