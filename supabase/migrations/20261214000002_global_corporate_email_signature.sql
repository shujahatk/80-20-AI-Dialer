-- ============================================================================
-- RM DIALER — GLOBAL CORPORATE EMAIL SIGNATURE SETTINGS
-- Safe, additive, reversible migration. Default state: Enabled.
-- ============================================================================

ALTER TABLE public.email_automation_settings
  ADD COLUMN IF NOT EXISTS corporate_signature_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS corporate_signature_config JSONB NOT NULL DEFAULT '{}'::jsonb;
