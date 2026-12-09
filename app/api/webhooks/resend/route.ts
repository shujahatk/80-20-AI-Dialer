import { NextRequest, NextResponse } from 'next/server';
import { getServerEnv } from '@/lib/env';
import { createAdminClient } from '@/lib/supabase/admin';
import { applyResendDelivery } from '@/services/email/delivery';
import { parseResendWebhook, verifyResendWebhook } from '@/services/email/resend';
import { SupabaseEmailStore } from '@/services/email/supabase-store';
import { SupplierReplyService, type InboundEmailPayload } from '@/services/email/inbound-reply.service';
import { checkRateLimit, rateLimitExceededResponse } from '@/lib/security/rate-limit';

async function hydrateResendReceivedEmail(
  emailId: string,
  webhookData: Record<string, any>,
  apiKey?: string
): Promise<InboundEmailPayload> {
  let full: Record<string, any> = webhookData || {};

  // Resend `email.received` webhooks may deliver metadata only; fetch full body/headers via Resend Receiving API if missing
  if (!full.text && !full.html && apiKey && !apiKey.includes('mock') && !apiKey.includes('your-')) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: controller.signal,
        });
        if (res.ok) {
          const json = await res.json();
          full = { ...full, ...(json?.data || json || {}) };
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      console.warn('[Resend Webhook] Could not hydrate inbound email body from Resend Receiving API:', err);
    }
  }

  const headers: Record<string, string> = {};
  if (full.headers && typeof full.headers === 'object') {
    for (const [k, v] of Object.entries(full.headers)) {
      headers[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
    }
  }

  const rawRefs = full.references || headers['References'] || headers['references'] || '';
  const references = Array.isArray(rawRefs)
    ? rawRefs.map(String)
    : String(rawRefs || '')
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);

  const toVal = Array.isArray(full.to) ? full.to[0] : full.to;

  return {
    provider: 'resend',
    providerMessageId: String(full.email_id || full.id || emailId),
    fromEmail: String(full.from || ''),
    fromName: typeof full.from_name === 'string' ? full.from_name : null,
    toEmail: String(toVal || ''),
    subject: String(full.subject || '(No Subject)'),
    textBody: String(full.text || full.text_body || ''),
    htmlBody: typeof full.html === 'string' ? full.html : typeof full.html_body === 'string' ? full.html_body : null,
    messageIdHeader: String(full.message_id || headers['Message-ID'] || headers['message-id'] || '') || null,
    inReplyTo: String(full.in_reply_to || headers['In-Reply-To'] || headers['in-reply-to'] || '') || null,
    references,
    headers,
    attachments: Array.isArray(full.attachments) ? full.attachments : [],
    receivedAt: typeof full.created_at === 'string' ? full.created_at : new Date().toISOString(),
  };
}

export async function POST(request: NextRequest) {
  const rate = await checkRateLimit(request, { limit: 120, windowMs: 60 * 1000, prefix: 'resend_webhook' });
  if (!rate.allowed) return rateLimitExceededResponse(rate);

  const rawBody = await request.text();
  const env = getServerEnv();
  const verified = verifyResendWebhook(
    rawBody,
    {
      id: request.headers.get('svix-id'),
      timestamp: request.headers.get('svix-timestamp'),
      signature: request.headers.get('svix-signature'),
    },
    env.RESEND_WEBHOOK_SECRET
  );
  if (!verified) {
    return NextResponse.json({ error: 'Invalid webhook signature.' }, { status: 401 });
  }
  let payload: any;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload.' }, { status: 400 });
  }

  // Inbound Supplier Email Reply Processing (`email.received`)
  if (payload?.type === 'email.received') {
    try {
      const data = payload.data || {};
      const emailId = String(data.email_id || data.id || request.headers.get('svix-id') || `recv_${Date.now()}`);
      const inboundPayload = await hydrateResendReceivedEmail(emailId, data, env.RESEND_API_KEY);
      const adminClient = createAdminClient();
      const replyService = new SupplierReplyService(adminClient);
      const inboundResult = await replyService.ingestInboundReply(inboundPayload);
      return NextResponse.json({ ok: true, inbound: inboundResult });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Inbound supplier reply processing failed.';
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  const notice = parseResendWebhook(payload);
  if (!notice) return NextResponse.json({ ok: true, ignored: true });
  const headerId = request.headers.get('svix-id');
  if (headerId) notice.providerEventId = headerId;
  try {
    const result = await applyResendDelivery(new SupabaseEmailStore(), notice);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Webhook processing failed.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
