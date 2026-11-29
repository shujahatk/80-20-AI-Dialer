-- Migration: Add missing UPDATE policy for campaign_enrollments and DELETE policy for leads
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies 
    WHERE tablename = 'campaign_enrollments' AND policyname = 'enrollments_update'
  ) THEN
    CREATE POLICY enrollments_update ON public.campaign_enrollments
      FOR UPDATE TO authenticated
      USING (private.has_permission(organization_id, 'campaigns.write'))
      WITH CHECK (private.has_permission(organization_id, 'campaigns.write'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies 
    WHERE tablename = 'leads' AND policyname = 'leads_delete'
  ) THEN
    CREATE POLICY leads_delete ON public.leads
      FOR DELETE TO authenticated
      USING (private.has_permission(organization_id, 'leads.write'));
  END IF;
END $$;
