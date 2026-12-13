-- Widen email_messages.category check constraint to support standalone email campaigns,
-- combined post-call emails, manual sends, and authorized production test emails.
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
        'test_email'::text,
        'manual_send'::text
      ]
    )
  );
