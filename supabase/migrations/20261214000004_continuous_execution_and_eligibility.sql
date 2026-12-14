-- =============================================================================
-- RM DIALER — CONTINUOUS CAMPAIGN EXECUTION, DESTINATION COMPLIANCE & AUDIT
-- Migration: 20261214000004_continuous_execution_and_eligibility.sql
--
-- 1. Adds persistent Working Hours & Continuous Execution columns to organization_settings.
-- 2. Adds timezone & eligibility audit fields to call_sessions and campaign_enrollments.
-- 3. Repairs the live organization_settings row where calling_enabled was false and
--    block_weekends/09:00-17:00 prevented continuous campaign execution.
-- =============================================================================

ALTER TABLE public.organization_settings
  ADD COLUMN IF NOT EXISTS continuous_execution BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS enforce_destination_compliance BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS enforce_manual_calling_hours BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.campaign_enrollments
  ADD COLUMN IF NOT EXISTS resolved_timezone TEXT,
  ADD COLUMN IF NOT EXISTS eligibility_reason TEXT,
  ADD COLUMN IF NOT EXISTS eligibility_checked_at TIMESTAMPTZ;

ALTER TABLE public.call_sessions
  ADD COLUMN IF NOT EXISTS resolved_timezone TEXT,
  ADD COLUMN IF NOT EXISTS eligibility_decision JSONB;

-- Enable continuous execution with legal destination compliance on existing organization_settings rows
-- while setting retry gap = 60m and max attempts = 3.
UPDATE public.organization_settings
SET
  calling_enabled = true,
  continuous_execution = true,
  enforce_destination_compliance = true,
  block_weekends = false,
  calling_days = ARRAY[1, 2, 3, 4, 5, 6, 7],
  calling_hour_start = '09:00:00',
  calling_hour_end = '18:00:00',
  retry_cooldown_minutes = 60,
  max_lifetime_attempts = 3,
  updated_at = now()
WHERE calling_enabled = false OR continuous_execution IS DISTINCT FROM true;
