/**
 * RM DIALER — RESEND EMAIL CAMPAIGN ENGINE
 * Individualized per-lead email campaign execution via Resend.
 *
 * Guarantees:
 * - One individual Resend API request per eligible lead (NEVER CC/BCC).
 * - Verified Resend sender domain enforcement.
 * - Strict idempotency per (campaign_id, lead_id) to prevent duplicate sends.
 * - Automatic skipping of missing/invalid emails, unsubscribed, suppressed, and DNC contacts.
 * - Zero unresolved {{...}} placeholders ever sent.
 * - Controlled concurrency, hourly rate-limit protection, and exponential retry backoff.
 * - Pause, resume, cancel, failed-email retry, and authorized test-send support.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { getServerEnv } from '@/lib/env';
import { createResendSender } from '@/services/email/resend';
import { isValidEmail, normalizeEmail } from '@/services/email/eligibility';
import { appendFooter } from '@/services/email/draft';
import { createUnsubscribeToken } from '@/services/email/unsubscribe-token';
import {
  applyCorporateSignature,
  DEFAULT_EMAIL_SENDER_NAME,
  formatSenderFromHeader,
  getOrgCorporateSignatureConfig,
} from '@/services/email/corporate-signature';
import {
  renderTemplateWithVariables,
  type TemplateVariableContext,
} from '@/services/email/email-templates.service';
import { isResendError, type ResendSender } from '@/services/email/engine';

export interface EmailCampaignBatchResult {
  campaignId: string;
  processed: number;
  sent: number;
  suppressed: number;
  retried: number;
  failed: number;
  skippedDuplicate: number;
  rateLimited: number;
  completedCampaign: boolean;
  errors: string[];
}

export interface EmailCampaignSettingsSnapshot {
  senderName: string;
  senderEmail: string;
  replyTo: string | null;
  companySignature: string;
  hourlySendLimit: number;
  paused: boolean;
}

export interface SendSingleEmailInput {
  organizationId: string;
  campaignId: string;
  enrollmentId?: string | null;
  lead: {
    id: string;
    first_name?: string | null;
    last_name?: string | null;
    name?: string | null;
    company?: string | null;
    email?: string | null;
    phone?: string | null;
    do_not_call?: boolean | null;
    notes?: string | null;
    custom_fields?: Record<string, unknown> | null;
  };
  subjectTemplate: string;
  bodyTemplate: string;
  templateId?: string | null;
  templateName?: string | null;
  senderName: string;
  senderEmail: string;
  replyTo?: string | null;
  signature?: string | null;
  category?: 'email_campaign' | 'combined_follow_up' | 'answered_no_details';
  idempotencyKey: string;
  automationEventId?: string | null;
  callSessionId?: string | null;
  currentAttempts?: number;
  dryRun?: boolean;
  senderOverride?: ResendSender;
}

export interface SendSingleEmailResult {
  status: 'sent' | 'suppressed' | 'skipped_no_email' | 'retry' | 'failed' | 'duplicate';
  resendId?: string | null;
  messageId?: string | null;
  automationEventId?: string | null;
  renderedSubject?: string;
  error?: string | null;
  nextAttemptAt?: string | null;
}

const RETRY_MINUTES = [1, 5, 15, 60];
const MAX_EMAIL_ATTEMPTS = 4;

function computeNextRetryIso(attempts: number, now: Date): string {
  const mins = RETRY_MINUTES[Math.min(Math.max(attempts - 1, 0), RETRY_MINUTES.length - 1)] ?? 60;
  return new Date(now.getTime() + mins * 60 * 1000).toISOString();
}

function formatFromHeader(senderName: string, senderEmail: string): string {
  return formatSenderFromHeader(senderEmail, senderName || DEFAULT_EMAIL_SENDER_NAME);
}

function splitLeadName(lead: SendSingleEmailInput['lead']): { firstName: string; lastName: string; fullName: string } {
  const rawName = String(lead.name || '').trim();
  const [splitFirst = '', ...rest] = rawName ? rawName.split(/\s+/) : [];
  const firstName = String(lead.first_name || splitFirst || '').trim();
  const lastName = String(lead.last_name || rest.join(' ') || '').trim();
  const fullName = rawName || [firstName, lastName].filter(Boolean).join(' ').trim();
  return { firstName, lastName, fullName };
}

export class EmailCampaignService {
  constructor(private readonly supabase: SupabaseClient<any>) {}

  async getOrgEmailConfig(orgId: string): Promise<EmailCampaignSettingsSnapshot> {
    const env = getServerEnv();
    const { data } = await this.supabase
      .from('email_automation_settings')
      .select('sender_name, sender_email, reply_to_email, company_signature, hourly_send_limit, paused')
      .eq('organization_id', orgId)
      .maybeSingle();

    const row = (data as any) || {};
    return {
      senderName: String(row.sender_name || DEFAULT_EMAIL_SENDER_NAME).trim() || DEFAULT_EMAIL_SENDER_NAME,
      senderEmail: String(row.sender_email || env.RESEND_FROM_EMAIL || '').trim(),
      replyTo: row.reply_to_email ? String(row.reply_to_email).trim() : (env.RESEND_REPLY_TO || null),
      companySignature: String(row.company_signature || '').trim(),
      hourlySendLimit: Math.max(1, Number(row.hourly_send_limit ?? 60)),
      paused: Boolean(row.paused),
    };
  }

  private async getRecentSendCount(orgId: string, now: Date): Promise<number> {
    const sinceIso = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
    const { count } = await this.supabase
      .from('email_messages')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', orgId)
      .gte('created_at', sinceIso)
      .in('status', ['sending', 'accepted', 'delivered', 'bounced', 'complained']);
    return count ?? 0;
  }

  private async isSuppressed(orgId: string, email: string): Promise<string | null> {
    const { data } = await this.supabase
      .from('email_suppressions')
      .select('reason')
      .eq('organization_id', orgId)
      .eq('email', email)
      .maybeSingle();
    return data?.reason ? String(data.reason) : null;
  }

  private async updateEnrollmentEmailState(
    enrollmentId: string | null | undefined,
    patch: Record<string, unknown>
  ): Promise<void> {
    if (!enrollmentId) return;
    await this.supabase
      .from('campaign_enrollments')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', enrollmentId);
  }

  private async writeAudit(
    orgId: string,
    action: string,
    entityId: string,
    metadata: Record<string, unknown>,
    actorId?: string | null
  ): Promise<void> {
    try {
      await this.supabase.from('audit_logs').insert({
        organization_id: orgId,
        actor_id: actorId || null,
        action,
        entity: 'campaign',
        entity_id: entityId,
        metadata,
      });
    } catch {
      // Never break execution on non-critical audit insert
    }
  }

  /**
   * Sends a single individualized email for a campaign enrollment (standalone email or combined campaign).
   * Enforces suppression, DNC, valid email, idempotency, zero unresolved merge tags, and unsubscribe headers.
   */
  async sendSingleCampaignEmail(input: SendSingleEmailInput): Promise<SendSingleEmailResult> {
    const env = getServerEnv();
    const now = new Date();
    const nowIso = now.toISOString();
    const category = input.category || 'email_campaign';
    const attempts = (input.currentAttempts ?? 0) + 1;

    // 1. Validate DNC & unsubscribed flags on lead
    const customFields = (input.lead.custom_fields || {}) as Record<string, unknown>;
    const isUnsubscribed = Boolean(
      customFields.unsubscribed ||
      (input.lead.notes && String(input.lead.notes).toLowerCase().includes('unsubscribed'))
    );
    if (input.lead.do_not_call) {
      const reason = 'Skipped: Lead is marked Do Not Contact (DNC).';
      await this.updateEnrollmentEmailState(input.enrollmentId, {
        email_status: 'suppressed',
        email_last_error: reason,
      });
      return { status: 'suppressed', error: reason };
    }
    if (isUnsubscribed) {
      const reason = 'Skipped: Lead has unsubscribed from emails.';
      await this.updateEnrollmentEmailState(input.enrollmentId, {
        email_status: 'suppressed',
        email_last_error: reason,
      });
      return { status: 'suppressed', error: reason };
    }

    // 2. Validate email address format -> record explicit `skipped_no_email` when missing/invalid
    if (!isValidEmail(input.lead.email)) {
      const reason = 'Skipped: Lead has no valid email address.';
      await this.updateEnrollmentEmailState(input.enrollmentId, {
        email_status: 'skipped_no_email',
        email_last_error: reason,
        ...(input.automationEventId ? { email_automation_event_id: input.automationEventId } : {}),
      });
      return { status: 'skipped_no_email', automationEventId: input.automationEventId || null, error: reason };
    }
    const recipient = normalizeEmail(input.lead.email);

    // 3. Check email_suppressions table (bounced, complained, unsubscribed, manual)
    const suppressionReason = await this.isSuppressed(input.organizationId, recipient);
    if (suppressionReason) {
      const reason = `Skipped: Email address is suppressed (${suppressionReason}).`;
      await this.updateEnrollmentEmailState(input.enrollmentId, {
        email_status: 'suppressed',
        email_last_error: reason,
      });
      return { status: 'suppressed', error: reason };
    }

    // 4. Strict idempotency check (prevent duplicate sends for same campaign + lead + category or same idempotency_key)
    const { data: existingByCampLead } = await this.supabase
      .from('email_messages')
      .select('id, status, resend_id, subject, automation_event_id')
      .eq('organization_id', input.organizationId)
      .eq('campaign_id', input.campaignId)
      .eq('lead_id', input.lead.id)
      .eq('category', category)
      .in('status', ['queued', 'sending', 'accepted', 'delivered'])
      .limit(1)
      .maybeSingle();

    let existingMsg = existingByCampLead;
    if (!existingMsg && input.idempotencyKey) {
      const { data: existingByKey } = await this.supabase
        .from('email_messages')
        .select('id, status, resend_id, subject, automation_event_id')
        .eq('organization_id', input.organizationId)
        .eq('idempotency_key', input.idempotencyKey)
        .in('status', ['queued', 'sending', 'accepted', 'delivered'])
        .limit(1)
        .maybeSingle();
      existingMsg = existingByKey;
    }

    if (existingMsg) {
      await this.updateEnrollmentEmailState(input.enrollmentId, {
        email_status: existingMsg.status === 'delivered' ? 'delivered' : 'sent',
        email_message_id: existingMsg.id,
        email_resend_id: existingMsg.resend_id,
        email_subject: existingMsg.subject,
        email_automation_event_id: existingMsg.automation_event_id || input.automationEventId || null,
        email_last_error: null,
      });
      return {
        status: 'duplicate',
        messageId: existingMsg.id,
        resendId: existingMsg.resend_id,
        automationEventId: existingMsg.automation_event_id || input.automationEventId || null,
        renderedSubject: existingMsg.subject,
      };
    }

    // 5. Render personalized content with strict variable validation
    const { firstName, lastName, fullName } = splitLeadName(input.lead);
    const varCtx: TemplateVariableContext = {
      firstName,
      lastName,
      fullName,
      companyName: input.lead.company || '',
      email: recipient,
      phone: input.lead.phone || '',
      senderName: input.senderName,
    };

    const rendered = renderTemplateWithVariables(
      input.subjectTemplate,
      input.bodyTemplate,
      varCtx,
      input.signature
    );

    if (!rendered.valid) {
      const reason =
        rendered.unresolvedTags.length > 0
          ? `Blocked: Unresolved template variables (${rendered.unresolvedTags.join(', ')}).`
          : 'Blocked: Rendered subject or body is empty.';
      await this.updateEnrollmentEmailState(input.enrollmentId, {
        email_status: 'failed',
        email_attempts: attempts,
        email_last_error: reason,
      });
      return { status: 'failed', error: reason };
    }

    // 6. Validate sender email
    if (!input.senderEmail || !isValidEmail(input.senderEmail)) {
      const reason = 'Email sender address is not configured. Configure a verified sender in Email Settings.';
      await this.updateEnrollmentEmailState(input.enrollmentId, {
        email_status: 'failed',
        email_attempts: attempts,
        email_last_error: reason,
      });
      return { status: 'failed', error: reason };
    }

    // 7. Build unsubscribe URL, corporate signature & footer
    const appUrl = (env.PUBLIC_URL || env.NEXT_PUBLIC_APP_URL || 'https://80-20-ai-dialer.vercel.app').replace(/\/$/, '');
    const unsubSecret = env.EMAIL_UNSUBSCRIBE_SECRET || env.SUPABASE_SERVICE_ROLE_KEY || 'rm-unsubscribe-secret';
    const token = createUnsubscribeToken(
      { organizationId: input.organizationId, leadId: input.lead.id, email: recipient },
      unsubSecret,
      now.getTime()
    );
    const unsubscribeUrl = `${appUrl}/api/email/unsubscribe?token=${token}`;
    const corpSigConfig = await getOrgCorporateSignatureConfig(input.organizationId);
    const finalBodies = appendFooter(rendered.textBody, rendered.htmlBody, input.senderName, unsubscribeUrl, {
      corporateSignature: corpSigConfig,
      appUrl,
    });
    const fromHeader = formatFromHeader(input.senderName, input.senderEmail);

    // 8. Mark enrollment as sending
    await this.updateEnrollmentEmailState(input.enrollmentId, {
      email_status: 'sending',
      email_attempts: attempts,
      email_subject: rendered.subject,
      email_template_id: input.templateId || null,
    });

    // 9. Send individually via Resend (or dry-run / injected test sender)
    const sender: ResendSender = input.senderOverride
      ? input.senderOverride
      : input.dryRun
        ? {
            async send() {
              return { ok: true, id: `dryrun_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` };
            },
          }
        : createResendSender();

    const sendRes = await sender.send({
      organizationId: input.organizationId,
      to: recipient,
      from: fromHeader,
      replyTo: input.replyTo || null,
      subject: rendered.subject,
      html: finalBodies.htmlBody,
      text: finalBodies.textBody,
      idempotencyKey: input.idempotencyKey,
      unsubscribeUrl,
    });

    if (isResendError(sendRes)) {
      const retryable = sendRes.retryable && attempts < MAX_EMAIL_ATTEMPTS;
      const nextAttemptAt = retryable ? computeNextRetryIso(attempts, now) : null;
      await this.updateEnrollmentEmailState(input.enrollmentId, {
        email_status: retryable ? 'retry' : 'failed',
        email_attempts: attempts,
        email_next_attempt_at: nextAttemptAt,
        email_last_error: sendRes.error,
      });

      // Record failed attempt in email_messages if permanently failed so history shows it
      if (!retryable) {
        await this.supabase.from('email_messages').insert({
          organization_id: input.organizationId,
          lead_id: input.lead.id,
          campaign_id: input.campaignId,
          call_session_id: input.callSessionId || null,
          to_email: recipient,
          from_email: fromHeader,
          reply_to: input.replyTo || null,
          subject: rendered.subject,
          html_body: finalBodies.htmlBody,
          text_body: finalBodies.textBody,
          category,
          sender_name: input.senderName,
          template_name: input.templateName || null,
          automation_event_id: input.automationEventId || null,
          idempotency_key: `${input.idempotencyKey}:failed:${attempts}`,
          status: 'failed',
          last_error: sendRes.error,
          created_at: nowIso,
          updated_at: nowIso,
        });
      }

      return {
        status: retryable ? 'retry' : 'failed',
        error: sendRes.error,
        nextAttemptAt,
        renderedSubject: rendered.subject,
      };
    }

    // 10. Persist accepted message record (distinguishing provider acceptance from webhook delivery)
    const { data: msgRow, error: msgErr } = await this.supabase
      .from('email_messages')
      .insert({
        organization_id: input.organizationId,
        lead_id: input.lead.id,
        campaign_id: input.campaignId,
        call_session_id: input.callSessionId || null,
        to_email: recipient,
        from_email: fromHeader,
        reply_to: input.replyTo || null,
        subject: rendered.subject,
        html_body: finalBodies.htmlBody,
        text_body: finalBodies.textBody,
        category,
        sender_name: input.senderName,
        template_name: input.templateName || null,
        automation_event_id: input.automationEventId || null,
        resend_id: sendRes.id,
        idempotency_key: input.idempotencyKey,
        status: 'accepted',
        accepted_at: nowIso,
        last_error: null,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('id')
      .maybeSingle();

    if (msgErr && msgErr.code !== '23505') {
      console.error('[EmailCampaignService] Failed to record sent email_message:', msgErr.message);
    }

    await this.updateEnrollmentEmailState(input.enrollmentId, {
      email_status: 'sent',
      email_message_id: msgRow?.id || null,
      email_resend_id: sendRes.id,
      email_subject: rendered.subject,
      email_template_id: input.templateId || null,
      email_automation_event_id: input.automationEventId || null,
      email_sent_at: nowIso,
      email_attempts: attempts,
      email_next_attempt_at: null,
      email_last_error: null,
    });

    return {
      status: 'sent',
      resendId: sendRes.id,
      messageId: msgRow?.id || null,
      automationEventId: input.automationEventId || null,
      renderedSubject: rendered.subject,
    };
  }

  /**
   * Launches an email campaign: queues all pending enrollments and processes the initial batch.
   */
  async launchCampaign(
    campaignId: string,
    orgId: string,
    actorId?: string | null,
    opts?: { batchSize?: number; dryRun?: boolean; senderOverride?: ResendSender }
  ): Promise<EmailCampaignBatchResult> {
    const { data: campaign, error: campErr } = await this.supabase
      .from('campaigns')
      .select('*')
      .eq('id', campaignId)
      .eq('organization_id', orgId)
      .maybeSingle();

    if (campErr || !campaign) {
      throw new Error('Campaign not found.');
    }

    const orgCfg = await this.getOrgEmailConfig(orgId);
    const senderEmail = campaign.email_sender_address || orgCfg.senderEmail;
    if (!senderEmail || !isValidEmail(senderEmail)) {
      throw new Error('Verified Resend sender email is not configured. Please update Email Settings first.');
    }

    // Verify subject & body exist (from template or campaign)
    const { subjectTemplate, bodyTemplate } = await this.resolveCampaignTemplate(campaign, orgId);
    if (!subjectTemplate || !bodyTemplate) {
      throw new Error('Campaign is missing an email template or subject/body content.');
    }

    const nowIso = new Date().toISOString();

    // Update campaign to running
    await this.supabase
      .from('campaigns')
      .update({
        status: 'running',
        email_campaign_status: 'running',
        started_at: campaign.started_at || nowIso,
        updated_at: nowIso,
      })
      .eq('id', campaignId)
      .eq('organization_id', orgId);

    // Queue all pending enrollments for email delivery
    await this.supabase
      .from('campaign_enrollments')
      .update({
        email_status: 'queued',
        email_queued_at: nowIso,
        email_next_attempt_at: null,
        email_last_error: null,
        updated_at: nowIso,
      })
      .eq('campaign_id', campaignId)
      .eq('organization_id', orgId)
      .in('email_status', ['pending', 'skipped']);

    await this.writeAudit(orgId, 'campaign.email_launched', campaignId, { campaignName: campaign.name }, actorId);

    return this.processBatch(campaignId, orgId, {
      batchSize: opts?.batchSize ?? 25,
      dryRun: opts?.dryRun,
      senderOverride: opts?.senderOverride,
    });
  }

  /**
   * Resolves the subject, body, templateId, and templateName for a campaign.
   */
  private async resolveCampaignTemplate(
    campaign: any,
    orgId: string
  ): Promise<{
    subjectTemplate: string;
    bodyTemplate: string;
    templateId: string | null;
    templateName: string | null;
    signature: string | null;
  }> {
    let subjectTemplate = '';
    let bodyTemplate = '';
    let templateId: string | null = campaign.email_template_id || null;
    let templateName: string | null = null;
    let signature: string | null = null;

    if (templateId) {
      const { data: tpl } = await this.supabase
        .from('email_templates')
        .select('id, name, subject, body_text')
        .eq('id', templateId)
        .eq('organization_id', orgId)
        .maybeSingle();
      if (tpl) {
        subjectTemplate = String(tpl.subject || '').trim();
        bodyTemplate = String(tpl.body_text || '').trim();
        templateName = String(tpl.name || '');
      }
    }

    // Fallback to campaign.email_instructions JSON if embedded
    if ((!subjectTemplate || !bodyTemplate) && campaign.email_instructions) {
      try {
        const parsed = JSON.parse(String(campaign.email_instructions));
        if (!subjectTemplate && parsed.emailSubject) subjectTemplate = String(parsed.emailSubject).trim();
        if (!bodyTemplate && parsed.emailBody) bodyTemplate = String(parsed.emailBody).trim();
        if (parsed.companySignature) signature = String(parsed.companySignature).trim();
      } catch {
        // Plain text instructions
      }
    }

    return { subjectTemplate, bodyTemplate, templateId, templateName, signature };
  }

  /**
   * Processes a batch of queued/retry email enrollments for a running email campaign.
   */
  async processBatch(
    campaignId: string,
    orgId: string,
    opts?: { batchSize?: number; concurrency?: number; dryRun?: boolean; senderOverride?: ResendSender }
  ): Promise<EmailCampaignBatchResult> {
    const result: EmailCampaignBatchResult = {
      campaignId,
      processed: 0,
      sent: 0,
      suppressed: 0,
      retried: 0,
      failed: 0,
      skippedDuplicate: 0,
      rateLimited: 0,
      completedCampaign: false,
      errors: [],
    };

    const { data: campaign } = await this.supabase
      .from('campaigns')
      .select('*')
      .eq('id', campaignId)
      .eq('organization_id', orgId)
      .maybeSingle();

    if (!campaign || campaign.status !== 'running' || campaign.email_campaign_status === 'paused' || campaign.email_campaign_status === 'cancelled') {
      return result;
    }

    const orgCfg = await this.getOrgEmailConfig(orgId);
    if (orgCfg.paused) {
      result.errors.push('Email sending is globally paused in Email Settings.');
      return result;
    }

    const senderName = String(campaign.email_sender_name || orgCfg.senderName || DEFAULT_EMAIL_SENDER_NAME).trim();
    const senderEmail = String(campaign.email_sender_address || orgCfg.senderEmail || '').trim();
    const replyTo = campaign.email_reply_to || orgCfg.replyTo || null;
    const { subjectTemplate, bodyTemplate, templateId, templateName, signature } = await this.resolveCampaignTemplate(campaign, orgId);
    const effectiveSignature = signature || orgCfg.companySignature || null;

    if (!subjectTemplate || !bodyTemplate) {
      result.errors.push('Campaign template subject or body is missing.');
      return result;
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const batchSize = Math.min(Math.max(opts?.batchSize ?? 25, 1), 100);
    const concurrency = Math.min(Math.max(opts?.concurrency ?? 3, 1), 5);

    // Rate-limit check
    const recentCount = await this.getRecentSendCount(orgId, now);
    let remainingHourlyBudget = Math.max(0, orgCfg.hourlySendLimit - recentCount);

    // Load due enrollments
    const { data: enrollments, error: enrollErr } = await this.supabase
      .from('campaign_enrollments')
      .select('id, lead_id, email_status, email_attempts, email_next_attempt_at, leads:lead_id(id, name, first_name, last_name, company, email, phone, do_not_call, notes, custom_fields)')
      .eq('campaign_id', campaignId)
      .eq('organization_id', orgId)
      .in('email_status', ['queued', 'retry'])
      .or(`email_next_attempt_at.is.null,email_next_attempt_at.lte.${nowIso}`)
      .order('created_at', { ascending: true })
      .limit(batchSize);

    if (enrollErr) {
      result.errors.push(enrollErr.message);
      return result;
    }

    const queue = (enrollments || []) as any[];
    if (queue.length === 0) {
      await this.checkAndCompleteStandaloneEmailCampaign(campaign);
      result.completedCampaign = await this.isCampaignCompleted(campaignId);
      return result;
    }

    // Process in controlled concurrency chunks
    for (let i = 0; i < queue.length; i += concurrency) {
      // Re-check pause/cancel state between chunks
      if (i > 0) {
        const { data: freshCamp } = await this.supabase
          .from('campaigns')
          .select('status, email_campaign_status')
          .eq('id', campaignId)
          .maybeSingle();
        if (!freshCamp || freshCamp.status !== 'running' || freshCamp.email_campaign_status !== 'running') {
          break;
        }
      }

      const chunk = queue.slice(i, i + concurrency);
      const chunkPromises = chunk.map(async (row) => {
        const lead = Array.isArray(row.leads) ? row.leads[0] : row.leads;
        if (!lead) {
          await this.updateEnrollmentEmailState(row.id, {
            email_status: 'failed',
            email_last_error: 'Lead record no longer exists.',
          });
          result.processed += 1;
          result.failed += 1;
          return;
        }

        if (remainingHourlyBudget <= 0) {
          const nextHour = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
          await this.updateEnrollmentEmailState(row.id, {
            email_status: 'queued',
            email_next_attempt_at: nextHour,
            email_last_error: `Deferred: hourly send limit (${orgCfg.hourlySendLimit}/hr) reached.`,
          });
          result.rateLimited += 1;
          return;
        }
        remainingHourlyBudget -= 1;

        result.processed += 1;
        const outcome = await this.sendSingleCampaignEmail({
          organizationId: orgId,
          campaignId,
          enrollmentId: row.id,
          lead,
          subjectTemplate,
          bodyTemplate,
          templateId,
          templateName,
          senderName,
          senderEmail,
          replyTo,
          signature: effectiveSignature,
          category: 'email_campaign',
          idempotencyKey: `email_camp:${campaignId}:${lead.id}`,
          currentAttempts: Number(row.email_attempts ?? 0),
          dryRun: opts?.dryRun,
          senderOverride: opts?.senderOverride,
        });

        if (outcome.status === 'sent') result.sent += 1;
        else if (outcome.status === 'suppressed' || outcome.status === 'skipped_no_email') result.suppressed += 1;
        else if (outcome.status === 'retry') result.retried += 1;
        else if (outcome.status === 'duplicate') result.skippedDuplicate += 1;
        else {
          result.failed += 1;
          if (outcome.error) result.errors.push(`${lead.email || lead.id}: ${outcome.error}`);
        }
      });

      await Promise.all(chunkPromises);
    }

    await this.checkAndCompleteStandaloneEmailCampaign(campaign);
    result.completedCampaign = await this.isCampaignCompleted(campaignId);
    return result;
  }

  private async checkAndCompleteStandaloneEmailCampaign(campaign: any): Promise<void> {
    // Only auto-complete standalone email campaigns here (combined campaigns complete when calling finishes too)
    if (campaign.campaign_type !== 'email') return;

    const { count: remaining } = await this.supabase
      .from('campaign_enrollments')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaign.id)
      .in('email_status', ['pending', 'queued', 'sending', 'retry']);

    if ((remaining ?? 0) === 0) {
      const nowIso = new Date().toISOString();
      await this.supabase
        .from('campaigns')
        .update({
          status: 'completed',
          email_campaign_status: 'completed',
          completed_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', campaign.id)
        .eq('status', 'running');
    }
  }

  private async isCampaignCompleted(campaignId: string): Promise<boolean> {
    const { data } = await this.supabase
      .from('campaigns')
      .select('status')
      .eq('id', campaignId)
      .maybeSingle();
    return data?.status === 'completed';
  }

  async pauseCampaign(campaignId: string, orgId: string, actorId?: string | null): Promise<void> {
    const nowIso = new Date().toISOString();
    const { error } = await this.supabase
      .from('campaigns')
      .update({
        status: 'paused',
        email_campaign_status: 'paused',
        updated_at: nowIso,
      })
      .eq('id', campaignId)
      .eq('organization_id', orgId);
    if (error) throw error;
    await this.writeAudit(orgId, 'campaign.email_paused', campaignId, {}, actorId);
  }

  async resumeCampaign(
    campaignId: string,
    orgId: string,
    actorId?: string | null,
    opts?: { dryRun?: boolean; senderOverride?: ResendSender }
  ): Promise<EmailCampaignBatchResult> {
    const nowIso = new Date().toISOString();
    const { error } = await this.supabase
      .from('campaigns')
      .update({
        status: 'running',
        email_campaign_status: 'running',
        updated_at: nowIso,
      })
      .eq('id', campaignId)
      .eq('organization_id', orgId);
    if (error) throw error;
    await this.writeAudit(orgId, 'campaign.email_resumed', campaignId, {}, actorId);
    return this.processBatch(campaignId, orgId, opts);
  }

  async cancelCampaign(campaignId: string, orgId: string, actorId?: string | null): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.supabase
      .from('campaigns')
      .update({
        status: 'cancelled',
        email_campaign_status: 'cancelled',
        updated_at: nowIso,
      })
      .eq('id', campaignId)
      .eq('organization_id', orgId);

    // Cancel unsent queued/pending/retry enrollments without touching already sent/delivered emails
    await this.supabase
      .from('campaign_enrollments')
      .update({
        email_status: 'skipped',
        email_last_error: 'Campaign cancelled before email was sent.',
        updated_at: nowIso,
      })
      .eq('campaign_id', campaignId)
      .eq('organization_id', orgId)
      .in('email_status', ['pending', 'queued', 'retry']);

    await this.writeAudit(orgId, 'campaign.email_cancelled', campaignId, {}, actorId);
  }

  /**
   * Re-queues failed or retry-pending emails in a campaign for immediate retry.
   */
  async retryFailed(
    campaignId: string,
    orgId: string,
    actorId?: string | null,
    opts?: { dryRun?: boolean; senderOverride?: ResendSender }
  ): Promise<{ requeued: number; batch: EmailCampaignBatchResult }> {
    const nowIso = new Date().toISOString();

    const { data: updated } = await this.supabase
      .from('campaign_enrollments')
      .update({
        email_status: 'queued',
        email_attempts: 0,
        email_next_attempt_at: null,
        email_last_error: null,
        updated_at: nowIso,
      })
      .eq('campaign_id', campaignId)
      .eq('organization_id', orgId)
      .in('email_status', ['failed', 'retry'])
      .select('id');

    const requeued = (updated || []).length;

    if (requeued > 0) {
      await this.supabase
        .from('campaigns')
        .update({
          status: 'running',
          email_campaign_status: 'running',
          updated_at: nowIso,
        })
        .eq('id', campaignId)
        .eq('organization_id', orgId);
      await this.writeAudit(orgId, 'campaign.email_retry_failed', campaignId, { requeued }, actorId);
    }

    const batch = await this.processBatch(campaignId, orgId, opts);
    return { requeued, batch };
  }

  /**
   * Sends a controlled test email to an explicit authorized test address using sample/preview lead data.
   */
  async sendTestEmail(
    orgId: string,
    input: {
      toEmail: string;
      subjectTemplate: string;
      bodyTemplate: string;
      senderName?: string;
      senderEmail?: string;
      replyTo?: string | null;
      signature?: string | null;
      templateId?: string | null;
      templateName?: string | null;
      leadId?: string | null;
      sampleLead?: TemplateVariableContext;
      dryRun?: boolean;
      senderOverride?: ResendSender;
    }
  ): Promise<{ ok: boolean; resendId?: string; messageId?: string | null; renderedSubject: string; error?: string }> {
    if (!isValidEmail(input.toEmail)) {
      return { ok: false, renderedSubject: input.subjectTemplate, error: 'Invalid test recipient email address.' };
    }

    const orgCfg = await this.getOrgEmailConfig(orgId);
    const senderName = (input.senderName || orgCfg.senderName || DEFAULT_EMAIL_SENDER_NAME).trim();
    const senderEmail = (input.senderEmail || orgCfg.senderEmail || '').trim();
    const replyTo = input.replyTo !== undefined ? input.replyTo : orgCfg.replyTo;
    const signature = input.signature !== undefined ? input.signature : orgCfg.companySignature;

    if (!senderEmail || !isValidEmail(senderEmail)) {
      return { ok: false, renderedSubject: input.subjectTemplate, error: 'Verified sender email is not configured.' };
    }

    const rendered = renderTemplateWithVariables(
      input.subjectTemplate,
      input.bodyTemplate,
      {
        firstName: input.sampleLead?.firstName || 'Alex',
        lastName: input.sampleLead?.lastName || 'Morgan',
        fullName: input.sampleLead?.fullName || 'Alex Morgan',
        companyName: input.sampleLead?.companyName || 'Sample Plastics Corp',
        email: input.toEmail,
        phone: input.sampleLead?.phone || '+13025550199',
        senderName,
      },
      signature
    );

    if (!rendered.valid) {
      return {
        ok: false,
        renderedSubject: rendered.subject,
        error:
          rendered.unresolvedTags.length > 0
            ? `Unresolved variables: ${rendered.unresolvedTags.join(', ')}`
            : 'Rendered email subject or body is empty.',
      };
    }

    const sender: ResendSender = input.senderOverride
      ? input.senderOverride
      : input.dryRun
        ? {
            async send() {
              return { ok: true, id: `dryrun_test_${Date.now()}` };
            },
          }
        : createResendSender();

    const env = getServerEnv();
    const appUrl = (env.PUBLIC_URL || env.NEXT_PUBLIC_APP_URL || 'https://80-20-ai-dialer.vercel.app').replace(/\/$/, '');
    const normalizedTo = normalizeEmail(input.toEmail);
    const fromHeader = formatFromHeader(senderName, senderEmail);
    const idempotencyKey = `test_email:${orgId}:${Date.now()}`;
    const corpSigConfig = await getOrgCorporateSignatureConfig(orgId);
    const signedTest = applyCorporateSignature({
      html: rendered.htmlBody,
      text: rendered.textBody,
      config: corpSigConfig,
      appUrl,
    });
    const res = await sender.send({
      organizationId: orgId,
      to: normalizedTo,
      from: fromHeader,
      replyTo: replyTo || null,
      subject: rendered.subject,
      html: signedTest.html,
      text: signedTest.text,
      idempotencyKey,
      unsubscribeUrl: `${appUrl}/api/email/unsubscribe?preview=1`,
    });

    if (isResendError(res)) {
      return { ok: false, renderedSubject: rendered.subject, error: res.error };
    }

    // Persist test email record linked to the lead so CRM Lead Details -> Activity Timeline & webhook delivery tracking work end-to-end
    let messageId: string | null = null;
    try {
      let resolvedLeadId = input.leadId || null;
      if (!resolvedLeadId) {
        const { data: matchedLead } = await this.supabase
          .from('leads')
          .select('id')
          .eq('organization_id', orgId)
          .ilike('email', normalizedTo)
          .is('deleted_at', null)
          .limit(1)
          .maybeSingle();
        resolvedLeadId = matchedLead?.id || null;
      }
      const nowIso = new Date().toISOString();
      const { data: insertedMsg } = await this.supabase
        .from('email_messages')
        .insert({
          organization_id: orgId,
          lead_id: resolvedLeadId,
          campaign_id: null,
          call_session_id: null,
          job_id: null,
          template_id: input.templateId || null,
          to_email: normalizedTo,
          from_email: fromHeader,
          reply_to: replyTo || null,
          subject: rendered.subject,
          html_body: signedTest.html,
          text_body: signedTest.text,
          category: 'test_email',
          sender_name: senderName,
          template_name: input.templateName || null,
          resend_id: res.id,
          idempotency_key: idempotencyKey,
          status: 'accepted',
          accepted_at: nowIso,
          last_error: null,
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('id')
        .maybeSingle();
      messageId = insertedMsg?.id || null;
    } catch (persistErr) {
      console.error('[EmailCampaignService] Failed to persist test email record:', persistErr);
    }

    return { ok: true, resendId: res.id, messageId, renderedSubject: rendered.subject };
  }

  /**
   * Processes due batches for all running email campaigns (invoked by cron & tick).
   */
  async processAllRunningEmailCampaigns(opts?: {
    organizationId?: string;
    batchSize?: number;
    dryRun?: boolean;
    senderOverride?: ResendSender;
  }): Promise<{ campaignsChecked: number; totalSent: number; totalFailed: number; totalRateLimited: number }> {
    let query = this.supabase
      .from('campaigns')
      .select('id, organization_id, campaign_type, status, email_campaign_status')
      .eq('status', 'running')
      .eq('email_campaign_status', 'running')
      .in('campaign_type', ['email', 'combined']);

    if (opts?.organizationId) {
      query = query.eq('organization_id', opts.organizationId);
    }

    const { data: running } = await query.limit(20);
    const list = (running || []) as any[];

    let totalSent = 0;
    let totalFailed = 0;
    let totalRateLimited = 0;

    for (const camp of list) {
      const batch = await this.processBatch(camp.id, camp.organization_id, {
        batchSize: opts?.batchSize ?? 20,
        dryRun: opts?.dryRun,
        senderOverride: opts?.senderOverride,
      });
      totalSent += batch.sent;
      totalFailed += batch.failed;
      totalRateLimited += batch.rateLimited;
    }

    return {
      campaignsChecked: list.length,
      totalSent,
      totalFailed,
      totalRateLimited,
    };
  }
}
