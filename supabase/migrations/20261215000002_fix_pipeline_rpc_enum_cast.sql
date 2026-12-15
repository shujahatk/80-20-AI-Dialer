-- =============================================================================
-- RM DIALER — FIX ENUM TEXT CAST IN get_dashboard_lead_pipeline_counts RPC
-- Migration: 20261215000002_fix_pipeline_rpc_enum_cast.sql
-- Casts leads.status (lead_status enum) and leads.qualification to TEXT before upper/lower.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.get_dashboard_lead_pipeline_counts(
  p_organization_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total INTEGER := 0;
  v_new INTEGER := 0;
  v_contacted INTEGER := 0;
  v_engaged INTEGER := 0;
  v_tech_eval INTEGER := 0;
  v_comm_disc INTEGER := 0;
  v_dnc INTEGER := 0;
BEGIN
  SELECT
    COUNT(*)::INTEGER,
    COUNT(*) FILTER (WHERE COALESCE(do_not_call, false) = true)::INTEGER,
    COUNT(*) FILTER (WHERE COALESCE(do_not_call, false) = false AND upper(COALESCE(status::text, 'NEW')) = 'COMMERCIAL_DISCUSSION')::INTEGER,
    COUNT(*) FILTER (
      WHERE COALESCE(do_not_call, false) = false
        AND upper(COALESCE(status::text, 'NEW')) <> 'COMMERCIAL_DISCUSSION'
        AND (upper(COALESCE(status::text, 'NEW')) = 'TECHNICAL_EVALUATION' OR lower(COALESCE(qualification::text, '')) = 'qualified')
    )::INTEGER,
    COUNT(*) FILTER (
      WHERE COALESCE(do_not_call, false) = false
        AND upper(COALESCE(status::text, 'NEW')) = 'ENGAGED'
        AND lower(COALESCE(qualification::text, '')) <> 'qualified'
    )::INTEGER,
    COUNT(*) FILTER (
      WHERE COALESCE(do_not_call, false) = false
        AND upper(COALESCE(status::text, 'NEW')) NOT IN ('COMMERCIAL_DISCUSSION','TECHNICAL_EVALUATION','ENGAGED')
        AND lower(COALESCE(qualification::text, '')) <> 'qualified'
        AND (upper(COALESCE(status::text, 'NEW')) = 'CONTACTED' OR COALESCE(attempts_count, 0) > 0)
    )::INTEGER
  INTO v_total, v_dnc, v_comm_disc, v_tech_eval, v_engaged, v_contacted
  FROM public.leads
  WHERE organization_id = p_organization_id
    AND deleted_at IS NULL;

  v_new := GREATEST(0, v_total - v_dnc - v_comm_disc - v_tech_eval - v_engaged - v_contacted);

  RETURN jsonb_build_object(
    'totalLeads', COALESCE(v_total, 0),
    'newLeads', COALESCE(v_new, 0),
    'contactedLeads', COALESCE(v_contacted, 0),
    'engagedLeads', COALESCE(v_engaged, 0),
    'techEvalLeads', COALESCE(v_tech_eval, 0),
    'commDiscussionLeads', COALESCE(v_comm_disc, 0),
    'dncLeads', COALESCE(v_dnc, 0)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_dashboard_lead_pipeline_counts(UUID) TO service_role, authenticated;
