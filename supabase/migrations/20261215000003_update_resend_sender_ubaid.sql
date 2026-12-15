-- =============================================================================
-- RM DIALER — GLOBAL RESEND SENDER & REPLY-TO STANDARDIZATION
-- Migration: 20261215000003_update_resend_sender_ubaid.sql
--
-- Standardizes global sender identity to:
--   From Name:  RM Group
--   From Email: ubaid@rmrg.be (verified Resend domain: rmrg.be)
--   Reply-To:   ubaid@rmrg.be
-- Preserves existing corporate signature and legal disclaimer intact.
-- =============================================================================

UPDATE public.email_automation_settings
SET
  sender_name = 'RM Group',
  sender_email = 'ubaid@rmrg.be',
  reply_to_email = 'ubaid@rmrg.be',
  sender_domain_verified = true,
  updated_at = now();

UPDATE public.campaigns
SET
  email_sender_name = 'RM Group',
  email_sender_address = 'ubaid@rmrg.be',
  email_reply_to = 'ubaid@rmrg.be',
  updated_at = now()
WHERE deleted_at IS NULL
  AND (
    email_sender_address IS NULL
    OR lower(trim(email_sender_address)) IN ('sales@rmrg.be', 'support@rmrg.be')
    OR email_reply_to IS NULL
    OR lower(trim(email_reply_to)) IN ('sales@rmrg.be', 'support@rmrg.be')
  );
