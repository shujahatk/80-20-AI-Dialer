-- =============================================================================
-- RM AI DIALER: Telephony State Machine & Authoritative Connected Timer
-- Migration: 20261129000001_add_connected_at_to_call_sessions.sql
-- Description:
-- 1. Adds connected_at column to call_sessions table for authoritative connected timer tracking.
-- 2. Backfills connected_at for historical connected calls.
-- =============================================================================

ALTER TABLE public.call_sessions
ADD COLUMN IF NOT EXISTS connected_at TIMESTAMPTZ;

-- Backfill connected_at by disabling user triggers during migration
ALTER TABLE public.call_sessions DISABLE TRIGGER USER;
UPDATE public.call_sessions
SET connected_at = started_at
WHERE connected_at IS NULL
  AND started_at IS NOT NULL
  AND duration_seconds > 0;
ALTER TABLE public.call_sessions ENABLE TRIGGER USER;
