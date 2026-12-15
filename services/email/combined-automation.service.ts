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

  const hasCustomRules =
    campaign.automation_rules &&
    typeof campaign.automation_rules === 'object' &&
    Object.keys(campaign.automation_rules).length > 0;

  const isAnsweredNoDetailsEnabled =
    outcomeKey === 'answered_no_details' && campaign.answered_no_details_email_enabled !== false;

  // Handle combined campaigns, campaigns with explicit automation_rules, OR answered_no_details email automation on calling campaigns
  if (campaign.campaign_type !== 'combined' && !hasCustomRules && !isAnsweredNoDetailsEnabled) {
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
  }

  const { data: enrollment } = await supabase
    .from('campaign_enrollments')
    .select('id, email_status, email_attempts')
    .eq('campaign_id', input.campaignId)
    .eq('lead_id', input.leadId)
    .maybeSingle();

  const { data: lead } = await supabase
    .from('leads')
    .select('id, name, first_name, last_name, company, email, phone, do_not_call, notes, custom_fields')
    .eq('id', input.leadId)
    .eq('organization_id', input.organizationId)
    .maybeSingle();

  if (!lead) {
    return { handled: true, outcomeKey, action: 'none', reason: 'Lead not found.' };
  }

  const nowIso = new Date().toISOString();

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
    if (enrollment?.id) {
      await supabase
        .from('campaign_enrollments')
        .update({
          email_status: 'suppressed',
          email_last_error: `Suppressed automatically after call outcome: ${outcomeKey}.`,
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

  // Rule 2: Do not send email (e.g. not_interested or disabled rule)
  if (rule.action === 'none' || !rule.enabled) {
    if (enrollment?.id && (!enrollment.email_status || enrollment.email_status === 'pending')) {
      await supabase
        .from('campaign_enrollments')
        .update({
          email_status: 'skipped',
          email_last_error: `No automated email configured for outcome "${outcomeKey}".`,
          updated_at: nowIso,
        })
        .eq('id', enrollment.id);
    }
    return {
      handled: true,
      outcomeKey,
      action: 'none',
      emailStatus: 'skipped',
      reason: `Rule for ${outcomeKey} is disabled or set to none.`,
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
  const idempotencyKey = isAnsweredNoDetails
    ? `answered_no_details:${input.campaignId}:${input.leadId}`
    : `combined:${input.campaignId}:${input.leadId}:${outcomeKey}`;
  const automationEventId = `auto_evt:${input.campaignId}:${input.leadId}:${outcomeKey}:${input.callId}`;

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
