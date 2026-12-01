-- =============================================================================
-- RM AI DIALER — SYSTEM PERFORMANCE INDEXES, AGGREGATION RPCs & BULK SAFEGUARDS
-- Migration: 20261201000001_performance_indexes_and_bulk_safeguards.sql
-- =============================================================================

-- 1. High-impact Composite & Partial Indexes for Production Query Patterns
CREATE INDEX IF NOT EXISTS idx_leads_org_active_created
  ON public.leads (organization_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_leads_org_active_dnc
  ON public.leads (organization_id, do_not_call)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_campaigns_org_created
  ON public.campaigns (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_campaigns_org_status_created
  ON public.campaigns (organization_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_sessions_org_started
  ON public.call_sessions (organization_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_sessions_lead_created
  ON public.call_sessions (lead_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_sessions_campaign_active
  ON public.call_sessions (campaign_id, status)
  WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_campaign_enrollments_camp_state
  ON public.campaign_enrollments (campaign_id, state);

CREATE INDEX IF NOT EXISTS idx_campaign_enrollments_org_lead_state
  ON public.campaign_enrollments (organization_id, lead_id, state);

CREATE INDEX IF NOT EXISTS idx_email_messages_org_created
  ON public.email_messages (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_messages_lead_created
  ON public.email_messages (lead_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_jobs_lead_created
  ON public.email_jobs (lead_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_jobs_camp_status
  ON public.email_jobs (campaign_id, status);

CREATE INDEX IF NOT EXISTS idx_callbacks_camp_status
  ON public.callbacks (campaign_id, status);

-- 2. Single-Round-Trip Lead Metrics Aggregation RPC
CREATE OR REPLACE FUNCTION public.get_lead_metrics(p_org_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT jsonb_build_object(
    'totalLeads', COUNT(*) FILTER (WHERE deleted_at IS NULL),
    'contacted', COUNT(*) FILTER (
      WHERE deleted_at IS NULL
        AND status IN ('CONTACTED', 'ENGAGED', 'TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION')
    ),
    'qualified', COUNT(*) FILTER (
      WHERE deleted_at IS NULL
        AND status IN ('TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION')
    ),
    'dncRestricted', COUNT(*) FILTER (
      WHERE deleted_at IS NULL
        AND do_not_call = TRUE
    )
  )
  FROM public.leads
  WHERE organization_id = p_org_id;
$$;

GRANT EXECUTE ON FUNCTION public.get_lead_metrics(UUID) TO authenticated, service_role;

-- 3. Single-Round-Trip Batch Campaign Progress RPC (eliminates 1+4N N+1 queries)
CREATE OR REPLACE FUNCTION public.get_campaigns_progress_batch(
  p_campaign_ids UUID[],
  p_org_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF p_campaign_ids IS NULL OR array_length(p_campaign_ids, 1) IS NULL THEN
    RETURN '{}'::jsonb;
  END IF;

  WITH camp_ids AS (
    SELECT c.id AS campaign_id
    FROM public.campaigns c
    WHERE c.organization_id = p_org_id
      AND c.id = ANY(p_campaign_ids)
  ),
  enroll_agg AS (
    SELECT
      e.campaign_id,
      COUNT(*)::int AS total_leads,
      COUNT(*) FILTER (WHERE e.state IN ('completed', 'dnc', 'abandoned'))::int AS processed_leads,
      COUNT(*) FILTER (WHERE e.state = 'queued' AND COALESCE(e.attempt_count, 0) > 0)::int AS pending_retries
    FROM public.campaign_enrollments e
    JOIN camp_ids ci ON ci.campaign_id = e.campaign_id
    GROUP BY e.campaign_id
  ),
  call_agg AS (
    SELECT
      cs.campaign_id,
      COUNT(DISTINCT cs.lead_id) FILTER (WHERE cs.lead_id IS NOT NULL)::int AS attempted_leads,
      COUNT(*) FILTER (WHERE cs.status IN ('completed', 'in_progress'))::int AS connected,
      COUNT(*) FILTER (WHERE cs.status = 'completed')::int AS completed,
      COUNT(*) FILTER (WHERE cs.status IN ('failed', 'busy', 'no_answer'))::int AS failed,
      COUNT(*) FILTER (WHERE UPPER(COALESCE(co.disposition, '')) = 'QUALIFIED')::int AS qualified,
      COUNT(*) FILTER (WHERE UPPER(COALESCE(co.disposition, '')) IN ('NOT_QUALIFIED', 'NOT_INTERESTED', 'REJECTED'))::int AS unqualified,
      COUNT(*) FILTER (WHERE UPPER(COALESCE(co.disposition, '')) IN ('CALLBACK_REQUESTED', 'CALLBACK'))::int AS callbacks,
      COUNT(*) FILTER (WHERE UPPER(COALESCE(co.disposition, '')) IN ('DO_NOT_CALL', 'DNC'))::int AS dnc
    FROM public.call_sessions cs
    JOIN camp_ids ci ON ci.campaign_id = cs.campaign_id
    LEFT JOIN LATERAL (
      SELECT o.disposition
      FROM public.call_outcomes o
      WHERE o.call_session_id = cs.id
      ORDER BY o.created_at DESC
      LIMIT 1
    ) co ON TRUE
    GROUP BY cs.campaign_id
  ),
  email_agg AS (
    SELECT
      em.campaign_id,
      COUNT(*) FILTER (WHERE em.status IN ('accepted', 'delivered', 'sending', 'bounced'))::int AS emails_sent,
      COUNT(*) FILTER (WHERE em.status IN ('delivered', 'accepted'))::int AS emails_delivered,
      COUNT(*) FILTER (WHERE em.status IN ('bounced', 'failed'))::int AS emails_bounced
    FROM public.email_messages em
    JOIN camp_ids ci ON ci.campaign_id = em.campaign_id
    GROUP BY em.campaign_id
  )
  SELECT COALESCE(
    jsonb_object_agg(
      ci.campaign_id::text,
      jsonb_build_object(
        'totalLeads', COALESCE(ea.total_leads, 0),
        'attempted', GREATEST(COALESCE(ca.attempted_leads, 0), COALESCE(ea.processed_leads, 0) + COALESCE(ea.pending_retries, 0)),
        'remaining', GREATEST(0, COALESCE(ea.total_leads, 0) - COALESCE(ea.processed_leads, 0)),
        'connected', COALESCE(ca.connected, 0),
        'qualified', COALESCE(ca.qualified, 0),
        'appointments', COALESCE(ca.qualified, 0),
        'callbacks', COALESCE(ca.callbacks, 0),
        'dnc', COALESCE(ca.dnc, 0),
        'failed', COALESCE(ca.failed, 0),
        'completed', GREATEST(COALESCE(ca.completed, 0), COALESCE(ea.processed_leads, 0)),
        'progressPercent', CASE
          WHEN COALESCE(ea.total_leads, 0) > 0
            THEN LEAST(100, ROUND((GREATEST(COALESCE(ca.completed, 0), COALESCE(ea.processed_leads, 0))::numeric / ea.total_leads::numeric) * 100)::int)
          ELSE 0
        END,
        'unqualified', COALESCE(ca.unqualified, 0),
        'pendingRetries', COALESCE(ea.pending_retries, 0),
        'emailsSent', COALESCE(ma.emails_sent, 0),
        'emailsDelivered', COALESCE(ma.emails_delivered, 0),
        'emailsBounced', COALESCE(ma.emails_bounced, 0)
      )
    ),
    '{}'::jsonb
  ) INTO v_result
  FROM camp_ids ci
  LEFT JOIN enroll_agg ea ON ea.campaign_id = ci.campaign_id
  LEFT JOIN call_agg ca ON ca.campaign_id = ci.campaign_id
  LEFT JOIN email_agg ma ON ma.campaign_id = ci.campaign_id;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_campaigns_progress_batch(UUID[], UUID) TO authenticated, service_role;

-- 4. Single-Round-Trip Dashboard Analytics Aggregation RPC
CREATE OR REPLACE FUNCTION public.get_dashboard_analytics(
  p_org_id UUID,
  p_start TIMESTAMPTZ,
  p_end TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
AS $$
DECLARE
  v_lead_stats RECORD;
  v_call_stats RECORD;
  v_outcome_stats RECORD;
  v_callbacks_pending INT := 0;
  v_active_campaigns INT := 0;
  v_total_enrollments INT := 0;
  v_completed_enrollments INT := 0;
  v_campaigns_summary JSONB := '[]'::jsonb;
  v_conversion_rate NUMERIC := 0;
BEGIN
  -- 1. Leads distribution
  SELECT
    COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS total_leads,
    COUNT(*) FILTER (WHERE deleted_at IS NULL AND COALESCE(do_not_call, FALSE) = TRUE)::int AS dnc_leads,
    COUNT(*) FILTER (WHERE deleted_at IS NULL AND COALESCE(do_not_call, FALSE) = FALSE AND UPPER(COALESCE(status::text, 'NEW')) = 'NEW')::int AS new_leads,
    COUNT(*) FILTER (WHERE deleted_at IS NULL AND COALESCE(do_not_call, FALSE) = FALSE AND UPPER(COALESCE(status::text, '')) = 'CONTACTED')::int AS contacted_leads,
    COUNT(*) FILTER (WHERE deleted_at IS NULL AND COALESCE(do_not_call, FALSE) = FALSE AND UPPER(COALESCE(status::text, '')) = 'ENGAGED')::int AS engaged_leads,
    COUNT(*) FILTER (WHERE deleted_at IS NULL AND COALESCE(do_not_call, FALSE) = FALSE AND UPPER(COALESCE(status::text, '')) = 'TECHNICAL_EVALUATION')::int AS tech_eval_leads,
    COUNT(*) FILTER (WHERE deleted_at IS NULL AND COALESCE(do_not_call, FALSE) = FALSE AND UPPER(COALESCE(status::text, '')) = 'COMMERCIAL_DISCUSSION')::int AS comm_discussion_leads
  INTO v_lead_stats
  FROM public.leads
  WHERE organization_id = p_org_id;

  -- 2. Call sessions in date range
  SELECT
    COUNT(*)::int AS calls_made,
    COUNT(*) FILTER (
      WHERE connected_at IS NOT NULL
         OR (LOWER(COALESCE(status::text, '')) = 'completed' AND COALESCE(duration_seconds, 0) > 0)
         OR LOWER(COALESCE(status::text, '')) = 'in_progress'
    )::int AS connected_calls,
    COUNT(*) FILTER (
      WHERE NOT (
        connected_at IS NOT NULL
        OR (LOWER(COALESCE(status::text, '')) = 'completed' AND COALESCE(duration_seconds, 0) > 0)
        OR LOWER(COALESCE(status::text, '')) = 'in_progress'
      )
      AND (LOWER(COALESCE(status::text, '')) = 'no_answer' OR LOWER(COALESCE(disconnection_reason, '')) LIKE '%no_answer%')
    )::int AS no_answer_calls,
    COUNT(*) FILTER (
      WHERE NOT (
        connected_at IS NOT NULL
        OR (LOWER(COALESCE(status::text, '')) = 'completed' AND COALESCE(duration_seconds, 0) > 0)
        OR LOWER(COALESCE(status::text, '')) = 'in_progress'
      )
      AND NOT (LOWER(COALESCE(status::text, '')) = 'no_answer' OR LOWER(COALESCE(disconnection_reason, '')) LIKE '%no_answer%')
      AND (LOWER(COALESCE(status::text, '')) = 'busy' OR LOWER(COALESCE(disconnection_reason, '')) LIKE '%busy%')
    )::int AS busy_calls,
    COUNT(*) FILTER (
      WHERE NOT (
        connected_at IS NOT NULL
        OR (LOWER(COALESCE(status::text, '')) = 'completed' AND COALESCE(duration_seconds, 0) > 0)
        OR LOWER(COALESCE(status::text, '')) = 'in_progress'
      )
      AND NOT (LOWER(COALESCE(status::text, '')) = 'no_answer' OR LOWER(COALESCE(disconnection_reason, '')) LIKE '%no_answer%')
      AND NOT (LOWER(COALESCE(status::text, '')) = 'busy' OR LOWER(COALESCE(disconnection_reason, '')) LIKE '%busy%')
    )::int AS failed_calls
  INTO v_call_stats
  FROM public.call_sessions
  WHERE organization_id = p_org_id
    AND started_at >= p_start
    AND started_at <= p_end;

  -- 3. Call outcomes in range
  SELECT
    COUNT(DISTINCT co.call_session_id)::int AS analyzed_sessions,
    COUNT(*) FILTER (WHERE UPPER(COALESCE(co.disposition, '')) = 'QUALIFIED')::int AS qualified_cnt,
    COUNT(*) FILTER (WHERE UPPER(COALESCE(co.disposition, '')) IN ('COMMERCIAL_DISCUSSION', 'MEETING_BOOKED'))::int AS comm_cnt,
    COUNT(*) FILTER (WHERE UPPER(COALESCE(co.disposition, '')) IN ('CALLBACK_REQUESTED', 'CALLBACK'))::int AS callback_cnt,
    COUNT(*) FILTER (WHERE UPPER(COALESCE(co.disposition, '')) IN ('NEEDS_REVIEW', 'ENGAGED', 'INTERESTED'))::int AS review_cnt,
    COUNT(*) FILTER (WHERE UPPER(COALESCE(co.disposition, '')) IN ('DO_NOT_CALL', 'DNC'))::int AS dnc_cnt,
    COUNT(*) FILTER (WHERE UPPER(COALESCE(co.disposition, '')) = 'NOT_INTERESTED')::int AS not_int_cnt
  INTO v_outcome_stats
  FROM public.call_outcomes co
  JOIN public.call_sessions cs ON cs.id = co.call_session_id
  WHERE cs.organization_id = p_org_id
    AND cs.started_at >= p_start
    AND cs.started_at <= p_end;

  -- 4. Pending callbacks
  SELECT COUNT(*)::int INTO v_callbacks_pending
  FROM public.callbacks
  WHERE organization_id = p_org_id
    AND status = 'pending';

  -- 5. Campaigns & Enrollments
  SELECT COUNT(*)::int INTO v_active_campaigns
  FROM public.campaigns
  WHERE organization_id = p_org_id
    AND deleted_at IS NULL
    AND status::text IN ('running', 'live', 'scheduled', 'ready');

  SELECT
    COUNT(*)::int,
    COUNT(*) FILTER (WHERE state = 'completed')::int
  INTO v_total_enrollments, v_completed_enrollments
  FROM public.campaign_enrollments
  WHERE organization_id = p_org_id;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_campaigns_summary
  FROM (
    SELECT
      c.id,
      c.name,
      c.status::text AS status,
      COUNT(e.id)::int AS "totalLeads",
      COUNT(e.id) FILTER (WHERE e.state = 'completed')::int AS "completedLeads",
      CASE
        WHEN COUNT(e.id) > 0
          THEN ROUND((COUNT(e.id) FILTER (WHERE e.state = 'completed')::numeric / COUNT(e.id)::numeric) * 100)::int
        ELSE 0
      END AS "progressPercent"
    FROM public.campaigns c
    LEFT JOIN public.campaign_enrollments e ON e.campaign_id = c.id
    WHERE c.organization_id = p_org_id
      AND c.deleted_at IS NULL
      AND c.status::text <> 'archived'
    GROUP BY c.id, c.name, c.status, c.created_at
    ORDER BY c.created_at DESC
    LIMIT 5
  ) t;

  IF COALESCE(v_call_stats.connected_calls, 0) > 0 THEN
    v_conversion_rate := ROUND(
      ((COALESCE(v_outcome_stats.qualified_cnt, 0) + COALESCE(v_outcome_stats.comm_cnt, 0))::numeric / v_call_stats.connected_calls::numeric) * 1000
    ) / 10.0;
  END IF;

  RETURN jsonb_build_object(
    'kpis', jsonb_build_object(
      'totalLeads', COALESCE(v_lead_stats.total_leads, 0),
      'callsMade', COALESCE(v_call_stats.calls_made, 0),
      'connected', COALESCE(v_call_stats.connected_calls, 0),
      'qualified', COALESCE(v_outcome_stats.qualified_cnt, 0) + COALESCE(v_outcome_stats.comm_cnt, 0),
      'qualifiedLeadsTotal', COALESCE(v_lead_stats.tech_eval_leads, 0) + COALESCE(v_lead_stats.comm_discussion_leads, 0),
      'callbacks', COALESCE(v_callbacks_pending, 0),
      'pendingAnalysis', GREATEST(0, COALESCE(v_call_stats.connected_calls, 0) - COALESCE(v_outcome_stats.analyzed_sessions, 0)),
      'activeCampaigns', COALESCE(v_active_campaigns, 0),
      'conversionRate', v_conversion_rate
    ),
    'charts', jsonb_build_object(
      'callOutcomeDistribution', jsonb_build_array(
        jsonb_build_object('key', 'qual', 'label', 'Qualified', 'value', COALESCE(v_outcome_stats.qualified_cnt, 0), 'color', '#4E8B72'),
        jsonb_build_object('key', 'comm', 'label', 'Proposal / Comm', 'value', COALESCE(v_outcome_stats.comm_cnt, 0), 'color', '#5FA788'),
        jsonb_build_object('key', 'cb', 'label', 'Callback', 'value', COALESCE(v_outcome_stats.callback_cnt, 0), 'color', '#D4A373'),
        jsonb_build_object('key', 'review', 'label', 'Needs Review', 'value', COALESCE(v_outcome_stats.review_cnt, 0), 'color', '#3D5A80'),
        jsonb_build_object('key', 'dnc', 'label', 'Do Not Call', 'value', COALESCE(v_outcome_stats.dnc_cnt, 0), 'color', '#E07A5F'),
        jsonb_build_object('key', 'not_int', 'label', 'Not Interested', 'value', COALESCE(v_outcome_stats.not_int_cnt, 0), 'color', '#8D99AE'),
        jsonb_build_object('key', 'no_ans', 'label', 'No Answer', 'value', COALESCE(v_call_stats.no_answer_calls, 0), 'color', '#6C757D'),
        jsonb_build_object('key', 'busy', 'label', 'Busy Line', 'value', COALESCE(v_call_stats.busy_calls, 0), 'color', '#495057')
      ),
      'leadQualificationDistribution', jsonb_build_array(
        jsonb_build_object('key', 'tech', 'label', 'Technical Eval', 'value', COALESCE(v_lead_stats.tech_eval_leads, 0), 'color', '#4E8B72'),
        jsonb_build_object('key', 'comm', 'label', 'Commercial Disc', 'value', COALESCE(v_lead_stats.comm_discussion_leads, 0), 'color', '#5FA788'),
        jsonb_build_object('key', 'engaged', 'label', 'Engaged / Review', 'value', COALESCE(v_lead_stats.engaged_leads, 0), 'color', '#3D5A80'),
        jsonb_build_object('key', 'contacted', 'label', 'Contacted', 'value', COALESCE(v_lead_stats.contacted_leads, 0), 'color', '#D4A373'),
        jsonb_build_object('key', 'new', 'label', 'New / Queued', 'value', COALESCE(v_lead_stats.new_leads, 0), 'color', '#8D99AE'),
        jsonb_build_object('key', 'dnc', 'label', 'DNC Restricted', 'value', COALESCE(v_lead_stats.dnc_leads, 0), 'color', '#E07A5F')
      ),
      'campaignCompletionRate', jsonb_build_array(
        jsonb_build_object('key', 'done', 'label', 'Completed Leads', 'value', COALESCE(v_completed_enrollments, 0), 'color', '#4E8B72'),
        jsonb_build_object('key', 'rem', 'label', 'Remaining in Queue', 'value', GREATEST(0, COALESCE(v_total_enrollments, 0) - COALESCE(v_completed_enrollments, 0)), 'color', '#1E2B25')
      ),
      'connectedVsUnanswered', jsonb_build_array(
        jsonb_build_object('key', 'conn', 'label', 'Connected', 'value', COALESCE(v_call_stats.connected_calls, 0), 'color', '#4E8B72'),
        jsonb_build_object('key', 'no_ans', 'label', 'No Answer', 'value', COALESCE(v_call_stats.no_answer_calls, 0), 'color', '#6C757D'),
        jsonb_build_object('key', 'busy', 'label', 'Busy Line', 'value', COALESCE(v_call_stats.busy_calls, 0), 'color', '#495057'),
        jsonb_build_object('key', 'fail', 'label', 'Failed / Error', 'value', COALESCE(v_call_stats.failed_calls, 0), 'color', '#E07A5F')
      )
    ),
    'campaignsSummary', v_campaigns_summary
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_dashboard_analytics(UUID, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;

-- 5. Partial-Failure-Safe Lead Archive & Admin Permanent Delete RPCs
CREATE OR REPLACE FUNCTION public.archive_leads_batch_safe(
  p_lead_ids UUID[],
  p_org_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_blocked JSONB := '[]'::jsonb;
  v_blocked_ids UUID[] := ARRAY[]::UUID[];
  v_eligible_ids UUID[] := ARRAY[]::UUID[];
  v_archived_ids UUID[] := ARRAY[]::UUID[];
BEGIN
  IF p_lead_ids IS NULL OR array_length(p_lead_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('archivedIds', '[]'::jsonb, 'blocked', '[]'::jsonb, 'archivedCount', 0);
  END IF;

  -- Identify leads with active live calls
  SELECT
    COALESCE(array_agg(DISTINCT cs.lead_id), ARRAY[]::UUID[]),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'leadId', cs.lead_id,
          'leadName', COALESCE(l.name, 'Lead'),
          'callId', cs.id,
          'status', cs.status,
          'reason', 'Active call in progress'
        )
      ),
      '[]'::jsonb
    )
  INTO v_blocked_ids, v_blocked
  FROM public.call_sessions cs
  JOIN public.leads l ON l.id = cs.lead_id
  WHERE cs.organization_id = p_org_id
    AND cs.lead_id = ANY(p_lead_ids)
    AND cs.status IN ('queued', 'registered', 'ringing', 'in_progress', 'initiated')
    AND cs.ended_at IS NULL;

  SELECT COALESCE(array_agg(l.id), ARRAY[]::UUID[])
  INTO v_eligible_ids
  FROM public.leads l
  WHERE l.organization_id = p_org_id
    AND l.id = ANY(p_lead_ids)
    AND l.deleted_at IS NULL
    AND NOT (l.id = ANY(v_blocked_ids));

  IF array_length(v_eligible_ids, 1) IS NOT NULL THEN
    -- Cancel queued/calling campaign enrollments for eligible leads
    UPDATE public.campaign_enrollments
    SET
      state = 'abandoned',
      next_attempt_at = NULL,
      claimed_by = NULL,
      claimed_at = NULL,
      updated_at = NOW()
    WHERE organization_id = p_org_id
      AND lead_id = ANY(v_eligible_ids)
      AND state IN ('queued', 'calling');

    -- Soft-delete (archive) eligible leads
    WITH updated AS (
      UPDATE public.leads
      SET deleted_at = NOW(), updated_at = NOW()
      WHERE organization_id = p_org_id
        AND id = ANY(v_eligible_ids)
        AND deleted_at IS NULL
      RETURNING id
    )
    SELECT COALESCE(array_agg(id), ARRAY[]::UUID[]) INTO v_archived_ids FROM updated;
  END IF;

  RETURN jsonb_build_object(
    'archivedIds', to_jsonb(v_archived_ids),
    'archivedCount', COALESCE(array_length(v_archived_ids, 1), 0),
    'blocked', v_blocked
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.archive_leads_batch_safe(UUID[], UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.permanently_delete_leads_safely(
  p_lead_ids UUID[],
  p_org_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_active_call_ids UUID[] := ARRAY[]::UUID[];
  v_history_ids UUID[] := ARRAY[]::UUID[];
  v_purge_ids UUID[] := ARRAY[]::UUID[];
  v_blocked JSONB := '[]'::jsonb;
  v_archived_fallback_ids UUID[] := ARRAY[]::UUID[];
  v_purged_ids UUID[] := ARRAY[]::UUID[];
BEGIN
  IF p_lead_ids IS NULL OR array_length(p_lead_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('purgedIds', '[]'::jsonb, 'archivedFallbackIds', '[]'::jsonb, 'blocked', '[]'::jsonb);
  END IF;

  -- 1. Block leads with active calls
  SELECT
    COALESCE(array_agg(DISTINCT cs.lead_id), ARRAY[]::UUID[]),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'leadId', cs.lead_id,
          'leadName', COALESCE(l.name, 'Lead'),
          'callId', cs.id,
          'reason', 'Active call in progress'
        )
      ),
      '[]'::jsonb
    )
  INTO v_active_call_ids, v_blocked
  FROM public.call_sessions cs
  JOIN public.leads l ON l.id = cs.lead_id
  WHERE cs.organization_id = p_org_id
    AND cs.lead_id = ANY(p_lead_ids)
    AND cs.status IN ('queued', 'registered', 'ringing', 'in_progress', 'initiated')
    AND cs.ended_at IS NULL;

  -- 2. Leads with historical call_sessions or accepted/delivered emails MUST remain archived (never destroy audit/call history)
  SELECT COALESCE(array_agg(DISTINCT l.id), ARRAY[]::UUID[])
  INTO v_history_ids
  FROM public.leads l
  WHERE l.organization_id = p_org_id
    AND l.id = ANY(p_lead_ids)
    AND NOT (l.id = ANY(v_active_call_ids))
    AND (
      EXISTS (SELECT 1 FROM public.call_sessions cs WHERE cs.lead_id = l.id)
      OR EXISTS (SELECT 1 FROM public.email_messages em WHERE em.lead_id = l.id AND em.status IN ('accepted', 'delivered'))
    );

  IF array_length(v_history_ids, 1) IS NOT NULL THEN
    UPDATE public.campaign_enrollments
    SET state = 'abandoned', next_attempt_at = NULL, claimed_by = NULL, claimed_at = NULL, updated_at = NOW()
    WHERE organization_id = p_org_id AND lead_id = ANY(v_history_ids) AND state IN ('queued', 'calling');

    WITH arch AS (
      UPDATE public.leads
      SET deleted_at = COALESCE(deleted_at, NOW()), updated_at = NOW()
      WHERE organization_id = p_org_id AND id = ANY(v_history_ids)
      RETURNING id
    )
    SELECT COALESCE(array_agg(id), ARRAY[]::UUID[]) INTO v_archived_fallback_ids FROM arch;
  END IF;

  -- 3. Leads with zero call/accepted-email history can be safely purged permanently
  SELECT COALESCE(array_agg(l.id), ARRAY[]::UUID[])
  INTO v_purge_ids
  FROM public.leads l
  WHERE l.organization_id = p_org_id
    AND l.id = ANY(p_lead_ids)
    AND NOT (l.id = ANY(v_active_call_ids))
    AND NOT (l.id = ANY(v_history_ids));

  IF array_length(v_purge_ids, 1) IS NOT NULL THEN
    DELETE FROM public.campaign_enrollments WHERE organization_id = p_org_id AND lead_id = ANY(v_purge_ids);
    DELETE FROM public.callbacks WHERE organization_id = p_org_id AND lead_id = ANY(v_purge_ids);
    WITH purged AS (
      DELETE FROM public.leads
      WHERE organization_id = p_org_id AND id = ANY(v_purge_ids)
      RETURNING id
    )
    SELECT COALESCE(array_agg(id), ARRAY[]::UUID[]) INTO v_purged_ids FROM purged;
  END IF;

  RETURN jsonb_build_object(
    'purgedIds', to_jsonb(v_purged_ids),
    'purgedCount', COALESCE(array_length(v_purged_ids, 1), 0),
    'archivedFallbackIds', to_jsonb(v_archived_fallback_ids),
    'archivedFallbackCount', COALESCE(array_length(v_archived_fallback_ids, 1), 0),
    'blocked', v_blocked
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.permanently_delete_leads_safely(UUID[], UUID) TO authenticated, service_role;
