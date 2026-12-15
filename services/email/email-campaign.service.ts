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
import { EmailRenderError, renderOutgoingEmail } from '@/services/email/email-renderer';
import { createUnsubscribeToken } from '@/services/email/unsubscribe-token';
import {
  applyCorporateSignature,
  DEFAULT_EMAIL_SENDER_NAME,
  formatSenderFromHeader,
  getOrgCorporateSignatureConfig,
  resolveAuthoritativeReplyTo,
  resolveAuthoritativeSenderEmail,
  resolveAuthoritativeSenderName,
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
  reclaimedStale?: number;
  avgProcessingMs?: number;
  completedCampaign: boolean;
  errors: string[];
}

export interface CampaignEmailDeliveryStats {
  totalAssignedLeads: number;
  validEmailAddresses: number;
  queued: number;
  processing: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  failed: number;
  awaitingRetry: number;
  skippedOrSuppressed: number;
  remaining: number;
  emailComplete: boolean;
}

export interface EnqueueCampaignEmailsResult {
  totalAssigned: number;
  enqueued: number;
  skippedInvalid: number;
  skippedSuppressed: number;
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
    unsubscribed?: boolean | null;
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
  corporateSignatureConfig?: Awaited<ReturnType<typeof getOrgCorporateSignatureConfig>>;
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
  statusCode?: number | null;
  retryAfterSeconds?: number | null;
  processingMs?: number;
  nextAttemptAt?: string | null;
}

const RETRY_MINUTES = [1, 5, 15, 60];
const MAX_EMAIL_ATTEMPTS = 5;

function computeNextRetryIso(attempts: number, now: Date, retryAfterSeconds?: number | null): string {
  const backoffMs = (RETRY_MINUTES[Math.min(Math.max(attempts - 1, 0), RETRY_MINUTES.length - 1)] ?? 60) * 60 * 1000;
  const retryAfterMs = retryAfterSeconds && retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : 0;
  return new Date(now.getTime() + Math.max(backoffMs, retryAfterMs)).toISOString();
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
      senderName: resolveAuthoritativeSenderName(row.sender_name),
      senderEmail: resolveAuthoritativeSenderEmail(row.sender_email || env.RESEND_FROM_EMAIL),
      replyTo: resolveAuthoritativeReplyTo(row.reply_to_email || env.RESEND_REPLY_TO),
      companySignature: String(row.company_signature || '').trim(),
      hourlySendLimit: Math.max(1, Number(row.hourly_send_limit ?? 1000)),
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
      input.lead.unsubscribed ||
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

    // 7. Build unsubscribe URL, centralized Markdown-to-HTML rendering, corporate signature & footer
    const appUrl = (env.PUBLIC_URL || env.NEXT_PUBLIC_APP_URL || 'https://80-20-ai-dialer.vercel.app').replace(/\/$/, '');
    const unsubSecret = env.EMAIL_UNSUBSCRIBE_SECRET || env.SUPABASE_SERVICE_ROLE_KEY || 'rm-unsubscribe-secret';
    const token = createUnsubscribeToken(
      { organizationId: input.organizationId, leadId: input.lead.id, email: recipient },
      unsubSecret,
      now.getTime()
    );
    const unsubscribeUrl = `${appUrl}/api/email/unsubscribe?token=${token}`;
    const corpSigConfig = input.corporateSignatureConfig ?? (await getOrgCorporateSignatureConfig(input.organizationId));
    let finalBodies: { textBody: string; htmlBody: string };
    try {
      finalBodies = appendFooter(rendered.textBody, rendered.htmlBody, input.senderName, unsubscribeUrl, {
        corporateSignature: corpSigConfig,
        appUrl,
      });
    } catch (renderErr) {
      const renderReason =
        renderErr instanceof EmailRenderError
          ? `Blocked: Email rendering failed (${renderErr.code}): ${renderErr.message}`
          : `Blocked: Email rendering failed: ${renderErr instanceof Error ? renderErr.message : String(renderErr)}`;
      console.error('[EmailCampaignService] Refusing to send unrendered email:', renderReason);
      await this.updateEnrollmentEmailState(input.enrollmentId, {
        email_status: 'failed',
        email_attempts: attempts,
        email_last_error: renderReason,
      });
      return { status: 'failed', error: renderReason };
    }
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

    const sendStartedAt = Date.now();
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
    const processingMs = Math.max(1, Date.now() - sendStartedAt);

    if (isResendError(sendRes)) {
      const retryable = sendRes.retryable && attempts < MAX_EMAIL_ATTEMPTS;
      const nextAttemptAt = retryable ? computeNextRetryIso(attempts, now, sendRes.retryAfterSeconds) : null;
      await this.updateEnrollmentEmailState(input.enrollmentId, {
        email_status: retryable ? 'retrying' : 'failed',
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
        statusCode: sendRes.statusCode ?? null,
        retryAfterSeconds: sendRes.retryAfterSeconds ?? null,
        processingMs,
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
      processingMs,
    };
  }

  /**
   * Atomically creates campaign-scoped email jobs for every assigned lead in a campaign.
   * Uses campaign-specific delivery identity (organization_id, campaign_id, lead_id, email_action)
   * so a lead assigned to multiple campaigns receives each campaign's email independently.
   */
  async enqueueCampaignJobs(
    campaignId: string,
    orgId: string,
    emailAction: string = 'campaign_send'
  ): Promise<EnqueueCampaignEmailsResult> {
    try {
      const { data, error } = await this.supabase.rpc('enqueue_campaign_email_jobs', {
        p_organization_id: orgId,
        p_campaign_id: campaignId,
        p_email_action: emailAction,
      });
      if (!error && data && typeof data === 'object') {
        const res = data as Record<string, unknown>;
        return {
          totalAssigned: Number(res.totalAssigned ?? 0),
          enqueued: Number(res.enqueued ?? 0),
          skippedInvalid: Number(res.skippedInvalid ?? 0),
          skippedSuppressed: Number(res.skippedSuppressed ?? 0),
        };
      }
    } catch {
      // Fallback for mock/test environments without SQL RPC
    }

    // Fallback: set enrollment email_status to queued for pending rows
    const nowIso = new Date().toISOString();
    const { data: updated } = await this.supabase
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
      .in('email_status', ['pending', 'skipped'])
      .select('id');

    const count = (updated || []).length;
    return {
      totalAssigned: count,
      enqueued: count,
      skippedInvalid: 0,
      skippedSuppressed: 0,
    };
  }

  /**
   * Recovers expired processing email jobs without ever resending already-accepted emails.
   */
  async reclaimStaleJobs(orgId?: string): Promise<number> {
    try {
      const { data, error } = await this.supabase.rpc('reclaim_stale_campaign_email_jobs', {
        p_organization_id: orgId ?? null,
      });
      if (!error && typeof data === 'number') {
        return data;
      }
    } catch {
      // Non-fatal in mock environments
    }
    return 0;
  }

  /**
   * Returns accurate 12-metric campaign email delivery statistics via O(1) SQL aggregation.
   */
  async getCampaignEmailDeliveryStats(campaignId: string, orgId: string): Promise<CampaignEmailDeliveryStats> {
    try {
      const { data, error } = await this.supabase.rpc('get_campaign_email_delivery_stats', {
        p_organization_id: orgId,
        p_campaign_id: campaignId,
      });
      if (!error && data && typeof data === 'object') {
        const d = data as Record<string, unknown>;
        return {
          totalAssignedLeads: Number(d.totalAssignedLeads ?? 0),
          validEmailAddresses: Number(d.validEmailAddresses ?? 0),
          queued: Number(d.queued ?? 0),
          processing: Number(d.processing ?? 0),
          sent: Number(d.sent ?? 0),
          delivered: Number(d.delivered ?? 0),
          opened: Number(d.opened ?? 0),
          clicked: Number(d.clicked ?? 0),
          bounced: Number(d.bounced ?? 0),
          failed: Number(d.failed ?? 0),
          awaitingRetry: Number(d.awaitingRetry ?? 0),
          skippedOrSuppressed: Number(d.skippedOrSuppressed ?? 0),
          remaining: Number(d.remaining ?? 0),
          emailComplete: Boolean(d.emailComplete),
        };
      }
    } catch {
      // Fallback below
    }

    const { data: rows } = await this.supabase
      .from('campaign_enrollments')
      .select('email_status, email_sent_at, email_delivered_at, email_opened_at, email_clicked_at, email_bounced_at, leads:lead_id(email)')
      .eq('campaign_id', campaignId)
      .eq('organization_id', orgId);

    const list = (rows || []) as any[];
    let validEmailAddresses = 0;
    let queued = 0;
    let processing = 0;
    let sent = 0;
    let delivered = 0;
    let opened = 0;
    let clicked = 0;
    let bounced = 0;
    let failed = 0;
    let awaitingRetry = 0;
    let skippedOrSuppressed = 0;

    for (const r of list) {
      const lead = Array.isArray(r.leads) ? r.leads[0] : r.leads;
      if (isValidEmail(lead?.email)) validEmailAddresses++;
      const st = String(r.email_status || 'pending');
      if (st === 'pending' || st === 'queued') queued++;
      else if (st === 'sending' || st === 'processing') processing++;
      else if (st === 'retry' || st === 'retrying') awaitingRetry++;
      else if (st === 'failed') failed++;
      else if (st === 'skipped' || st === 'skipped_no_email' || st === 'suppressed' || st === 'cancelled') skippedOrSuppressed++;
      if (['sent', 'delivered', 'opened', 'clicked'].includes(st) || r.email_sent_at) sent++;
      if (['delivered', 'opened', 'clicked'].includes(st) || r.email_delivered_at) delivered++;
      if (['opened', 'clicked'].includes(st) || r.email_opened_at) opened++;
      if (st === 'clicked' || r.email_clicked_at) clicked++;
      if (['bounced', 'complained'].includes(st) || r.email_bounced_at) bounced++;
    }

    const remaining = queued + processing + awaitingRetry;
    return {
      totalAssignedLeads: list.length,
      validEmailAddresses,
      queued,
      processing,
      sent,
      delivered,
      opened,
      clicked,
      bounced,
      failed,
      awaitingRetry,
      skippedOrSuppressed,
      remaining,
      emailComplete: remaining === 0 && list.length > 0,
    };
  }

  /**
   * Launches an email campaign (standalone or the email workflow of a combined campaign):
   * Atomically enqueues all assigned leads into campaign_email_jobs and processes the initial batch.
   */
  async launchCampaign(
    campaignId: string,
    orgId: string,
    actorId?: string | null,
    opts?: { batchSize?: number; concurrency?: number; dryRun?: boolean; senderOverride?: ResendSender }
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
    const senderEmail = resolveAuthoritativeSenderEmail(campaign.email_sender_address || orgCfg.senderEmail);
    if (!senderEmail || !isValidEmail(senderEmail)) {
      throw new Error('Verified Resend sender email is not configured. Please update Email Settings first.');
    }

    // Verify subject & body exist (from template or campaign)
    const { subjectTemplate, bodyTemplate } = await this.resolveCampaignTemplate(campaign, orgId);
    if (!subjectTemplate || !bodyTemplate) {
      throw new Error('Campaign is missing an email template or subject/body content.');
    }

    const nowIso = new Date().toISOString();

    // Update campaign to running (never write non-existent started_at column; verify DB update succeeds)
    const { error: campUpdErr } = await this.supabase
      .from('campaigns')
      .update({
        status: 'running',
        email_campaign_status: 'running',
        updated_at: nowIso,
      })
      .eq('id', campaignId)
      .eq('organization_id', orgId);

    if (campUpdErr) {
      throw new Error(`Failed to transition campaign email status to running: ${campUpdErr.message}`);
    }

    // Atomically enqueue every assigned lead for THIS campaign (no cross-campaign dedup!)
    const enqueueRes = await this.enqueueCampaignJobs(campaignId, orgId, 'campaign_send');

    await this.writeAudit(
      orgId,
      'campaign.email_launched',
      campaignId,
      {
        campaignName: campaign.name,
        totalAssigned: enqueueRes.totalAssigned,
        enqueued: enqueueRes.enqueued,
        skippedInvalid: enqueueRes.skippedInvalid,
        skippedSuppressed: enqueueRes.skippedSuppressed,
      },
      actorId
    );

    return this.processBatch(campaignId, orgId, {
      batchSize: opts?.batchSize ?? 50,
      concurrency: opts?.concurrency ?? 8,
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
   * Processes a batch of queued/retrying email jobs for a running campaign using atomic
   * FOR UPDATE SKIP LOCKED job claiming, controlled concurrency, and Resend 429/5xx backoff.
   */
  async processBatch(
    campaignId: string,
    orgId: string,
    opts?: { batchSize?: number; concurrency?: number; workerId?: string; dryRun?: boolean; senderOverride?: ResendSender }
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
      reclaimedStale: 0,
      avgProcessingMs: 0,
      completedCampaign: false,
      errors: [],
    };

    const { data: campaign } = await this.supabase
      .from('campaigns')
      .select('*')
      .eq('id', campaignId)
      .eq('organization_id', orgId)
      .maybeSingle();

    if (
      !campaign ||
      ['paused', 'cancelled', 'archived', 'draft'].includes(String(campaign.status || '')) ||
      campaign.email_campaign_status === 'paused' ||
      campaign.email_campaign_status === 'cancelled'
    ) {
      return result;
    }

    const orgCfg = await this.getOrgEmailConfig(orgId);
    if (orgCfg.paused) {
      result.errors.push('Email sending is globally paused in Email Settings.');
      return result;
    }

    const senderName = resolveAuthoritativeSenderName(campaign.email_sender_name || orgCfg.senderName);
    const senderEmail = resolveAuthoritativeSenderEmail(campaign.email_sender_address || orgCfg.senderEmail);
    const replyTo = resolveAuthoritativeReplyTo(campaign.email_reply_to || orgCfg.replyTo);
    const { subjectTemplate, bodyTemplate, templateId, templateName, signature } = await this.resolveCampaignTemplate(campaign, orgId);
    const effectiveSignature = signature || orgCfg.companySignature || null;
    const preloadedCorpSigConfig = await getOrgCorporateSignatureConfig(orgId);

    if (!subjectTemplate || !bodyTemplate) {
      result.errors.push('Campaign template subject or body is missing.');
      return result;
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const batchSize = Math.min(Math.max(opts?.batchSize ?? 50, 1), 200);
    const concurrency = Math.min(Math.max(opts?.concurrency ?? 8, 1), 10);
    const workerId = opts?.workerId || `email_worker_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    // Rate-limit check
    const recentCount = await this.getRecentSendCount(orgId, now);
    let remainingHourlyBudget = Math.max(0, orgCfg.hourlySendLimit - recentCount);

    // Only auto-enqueue bulk campaign_send jobs for standalone email campaigns
    // (combined & calling campaigns enqueue post-call follow-ups immediately per finalized call outcome)
    if (campaign.campaign_type === 'email') {
      await this.enqueueCampaignJobs(campaignId, orgId, 'campaign_send');
    }

    // Attempt atomic FOR UPDATE SKIP LOCKED claim via campaign_email_jobs RPC
    let claimedJobs: any[] | null = null;
    try {
      const { data: rpcJobs, error: claimErr } = await this.supabase.rpc('claim_campaign_email_jobs', {
        p_organization_id: orgId,
        p_campaign_id: campaignId,
        p_worker_id: workerId,
        p_batch_size: batchSize,
        p_lease_seconds: 180,
      });
      if (!claimErr && Array.isArray(rpcJobs)) {
        claimedJobs = rpcJobs;
      }
    } catch {
      claimedJobs = null;
    }

    // Track timing for operational telemetry
    let totalProcessingMs = 0;
    let timedCount = 0;

    if (claimedJobs !== null) {
      if (claimedJobs.length === 0) {
        await this.checkAndCompleteEmailCampaign(campaign);
        result.completedCampaign = await this.isEmailWorkflowCompleted(campaign);
        return result;
      }

      // Fetch lead records for this claimed batch only (strictly existing production columns — never select non-existent custom_fields!)
      const leadIds = Array.from(new Set(claimedJobs.map((j) => j.lead_id).filter(Boolean)));
      const { data: leadRows, error: leadQueryErr } = await this.supabase
        .from('leads')
        .select('id, name, first_name, last_name, company, email, phone, do_not_call, unsubscribed, notes')
        .eq('organization_id', orgId)
        .in('id', leadIds);
      if (leadQueryErr) {
        result.errors.push(`Failed to load leads for email batch: ${leadQueryErr.message}`);
        // Release claimed jobs back to queued so they are not stuck in processing
        await this.supabase
          .from('campaign_email_jobs')
          .update({
            status: 'queued',
            locked_by: null,
            locked_at: null,
            lock_expires_at: null,
            last_error: leadQueryErr.message,
            updated_at: new Date().toISOString(),
          })
          .in('id', claimedJobs.map((j) => j.id));
        return result;
      }
      const leadMap = new Map<string, any>(((leadRows || []) as any[]).map((l) => [l.id, l]));

      for (let i = 0; i < claimedJobs.length; i += concurrency) {
        // Re-check pause/cancel state between concurrency chunks
        if (i > 0) {
          const { data: freshCamp } = await this.supabase
            .from('campaigns')
            .select('status, email_campaign_status')
            .eq('id', campaignId)
            .maybeSingle();
          if (!freshCamp || freshCamp.status !== 'running' || freshCamp.email_campaign_status !== 'running') {
            // Release remaining claimed jobs back to queued so resume picks them up immediately
            const releaseIds = claimedJobs.slice(i).map((j) => j.id);
            if (releaseIds.length > 0) {
              await this.supabase
                .from('campaign_email_jobs')
                .update({
                  status: 'queued',
                  locked_by: null,
                  locked_at: null,
                  lock_expires_at: null,
                  updated_at: new Date().toISOString(),
                })
                .in('id', releaseIds)
                .eq('status', 'processing');
            }
            break;
          }
        }

        const chunk = claimedJobs.slice(i, i + concurrency);
        await Promise.all(
          chunk.map(async (job) => {
            const lead = leadMap.get(job.lead_id);
            const attemptNowIso = new Date().toISOString();

            if (!lead) {
              await this.supabase
                .from('campaign_email_jobs')
                .update({
                  status: 'failed',
                  locked_by: null,
                  locked_at: null,
                  lock_expires_at: null,
                  last_error: 'Lead record no longer exists.',
                  updated_at: attemptNowIso,
                })
                .eq('id', job.id);
              await this.updateEnrollmentEmailState(job.enrollment_id, {
                email_status: 'failed',
                email_last_error: 'Lead record no longer exists.',
              });
              result.processed += 1;
              result.failed += 1;
              return;
            }

            if (remainingHourlyBudget <= 0) {
              const nextRetryIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();
              const deferReason = `Deferred: hourly send limit (${orgCfg.hourlySendLimit}/hr) reached.`;
              await this.supabase
                .from('campaign_email_jobs')
                .update({
                  status: 'retrying',
                  next_attempt_at: nextRetryIso,
                  locked_by: null,
                  locked_at: null,
                  lock_expires_at: null,
                  last_error: deferReason,
                  updated_at: attemptNowIso,
                })
                .eq('id', job.id);
              await this.updateEnrollmentEmailState(job.enrollment_id, {
                email_status: 'retrying',
                email_next_attempt_at: nextRetryIso,
                email_last_error: deferReason,
              });
              result.rateLimited += 1;
              return;
            }
            remainingHourlyBudget -= 1;

            result.processed += 1;
            const outcome = await this.sendSingleCampaignEmail({
              organizationId: orgId,
              campaignId,
              enrollmentId: job.enrollment_id,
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
              idempotencyKey: job.idempotency_key || `camp_email:${campaignId}:${lead.id}:${job.email_action || 'campaign_send'}`,
              currentAttempts: Number(job.attempts ?? 0),
              corporateSignatureConfig: preloadedCorpSigConfig,
              dryRun: opts?.dryRun,
              senderOverride: opts?.senderOverride,
            });

            if (outcome.processingMs) {
              totalProcessingMs += outcome.processingMs;
              timedCount += 1;
            }

            const doneIso = new Date().toISOString();
            const nextAttemptCount = Number(job.attempts ?? 0) + 1;

            if (outcome.status === 'sent' || outcome.status === 'duplicate') {
              await this.supabase
                .from('campaign_email_jobs')
                .update({
                  status: 'sent',
                  attempts: nextAttemptCount,
                  resend_id: outcome.resendId || null,
                  email_message_id: outcome.messageId || null,
                  processing_ms: outcome.processingMs ?? null,
                  sent_at: doneIso,
                  next_attempt_at: null,
                  locked_by: null,
                  locked_at: null,
                  lock_expires_at: null,
                  last_error: null,
                  last_http_status: 200,
                  updated_at: doneIso,
                })
                .eq('id', job.id);
              if (outcome.status === 'sent') result.sent += 1;
              else result.skippedDuplicate += 1;
            } else if (outcome.status === 'suppressed' || outcome.status === 'skipped_no_email') {
              await this.supabase
                .from('campaign_email_jobs')
                .update({
                  status: 'skipped',
                  locked_by: null,
                  locked_at: null,
                  lock_expires_at: null,
                  last_error: outcome.error || 'Skipped',
                  updated_at: doneIso,
                })
                .eq('id', job.id);
              result.suppressed += 1;
            } else if (outcome.status === 'retry') {
              if (outcome.statusCode === 429) result.rateLimited += 1;
              await this.supabase
                .from('campaign_email_jobs')
                .update({
                  status: 'retrying',
                  attempts: nextAttemptCount,
                  next_attempt_at: outcome.nextAttemptAt || computeNextRetryIso(nextAttemptCount, new Date(), outcome.retryAfterSeconds),
                  processing_ms: outcome.processingMs ?? null,
                  locked_by: null,
                  locked_at: null,
                  lock_expires_at: null,
                  last_error: outcome.error || 'Temporary email delivery error',
                  last_http_status: outcome.statusCode ?? null,
                  updated_at: doneIso,
                })
                .eq('id', job.id);
              result.retried += 1;
            } else {
              await this.supabase
                .from('campaign_email_jobs')
                .update({
                  status: 'failed',
                  attempts: nextAttemptCount,
                  processing_ms: outcome.processingMs ?? null,
                  next_attempt_at: null,
                  locked_by: null,
                  locked_at: null,
                  lock_expires_at: null,
                  last_error: outcome.error || 'Permanent email delivery failure',
                  last_http_status: outcome.statusCode ?? null,
                  updated_at: doneIso,
                })
                .eq('id', job.id);
              result.failed += 1;
              if (outcome.error) result.errors.push(`${lead.email || lead.id}: ${outcome.error}`);
            }
          })
        );
      }

      if (timedCount > 0) {
        result.avgProcessingMs = Math.round(totalProcessingMs / timedCount);
      }
      await this.checkAndCompleteEmailCampaign(campaign);
      result.completedCampaign = await this.isEmailWorkflowCompleted(campaign);
      return result;
    }

    // Legacy / mock-DB fallback when campaign_email_jobs RPC is unavailable
    const { data: enrollments, error: enrollErr } = await this.supabase
      .from('campaign_enrollments')
      .select('id, lead_id, email_status, email_attempts, email_next_attempt_at, leads:lead_id(id, name, first_name, last_name, company, email, phone, do_not_call, unsubscribed, notes)')
      .eq('campaign_id', campaignId)
      .eq('organization_id', orgId)
      .in('email_status', ['queued', 'retry', 'retrying'])
      .or(`email_next_attempt_at.is.null,email_next_attempt_at.lte.${nowIso}`)
      .order('created_at', { ascending: true })
      .limit(batchSize);

    if (enrollErr) {
      result.errors.push(enrollErr.message);
      return result;
    }

    const queue = (enrollments || []) as any[];
    if (queue.length === 0) {
      await this.checkAndCompleteEmailCampaign(campaign);
      result.completedCampaign = await this.isEmailWorkflowCompleted(campaign);
      return result;
    }

    for (let i = 0; i < queue.length; i += concurrency) {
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
          const nextHour = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
          await this.updateEnrollmentEmailState(row.id, {
            email_status: 'retrying',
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
          idempotencyKey: `camp_email:${campaignId}:${lead.id}:campaign_send`,
          currentAttempts: Number(row.email_attempts ?? 0),
          corporateSignatureConfig: preloadedCorpSigConfig,
          dryRun: opts?.dryRun,
          senderOverride: opts?.senderOverride,
        });

        if (outcome.status === 'sent') result.sent += 1;
        else if (outcome.status === 'suppressed' || outcome.status === 'skipped_no_email') result.suppressed += 1;
        else if (outcome.status === 'retry') {
          if (outcome.statusCode === 429) result.rateLimited += 1;
          result.retried += 1;
        } else if (outcome.status === 'duplicate') result.skippedDuplicate += 1;
        else {
          result.failed += 1;
          if (outcome.error) result.errors.push(`${lead.email || lead.id}: ${outcome.error}`);
        }
      });

      await Promise.all(chunkPromises);
    }

    await this.checkAndCompleteEmailCampaign(campaign);
    result.completedCampaign = await this.isEmailWorkflowCompleted(campaign);
    return result;
  }

  /**
   * Never reports email workflow complete while ANY recipient remains queued, processing, or awaiting retry.
   */
  private async checkAndCompleteEmailCampaign(campaign: any): Promise<void> {
    let remainingJobs = 0;
    try {
      const { count } = await this.supabase
        .from('campaign_email_jobs')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaign.id)
        .in('status', ['queued', 'processing', 'retrying']);
      remainingJobs = count ?? 0;
    } catch {
      remainingJobs = 0;
    }

    const { count: remainingEnrollments } = await this.supabase
      .from('campaign_enrollments')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaign.id)
      .in('email_status', ['pending', 'queued', 'sending', 'processing', 'retry', 'retrying']);

    if (remainingJobs === 0 && (remainingEnrollments ?? 0) === 0) {
      const nowIso = new Date().toISOString();
      if (campaign.campaign_type === 'email') {
        await this.supabase
          .from('campaigns')
          .update({
            status: 'completed',
            email_campaign_status: 'completed',
            updated_at: nowIso,
          })
          .eq('id', campaign.id)
          .eq('status', 'running');
      } else {
        // Combined campaign: mark email workflow completed independently of calling workflow
        await this.supabase
          .from('campaigns')
          .update({
            email_campaign_status: 'completed',
            updated_at: nowIso,
          })
          .eq('id', campaign.id)
          .eq('email_campaign_status', 'running');
      }
    }
  }

  private async isEmailWorkflowCompleted(campaign: any): Promise<boolean> {
    const { data } = await this.supabase
      .from('campaigns')
      .select('status, email_campaign_status')
      .eq('id', campaign.id)
      .maybeSingle();
    if (campaign.campaign_type === 'email') return data?.status === 'completed';
    return data?.email_campaign_status === 'completed';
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

    // Cancel ONLY unsent queued/retrying jobs — never affect sent/delivered emails
    try {
      await this.supabase
        .from('campaign_email_jobs')
        .update({
          status: 'cancelled',
          locked_by: null,
          locked_at: null,
          lock_expires_at: null,
          last_error: 'Campaign cancelled before email was sent.',
          updated_at: nowIso,
        })
        .eq('campaign_id', campaignId)
        .eq('organization_id', orgId)
        .in('status', ['queued', 'retrying']);
    } catch {
      // Non-fatal in mock environments
    }

    // Cancel unsent queued/pending/retry enrollments without touching already sent/delivered emails
    await this.supabase
      .from('campaign_enrollments')
      .update({
        email_status: 'cancelled',
        email_last_error: 'Campaign cancelled before email was sent.',
        updated_at: nowIso,
      })
      .eq('campaign_id', campaignId)
      .eq('organization_id', orgId)
      .in('email_status', ['pending', 'queued', 'retry', 'retrying']);

    await this.writeAudit(orgId, 'campaign.email_cancelled', campaignId, {}, actorId);
  }

  /**
   * Re-queues ONLY failed or retry-pending emails in a campaign for immediate retry.
   * NEVER resends already sent, delivered, opened, clicked, or bounced emails.
   */
  async retryFailed(
    campaignId: string,
    orgId: string,
    actorId?: string | null,
    opts?: { dryRun?: boolean; senderOverride?: ResendSender }
  ): Promise<{ requeued: number; batch: EmailCampaignBatchResult }> {
    const nowIso = new Date().toISOString();

    let requeuedJobs = 0;
    try {
      const { data: updatedJobs } = await this.supabase
        .from('campaign_email_jobs')
        .update({
          status: 'queued',
          attempts: 0,
          next_attempt_at: null,
          locked_by: null,
          locked_at: null,
          lock_expires_at: null,
          last_error: null,
          updated_at: nowIso,
        })
        .eq('campaign_id', campaignId)
        .eq('organization_id', orgId)
        .in('status', ['failed', 'retrying'])
        .select('id');
      requeuedJobs = (updatedJobs || []).length;
    } catch {
      requeuedJobs = 0;
    }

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
      .in('email_status', ['failed', 'retry', 'retrying'])
      .select('id');

    const requeued = Math.max(requeuedJobs, (updated || []).length);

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
    const senderName = resolveAuthoritativeSenderName(input.senderName || orgCfg.senderName);
    const senderEmail = resolveAuthoritativeSenderEmail(input.senderEmail || orgCfg.senderEmail);
    const replyTo = resolveAuthoritativeReplyTo(input.replyTo !== undefined ? input.replyTo : orgCfg.replyTo);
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
    let signedTest: { html: string; text: string };
    try {
      signedTest = renderOutgoingEmail({
        subject: rendered.subject,
        markdownOrText: rendered.textBody,
        html: rendered.htmlBody,
        corporateSignature: corpSigConfig,
        appUrl,
        wrapDocument: true,
      });
    } catch (renderErr) {
      const errMsg = renderErr instanceof Error ? renderErr.message : String(renderErr);
      console.error('[EmailCampaignService] Test email rendering failed:', errMsg);
      return { ok: false, renderedSubject: rendered.subject, error: `Email rendering failed: ${errMsg}` };
    }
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
   * Processes due batches for all running email & combined campaigns, PLUS any pending
   * post-call follow-up retries across non-paused/non-cancelled campaigns (invoked by cron & tick).
   * Reclaims expired worker locks first so crashed jobs recover automatically.
   */
  async processAllRunningEmailCampaigns(opts?: {
    organizationId?: string;
    batchSize?: number;
    concurrency?: number;
    workerId?: string;
    dryRun?: boolean;
    senderOverride?: ResendSender;
  }): Promise<{
    campaignsChecked: number;
    totalProcessed: number;
    totalSent: number;
    totalFailed: number;
    totalRetried: number;
    totalRateLimited: number;
    reclaimedStale: number;
  }> {
    const reclaimedStale = await this.reclaimStaleJobs(opts?.organizationId);

    // 1. Running standalone email / combined campaigns
    let query = this.supabase
      .from('campaigns')
      .select('id, organization_id, campaign_type, status, email_campaign_status')
      .eq('status', 'running')
      .eq('email_campaign_status', 'running')
      .in('campaign_type', ['email', 'combined']);

    if (opts?.organizationId) {
      query = query.eq('organization_id', opts.organizationId);
    }

    const { data: running } = await query.limit(50);
    const campMap = new Map<string, { id: string; organization_id: string }>();
    for (const c of (running || []) as any[]) {
      campMap.set(c.id, { id: c.id, organization_id: c.organization_id });
    }

    // 2. Also discover any non-paused/non-cancelled campaign with due queued/retrying jobs in campaign_email_jobs
    try {
      let dueJobsQuery = this.supabase
        .from('campaign_email_jobs')
        .select('campaign_id, organization_id')
        .in('status', ['queued', 'retrying'])
        .limit(100);
      if (opts?.organizationId) {
        dueJobsQuery = dueJobsQuery.eq('organization_id', opts.organizationId);
      }
      const { data: dueJobCamps } = await dueJobsQuery;
      for (const row of (dueJobCamps || []) as any[]) {
        if (row.campaign_id && !campMap.has(row.campaign_id)) {
          campMap.set(row.campaign_id, { id: row.campaign_id, organization_id: row.organization_id });
        }
      }
    } catch {
      // Non-fatal in mock environments
    }

    const list = Array.from(campMap.values());

    let totalProcessed = 0;
    let totalSent = 0;
    let totalFailed = 0;
    let totalRetried = 0;
    let totalRateLimited = 0;

    for (const camp of list) {
      const batch = await this.processBatch(camp.id, camp.organization_id, {
        batchSize: opts?.batchSize ?? 100,
        concurrency: opts?.concurrency ?? 8,
        workerId: opts?.workerId,
        dryRun: opts?.dryRun,
        senderOverride: opts?.senderOverride,
      });
      totalProcessed += batch.processed;
      totalSent += batch.sent;
      totalFailed += batch.failed;
      totalRetried += batch.retried;
      totalRateLimited += batch.rateLimited;
    }

    return {
      campaignsChecked: list.length,
      totalProcessed,
      totalSent,
      totalFailed,
      totalRetried,
      totalRateLimited,
      reclaimedStale,
    };
  }
}
