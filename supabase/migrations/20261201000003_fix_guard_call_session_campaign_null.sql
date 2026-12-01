-- =============================================================================
-- RM AI DIALER — ALLOW SAFE CAMPAIGN DISSOCIATION ON CALL_SESSIONS
-- Migration: 20261201000003_fix_guard_call_session_campaign_null.sql
-- =============================================================================

CREATE OR REPLACE FUNCTION private.guard_call_session()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
begin
  if coalesce(auth.jwt() ->> 'role', '') = 'service_role' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status is distinct from 'registered' or new.retell_call_id is not null then
      raise exception 'A requested call starts as registered';
    end if;
    return new;
  end if;

  if new.organization_id is distinct from old.organization_id
     or new.lead_id is distinct from old.lead_id
     or new.created_by is distinct from old.created_by then
    raise exception 'Call identity cannot change';
  end if;

  -- Allow dissociating campaign_id to NULL during safe campaign archive/deletion
  -- without modifying call status, provider ID, or disconnection reason.
  if old.campaign_id is not null
     and new.campaign_id is null
     and new.status is not distinct from old.status
     and new.retell_call_id is not distinct from old.retell_call_id
     and new.disconnection_reason is not distinct from old.disconnection_reason then
    return new;
  end if;

  if old.retell_call_id is null and new.retell_call_id is not null and new.status = 'registered' then
    return new;
  end if;

  if old.retell_call_id is null and new.retell_call_id is null and new.status in ('registered', 'error') then
    return new;
  end if;

  raise exception 'Call status is updated from verified provider events';
end;
$function$;
