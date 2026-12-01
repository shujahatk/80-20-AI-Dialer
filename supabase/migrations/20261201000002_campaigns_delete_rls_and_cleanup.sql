-- =============================================================================
-- RM AI DIALER — CAMPAIGNS DELETE RLS POLICY
-- Migration: 20261201000002_campaigns_delete_rls_and_cleanup.sql
-- =============================================================================

-- Ensure authenticated users with campaigns.write permission can delete campaigns
-- (prevents silent 0-row deletes if fallback path runs outside SECURITY DEFINER RPC)
DROP POLICY IF EXISTS "campaigns_delete" ON public.campaigns;
CREATE POLICY "campaigns_delete"
  ON public.campaigns
  FOR DELETE
  TO authenticated
  USING (private.has_permission(organization_id, 'campaigns.write'::text));
