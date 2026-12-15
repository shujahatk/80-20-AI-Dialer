import { createHmac, timingSafeEqual } from 'node:crypto';
import { getServerEnv } from '@/lib/env';
import type { ResendSender, ResendSendInput, ResendSendResult } from './engine';
import type { ResendDeliveryNotice } from './delivery';
import {
  DEFAULT_EMAIL_SENDER_NAME,
  extractEmailAddress,
  formatSenderFromHeader,
  getOrgCorporateSignatureConfig,
  resolveAuthoritativeReplyTo,
  resolveAuthoritativeSenderEmail,
  resolveAuthoritativeSenderName,
} from './corporate-signature';
import { EmailRenderError, renderOutgoingEmail } from './email-renderer';

export function verifyResendWebhook(
  rawBody: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  secret: string,
  nowSeconds = Date.now() / 1000
): boolean {
  if (!secret || !headers.id || !headers.timestamp || !headers.signature) return false;
  const timestamp = Number(headers.timestamp);
  if (!Number.isFinite(timestamp) || Math.abs(nowSeconds - timestamp) > 5 * 60) return false;
  const key = secret.startsWith('whsec_') ? Buffer.from(secret.slice('whsec_'.length), 'base64') : Buffer.from(secret);
  const expected = createHmac('sha256', key).update(`${headers.id}.${headers.timestamp}.${rawBody}`).digest('base64');
  return headers.signature.split(' ').some((part) => {
    const [version, signature] = part.split(',');
    if (version !== 'v1' || !signature) return false;
    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    return left.length === right.length && timingSafeEqual(left, right);
  });
}

export function parseResendWebhook(payload: unknown): ResendDeliveryNotice | null {
  if (!payload || typeof payload !== 'object') return null;
  const body = payload as { type?: unknown; data?: { email_id?: unknown; to?: unknown; created_at?: unknown }; created_at?: unknown };
  const type = body.type;
  const allowed = [
    'email.sent',
    'email.delivered',
    'email.opened',
    'email.clicked',
    'email.delivery_delayed',
    'email.bounced',
    'email.complained',
    'email.failed',
    'email.received',
  ];
  if (typeof type !== 'string' || !allowed.includes(type)) return null;
  const emailId = body.data?.email_id;
  if (typeof emailId !== 'string' || !emailId) return null;
  const to = Array.isArray(body.data?.to) ? body.data?.to[0] : body.data?.to;
  return {
    providerEventId: `${type}:${emailId}:${typeof body.created_at === 'string' ? body.created_at : ''}`,
    type: type as ResendDeliveryNotice['type'],
    resendId: emailId,
    recipient: typeof to === 'string' ? to : null,
    occurredAt: new Date().toISOString(),
  };
}

export function createResendSender(): ResendSender {
  return {
    async send(input: ResendSendInput): Promise<ResendSendResult> {
      const env = getServerEnv();
      const apiKey = env.RESEND_API_KEY;
      if (!apiKey || apiKey.includes('mock') || apiKey.includes('your-')) {
        return { ok: false, retryable: true, error: 'Resend is not configured.' };
      }
      const appUrl = (env.PUBLIC_URL || env.NEXT_PUBLIC_APP_URL || 'https://80-20-ai-dialer.vercel.app').replace(/\/$/, '');
      const corpSigConfig = await getOrgCorporateSignatureConfig(input.organizationId);
      let renderedPayload: { html: string; text: string };
      try {
        renderedPayload = renderOutgoingEmail({
          subject: input.subject,
          markdownOrText: input.text,
          html: input.html,
          corporateSignature: corpSigConfig,
          appUrl,
          wrapDocument: true,
        });
      } catch (renderErr) {
        const msg =
          renderErr instanceof EmailRenderError
            ? `Email rendering blocked (${renderErr.code}): ${renderErr.message}`
            : `Email rendering failed: ${renderErr instanceof Error ? renderErr.message : String(renderErr)}`;
        console.error('[ResendSender] Refusing to send unrendered/malformed email:', msg);
        return { ok: false, retryable: false, error: msg };
      }

      const rawFromMatch = input.from.match(/^([^<]+)<[^>]+>$/);
      const rawDisplayName = rawFromMatch ? rawFromMatch[1].trim() : DEFAULT_EMAIL_SENDER_NAME;
      const authoritativeEmail = resolveAuthoritativeSenderEmail(
        extractEmailAddress(input.from) || env.RESEND_FROM_EMAIL
      );
      const normalizedFrom = formatSenderFromHeader(
        authoritativeEmail,
        resolveAuthoritativeSenderName(rawDisplayName)
      );
      const authoritativeReplyTo = resolveAuthoritativeReplyTo(input.replyTo || env.RESEND_REPLY_TO);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': input.idempotencyKey,
          },
          body: JSON.stringify({
            from: normalizedFrom,
            to: [input.to],
            subject: input.subject,
            html: renderedPayload.html,
            text: renderedPayload.text,
            reply_to: authoritativeReplyTo,
            attachments: input.attachments && input.attachments.length > 0 ? input.attachments : undefined,
            headers: {
              'List-Unsubscribe': `<${input.unsubscribeUrl}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          }),
        });
        const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string };
        const retryAfterRaw = response.headers.get('retry-after');
        const retryAfterParsed = retryAfterRaw ? Number(retryAfterRaw) : NaN;
        const retryAfterSeconds = Number.isFinite(retryAfterParsed) && retryAfterParsed > 0 ? retryAfterParsed : undefined;
        if (response.status === 429 || response.status >= 500) {
          return {
            ok: false,
            retryable: true,
            statusCode: response.status,
            retryAfterSeconds,
            error: body.message || `Resend returned ${response.status}.`,
          };
        }
        if (!response.ok || !body.id) {
          return {
            ok: false,
            retryable: false,
            statusCode: response.status,
            error: body.message || `Resend rejected the email (${response.status}).`,
          };
        }
        return { ok: true, id: body.id };
      } catch (error) {
        const message = error instanceof Error && error.name === 'AbortError' ? 'Resend timed out.' : 'Resend could not be reached.';
        return { ok: false, retryable: true, error: message };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
