-- RM Additional Master Features (Sections 20, 21, 22, 23):
-- 1. public.supplier_email_replies (inbound supplier reply tracking, threading, AI classification, unmatched queue)
-- 2. public.material_opportunity_scores (evidence-based 100-point scoring + historical snapshots + manual overrides)
-- 3. public.opportunity_scoring_configs (admin-configurable dimension weights per organization)
-- Strictly additive, idempotent, preserves all existing tables and production data.

BEGIN;

-- =========================================================================
-- 1. SUPPLIER EMAIL REPLIES (Inbound Threading & Intelligence)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.supplier_email_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  lead_id uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  campaign_id uuid REFERENCES public.campaigns(id) ON DELETE SET NULL,
  outbound_message_id uuid REFERENCES public.email_messages(id) ON DELETE SET NULL,
  provider text NOT NULL DEFAULT 'resend',
  provider_message_id text NOT NULL,
  thread_id text,
  message_id_header text,
  in_reply_to text,
  references_header text[] NOT NULL DEFAULT '{}'::text[],
  from_email text NOT NULL,
  from_name text,
  to_email text NOT NULL,
  subject text NOT NULL DEFAULT '',
  text_body text NOT NULL DEFAULT '',
  html_body text,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  match_status text NOT NULL DEFAULT 'matched'
    CHECK (match_status IN ('matched', 'unmatched', 'manually_assigned')),
  match_reason text,
  reply_status text NOT NULL DEFAULT 'new'
    CHECK (reply_status IN ('new', 'read', 'awaiting_response', 'resolved')),
  classification text NOT NULL DEFAULT 'UNKNOWN'
    CHECK (
      classification IN (
        'INTERESTED',
        'STOCKLIST_PROVIDED',
        'OFFER_RECEIVED',
        'PRICE_NEGOTIATION',
        'TECHNICAL_INFORMATION',
        'REQUEST_FOR_INFORMATION',
        'REFERRED_TO_ANOTHER_CONTACT',
        'NOT_INTERESTED',
        'OUT_OF_OFFICE',
        'AUTOMATED_REPLY',
        'UNSUBSCRIBE',
        'UNKNOWN'
      )
    ),
  ai_summary text,
  extracted_material jsonb NOT NULL DEFAULT '{}'::jsonb,
  suggested_next_action text,
  ai_confidence numeric(4, 3),
  received_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT supplier_email_replies_org_provider_msg_unique UNIQUE (organization_id, provider_message_id)
);

CREATE INDEX IF NOT EXISTS idx_supplier_replies_org_lead_received
  ON public.supplier_email_replies (organization_id, lead_id, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_supplier_replies_org_campaign_received
  ON public.supplier_email_replies (organization_id, campaign_id, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_supplier_replies_org_match_status
  ON public.supplier_email_replies (organization_id, match_status, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_supplier_replies_org_from_email
  ON public.supplier_email_replies (organization_id, lower(from_email));

CREATE INDEX IF NOT EXISTS idx_supplier_replies_thread_id
  ON public.supplier_email_replies (organization_id, thread_id)
  WHERE thread_id IS NOT NULL;

ALTER TABLE public.supplier_email_replies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS service_role_supplier_email_replies ON public.supplier_email_replies;
CREATE POLICY service_role_supplier_email_replies ON public.supplier_email_replies
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS authenticated_supplier_replies_select ON public.supplier_email_replies;
CREATE POLICY authenticated_supplier_replies_select ON public.supplier_email_replies
  FOR SELECT TO authenticated
  USING (
    private.has_permission(organization_id, 'leads.read_all'::text)
    OR private.has_permission(organization_id, 'campaigns.read'::text)
  );

DROP POLICY IF EXISTS authenticated_supplier_replies_write ON public.supplier_email_replies;
CREATE POLICY authenticated_supplier_replies_write ON public.supplier_email_replies
  FOR ALL TO authenticated
  USING (
    private.has_permission(organization_id, 'leads.write'::text)
    OR private.has_permission(organization_id, 'campaigns.write'::text)
  )
  WITH CHECK (
    private.has_permission(organization_id, 'leads.write'::text)
    OR private.has_permission(organization_id, 'campaigns.write'::text)
  );

-- =========================================================================
-- 2. MATERIAL OPPORTUNITY SCORES (Current + Historical Snapshots)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.material_opportunity_scores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  campaign_id uuid REFERENCES public.campaigns(id) ON DELETE SET NULL,
  total_score integer NOT NULL CHECK (total_score >= 0 AND total_score <= 100),
  category text NOT NULL CHECK (
    category IN ('HIGH_PRIORITY', 'STRONG_OPPORTUNITY', 'NEEDS_EVALUATION', 'LOW_INFORMATION')
  ),
  dimensions jsonb NOT NULL DEFAULT '{}'::jsonb,
  weights_used jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_summary jsonb NOT NULL DEFAULT '[]'::jsonb,
  missing_information jsonb NOT NULL DEFAULT '[]'::jsonb,
  recommended_next_action text,
  trigger_source text NOT NULL DEFAULT 'call_analysis',
  is_manual_override boolean NOT NULL DEFAULT false,
  override_by uuid,
  override_reason text,
  is_current boolean NOT NULL DEFAULT true,
  scored_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_opportunity_scores_org_lead_time
  ON public.material_opportunity_scores (organization_id, lead_id, scored_at DESC);

CREATE INDEX IF NOT EXISTS idx_opportunity_scores_org_current_score
  ON public.material_opportunity_scores (organization_id, total_score DESC)
  WHERE is_current = true;

CREATE INDEX IF NOT EXISTS idx_opportunity_scores_org_campaign_current
  ON public.material_opportunity_scores (organization_id, campaign_id)
  WHERE is_current = true;

ALTER TABLE public.material_opportunity_scores ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS service_role_opportunity_scores ON public.material_opportunity_scores;
CREATE POLICY service_role_opportunity_scores ON public.material_opportunity_scores
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS authenticated_opportunity_scores_select ON public.material_opportunity_scores;
CREATE POLICY authenticated_opportunity_scores_select ON public.material_opportunity_scores
  FOR SELECT TO authenticated
  USING (
    private.has_permission(organization_id, 'leads.read_all'::text)
    OR private.has_permission(organization_id, 'campaigns.read'::text)
  );

DROP POLICY IF EXISTS authenticated_opportunity_scores_write ON public.material_opportunity_scores;
CREATE POLICY authenticated_opportunity_scores_write ON public.material_opportunity_scores
  FOR ALL TO authenticated
  USING (
    private.has_permission(organization_id, 'leads.write'::text)
    OR private.has_permission(organization_id, 'campaigns.write'::text)
  )
  WITH CHECK (
    private.has_permission(organization_id, 'leads.write'::text)
    OR private.has_permission(organization_id, 'campaigns.write'::text)
  );

-- =========================================================================
-- 3. OPPORTUNITY SCORING CONFIGS (Admin-Configurable 100-Point Weights)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.opportunity_scoring_configs (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  weights jsonb NOT NULL DEFAULT '{
    "material_relevance": 25,
    "available_quantity": 20,
    "technical_completeness": 15,
    "price_competitiveness": 15,
    "supplier_readiness": 10,
    "contact_reliability": 10,
    "supporting_documents": 5
  }'::jsonb,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.opportunity_scoring_configs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS service_role_opportunity_scoring_configs ON public.opportunity_scoring_configs;
CREATE POLICY service_role_opportunity_scoring_configs ON public.opportunity_scoring_configs
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS authenticated_opportunity_scoring_configs_select ON public.opportunity_scoring_configs;
CREATE POLICY authenticated_opportunity_scoring_configs_select ON public.opportunity_scoring_configs
  FOR SELECT TO authenticated
  USING (
    private.has_permission(organization_id, 'campaigns.read'::text)
    OR private.has_permission(organization_id, 'leads.read_all'::text)
  );

DROP POLICY IF EXISTS authenticated_opportunity_scoring_configs_write ON public.opportunity_scoring_configs;
CREATE POLICY authenticated_opportunity_scoring_configs_write ON public.opportunity_scoring_configs
  FOR ALL TO authenticated
  USING (private.has_permission(organization_id, 'campaigns.write'::text))
  WITH CHECK (private.has_permission(organization_id, 'campaigns.write'::text));

COMMIT;
