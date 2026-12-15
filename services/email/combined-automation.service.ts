/**
 * RM DIALER — COMBINED CALLING + EMAIL AUTOMATION ENGINE
 *
 * Evaluates configurable per-campaign outcome rules after each call completes:
 *   - no_answer          -> Send follow-up email (or custom template)
 *   - busy               -> Send follow-up email / retry
 *   - rejected           -> Send intro email or skip (configurable)
 *   - no_useful_info     -> Send company intro email
 *   - qualified          -> Send qualification confirmation email (configurable)
 *   - interested         -> Send tailored follow-up email (configurable)
 *   - callback_requested -> Send callback confirmation email (configurable)
 *   - not_interested     -> Do not send marketing email
 *   - do_not_call        -> Suppress lead immediately (no email, DNC)
 *
 * Tracks calling status and email status independently on `campaign_enrollments`.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ResendSender } from '@/services/email/engine';
import { EmailCampaignService } from '@/services/email/email-campaign.service';
import { RM_GROUP_FOLLOWUP_SUBJECT, RM_GROUP_FOLLOWUP_BODY } from '@/services/email/outcome-templates';
import { isValidEmail, normalizeEmail } from '@/services/email/eligibility';
import {
  AUTOMATION_OUTCOME_META,
  DEFAULT_COMBINED_AUTOMATION_RULES,
  mergeAutomationRules,
  normalizeOutcomeToAutomationKey,
  type AutomationOutcomeKey,
  type AutomationActionType,
  type OutcomeAutomationRule,
  type CampaignAutomationRules,
} from './combined-automation-rules';

export {
  AUTOMATION_OUTCOME_META,
  DEFAULT_COMBINED_AUTOMATION_RULES,
  mergeAutomationRules,
  normalizeOutcomeToAutomationKey,
  type AutomationOutcomeKey,
  type AutomationActionType,
  type OutcomeAutomationRule,
  type CampaignAutomationRules,
};

export interface CombinedAutomationExecutionResult {
  handled: boolean;
  outcomeKey: AutomationOutcomeKey | null;
  action: AutomationActionType | 'unhandled';
  emailStatus?: string;
  resendId?: string | null;
  messageId?: string | null;
  automationEventId?: string | null;
  reason?: string;
}

export async function executeCombinedPostCallAutomation(
  supabase: SupabaseClient<any>,
  input: {
    organizationId: string;
    campaignId: string;
    leadId: string;
    callId: string;
    rawOutcome: string;
    dryRun?: boolean;
    senderOverride?: ResendSender;
  }
): Promise<CombinedAutomationExecutionResult> {
  const outcomeKey = normalizeOutcomeToAutomationKey(input.rawOutcome);
  if (!outcomeKey) {
    return { handled: false, outcomeKey: null, action: 'unhandled', reason: `Unmapped outcome: ${input.rawOutcome}` };
  }

  const { data: campaign } = await supabase
    .from('campaigns')
    .select('*')
    .eq('id', input.campaignId)
    .eq('organization_id', input.organizationId)
    .maybeSingle();

  if (!campaign) {
    return { handled: false, outcomeKey, action: 'unhandled', reason: 'Campaign not found.' };
  }

  // Respect campaign pause / cancel / archive state — never send automated emails for paused or cancelled campaigns
  if (
    ['paused', 'cancelled', 'archived'].includes(String(campaign.status || '').toLowerCase()) ||
    ['paused', 'cancelled'].includes(String(campaign.email_campaign_status || '').toLowerCase())
  ) {
    return {
      handled: true,
      outcomeKey,
      action: 'none',
      emailStatus: 'skipped',
      reason: `Skipped: Campaign is ${campaign.status}.`,
    };
  }

  const hasCustomRules =
    campaign.automation_rules &&
    typeof campaign.automation_rules === 'object' &&
    Object.keys(campaign.automation_rules).length > 0;

  const isImmediateFollowUpOutcome =
    outcomeKey === 'no_answer' ||
    outcomeKey === 'busy' ||
    outcomeKey === 'rejected' ||
    outcomeKey === 'failed' ||
    outcomeKey === 'answered_no_details' ||
    outcomeKey === 'do_not_call';

  // Handle combined campaigns, campaigns with explicit automation_rules, OR immediate post-call follow-up outcomes on calling campaigns
  if (campaign.campaign_type !== 'combined' && !hasCustomRules && !isImmediateFollowUpOutcome) {
    return { handled: false, outcomeKey, action: 'unhandled', reason: 'Not a combined/rule-based campaign.' };
  }

  const rules = mergeAutomationRules(campaign.automation_rules);
  let rule = rules[outcomeKey];
  if (outcomeKey === 'answered_no_details') {
    if (campaign.answered_no_details_email_enabled === false) {
      rule = { ...rule, enabled: false, action: 'none' };
    } else if (!hasCustomRules) {
      rule = {
        enabled: true,
        action: 'send_template',
        templateId: campaign.answered_no_details_template_id || campaign.email_template_id || null,
        subjectOverride: campaign.answered_no_details_subject || null,
      };
    } else {
      rule = {
        ...rule,
        templateId: rule.templateId || campaign.answered_no_details_template_id || campaign.email_template_id || null,
        subjectOverride: rule.subjectOverride || campaign.answered_no_details_subject || null,
      };
    }
  } else if (outcomeKey === 'qualified') {
    // Generic no-answer/no-details follow-up MUST NOT fire for qualified leads unless explicitly configured with a dedicated template
    if (!hasCustomRules || !campaign.automation_rules?.qualified?.enabled) {
      rule = { ...rule, enabled: false, action: 'none' };
    }
  } else if (
    (outcomeKey === 'no_answer' || outcomeKey === 'busy' || outcomeKey === 'rejected' || outcomeKey === 'failed') &&
    campaign.email_followup_enabled !== false
  ) {
    // Ensure required no-answer/busy/rejected/temporary-failure outcomes trigger follow-up immediately
    // unless the campaign explicitly opted out by setting action='none' with an explicit template override
    if (!rule.enabled && !hasCustomRules) {
      rule = { ...rule, enabled: true, action: 'send_template' };
    } else if (
      (outcomeKey === 'busy' || outcomeKey === 'rejected' || outcomeKey === 'failed') &&
      !rule.enabled &&
      campaign.answered_no_details_email_enabled !== false
    ) {
      rule = { ...rule, enabled: true, action: 'send_template' };
    }
  }

  const { data: enrollment } = await supabase
    .from('campaign_enrollments')
    .select('id, email_status, email_attempts')
    .eq('campaign_id', input.campaignId)
    .eq('lead_id', input.leadId)
    .maybeSingle();

  // Strictly select existing production columns on public.leads (never select non-existent custom_fields!)
  const { data: lead, error: leadQueryErr } = await supabase
    .from('leads')
    .select('id, name, first_name, last_name, company, email, phone, do_not_call, unsubscribed, notes')
    .eq('id', input.leadId)
    .eq('organization_id', input.organizationId)
    .maybeSingle();

  if (leadQueryErr) {
    console.error('[CombinedAutomation] Failed to load lead:', leadQueryErr.message);
    return { handled: true, outcomeKey, action: 'none', reason: `Lead query error: ${leadQueryErr.message}` };
  }

  if (!lead) {
    return { handled: true, outcomeKey, action: 'none', reason: 'Lead not found.' };
  }

  const nowIso = new Date().toISOString();

  // Helper to sync durable campaign_email_jobs row (reusing any existing queued/retrying row for this campaign+lead)
  const syncEmailJobRow = async (patch: Record<string, unknown>, emailAction: string, idempotencyKey: string): Promise<string | null> => {
    try {
      const { data: existingJobs } = await supabase
        .from('campaign_email_jobs')
        .select('id, status, resend_id')
        .eq('organization_id', input.organizationId)
        .eq('campaign_id', input.campaignId)
        .eq('lead_id', input.leadId)
        .order('created_at', { ascending: true });

      const jobs = (existingJobs || []) as any[];
      const alreadySent = jobs.find((j) => ['sent', 'delivered', 'opened', 'clicked'].includes(String(j.status)));
      if (alreadySent) {
        return alreadySent.id;
      }
      const reusable = jobs.find((j) => ['queued', 'retrying', 'processing'].includes(String(j.status))) || jobs[0];
      if (reusable) {
        await supabase
          .from('campaign_email_jobs')
          .update({ ...patch, updated_at: new Date().toISOString() })
          .eq('id', reusable.id);
        return reusable.id;
      }
      const { data: inserted } = await supabase
        .from('campaign_email_jobs')
        .insert({
          organization_id: input.organizationId,
          campaign_id: input.campaignId,
          lead_id: input.leadId,
          enrollment_id: enrollment?.id || null,
          email_action: emailAction,
          idempotency_key: idempotencyKey,
          recipient_email: isValidEmail(lead.email) ? normalizeEmail(lead.email) : null,
          status: 'queued',
          ...patch,
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('id')
        .maybeSingle();
      return inserted?.id || null;
    } catch {
      return null;
    }
  };

  // Rule 1: Suppress immediately (e.g. do_not_call)
  if (rule.action === 'suppress' || outcomeKey === 'do_not_call') {
    if (isValidEmail(lead.email)) {
      await supabase
        .from('email_suppressions')
        .upsert(
          {
            organization_id: input.organizationId,
            email: normalizeEmail(lead.email),
            reason: 'stop_all',
          },
          { onConflict: 'organization_id,email' }
        );
    }
    const supReason = `Suppressed automatically after call outcome: ${outcomeKey}.`;
    await syncEmailJobRow(
      { status: 'skipped', locked_by: null, locked_at: null, lock_expires_at: null, last_error: supReason },
      'post_call_followup',
      `camp_email:${input.campaignId}:${input.leadId}:post_call_followup`
    );
    if (enrollment?.id) {
      await supabase
        .from('campaign_enrollments')
        .update({
          email_status: 'suppressed',
          email_last_error: supReason,
          updated_at: nowIso,
        })
        .eq('id', enrollment.id);
    }
    return {
      handled: true,
      outcomeKey,
      action: 'suppress',
      emailStatus: 'suppressed',
      reason: 'Lead suppressed from future emails.',
    };
  }

  // Rule 2: Do not send email (e.g. qualified uses separate workflow, or not_interested)
  if (rule.action === 'none' || !rule.enabled) {
    const skipReason =
      outcomeKey === 'qualified'
        ? 'Qualified lead — handled by separate qualified-lead email workflow.'
        : `No automated follow-up email configured for outcome "${outcomeKey}".`;
    await syncEmailJobRow(
      { status: 'skipped', locked_by: null, locked_at: null, lock_expires_at: null, last_error: skipReason },
      'post_call_followup',
      `camp_email:${input.campaignId}:${input.leadId}:post_call_followup`
    );
    if (enrollment?.id && (!enrollment.email_status || ['pending', 'queued'].includes(enrollment.email_status))) {
      await supabase
        .from('campaign_enrollments')
        .update({
          email_status: 'skipped',
          email_last_error: skipReason,
          updated_at: nowIso,
        })
        .eq('id', enrollment.id);
    }
    return {
      handled: true,
      outcomeKey,
      action: 'none',
      emailStatus: 'skipped',
      reason: skipReason,
    };
  }

  // Rule 3: Send personalized email using selected template -> campaign template -> org default -> RM intro fallback
  let subjectTemplate = '';
  let bodyTemplate = '';
  let templateId: string | null = rule.templateId || campaign.email_template_id || null;
  let templateName: string | null = null;

  if (templateId) {
    const { data: tpl } = await supabase
      .from('email_templates')
      .select('id, name, subject, body_text')
      .eq('id', templateId)
      .eq('organization_id', input.organizationId)
      .maybeSingle();
    if (tpl) {
      subjectTemplate = String(tpl.subject || '').trim();
      bodyTemplate = String(tpl.body_text || '').trim();
      templateName = String(tpl.name || '');
    }
  }

  if (!subjectTemplate || !bodyTemplate) {
    const { data: defaultTpl } = await supabase
      .from('email_templates')
      .select('id, name, subject, body_text')
      .eq('organization_id', input.organizationId)
      .eq('is_default', true)
      .eq('is_active', true)
      .limit(1)
      .maybeSingle();
    if (defaultTpl) {
      templateId = defaultTpl.id;
      templateName = String(defaultTpl.name || '');
      subjectTemplate = String(defaultTpl.subject || '').trim();
      bodyTemplate = String(defaultTpl.body_text || '').trim();
    }
  }

  if (!subjectTemplate || !bodyTemplate) {
    subjectTemplate = RM_GROUP_FOLLOWUP_SUBJECT;
    bodyTemplate = RM_GROUP_FOLLOWUP_BODY;
    templateName = 'RM Group Sourcing Follow-Up';
  }

  if (rule.subjectOverride && rule.subjectOverride.trim()) {
    subjectTemplate = rule.subjectOverride.trim();
  }

  const emailCampaignSvc = new EmailCampaignService(supabase);
  const orgCfg = await emailCampaignSvc.getOrgEmailConfig(input.organizationId);
  const {
    resolveAuthoritativeSenderName,
    resolveAuthoritativeSenderEmail,
    resolveAuthoritativeReplyTo,
  } = await import('@/services/email/corporate-signature');
  const senderName = resolveAuthoritativeSenderName(campaign.email_sender_name || orgCfg.senderName);
  const senderEmail = resolveAuthoritativeSenderEmail(campaign.email_sender_address || orgCfg.senderEmail);
  const replyTo = resolveAuthoritativeReplyTo(campaign.email_reply_to || orgCfg.replyTo);

  const isAnsweredNoDetails = outcomeKey === 'answered_no_details';
  const emailCategory = isAnsweredNoDetails ? 'answered_no_details' : 'combined_follow_up';
  // Campaign-scoped delivery identity: (campaign_id + lead_id + email_type)
  // Guarantees strictly ONE initial follow-up per eligible lead per campaign, while allowing the same lead in Campaign B to receive Campaign B's email!
  const emailAction = 'post_call_followup';
  const idempotencyKey = `camp_email:${input.campaignId}:${input.leadId}:${emailAction}`;
  const automationEventId = `auto_evt:${input.campaignId}:${input.leadId}:${outcomeKey}:${input.callId}`;

  // Check if already sent/delivered for this campaign + lead (strict idempotency across repeated webhooks)
  try {
    const { data: existingSentJobs } = await supabase
      .from('campaign_email_jobs')
      .select('id, status, resend_id, email_message_id')
      .eq('organization_id', input.organizationId)
      .eq('campaign_id', input.campaignId)
      .eq('lead_id', input.leadId)
      .in('status', ['sent', 'delivered', 'opened', 'clicked'])
      .limit(1);

    const alreadySentJob = ((existingSentJobs || []) as any[])[0];
    if (alreadySentJob) {
      return {
        handled: true,
        outcomeKey,
        action: 'send_template',
        emailStatus: 'duplicate',
        resendId: alreadySentJob.resend_id || null,
        messageId: alreadySentJob.email_message_id || null,
        automationEventId,
        reason: 'Follow-up email already sent for this lead in this campaign.',
      };
    }
  } catch {
    // Non-fatal in mock environments without campaign_email_jobs
  }

  // Immediately enqueue/claim durable job in `processing` state and execute Resend send right now
  const leaseExpiresIso = new Date(Date.now() + 180 * 1000).toISOString();
  const jobId = await syncEmailJobRow(
    {
      status: 'processing',
      locked_by: `webhook_immediate_${input.callId}`,
      locked_at: nowIso,
      lock_expires_at: leaseExpiresIso,
    },
    emailAction,
    idempotencyKey
  );

  const sendResult = await emailCampaignSvc.sendSingleCampaignEmail({
    organizationId: input.organizationId,
    campaignId: input.campaignId,
    enrollmentId: enrollment?.id || null,
    lead,
    subjectTemplate,
    bodyTemplate,
    templateId,
    templateName,
    senderName,
    senderEmail,
    replyTo,
    signature: orgCfg.companySignature || null,
    category: emailCategory,
    idempotencyKey,
    automationEventId,
    callSessionId: input.callId,
    currentAttempts: Number(enrollment?.email_attempts ?? 0),
    dryRun: input.dryRun,
    senderOverride: input.senderOverride,
  });

  // Persist final job status cleanly into campaign_email_jobs so dashboard counters & retry worker stay 100% synchronized
  if (jobId) {
    const doneIso = new Date().toISOString();
    const nextAttemptCount = Number(enrollment?.email_attempts ?? 0) + 1;
    try {
      if (sendResult.status === 'sent' || sendResult.status === 'duplicate') {
        await supabase
          .from('campaign_email_jobs')
          .update({
            status: 'sent',
            attempts: nextAttemptCount,
            resend_id: sendResult.resendId || null,
            email_message_id: sendResult.messageId || null,
            processing_ms: sendResult.processingMs ?? null,
            sent_at: doneIso,
            next_attempt_at: null,
            locked_by: null,
            locked_at: null,
            lock_expires_at: null,
            last_error: null,
            last_http_status: 200,
            updated_at: doneIso,
          })
          .eq('id', jobId);
      } else if (sendResult.status === 'retry') {
        await supabase
          .from('campaign_email_jobs')
          .update({
            status: 'retrying',
            attempts: nextAttemptCount,
            next_attempt_at: sendResult.nextAttemptAt || new Date(Date.now() + 60_000).toISOString(),
            processing_ms: sendResult.processingMs ?? null,
            locked_by: null,
            locked_at: null,
            lock_expires_at: null,
            last_error: sendResult.error || 'Temporary Resend error — scheduled for retry',
            last_http_status: sendResult.statusCode ?? null,
            updated_at: doneIso,
          })
          .eq('id', jobId);
      } else if (sendResult.status === 'suppressed' || sendResult.status === 'skipped_no_email') {
        await supabase
          .from('campaign_email_jobs')
          .update({
            status: 'skipped',
            locked_by: null,
            locked_at: null,
            lock_expires_at: null,
            last_error: sendResult.error || 'Skipped',
            updated_at: doneIso,
          })
          .eq('id', jobId);
      } else {
        await supabase
          .from('campaign_email_jobs')
          .update({
            status: 'failed',
            attempts: nextAttemptCount,
            processing_ms: sendResult.processingMs ?? null,
            locked_by: null,
            locked_at: null,
            lock_expires_at: null,
            last_error: sendResult.error || 'Email delivery failed',
            last_http_status: sendResult.statusCode ?? null,
            updated_at: doneIso,
          })
          .eq('id', jobId);
      }
    } catch {
      // Non-fatal in mock environments
    }
  }

  return {
    handled: true,
    outcomeKey,
    action: 'send_template',
    emailStatus: sendResult.status,
    resendId: sendResult.resendId || null,
    messageId: sendResult.messageId || null,
    automationEventId: sendResult.automationEventId || automationEventId,
    reason: sendResult.error || undefined,
  };
}
