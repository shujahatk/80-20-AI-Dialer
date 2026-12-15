import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerEnv } from '@/lib/env';
import { createResendSender } from '@/services/email/resend';
import { createUnsubscribeToken } from '@/services/email/unsubscribe-token';
import { validateRenderedEmail } from '@/services/email/outcome-templates';
import { textToHtml } from '@/services/email/draft';
import {
  DEFAULT_EMAIL_SENDER_NAME,
  formatSenderFromHeader,
  getOrgCorporateSignatureConfig,
  resolveAuthoritativeReplyTo,
  resolveAuthoritativeSenderEmail,
  resolveAuthoritativeSenderName,
} from '@/services/email/corporate-signature';
import { EmailRenderError, renderOutgoingEmail } from '@/services/email/email-renderer';

export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator', 'agent'],
  });
  if (!isAuthContext(auth)) {
    return auth;
  }

  try {
    const body = await request.json();
    const {
      campaignId,
      mode = 'mode_a_uploaded',
      emails,
      isTestSend = false,
      testRecipient,
    } = body;

    const env = getServerEnv();
    const sender = createResendSender();
    const db = createAdminClient();

    // Resolve org sender settings so outgoing emails always carry the RM GROUP display name
    const { data: orgEmailSettings } = await db
      .from('email_automation_settings')
      .select('sender_name, sender_email, reply_to_email')
      .eq('organization_id', auth.organizationId)
      .maybeSingle();

    const effectiveSenderName = resolveAuthoritativeSenderName((orgEmailSettings as any)?.sender_name);
    const effectiveFromEmail = resolveAuthoritativeSenderEmail(
      (orgEmailSettings as any)?.sender_email || env.RESEND_FROM_EMAIL
    );
    const effectiveFromHeader = formatSenderFromHeader(effectiveFromEmail, effectiveSenderName);
    const effectiveReplyTo = resolveAuthoritativeReplyTo(
      (orgEmailSettings as any)?.reply_to_email || env.RESEND_REPLY_TO
    );

    // --- TEST SEND WORKFLOW ---
    if (isTestSend) {
      const recipient = testRecipient?.trim() || auth.user.email;
      if (!recipient || !recipient.includes('@')) {
        return NextResponse.json(
          { success: false, error: 'Valid test recipient email address is required.' },
          { status: 400 }
        );
      }

      const sampleEmail = Array.isArray(emails) && emails.length > 0 ? emails[0] : null;
      const testSubject = sampleEmail?.subject
        ? `[TEST] ${sampleEmail.subject}`
        : `[TEST] Commercial Trading Preview from RM Group`;
      const testText = sampleEmail?.textBody || 'This is a test preview from RM 80/20 AI Dialer Email Workspace.';
      const appUrl = (env.PUBLIC_URL || env.NEXT_PUBLIC_APP_URL || 'https://80-20-ai-dialer.vercel.app').replace(/\/$/, '');
      const corpSigConfig = await getOrgCorporateSignatureConfig(auth.organizationId);
      let signedTest: { html: string; text: string };
      try {
        signedTest = renderOutgoingEmail({
          subject: testSubject,
          markdownOrText: testText,
          html: sampleEmail?.htmlBody || null,
          corporateSignature: corpSigConfig,
          appUrl,
          wrapDocument: true,
        });
      } catch (renderErr) {
        const msg = renderErr instanceof Error ? renderErr.message : String(renderErr);
        console.error('[API /api/email/send] Test email rendering failed:', msg);
        return NextResponse.json({ success: false, error: `Email rendering failed: ${msg}` }, { status: 400 });
      }

      const sendResult = await sender.send({
        organizationId: auth.organizationId,
        to: recipient,
        from: effectiveFromHeader,
        replyTo: effectiveReplyTo,
        subject: testSubject,
        html: signedTest.html,
        text: signedTest.text,
        idempotencyKey: `test_send:${auth.organizationId}:${Date.now()}`,
        unsubscribeUrl: `${env.PUBLIC_URL || env.NEXT_PUBLIC_APP_URL}/api/email/unsubscribe?test=true`,
      });

      return NextResponse.json({
        success: true,
        isTestSend: true,
        recipient,
        result: sendResult,
      });
    }

    // --- LIVE SEND WORKFLOW ---
    if (!Array.isArray(emails) || emails.length === 0) {
      return NextResponse.json(
        { success: false, error: 'At least one email item must be provided for sending.' },
        { status: 400 }
      );
    }

    const leadIds = emails.map((e) => e.leadId).filter(Boolean);

    // 1. Fetch leads for eligibility check
    const { data: leads } = await db
      .from('leads')
      .select('id, name, company, email, status, do_not_call')
      .eq('organization_id', auth.organizationId)
      .in('id', leadIds);

    const leadMap = new Map((leads || []).map((l) => [l.id, l]));

    // 2. Fetch suppressions
    const toEmails = emails.map((e) => (e.toEmail || '').trim().toLowerCase()).filter(Boolean);
    const { data: suppressions } = await db
      .from('email_suppressions')
      .select('email, reason')
      .eq('organization_id', auth.organizationId)
      .in('email', toEmails);

    const suppressedSet = new Set((suppressions || []).map((s) => s.email.toLowerCase()));

    // 3. Find latest call_session for each lead to satisfy call_id foreign key if required
    const { data: callSessions } = await db
      .from('call_sessions')
      .select('id, lead_id')
      .eq('organization_id', auth.organizationId)
      .in('lead_id', leadIds)
      .order('created_at', { ascending: false });

    const callMap = new Map<string, string>();
    if (callSessions) {
      for (const call of callSessions) {
        if (!callMap.has(call.lead_id)) {
          callMap.set(call.lead_id, call.id);
        }
      }
    }

    let sentCount = 0;
    let queuedCount = 0;
    let suppressedCount = 0;
    let failedCount = 0;
    const errors: string[] = [];

    for (const item of emails) {
      const lead = leadMap.get(item.leadId);
      const recipient = (item.toEmail || lead?.email || '').trim().toLowerCase();

      // Strict B36 guard: never send an email with unrendered {{...}} merge tags
      const mergeCheck = validateRenderedEmail(item.subject || '', item.textBody || item.htmlBody || '');
      if (!mergeCheck.valid) {
        suppressedCount++;
        errors.push(`${recipient || 'Recipient'}: ${mergeCheck.reason || 'Unrendered merge tag detected.'}`);
        continue;
      }

      // Guard: Qualification, Suppression and DNC
      const isQualified = String(lead?.status || '').toUpperCase() === 'QUALIFIED';
      if (!isQualified && !item.isManuallyApproved) {
        suppressedCount++;
        errors.push(`${recipient}: Lead status (${lead?.status || 'UNKNOWN'}) is not QUALIFIED.`);
        continue;
      }

      if (!recipient || !recipient.includes('@') || lead?.do_not_call || suppressedSet.has(recipient)) {
        suppressedCount++;
        continue;
      }

      const idempotencyKey = `workspace_send:${item.leadId}:${campaignId || 'direct'}:${Date.now()}`;
      const unsubscribeSecret = env.EMAIL_UNSUBSCRIBE_SECRET || env.SUPABASE_SERVICE_ROLE_KEY;
      const unsubToken = createUnsubscribeToken(
        { organizationId: auth.organizationId, leadId: item.leadId, email: recipient },
        unsubscribeSecret
      );
      const unsubUrl = `${env.PUBLIC_URL || env.NEXT_PUBLIC_APP_URL}/api/email/unsubscribe?token=${unsubToken}`;

      // Render Markdown -> sanitized email HTML + clean plain-text alternative + corporate signature + unsubscribe footer
      const baseText = item.textBody.trim();
      const appUrl = (env.PUBLIC_URL || env.NEXT_PUBLIC_APP_URL || 'https://80-20-ai-dialer.vercel.app').replace(/\/$/, '');
      const corpSigConfig = await getOrgCorporateSignatureConfig(auth.organizationId);
      let htmlWithFooter: string;
      let textWithFooter: string;
      try {
        const renderedManual = renderOutgoingEmail({
          subject: item.subject,
          markdownOrText: baseText,
          html: item.htmlBody || null,
          unsubscribeUrl: unsubUrl,
          corporateSignature: corpSigConfig,
          appUrl,
          wrapDocument: true,
        });
        htmlWithFooter = renderedManual.html;
        textWithFooter = renderedManual.text;
      } catch (renderErr) {
        const errMsg =
          renderErr instanceof EmailRenderError
            ? `Email rendering blocked (${renderErr.code}): ${renderErr.message}`
            : `Email rendering failed: ${renderErr instanceof Error ? renderErr.message : String(renderErr)}`;
        console.error('[API /api/email/send] Refusing to send unrendered email:', errMsg);
        failedCount++;
        errors.push(`${recipient}: ${errMsg}`);
        continue;
      }

      const callId = callMap.get(item.leadId);

      // Create email job if call session exists
      let jobId: string | null = null;
      if (callId) {
        try {
          const { data: job } = await db
            .from('email_jobs')
            .upsert(
              {
                organization_id: auth.organizationId,
                call_id: callId,
                lead_id: item.leadId,
                campaign_id: campaignId || null,
                idempotency_key: idempotencyKey,
                status: 'sending',
                draft: {
                  mode,
                  subject: item.subject,
                  textBody: item.textBody,
                  attachments: item.attachments || [],
                  reviewedBy: auth.user.id,
                  reviewedAt: new Date().toISOString(),
                },
                updated_at: new Date().toISOString(),
              },
              { onConflict: 'organization_id, idempotency_key' }
            )
            .select('id')
            .maybeSingle();

          if (job) jobId = job.id;
        } catch {
          // Continue if job insertion encounters conflict
        }
      }

      // Dispatch through Resend
      const sendRes = await sender.send({
        organizationId: auth.organizationId,
        to: recipient,
        from: effectiveFromHeader,
        replyTo: effectiveReplyTo,
        subject: item.subject,
        html: htmlWithFooter,
        text: textWithFooter,
        idempotencyKey,
        unsubscribeUrl: unsubUrl,
        attachments: item.attachments,
      });

      const nowIso = new Date().toISOString();

      if (sendRes.ok) {
        sentCount++;
        // Record in email_messages
        if (jobId) {
          try {
            await db.from('email_messages').insert({
              job_id: jobId,
              organization_id: auth.organizationId,
              lead_id: item.leadId,
              campaign_id: campaignId || null,
              call_id: callId || null,
              to_email: recipient,
              from_email: effectiveFromHeader,
              sender_name: effectiveSenderName,
              reply_to: effectiveReplyTo,
              subject: item.subject,
              html_body: htmlWithFooter,
              text_body: textWithFooter,
              category: 'qualification_follow_up',
              resend_id: sendRes.id,
              idempotency_key: idempotencyKey,
              status: 'accepted',
              accepted_at: nowIso,
              created_at: nowIso,
              updated_at: nowIso,
            } as any);

            await db
              .from('email_jobs')
              .update({ status: 'accepted', updated_at: nowIso })
              .eq('id', jobId);
          } catch (e: any) {
            console.error('Failed to log email_message:', e?.message);
          }
        }

        // Audit log
        try {
          await db.from('email_audit_log').insert({
            organization_id: auth.organizationId,
            lead_id: item.leadId,
            call_id: callId || null,
            job_id: jobId,
            action: 'email_dispatched',
            detail: {
              mode,
              recipient,
              subject: item.subject,
              resendId: sendRes.id,
              operatorId: auth.user.id,
            },
          });
        } catch { }
      } else {
        const errorMsg = 'error' in sendRes ? sendRes.error : 'Failed to send';
        failedCount++;
        errors.push(`${recipient}: ${errorMsg}`);
        if (jobId) {
          try {
            await db
              .from('email_jobs')
              .update({ status: 'failed', last_error: errorMsg, updated_at: nowIso })
              .eq('id', jobId);
          } catch { }
        }
      }
    }

    return NextResponse.json({
      success: true,
      summary: {
        total: emails.length,
        sent: sentCount,
        queued: queuedCount,
        suppressed: suppressedCount,
        failed: failedCount,
        errors: errors.slice(0, 5),
      },
    });
  } catch (error) {
    console.error('Error in /api/email/send:', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Failed to send emails.' },
      { status: 500 }
    );
  }
}
