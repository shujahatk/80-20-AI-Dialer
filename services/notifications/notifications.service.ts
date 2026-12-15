/**
 * RM AI DIALER — PICKUP, HOT LEAD, REPLY & SYSTEM NOTIFICATIONS SERVICE (Section 5.7)
 *
 * - Creates deduplicated in-app notifications in public.notifications
 * - Immediately notifies on human pickup; updates existing pickup notification if later flagged voicemail
 * - Sends structured pickup/hot-lead alert emails via Resend to configured Settings -> Notifications recipients
 * - Rate-limits system error notifications to at most once per hour per issue key
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/types';
import { getServerEnv } from '@/lib/env';
import { formatLeadLocalTime } from '@/lib/telephony/timezone';
import { getCanonicalOutcomeMeta, type CanonicalOutcomeCode } from '@/lib/telephony/canonical-outcomes';
import { textToHtml } from '@/services/email/draft';
import {
  DEFAULT_EMAIL_SENDER_NAME,
  formatSenderFromHeader,
  getOrgCorporateSignatureConfig,
  resolveAuthoritativeReplyTo,
  resolveAuthoritativeSenderEmail,
} from '@/services/email/corporate-signature';
import { renderOutgoingEmail } from '@/services/email/email-renderer';
import { createResendSender } from '@/services/email/resend';

export interface NotificationRecord {
  id: string;
  organization_id: string;
  type: 'pickup' | 'interested' | 'callback' | 'reply' | 'system';
  lead_id: string | null;
  call_id: string | null;
  title: string;
  body: string;
  severity: 'hot' | 'info' | 'warning' | 'error';
  dedup_key: string | null;
  metadata: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
}

export class NotificationsService {
  constructor(private readonly supabase: SupabaseClient<Database>) {}

  /**
   * Lists recent notifications for an organization with unread count.
   */
  async list(organizationId: string, limit: number = 30): Promise<{
    notifications: NotificationRecord[];
    unreadCount: number;
  }> {
    const { data, error } = await (this.supabase.from('notifications' as any) as any)
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      return { notifications: [], unreadCount: 0 };
    }
    const items = (data || []) as NotificationRecord[];
    const unreadCount = items.filter((n) => !n.read_at).length;
    return { notifications: items, unreadCount };
  }

  async markRead(organizationId: string, id?: string): Promise<void> {
    const now = new Date().toISOString();
    let q = (this.supabase.from('notifications' as any) as any)
      .update({ read_at: now })
      .eq('organization_id', organizationId)
      .is('read_at', null);
    if (id) {
      q = q.eq('id', id);
    }
    await q;
  }

  /**
   * Immediately records a live pickup notification when a human answers (Section 5.7 #1).
   * Idempotent per call_id via dedup_key = `pickup_${callId}`.
   */
  async notifyLivePickup(params: {
    organizationId: string;
    callId: string;
    leadId?: string | null;
    leadName: string;
    company?: string | null;
    phone?: string | null;
  }): Promise<void> {
    const companyPart = params.company ? ` (${params.company})` : '';
    const title = `${params.leadName}${companyPart} picked up – live now`;
    const body = `Connected call with ${params.leadName}${companyPart}${params.phone ? ` · ${params.phone}` : ''}.`;

    try {
      await (this.supabase.from('notifications' as any) as any).insert({
        organization_id: params.organizationId,
        type: 'pickup',
        lead_id: params.leadId || null,
        call_id: params.callId,
        title,
        body,
        severity: 'info',
        dedup_key: `pickup_${params.callId}`,
        metadata: {
          leadName: params.leadName,
          company: params.company || '',
          phone: params.phone || '',
          live: true,
        },
      });
    } catch {
      // Unique dedup_key hit or non-blocking in test stubs
    }
  }

  /**
   * Called at call end after analysis (Section 5.7 #1 & #2):
   * - If call turned out to be voicemail, updates the live pickup notification instead of creating a second one.
   * - If answered by human, updates/inserts the outcome notification and sends email alert to configured recipients.
   */
  async notifyCallCompleted(params: {
    organizationId: string;
    callId: string;
    leadId?: string | null;
    leadName: string;
    leadTitle?: string | null;
    company?: string | null;
    phone?: string | null;
    timezone?: string | null;
    canonicalOutcome: CanonicalOutcomeCode;
    summary?: string | null;
    extractedData?: Record<string, any> | null;
    recordingUrl?: string | null;
  }): Promise<{ emailed: boolean; recipients: string[] }> {
    const meta = getCanonicalOutcomeMeta(params.canonicalOutcome);
    const companyPart = params.company ? ` (${params.company})` : '';

    // If a live pickup notification existed and the call turned out to be voicemail, update it cleanly
    if (params.canonicalOutcome === 'voicemail') {
      try {
        await (this.supabase.from('notifications' as any) as any)
          .update({
            title: `${params.leadName}${companyPart} – Voicemail`,
            body: params.summary || 'Reached voicemail.',
            severity: 'info',
            metadata: { live: false, outcome: 'voicemail' },
          })
          .eq('organization_id', params.organizationId)
          .eq('dedup_key', `pickup_${params.callId}`);
      } catch {
        // non-blocking
      }
      return { emailed: false, recipients: [] };
    }

    if (!meta.triggersPickupNotification) {
      return { emailed: false, recipients: [] };
    }

    const notifType: NotificationRecord['type'] =
      params.canonicalOutcome === 'interested'
        ? 'interested'
        : params.canonicalOutcome === 'callback'
          ? 'callback'
          : 'pickup';
    const severity: NotificationRecord['severity'] = meta.isHot ? 'hot' : 'info';
    const title = `${meta.isHot ? 'HOT · ' : ''}${params.leadName}${companyPart} – ${meta.shortLabel}`;
    const body = params.summary || `Call ended with outcome: ${meta.label}.`;

    // Update existing live pickup notification if present, otherwise insert deduplicated notification
    try {
      const { data: existing } = await (this.supabase.from('notifications' as any) as any)
        .select('id')
        .eq('organization_id', params.organizationId)
        .eq('dedup_key', `pickup_${params.callId}`)
        .maybeSingle();

      if (existing?.id) {
        await (this.supabase.from('notifications' as any) as any)
          .update({
            type: notifType,
            title,
            body,
            severity,
            metadata: {
              live: false,
              outcome: params.canonicalOutcome,
              leadName: params.leadName,
              company: params.company || '',
            },
          })
          .eq('id', existing.id);
      } else {
        await (this.supabase.from('notifications' as any) as any).insert({
          organization_id: params.organizationId,
          type: notifType,
          lead_id: params.leadId || null,
          call_id: params.callId,
          title,
          body,
          severity,
          dedup_key: `pickup_${params.callId}`,
          metadata: {
            live: false,
            outcome: params.canonicalOutcome,
            leadName: params.leadName,
            company: params.company || '',
          },
        });
      }
    } catch {
      // non-blocking
    }

    // Load notification email preferences from organization_settings
    let recipients: string[] = [];
    let notifyEveryPickup = true;
    let notifyOnlyHot = false;

    try {
      const { data: settingsRow } = await (this.supabase.from('organization_settings') as any)
        .select('notification_emails, escalation_email, notify_on_every_pickup, notify_only_hot')
        .eq('organization_id', params.organizationId)
        .maybeSingle();

      if (settingsRow) {
        const rawList: string[] = Array.isArray(settingsRow.notification_emails)
          ? settingsRow.notification_emails
          : [];
        recipients = rawList
          .concat(settingsRow.escalation_email ? [settingsRow.escalation_email] : [])
          .map((e) => String(e || '').trim().toLowerCase())
          .filter((e) => e && e.includes('@') && !e.includes('ops-alerts@rm-materials.com'));
        recipients = Array.from(new Set(recipients));
        notifyEveryPickup = settingsRow.notify_on_every_pickup !== false;
        notifyOnlyHot = Boolean(settingsRow.notify_only_hot);
      }
    } catch {
      return { emailed: false, recipients: [] };
    }

    if (recipients.length === 0) {
      return { emailed: false, recipients: [] };
    }
    if (notifyOnlyHot && !meta.isHot) {
      return { emailed: false, recipients: [] };
    }
    if (!notifyOnlyHot && !notifyEveryPickup && !meta.isHot) {
      return { emailed: false, recipients: [] };
    }

    // Send pickup email alert via Resend if configured (skip in test mode)
    const env = getServerEnv();
    if (!env.RESEND_API_KEY || env.RM_PROVIDER_MODE !== 'live') {
      return { emailed: false, recipients };
    }

    const appUrl = (process.env.NEXT_PUBLIC_APP_URL || 'https://80-20-ai-dialer.vercel.app').replace(/\/+$/, '');
    const leadLink = params.leadId ? `${appUrl}/leads?leadId=${params.leadId}` : `${appUrl}/calls`;
    const localTime = formatLeadLocalTime(params.timezone);
    const ext = params.extractedData || {};

    const subject = `${meta.isHot ? '[HOT] ' : ''}[Picked up] ${params.leadName}${params.company ? ` – ${params.company}` : ''} – ${meta.shortLabel}`;
    const lines = [
      `Contact: ${params.leadName}${params.leadTitle ? ` (${params.leadTitle})` : ''}`,
      `Company: ${params.company || '—'}`,
      `Phone: ${params.phone || '—'}${localTime ? ` (Local time: ${localTime})` : ''}`,
      `Outcome: ${meta.label}`,
      '',
      `Summary:`,
      params.summary || 'No summary captured.',
      '',
      `Captured Details:`,
      ext.material_or_product || ext.polymer ? `- Material / Polymer: ${[ext.material_or_product, ext.polymer, ext.material_grade].filter(Boolean).join(' · ')}` : null,
      ext.estimated_volume ? `- Volume: ${ext.estimated_volume}` : null,
      ext.location ? `- Location: ${ext.location}` : null,
      ext.price || ext.price_terms ? `- Price / Incoterm: ${[ext.price, ext.price_terms].filter(Boolean).join(' ')}` : null,
      ext.tds_available != null ? `- TDS available: ${ext.tds_available ? 'Yes' : 'No'}` : null,
      ext.photos_available != null ? `- Photos/stocklist: ${ext.photos_available ? 'Yes' : 'No'}` : null,
      ext.email ? `- Confirmed email: ${ext.email}` : null,
      ext.callback_time ? `- Callback requested: ${ext.callback_time}` : null,
      '',
      params.recordingUrl ? `Recording: ${params.recordingUrl}` : null,
      `Open Lead: ${leadLink}`,
    ].filter((l) => l !== null);

    try {
      const baseText = lines.join('\n');
      const corpSigConfig = await getOrgCorporateSignatureConfig(params.organizationId);
      const renderedAlert = renderOutgoingEmail({
        subject,
        markdownOrText: baseText,
        corporateSignature: corpSigConfig,
        appUrl,
        wrapDocument: true,
      });

      const sender = createResendSender();
      const fromHeader = formatSenderFromHeader(
        resolveAuthoritativeSenderEmail(env.RESEND_FROM_EMAIL),
        DEFAULT_EMAIL_SENDER_NAME
      );
      const replyTo = resolveAuthoritativeReplyTo(env.RESEND_REPLY_TO);
      const sendResults = await Promise.all(
        recipients.map((recipient, idx) =>
          sender.send({
            organizationId: params.organizationId,
            to: recipient,
            from: fromHeader,
            replyTo,
            subject,
            html: renderedAlert.html,
            text: renderedAlert.text,
            idempotencyKey: `notif:${params.organizationId}:${params.callId}:${idx}`,
            unsubscribeUrl: `${appUrl}/settings`,
          })
        )
      );
      return { emailed: sendResults.some((r) => r.ok), recipients };
    } catch {
      return { emailed: false, recipients };
    }
  }

  /**
   * Records a system error notification at most once per hour per issueKey (Section 5.7 #4).
   */
  async notifySystemIssue(params: {
    organizationId: string;
    issueKey: string;
    title: string;
    body: string;
    severity?: 'warning' | 'error';
  }): Promise<void> {
    const hourBucket = new Date().toISOString().slice(0, 13); // YYYY-MM-DDTHH
    try {
      await (this.supabase.from('notifications' as any) as any).insert({
        organization_id: params.organizationId,
        type: 'system',
        title: params.title,
        body: params.body,
        severity: params.severity || 'warning',
        dedup_key: `sys_${params.issueKey}_${hourBucket}`,
        metadata: { issueKey: params.issueKey },
      });
    } catch {
      // Deduplicated within this hour
    }
  }
}
