import { appendFooter, expectedCategory, isDraftInvalid, textToHtml, validateDraft } from './draft';
import { evaluateEmailEligibility, isValidEmail, normalizeEmail } from './eligibility';
import { DuplicateSendError, type MemoryEmailStore } from './memory-store';
import {
  mergeOutcomeTemplates,
  renderOutcomeEmailTemplate,
  resolveOutcomeTemplateKey,
  shouldTriggerRmGroupFollowUp,
  validateRenderedEmail,
  RM_GROUP_FOLLOWUP_TEMPLATE_VERSION,
} from './outcome-templates';
import { type ClaudeJsonClient } from './qualification';
import { createUnsubscribeToken } from './unsubscribe-token';
import {
  DEFAULT_EMAIL_SENDER_NAME,
  formatSenderFromHeader,
  getOrgCorporateSignatureConfig,
} from './corporate-signature';
import type { EligibilityReason, EmailDraft, FollowUpCall, QualificationResult } from './types';

export type EmailStore = Pick<
  MemoryEmailStore,
  | 'getSettings'
  | 'createJob'
  | 'updateJob'
  | 'claimJob'
  | 'recordStopAllContact'
  | 'findSuppression'
  | 'hasPriorFollowUp'
  | 'countRecentSends'
  | 'insertQueuedMessage'
  | 'claimMessage'
  | 'updateMessage'
  | 'audit'
>;

export interface ResendSendInput {
  organizationId?: string;
  to: string;
  from: string;
  replyTo: string | null;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  unsubscribeUrl: string;
  attachments?: Array<{ filename: string; content?: string; path?: string }>;
}

export type ResendSendResult =
  | { ok: true; id: string }
  | { ok: false; retryable: boolean; error: string; statusCode?: number; retryAfterSeconds?: number };

export function isResendError(
  result: ResendSendResult
): result is { ok: false; retryable: boolean; error: string; statusCode?: number; retryAfterSeconds?: number } {
  return !result.ok;
}

export interface ResendSender {
  send(input: ResendSendInput): Promise<ResendSendResult>;
}

export interface EngineDeps {
  claude?: ClaudeJsonClient;
  sender: ResendSender;
  now: () => Date;
  appUrl: string;
  fromEmail: string;
  replyTo: string;
  unsubscribeSecret: string;
  providerReady?: boolean;
  providerBlockers?: EligibilityReason[];
}

export interface ProcessResult {
  jobId: string | null;
  status: string;
  sent: boolean;
  duplicate: boolean;
  reasons: string[];
}

function backoff(attempts: number, now: Date): string {
  const minutes = [1, 5, 15, 60][Math.min(attempts - 1, 3)] ?? 60;
  return new Date(now.getTime() + minutes * 60 * 1000).toISOString();
}

function formatFrom(senderName: string, fromEmail: string): string {
  return formatSenderFromHeader(fromEmail, senderName || DEFAULT_EMAIL_SENDER_NAME);
}

async function suppress(
  store: EmailStore,
  jobId: string,
  call: FollowUpCall,
  reasons: { code: string; message: string }[],
  now: string,
  qualification?: QualificationResult
): Promise<ProcessResult> {
  await store.updateJob(
    jobId,
    {
      status: 'suppressed',
      eligibilityReasons: reasons,
      qualification,
      lastError: reasons.map((reason) => reason.message).join(' '),
      lockedAt: null,
    },
    now
  );
  await store.audit({
    organizationId: call.organizationId,
    leadId: call.lead?.id ?? null,
    callId: call.callId,
    jobId,
    action: 'email_suppressed',
    detail: { reasons },
    createdAt: now,
  });
  return { jobId, status: 'suppressed', sent: false, duplicate: false, reasons: reasons.map((reason) => reason.code) };
}

export async function processFollowUp(store: EmailStore, deps: EngineDeps, call: FollowUpCall): Promise<ProcessResult> {
  const nowDate = deps.now();
  const now = nowDate.toISOString();
  const job = await store.createJob({
    organizationId: call.organizationId,
    callId: call.callId,
    leadId: call.lead?.id ?? null,
    campaignId: call.campaign?.id ?? null,
    now,
  });

  if (['suppressed', 'accepted', 'delivered', 'bounced', 'complained', 'failed'].includes(job.status)) {
    return { jobId: job.id, status: job.status, sent: false, duplicate: true, reasons: ['duplicate_event'] };
  }

  if (!call.callFinished || !call.analyzed) {
    await store.updateJob(
      job.id,
      {
        status: 'pending',
        nextAttemptAt: new Date(nowDate.getTime() + 2 * 60 * 1000).toISOString(),
        lastError: 'Waiting for a finished call with analysis and a transcript.',
      },
      now
    );
    return { jobId: job.id, status: 'pending', sent: false, duplicate: false, reasons: ['call_not_ready'] };
  }

  const settings = await store.getSettings(call.organizationId);
  if (!settings.enabled || settings.paused) {
    return suppress(
      store,
      job.id,
      call,
      [
        settings.paused
          ? { code: 'automation_paused', message: 'Email automation is paused.' }
          : { code: 'automation_disabled', message: 'Email automation is turned off.' },
      ],
      now
    );
  }

  if (deps.providerReady === false) {
    return suppress(
      store,
      job.id,
      call,
      deps.providerBlockers?.length
        ? deps.providerBlockers
        : [{ code: 'provider_not_verified', message: 'Email sending is not verified.' }],
      now
    );
  }

  const claim = await store.claimJob(job.id, now, true);
  if (claim === 'terminal') {
    return { jobId: job.id, status: job.status, sent: false, duplicate: true, reasons: ['duplicate_event'] };
  }
  if (claim === 'busy' || claim === 'waiting') {
    return { jobId: job.id, status: job.status, sent: false, duplicate: claim === 'busy', reasons: [claim] };
  }

  const disposition = (call.outcome?.disposition || '').trim().toUpperCase();
  const outcomeKey = resolveOutcomeTemplateKey(disposition);
  const triggerDecision = shouldTriggerRmGroupFollowUp(disposition);
  let qualification: QualificationResult;

  if (disposition === 'DO_NOT_CALL' || disposition === 'DO_NOT_CONTACT') {
    qualification = {
      status: 'DO_NOT_CONTACT',
      interestLevel: 'none',
      customerRequirements: [],
      mainObjections: [],
      requestedInformation: [],
      nextRecommendedAction: 'Do not contact',
      emailFollowUpEligible: false,
      evidence: [],
      insufficientEvidence: true,
    };
  } else if (triggerDecision.allowed) {
    const mappedStatus =
      disposition === 'ANSWERED_INCOMPLETE'
        ? 'ANSWERED_INCOMPLETE'
        : disposition === 'HUNG_UP_EARLY'
          ? 'HUNG_UP_EARLY'
          : disposition === 'VOICEMAIL'
            ? 'VOICEMAIL'
            : disposition === 'INVALID_NUMBER'
              ? 'INVALID_NUMBER'
              : 'NO_ANSWER';
    qualification = {
      status: mappedStatus,
      interestLevel: 'unknown',
      customerRequirements: [],
      mainObjections: [],
      requestedInformation: [],
      nextRecommendedAction: `Automated RM Group sourcing inquiry follow-up (${mappedStatus})`,
      emailFollowUpEligible: true,
      evidence: [{ quote: call.outcome?.notes || `Call ended with outcome ${mappedStatus}`, speaker: 'system' }],
      insufficientEvidence: false,
    };
  } else if (
    disposition === 'QUALIFIED' ||
    disposition === 'TECHNICAL_EVALUATION' ||
    disposition === 'COMMERCIAL_DISCUSSION'
  ) {
    // CRITICAL RM GROUP RULE: NEVER send the generic RM Group sourcing intro email automatically
    // for QUALIFIED, TECHNICAL_EVALUATION, or COMMERCIAL_DISCUSSION calls.
    // Only allow if the campaign explicitly configured a bespoke custom qualified template (emailSubject + emailBody).
    const hasCustomQualifiedTemplate = Boolean(
      disposition === 'QUALIFIED' &&
      ((call.campaign?.emailSubject && call.campaign?.emailBody) ||
        (call.campaign?.outcomeTemplates as any)?.qualified?.enabled === true)
    );
    qualification = {
      status: disposition === 'TECHNICAL_EVALUATION' || disposition === 'COMMERCIAL_DISCUSSION' ? disposition : 'QUALIFIED',
      interestLevel: 'high',
      customerRequirements:
        call.campaign?.requiredCommercialInfo && call.campaign.requiredCommercialInfo.length > 0
          ? call.campaign.requiredCommercialInfo
          : ['commercial interest confirmed'],
      mainObjections: [],
      requestedInformation: [],
      nextRecommendedAction: hasCustomQualifiedTemplate
        ? 'Custom campaign commercial follow-up'
        : 'Handle via dedicated commercial follow-up (generic RM intro email suppressed)',
      emailFollowUpEligible: hasCustomQualifiedTemplate,
      evidence: [{ quote: call.outcome?.notes || `Call reached ${disposition}`, speaker: 'ai' }],
      insufficientEvidence: false,
    };
  } else if (disposition === 'REJECTED' || disposition === 'NOT_INTERESTED' || disposition === 'NOT_QUALIFIED') {
    qualification = {
      status: 'NOT_INTERESTED',
      interestLevel: 'none',
      customerRequirements: [],
      mainObjections: [],
      requestedInformation: [],
      nextRecommendedAction: 'No automated follow-up email (prospect rejected / not interested)',
      emailFollowUpEligible: false,
      evidence: [],
      insufficientEvidence: false,
    };
  } else if (disposition === 'CALLBACK_REQUESTED' || disposition === 'BUSY') {
    qualification = {
      status: disposition === 'CALLBACK_REQUESTED' ? 'CALLBACK_REQUESTED' : 'BUSY',
      interestLevel: 'unknown',
      customerRequirements: [],
      mainObjections: [],
      requestedInformation: [],
      nextRecommendedAction: 'Follow up via scheduled callback / phone retry (no generic intro email)',
      emailFollowUpEligible: false,
      evidence: [],
      insufficientEvidence: false,
    };
  } else {
    qualification = {
      status: 'REVIEW_REQUIRED',
      interestLevel: 'unknown',
      customerRequirements: [],
      mainObjections: [],
      requestedInformation: [],
      nextRecommendedAction: triggerDecision.reason,
      emailFollowUpEligible: false,
      evidence: [],
      insufficientEvidence: true,
    };
  }

  await store.updateJob(job.id, { qualification }, now);

  if (qualification.status === 'DO_NOT_CONTACT' && call.lead) {
    call.lead.stopAllContact = true;
    await store.recordStopAllContact({
      organizationId: call.organizationId,
      leadId: call.lead.id,
      email: call.lead.email,
    });
  }

  const category = expectedCategory(qualification);
  const suppression = call.lead?.email ? await store.findSuppression(call.organizationId, call.lead.email) : null;
  const alreadySent =
    call.lead && call.campaign
      ? await store.hasPriorFollowUp({
        organizationId: call.organizationId,
        leadId: call.lead.id,
        campaignId: call.campaign.id,
        category,
        excludingJobId: job.id,
      })
      : false;
  const decision = evaluateEmailEligibility({
    call,
    qualification,
    suppression,
    alreadySent,
    automationEnabled: settings.enabled,
    automationPaused: settings.paused,
  });

  if (!decision.eligible || !call.lead || !call.campaign || !isValidEmail(call.lead.email)) {
    return suppress(store, job.id, call, decision.reasons, now, qualification);
  }

  const recipient = normalizeEmail(call.lead.email);
  const templates = mergeOutcomeTemplates(call.campaign.outcomeTemplates as any, {
    emailSubject: call.campaign.emailSubject,
    emailBody: call.campaign.emailBody,
    companySignature: call.campaign.companySignature,
    attachments: call.campaign.attachments,
  });
  const templateKey = outcomeKey || 'qualified';
  const activeTemplate = templates[templateKey];
  if (!activeTemplate.enabled) {
    return suppress(
      store,
      job.id,
      call,
      [{ code: 'campaign_not_authorized', message: `Outcome email template "${templateKey}" is disabled for this campaign.` }],
      now,
      qualification
    );
  }

  const renderedTemplate = renderOutcomeEmailTemplate(
    activeTemplate,
    {
      firstName: call.lead.firstName,
      lastName: call.lead.lastName,
      fullName: `${call.lead.firstName} ${call.lead.lastName}`.trim(),
      title: call.lead.title,
      companyName: call.lead.companyName,
      website: call.lead.website,
      city: call.lead.city,
      state: call.lead.state,
      email: call.lead.email,
      materialInterest: qualification.customerRequirements.join(', '),
      estimatedVolume: qualification.requestedInformation.join(', '),
      nextSteps: qualification.nextRecommendedAction,
    },
    call.campaign.companySignature
  );

  // Strict B36 guard: never send any email containing unrendered {{...}} merge tags
  const mergeCheck = validateRenderedEmail(renderedTemplate.subject, renderedTemplate.textBody);
  if (!mergeCheck.valid) {
    return suppress(
      store,
      job.id,
      call,
      [{ code: 'unrendered_merge_tag', message: mergeCheck.reason || 'Email blocked because a merge field was not filled in.' }],
      now,
      qualification
    );
  }

  const campaignEvidence =
    qualification.evidence.length > 0 && qualification.evidence[0].quote.length >= 8
      ? [qualification.evidence[0].quote.slice(0, 240)]
      : [];

  const draft: EmailDraft = {
    subject: renderedTemplate.subject,
    textBody: renderedTemplate.textBody,
    htmlBody: renderedTemplate.htmlBody,
    category,
    evidenceReferences: campaignEvidence,
  };

  const validated = validateDraft(draft, call, qualification);
  if (isDraftInvalid(validated)) {
    return suppress(
      store,
      job.id,
      call,
      validated.reasons.map((message) => ({ code: 'draft_rejected', message })),
      now,
      qualification
    );
  }

  if (!deps.fromEmail) {
    const attempts = job.attempts + 1;
    await store.updateJob(
      job.id,
      {
        status: attempts >= 5 ? 'failed' : 'retry',
        attempts,
        draft: validated.draft,
        nextAttemptAt: attempts >= 5 ? null : backoff(attempts, nowDate),
        lastError: 'Resend sender is not configured.',
        lockedAt: null,
      },
      now
    );
    return { jobId: job.id, status: attempts >= 5 ? 'failed' : 'retry', sent: false, duplicate: false, reasons: ['resend_not_configured'] };
  }

  const recent = await store.countRecentSends(call.organizationId, new Date(nowDate.getTime() - 60 * 60 * 1000).toISOString());
  if (recent >= settings.hourlySendLimit) {
    await store.updateJob(
      job.id,
      {
        status: 'queued',
        draft: validated.draft,
        nextAttemptAt: new Date(nowDate.getTime() + 60 * 60 * 1000).toISOString(),
        lastError: 'Hourly send limit reached.',
        lockedAt: null,
      },
      now
    );
    return { jobId: job.id, status: 'queued', sent: false, duplicate: false, reasons: ['rate_limited'] };
  }

  const fresh = await store.getSettings(call.organizationId);
  if (!fresh.enabled || fresh.paused) {
    return suppress(
      store,
      job.id,
      call,
      [{ code: 'automation_paused', message: 'Email automation was paused before the send.' }],
      now,
      qualification
    );
  }

  const unsubscribeUrl = `${deps.appUrl.replace(/\/$/, '')}/api/email/unsubscribe?token=${createUnsubscribeToken(
    { organizationId: call.organizationId, leadId: call.lead.id, email: recipient },
    deps.unsubscribeSecret,
    nowDate.getTime()
  )}`;
  const signature = activeTemplate.signature || (templateKey === 'no_answer' ? DEFAULT_EMAIL_SENDER_NAME : (call.campaign?.companySignature || fresh.senderName));
  const corpSigConfig = await getOrgCorporateSignatureConfig(call.organizationId);
  const rendered = appendFooter(
    validated.draft.textBody,
    renderedTemplate.htmlBody || textToHtml(validated.draft.textBody),
    signature,
    unsubscribeUrl,
    { corporateSignature: corpSigConfig, appUrl: deps.appUrl }
  );
  let message;
  try {
    message = await store.insertQueuedMessage(
      {
        jobId: job.id,
        organizationId: call.organizationId,
        leadId: call.lead.id,
        campaignId: call.campaign.id,
        callId: call.callId,
        toEmail: recipient,
        fromEmail: formatFrom(fresh.senderName, deps.fromEmail),
        replyTo: deps.replyTo || null,
        subject: validated.draft.subject,
        htmlBody: rendered.htmlBody,
        textBody: rendered.textBody,
        category: validated.draft.category,
        idempotencyKey: job.idempotencyKey,
      },
      now
    );
  } catch (error) {
    if (error instanceof DuplicateSendError) {
      return suppress(
        store,
        job.id,
        call,
        [{ code: 'duplicate_follow_up', message: 'This follow-up was already queued for the lead and campaign.' }],
        now,
        qualification
      );
    }
    throw error;
  }

  const claimedMessage = await store.claimMessage(message.id, now);
  if (!claimedMessage) {
    return { jobId: job.id, status: message.status, sent: false, duplicate: true, reasons: ['duplicate_send'] };
  }

  await store.updateJob(job.id, { status: 'queued', draft: validated.draft, lockedAt: now }, now);
  const campaignAttachments = (call.campaign?.attachments || []).map((att: any) => {
    if (typeof att === 'object' && att !== null) {
      const obj: { filename: string; content?: string; path?: string } = {
        filename: att.filename || 'attachment.pdf',
      };
      if (att.content) obj.content = att.content;
      if (att.path) obj.path = att.path;
      return obj;
    }
    return {
      filename: String(att).split('/').pop() || 'attachment.pdf',
      path: String(att),
    };
  });

  const sendResult = await deps.sender.send({
    organizationId: call.organizationId,
    to: recipient,
    from: formatFrom(fresh.senderName, deps.fromEmail),
    replyTo: deps.replyTo || null,
    subject: validated.draft.subject,
    html: rendered.htmlBody,
    text: rendered.textBody,
    idempotencyKey: job.idempotencyKey,
    unsubscribeUrl,
    attachments: campaignAttachments.length > 0 ? campaignAttachments : undefined,
  });

  if (isResendError(sendResult)) {
    const attempts = job.attempts + 1;
    const permanent = !sendResult.retryable || attempts >= 5;
    await store.updateMessage(
      message.id,
      { status: permanent ? 'failed' : 'queued', lastError: sendResult.error },
      now
    );
    await store.updateJob(
      job.id,
      {
        status: permanent ? 'failed' : 'retry',
        attempts,
        nextAttemptAt: permanent ? null : backoff(attempts, nowDate),
        lastError: sendResult.error,
        lockedAt: null,
      },
      now
    );
    await store.audit({
      organizationId: call.organizationId,
      leadId: call.lead.id,
      callId: call.callId,
      jobId: job.id,
      action: permanent ? 'email_failed' : 'email_retry',
      detail: { error: sendResult.error },
      createdAt: now,
    });
    return {
      jobId: job.id,
      status: permanent ? 'failed' : 'retry',
      sent: false,
      duplicate: false,
      reasons: [permanent ? 'resend_failed' : 'resend_retry'],
    };
  }

  await store.updateMessage(message.id, { status: 'accepted', resendId: sendResult.id, acceptedAt: now, lastError: null }, now);
  await store.updateJob(job.id, { status: 'accepted', attempts: job.attempts + 1, lastError: null, lockedAt: null }, now);
  await store.audit({
    organizationId: call.organizationId,
    leadId: call.lead.id,
    callId: call.callId,
    jobId: job.id,
    action: 'email_accepted',
    detail: {
      resendId: sendResult.id,
      triggeringCallId: call.callId,
      triggeringOutcome: disposition,
      templateVersion: renderedTemplate.templateVersion || RM_GROUP_FOLLOWUP_TEMPLATE_VERSION,
      idempotencyKey: job.idempotencyKey,
      note: 'Provider acceptance is not delivery.',
    },
    createdAt: now,
  });
  return { jobId: job.id, status: 'accepted', sent: true, duplicate: false, reasons: [] };
}
