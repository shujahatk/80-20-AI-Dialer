-- =============================================================================
-- RM AI DIALER — STANDARDIZE LEAD FIELDS & CAMPAIGN DISPATCH TELEMETRY
-- Migration: 20261202000001_standardize_leads_and_campaign_telemetry.sql
-- =============================================================================

-- 1. Standardize Lead Fields (First Name, Last Name, Title, Company, Website, City, State)
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS first_name TEXT;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS last_name TEXT;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS website TEXT;
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS state TEXT;

-- Non-destructive backfill of first_name / last_name from existing name where NULL
UPDATE public.leads
SET
  first_name = COALESCE(NULLIF(BTRIM(first_name), ''), SPLIT_PART(BTRIM(name), ' ', 1)),
  last_name = COALESCE(
    NULLIF(BTRIM(last_name), ''),
    NULLIF(BTRIM(SUBSTRING(BTRIM(name) FROM POSITION(' ' IN BTRIM(name)) + 1)), '')
  )
WHERE name IS NOT NULL
  AND (first_name IS NULL OR last_name IS NULL)
  AND POSITION(' ' IN BTRIM(name)) > 0;

UPDATE public.leads
SET first_name = COALESCE(NULLIF(BTRIM(first_name), ''), BTRIM(name))
WHERE name IS NOT NULL AND first_name IS NULL;

-- 2. Add last_error to campaign_enrollments for real-time campaign monitoring
ALTER TABLE public.campaign_enrollments ADD COLUMN IF NOT EXISTS last_error TEXT;
