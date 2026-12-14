import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { isValidUuid } from '@/lib/validation/uuid';
import { sanitizeError } from '@/lib/errors';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export interface LeadTimelineEvent {
  id: string;
  type:
    | 'import'
    | 'enrollment'
    | 'call'
    | 'analysis'
    | 'pipeline'
    | 'contact_verified'
    | 'email'
    | 'callback'
    | 'retry'
    | 'note'
    | 'admin';
  title: string;
  description: string;
  timestamp: string;
  source: string;
  tone: 'neutral' | 'info' | 'success' | 'warning' | 'error';
  metadata?: Record<string, unknown>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: 'Invalid lead ID (UUID required).' }, { status: 400 });
    }

    const supabase = await createServerClient(req);
    const orgId = auth.organizationId;

    const { data: leadRow, error: leadErr } = await supabase
      .from('leads')
      .select('id, name, company, email, phone, status, source, created_at, updated_at')
      .eq('id', id)
      .eq('organization_id', orgId)
      .maybeSingle();

    if (leadErr || !leadRow) {
      return NextResponse.json({ success: false, error: 'Lead not found.' }, { status: 404 });
    }

    const [enrollRes, callsRes, emailsRes, jobsRes, callbacksRes, leadAuditsRes, repliesRes, notesRes] = await Promise.all([
      supabase
        .from('campaign_enrollments')
        .select('id, campaign_id, state, attempt_count, outcome, qualification_outcome, next_attempt_at, last_error, email_status, email_subject, email_sent_at, email_delivered_at, email_opened_at, email_clicked_at, email_last_error, created_at, updated_at, campaigns(id, name, campaign_type)')
        .eq('organization_id', orgId)
        .eq('lead_id', id)
        .order('created_at', { ascending: false }),
      supabase
        .from('call_sessions')
        .select('id, campaign_id, call_type, status, direction, from_number, to_number, started_at, ringing_started_at, connected_at, ended_at, ringing_duration_seconds, duration_seconds, failure_reason, disconnection_reason, retell_call_id, ai_analysis_status, qualification_status, created_at')
        .eq('organization_id', orgId)
        .eq('lead_id', id)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('email_messages')
        .select('id, campaign_id, call_session_id, to_email, from_email, subject, text_body, category, status, resend_id, sender_name, template_name, automation_event_id, last_error, accepted_at, delivered_at, bounced_at, opened_at, clicked_at, complained_at, created_at, updated_at, campaigns(id, name)')
        .eq('organization_id', orgId)
        .eq('lead_id', id)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('email_jobs')
        .select('id, campaign_id, call_id, status, last_error, attempts, created_at, updated_at')
        .eq('organization_id', orgId)
        .eq('lead_id', id)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('callbacks')
        .select('id, scheduled_for, status, priority, notes, created_at')
        .eq('organization_id', orgId)
        .eq('lead_id', id)
        .order('created_at', { ascending: false })
        .limit(20),
      supabase
        .from('audit_logs')
        .select('id, action, entity, entity_id, metadata, created_at')
        .eq('organization_id', orgId)
        .in('entity', ['leads', 'lead'])
        .eq('entity_id', id)
        .order('created_at', { ascending: false })
        .limit(60),
      (supabase.from('supplier_email_replies' as any) as any)
        .select('id, from_email, subject, classification, reply_status, ai_summary, received_at')
        .eq('organization_id', orgId)
        .eq('lead_id', id)
        .order('received_at', { ascending: false })
        .limit(30),
      supabase
        .from('lead_notes')
        .select('id, content, author_id, created_at')
        .eq('lead_id', id)
        .order('created_at', { ascending: false })
        .limit(30),
    ]);

    const events: LeadTimelineEvent[] = [];
    const dedupKeys = new Set<string>();
    const pushUnique = (dedupKey: string, evt: LeadTimelineEvent) => {
      if (dedupKeys.has(dedupKey)) return;
      dedupKeys.add(dedupKey);
      events.push(evt);
    };

    // 1. Lead created
    const leadSource = (leadRow as any).source || 'CRM';
    pushUnique(`lead-created-${leadRow.id}`, {
      id: `lead-created-${leadRow.id}`,
      type: 'import',
      title: 'Lead Created',
      description: `${leadRow.name || 'Contact'} (${leadRow.company || 'Company'}) added to CRM via ${leadSource}.`,
      timestamp: leadRow.created_at,
      source: leadSource === 'manual_entry' ? 'Manual Entry' : leadSource === 'manual_call' ? 'Manual Call' : 'CRM',
      tone: 'neutral',
    });

    // 2. Campaign enrollments & retry schedules
    for (const e of (enrollRes.data as any[]) ?? []) {
      const campName = e.campaigns?.name || 'Campaign';
      const campType = e.campaigns?.campaign_type || 'calling';
      const typeLabel = campType === 'email' ? 'Email' : campType === 'combined' ? 'Combined' : 'Calling';
      pushUnique(`enroll-${e.id}`, {
        id: `enroll-${e.id}`,
        type: 'enrollment',
        title: `Enrolled in "${campName}" (${typeLabel})`,
        description: [
          `Call: ${e.state}${e.attempt_count ? ` (${e.attempt_count} att.)` : ''}${e.outcome ? ` · ${e.outcome}` : ''}`,
          e.email_status && e.email_status !== 'pending' ? `Email: ${e.email_status}` : null,
        ]
          .filter(Boolean)
          .join(' | '),
        timestamp: e.created_at,
        source: 'Campaign Engine',
        tone: e.state === 'completed' || e.email_status === 'delivered' ? 'success' : 'info',
        metadata: {
          campaignId: e.campaign_id,
          campaignType: campType,
          state: e.state,
          outcome: e.outcome,
          emailStatus: e.email_status,
        },
      });
      if (e.next_attempt_at && e.state === 'queued') {
        pushUnique(`retry-${e.id}-${e.next_attempt_at}`, {
          id: `retry-${e.id}-${e.next_attempt_at}`,
          type: 'retry',
          title: `Retry Scheduled (${campName})`,
          description: `Next automatic call scheduled for ${new Date(e.next_attempt_at).toLocaleString()}${e.last_error ? ` · ${e.last_error}` : ''}`,
          timestamp: e.updated_at || e.created_at,
          source: 'Retry Engine',
          tone: 'warning',
          metadata: { nextAttemptAt: e.next_attempt_at, outcome: e.outcome },
        });
      }
    }

    // 3. Call sessions, lifecycle stages, transcripts, recordings & Claude analyses (deduplicated against webhook retries)
    const calls = (callsRes.data as any[]) ?? [];
    const callIds = calls.map((c) => c.id);
    let callOutcomes: any[] = [];
    let callAuditLogs: any[] = [];
    let callTranscripts: any[] = [];
    let callRecordings: any[] = [];

    if (callIds.length > 0) {
      const [outRes, callLogRes, transRes, recRes] = await Promise.all([
        supabase
          .from('call_outcomes')
          .select('call_session_id, disposition, notes, created_at')
          .in('call_session_id', callIds),
        supabase
          .from('audit_logs')
          .select('id, action, entity_id, metadata, created_at')
          .eq('organization_id', orgId)
          .eq('entity', 'call_session')
          .in('entity_id', callIds)
          .order('created_at', { ascending: false }),
        supabase
          .from('call_transcripts')
          .select('id, call_session_id, body, created_at')
          .in('call_session_id', callIds),
        supabase
          .from('call_recordings')
          .select('id, call_session_id, external_url, storage_path, created_at')
          .in('call_session_id', callIds),
      ]);
      callOutcomes = (outRes.data as any[]) ?? [];
      callAuditLogs = (callLogRes.data as any[]) ?? [];
      callTranscripts = (transRes.data as any[]) ?? [];
      callRecordings = (recRes.data as any[]) ?? [];
    }

    const outcomeByCall = new Map<string, any>();
    for (const o of callOutcomes) {
      if (!outcomeByCall.has(o.call_session_id)) outcomeByCall.set(o.call_session_id, o);
    }

    const transcriptByCall = new Map<string, any>();
    for (const t of callTranscripts) {
      if (!transcriptByCall.has(t.call_session_id)) transcriptByCall.set(t.call_session_id, t);
    }

    const recordingByCall = new Map<string, any>();
    for (const r of callRecordings) {
      if (!recordingByCall.has(r.call_session_id)) recordingByCall.set(r.call_session_id, r);
    }

    // Sort calls oldest->newest to compute Attempt #1, #2, #3 accurately
    const chronologicalCalls = [...calls].sort(
      (a, b) => new Date(a.started_at || a.created_at).getTime() - new Date(b.started_at || b.created_at).getTime()
    );
    const attemptNumberByCallId = new Map<string, number>();
    chronologicalCalls.forEach((c, idx) => attemptNumberByCallId.set(c.id, idx + 1));

    for (const c of calls) {
      const attemptNum = attemptNumberByCallId.get(c.id) ?? 1;
      const isManual = c.call_type === 'manual_outbound' || !c.campaign_id;
      const callLabel = isManual ? `Manual Outbound Call (Attempt #${attemptNum})` : `Campaign Call (Attempt #${attemptNum})`;
      const callSource = isManual ? 'Manual Dialpad' : 'Campaign Dialer';
      const out = outcomeByCall.get(c.id);
      const disp = out?.disposition || c.qualification_status || c.status;

      // 3a. Call initiated
      pushUnique(`call-initiated-${c.id}`, {
        id: `call-initiated-${c.id}`,
        type: 'call',
        title: `${callLabel} Initiated`,
        description: `Dialed ${c.to_number || leadRow.phone || 'number'}${c.from_number ? ` from ${c.from_number}` : ''}.`,
        timestamp: c.started_at || c.created_at,
        source: callSource,
        tone: 'info',
        metadata: { callId: c.id, callType: isManual ? 'manual_outbound' : 'campaign', retellCallId: c.retell_call_id },
      });

      // 3b. Call ringing
      if (c.ringing_started_at) {
        pushUnique(`call-ringing-${c.id}`, {
          id: `call-ringing-${c.id}`,
          type: 'call',
          title: 'Call Ringing',
          description: `Provider ringing destination ${c.to_number || ''}.`,
          timestamp: c.ringing_started_at,
          source: 'Retell Telephony',
          tone: 'neutral',
          metadata: { callId: c.id },
        });
      }

      // 3c. Call answered / connected
      if (c.connected_at) {
        pushUnique(`call-answered-${c.id}`, {
          id: `call-answered-${c.id}`,
          type: 'call',
          title: 'Call Answered',
          description: `Recipient answered${c.ringing_duration_seconds != null ? ` after ${c.ringing_duration_seconds}s ringing` : ''}.`,
          timestamp: c.connected_at,
          source: 'Retell Telephony',
          tone: 'success',
          metadata: { callId: c.id, ringingDurationSeconds: c.ringing_duration_seconds },
        });
      }

      // 3d. Call completed / terminal outcome
      if (c.ended_at || ['completed', 'no_answer', 'busy', 'failed', 'cancelled'].includes(String(c.status))) {
        pushUnique(`call-ended-${c.id}`, {
          id: `call-ended-${c.id}`,
          type: 'call',
          title: `${callLabel} · ${String(disp).toUpperCase()}`,
          description: [
            c.duration_seconds ? `Connected: ${c.duration_seconds}s` : 'Unanswered / 0s',
            c.failure_reason || c.disconnection_reason ? `Reason: ${c.failure_reason || c.disconnection_reason}` : null,
            out?.notes ? out.notes.slice(0, 180) : null,
          ]
            .filter(Boolean)
            .join(' · '),
          timestamp: c.ended_at || c.started_at || c.created_at,
          source: 'Retell Telephony',
          tone:
            ['QUALIFIED', 'TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION'].includes(String(disp).toUpperCase())
              ? 'success'
              : ['FAILED', 'FAILED_CALL', 'INVALID_NUMBER', 'DO_NOT_CALL'].includes(String(disp).toUpperCase())
                ? 'error'
                : 'info',
          metadata: { callId: c.id, retellCallId: c.retell_call_id, status: c.status, disposition: disp },
        });
      }

      // 3e. Transcript received
      const trans = transcriptByCall.get(c.id);
      if (trans && trans.body) {
        pushUnique(`call-transcript-${c.id}`, {
          id: `call-transcript-${c.id}`,
          type: 'call',
          title: 'Transcript Received',
          description: `${String(trans.body).slice(0, 140)}${String(trans.body).length > 140 ? '…' : ''}`,
          timestamp: trans.created_at || c.ended_at || c.created_at,
          source: 'Retell Transcript',
          tone: 'neutral',
          metadata: { callId: c.id, transcriptId: trans.id },
        });
      }

      // 3f. Recording available
      const rec = recordingByCall.get(c.id);
      if (rec && (rec.external_url || rec.storage_path)) {
        pushUnique(`call-recording-${c.id}`, {
          id: `call-recording-${c.id}`,
          type: 'call',
          title: 'Recording Available',
          description: 'Audio recording persisted and ready for authorized playback.',
          timestamp: rec.created_at || c.ended_at || c.created_at,
          source: 'Retell Recording',
          tone: 'neutral',
          metadata: { callId: c.id, recordingUrl: rec.external_url || rec.storage_path },
        });
      }
    }

    // 3g. Deduplicated Claude analysis & extracted contact events per call_session
    for (const log of callAuditLogs) {
      if (!['call.call_analyzed', 'call.call_analysis_ready', 'call.call_analyzed_on_demand'].includes(log.action)) {
        continue;
      }
      const meta = (log.metadata || {}) as Record<string, any>;
      const qual = meta.qualification || {};
      const extracted = meta.extracted_contact || {};
      pushUnique(`analysis-call-${log.entity_id}-${log.action === 'call.call_analyzed_on_demand' ? log.id : 'primary'}`, {
        id: `analysis-${log.id}`,
        type: 'analysis',
        title: `Claude Post-Call Analysis (${meta.call_outcome || qual.outcome || 'Completed'})`,
        description:
          meta.summary ||
          qual.qualificationReason ||
          'Structured commercial and contact extraction completed.',
        timestamp: log.created_at,
        source: meta.used_claude ? `Claude (${meta.claude_model || 'sonnet'})` : 'CRM Analysis Engine',
        tone: qual.isQualified ? 'success' : 'info',
        metadata: {
          callId: log.entity_id,
          confidence: qual.confidence ?? meta.structured_commercial_facts?.confidence,
          extractedEmail: extracted.extracted_email || qual.emailAddress || null,
          extractedPhone: extracted.extracted_phone || qual.directPhoneNumber || null,
        },
      });

      const extractedItems = [
        extracted.contact_name ? `Contact: ${extracted.contact_name}` : null,
        extracted.extracted_email ? `Email: ${extracted.extracted_email}` : null,
        extracted.extracted_phone ? `Phone: ${extracted.extracted_phone}` : null,
        extracted.company_name ? `Company: ${extracted.company_name}` : null,
      ].filter(Boolean);

      if (extractedItems.length > 0) {
        pushUnique(`extracted-contact-${log.entity_id}`, {
          id: `extracted-${log.id}`,
          type: 'analysis',
          title: 'Extracted Contact Information',
          description: extractedItems.join(' · '),
          timestamp: log.created_at,
          source: meta.used_claude ? 'Claude Extraction' : 'Call Analysis',
          tone: extracted.discrepancies?.email_differs || extracted.discrepancies?.phone_differs ? 'warning' : 'info',
          metadata: { callId: log.entity_id, extracted },
        });
      }
    }

    // 4. Emails (messages + suppressed jobs)
    const msgCallIds = new Set<string>();
    for (const m of (emailsRes.data as any[]) ?? []) {
      if (m.call_session_id) msgCallIds.add(m.call_session_id);
      const rawFrom = String(m.from_email || '');
      const fromAngle = rawFrom.match(/^(.*?)<([^>]+)>$/);
      const parsedSenderName = (m.sender_name || (fromAngle ? fromAngle[1].trim().replace(/^"|"$/g, '') : '') || 'RM GROUP').trim();
      const parsedSenderEmail = (fromAngle ? fromAngle[2].trim() : rawFrom.trim()) || null;
      const campRel = Array.isArray(m.campaigns) ? m.campaigns[0] : m.campaigns;
      const sourceLabel =
        m.category === 'test_email'
          ? 'Test Email'
          : m.category === 'answered_no_details'
            ? campRel?.name
              ? `Answered (No Details) · ${campRel.name}`
              : 'Answered (No Details) Auto-Email'
            : campRel?.name
              ? `Campaign: ${campRel.name}`
              : m.category === 'manual_send'
                ? 'Manual Email'
                : 'Email Automation';
      const deliveryStatusLabel =
        m.status === 'delivered'
          ? 'Delivered'
          : m.status === 'accepted'
            ? 'Sent (Accepted by Resend)'
            : m.status === 'bounced'
              ? 'Bounced'
              : m.status === 'complained'
                ? 'Spam Complaint'
                : m.status === 'failed'
                  ? 'Failed'
                  : String(m.status || 'queued');
      const engagementFlags = [
        m.delivered_at ? `Delivered ${new Date(m.delivered_at).toLocaleString()}` : null,
        m.opened_at ? 'Opened' : null,
        m.clicked_at ? 'Clicked' : null,
        m.complained_at ? 'Spam Complaint' : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const bodyPreview = m.text_body
        ? String(m.text_body).trim().slice(0, 320) + (String(m.text_body).trim().length > 320 ? '…' : '')
        : null;
      const sentTimestamp = m.accepted_at || m.created_at;

      pushUnique(`email-${m.id}`, {
        id: `email-${m.id}`,
        type: 'email',
        title: `Email ${deliveryStatusLabel} — ${m.subject || 'Follow-Up'}`,
        description: [
          `To: ${m.to_email}`,
          `From: ${parsedSenderName}${parsedSenderEmail ? ` <${parsedSenderEmail}>` : ''}`,
          m.template_name ? `Template: ${m.template_name}` : null,
          `Source: ${sourceLabel}`,
          `Status: ${deliveryStatusLabel}`,
          m.resend_id ? `Resend ID: ${m.resend_id}` : null,
          engagementFlags || null,
          m.last_error ? m.last_error : null,
        ]
          .filter(Boolean)
          .join(' · '),
        timestamp: m.clicked_at || m.opened_at || m.delivered_at || sentTimestamp,
        source: sourceLabel,
        tone:
          m.status === 'delivered' || m.status === 'accepted'
            ? 'success'
            : m.status === 'bounced' || m.status === 'complained' || m.status === 'failed'
              ? 'error'
              : 'warning',
        metadata: {
          messageId: m.id,
          category: m.category,
          sourceLabel,
          status: m.status,
          deliveryStatus: deliveryStatusLabel,
          resendId: m.resend_id,
          automationEventId: m.automation_event_id || null,
          toEmail: m.to_email,
          senderName: parsedSenderName,
          senderEmail: parsedSenderEmail,
          fromEmail: m.from_email,
          subject: m.subject,
          templateName: m.template_name || null,
          bodyPreview,
          sentAt: sentTimestamp,
          deliveredAt: m.delivered_at || null,
          openedAt: m.opened_at || null,
          clickedAt: m.clicked_at || null,
          bouncedAt: m.bounced_at || null,
          campaignId: m.campaign_id || null,
          campaignName: campRel?.name || null,
        },
      });
    }

    for (const j of (jobsRes.data as any[]) ?? []) {
      if (j.call_id && msgCallIds.has(j.call_id)) continue;
      if (j.status === 'suppressed' || j.status === 'failed' || j.status === 'retry') {
        pushUnique(`email-job-${j.id}`, {
          id: `email-job-${j.id}`,
          type: 'email',
          title: `Email Follow-Up ${String(j.status).toUpperCase()}`,
          description: j.last_error || `Follow-up job recorded as ${j.status}.`,
          timestamp: j.updated_at || j.created_at,
          source: 'Email Automation',
          tone: j.status === 'failed' ? 'error' : 'warning',
        });
      }
    }

    // 4b. Inbound Supplier Email Replies
    for (const r of (repliesRes?.data as any[]) ?? []) {
      pushUnique(`supplier-reply-${r.id}`, {
        id: `supplier-reply-${r.id}`,
        type: 'email',
        title: `Supplier Reply (${r.classification || 'UNKNOWN'}) — ${r.subject || '(No Subject)'}`,
        description: `From: ${r.from_email}${r.ai_summary ? ` · ${r.ai_summary}` : ''}`,
        timestamp: r.received_at,
        source: 'Inbound Email',
        tone:
          ['STOCKLIST_PROVIDED', 'OFFER_RECEIVED', 'INTERESTED', 'PRICE_NEGOTIATION'].includes(String(r.classification))
            ? 'success'
            : r.classification === 'UNSUBSCRIBE' || r.classification === 'NOT_INTERESTED'
              ? 'error'
              : 'info',
        metadata: { replyId: r.id, classification: r.classification, replyStatus: r.reply_status },
      });
    }

    // 5. Callbacks / Follow-up actions
    for (const cb of (callbacksRes.data as any[]) ?? []) {
      pushUnique(`cb-${cb.id}`, {
        id: `cb-${cb.id}`,
        type: 'callback',
        title: `Callback Scheduled (${cb.status || 'pending'})`,
        description: `${new Date(cb.scheduled_for).toLocaleString()}${cb.notes ? ` · ${cb.notes}` : ''}`,
        timestamp: cb.created_at,
        source: 'Callback Queue',
        tone: cb.status === 'completed' ? 'success' : 'warning',
      });
    }

    // 6. Manual Notes
    for (const n of (notesRes.data as any[]) ?? []) {
      pushUnique(`note-${n.id}`, {
        id: `note-${n.id}`,
        type: 'note',
        title: 'Manual Note Added',
        description: String(n.content || ''),
        timestamp: n.created_at,
        source: 'CRM User',
        tone: 'neutral',
        metadata: { noteId: n.id, authorId: n.author_id },
      });
    }

    // 7. Lead audit logs (edits, pipeline updates, contact verification, DNC changes)
    for (const a of (leadAuditsRes.data as any[]) ?? []) {
      const meta = (a.metadata || {}) as Record<string, any>;
      if (a.action === 'lead.created') {
        continue; // Already covered by canonical Lead Created event above
      } else if (a.action === 'lead.updated') {
        const changed = Array.isArray(meta.changedFields) ? meta.changedFields.join(', ') : '';
        pushUnique(`audit-${a.id}`, {
          id: `audit-${a.id}`,
          type: 'admin',
          title: 'Lead Edited',
          description: changed ? `Updated fields: ${changed}` : 'Lead profile updated.',
          timestamp: a.created_at,
          source: 'CRM User',
          tone: 'neutral',
          metadata: meta,
        });
      } else if (a.action === 'lead.pipeline_stage_updated') {
        pushUnique(`pipeline-${meta.call_id || a.id}-${meta.new_status}`, {
          id: `audit-${a.id}`,
          type: 'pipeline',
          title: `Pipeline Stage: ${meta.previous_status || 'NEW'} → ${meta.new_status}`,
          description: meta.reason || 'Automated pipeline transition.',
          timestamp: a.created_at,
          source: meta.source || 'Pipeline Automation',
          tone:
            meta.new_status === 'COMMERCIAL_DISCUSSION' || meta.new_status === 'TECHNICAL_EVALUATION'
              ? 'success'
              : 'info',
        });
      } else if (a.action === 'lead.contact_verified') {
        const fields = Object.keys(meta.changed_fields || {}).join(', ');
        pushUnique(`audit-${a.id}`, {
          id: `audit-${a.id}`,
          type: 'contact_verified',
          title: `Contact Verified (${fields || 'Updated'})`,
          description: 'Authorized user promoted AI-extracted contact details to primary.',
          timestamp: a.created_at,
          source: 'Admin Verification',
          tone: 'success',
        });
      } else {
        pushUnique(`audit-${a.id}`, {
          id: `audit-${a.id}`,
          type: 'admin',
          title: a.action.replace(/^lead\./, '').replace(/[._]/g, ' '),
          description: meta.reason || meta.notes || 'Lead record updated.',
          timestamp: a.created_at,
          source: 'CRM Audit',
          tone: 'neutral',
        });
      }
    }

    events.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    return NextResponse.json({
      success: true,
      data: {
        leadId: id,
        events,
      },
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
