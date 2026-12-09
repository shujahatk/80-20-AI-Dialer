-- RM Group Master Campaign Automation Upgrade:
-- Safely widen email_messages status check constraint to support full Resend delivery lifecycle
-- (delivery_delayed, complained, failed, retry) and add additive tracking metadata columns.
-- Strictly additive and idempotent; preserves all existing leads, campaigns, calls, and email records.

BEGIN;

ALTER TABLE public.email_messages
  DROP CONSTRAINT IF EXISTS email_messages_status_check;

ALTER TABLE public.email_messages
  ADD CONSTRAINT email_messages_status_check
  CHECK (
    status = ANY (
      ARRAY[
        'queued'::text,
        'sending'::text,
        'accepted'::text,
        'delivered'::text,
        'delivery_delayed'::text,
        'bounced'::text,
        'complained'::text,
        'failed'::text,
        'not_delivered'::text,
        'retry'::text,
        'cancelled'::text
      ]
    )
  );

ALTER TABLE public.email_messages
  ADD COLUMN IF NOT EXISTS template_version text,
  ADD COLUMN IF NOT EXISTS triggering_outcome text,
  ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_audit_logs_org_entity_created
  ON public.audit_logs USING btree (organization_id, entity, entity_id, created_at DESC);

COMMIT;
