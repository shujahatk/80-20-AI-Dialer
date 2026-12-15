/**
 * RM AI DIALER — RETELL WEBHOOK SERVICE
 * Handles signature verification, idempotent event ingestion, and CRM state synchronization.
 * Extracts native Retell post-call analysis and updates qualification results and lead statuses.
 */

import { getServerEnv } from '@/lib/env';
import { RetellClient } from './RetellClient';
import { RetellMapper } from './retell-mapper';
import { retellEventToNormalizedType, normalizeRetellCallStatus, mapDisconnectionToCallStatus } from './retell-events';
import type { RetellWebhookEvent, RetellMetadata, RetellCallResponse } from './types';
import { CallsRepository } from '@/repositories/calls.repository';
import { LeadsRepository } from '@/repositories/leads.repository';
import { CampaignsRepository, unpackCampaignInstructions } from '@/repositories/campaigns.repository';
import { CallbacksRepository } from '@/repositories/callbacks.repository';
import { CampaignsService } from '@/services/campaigns/campaigns.service';
import { evaluateCampaignPostCallQualification, isAnsweredNoDetailsCall } from '@/services/campaigns/campaign-qualification.service';
import { claudeCrmIntelligenceService } from '@/services/ai/claude-crm-intelligence.service';
import { scheduleFollowUp } from '@/services/email/run-follow-up';
import { executeCombinedPostCallAutomation } from '@/services/email/combined-automation.service';
import { MaterialOpportunityScoringService } from '@/services/intelligence/opportunity-scoring.service';
import { NotificationsService } from '@/services/notifications/notifications.service';
import { CallConcurrencyLockManager } from '@/services/telephony/capacity.service';
import { toCanonicalOutcome, CANONICAL_OUTCOMES } from '@/lib/telephony/canonical-outcomes';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json, LeadStatusDb } from '@/lib/supabase/types';

export interface WebhookProcessingResult {
  success: boolean;
  isDuplicate?: boolean;
  eventType?: string;
  callId?: string | null;
  message?: string;
  error?: string;
  deferredAnalysis?: () => Promise<void>;
}

export class RetellWebhookService {
  private callsRepo: CallsRepository;
  private leadsRepo: LeadsRepository;
  private campaignsRepo: CampaignsRepository;
  private callbacksRepo: CallbacksRepository;
  private campaignsService: CampaignsService;

  constructor(private readonly supabase: SupabaseClient<Database>) {
    this.callsRepo = new CallsRepository(supabase);
    this.leadsRepo = new LeadsRepository(supabase);
    this.campaignsRepo = new CampaignsRepository(supabase);
    this.callbacksRepo = new CallbacksRepository(supabase);
    this.campaignsService = new CampaignsService(supabase);
  }

  /**
   * Verifies the cryptographic signature of incoming Retell webhooks (x-retell-signature using RETELL_API_KEY).
   * Prefers Retell's official Node SDK Retell.verify() implementation with timestamp and replay protection.
   */
  async verifySignature(rawBody: string, signatureHeader?: string | null): Promise<boolean> {
    let secret = '';
    let apiKey = '';
    let isLive = false;
    try {
      const env = getServerEnv();
      secret = env.RETELL_WEBHOOK_SECRET || '';
      apiKey = env.RETELL_API_KEY || '';
      isLive = env.RM_PROVIDER_MODE === 'live';
    } catch {
      return false;
    }

    if (!signatureHeader) return false;

    // In dev/test without real webhook secret configured, allow mock-signature
    if (!isLive && signatureHeader === 'mock-signature') return true;

    // Check with RETELL_API_KEY first (Retell signs webhooks with Webhook-badged API key)
    if (apiKey) {
      const valid = await RetellClient.verifyWebhookSignature(rawBody, apiKey, signatureHeader);
      if (valid) return true;
    }

    // Check with RETELL_WEBHOOK_SECRET if configured and different
    if (secret && secret !== apiKey) {
      const valid = await RetellClient.verifyWebhookSignature(rawBody, secret, signatureHeader);
      if (valid) return true;
    }

    return false;
  }

  /**
   * Ingests and processes a Retell webhook event with strict idempotency and correlation
   */
  async processWebhook(
    payload: RetellWebhookEvent,
    rawBody?: string,
    signatureHeader?: string | null,
    options?: { deferAnalysis?: boolean }
  ): Promise<WebhookProcessingResult> {
    if (!payload || !payload.event || !payload.call) {
      return {
        success: false,
        error: 'Malformed webhook payload: missing event or call object.',
      };
    }

    // 1. Signature Verification (if raw body and signature header are provided)
    if (rawBody && signatureHeader !== undefined) {
      const isValid = await this.verifySignature(rawBody, signatureHeader);
      if (!isValid) {
        return {
          success: false,
          error: 'Invalid webhook signature.',
        };
      }
    }

    const { event, call } = payload;
    const retellCallId = call.call_id;
    const metadata = (call.metadata || {}) as Partial<RetellMetadata>;

    // 2. Generate a deterministic external event ID for idempotency
    const externalEventId = `retell_${event}_${retellCallId}_${call.end_timestamp || call.start_timestamp || Date.now()}`;

    // 3. Idempotent Ingestion Check
    const { isDuplicate, event: webhookRecord } = await this.callsRepo.recordWebhookEvent({
      source: 'retell',
      external_id: externalEventId,
      event_type: event,
      payload: payload as unknown as Json,
      organization_id: metadata.organizationId || null,
      received_at: new Date().toISOString(),
    });

    if (isDuplicate) {
      return {
        success: true,
        isDuplicate: true,
        eventType: event,
        callId: metadata.rmCallId || null,
        message: 'Event already processed (idempotency hit).',
      };
    }

    try {
      // 4. Correlate Retell Call to RM Call record
      let rmCall = metadata.rmCallId
        ? await this.callsRepo.getById(metadata.rmCallId, metadata.organizationId || undefined)
        : null;

      if (!rmCall) {
        rmCall = await this.callsRepo.getByProviderCallId(retellCallId);
      }

      if (!rmCall) {
        rmCall = await this.callsRepo.getByRetellCallId(retellCallId);
      }

      const organizationId = rmCall?.organization_id || metadata.organizationId;
      if (organizationId) {
        await this.callsRepo.assignWebhookOrganization(webhookRecord.id, organizationId);
      }
      let callId = rmCall?.id || metadata.rmCallId;

      // If call record does not exist yet and organizationId is known, initialize call record
      // Outbound calls require explicit human approval; never manufacture approved_at if operator is unattributed.
      if (!rmCall && organizationId) {
        const approvedAt = metadata.operatorId
          ? (call.start_timestamp ? new Date(call.start_timestamp).toISOString() : new Date().toISOString())
          : null;

        rmCall = await this.callsRepo.create({
          id: metadata.rmCallId || undefined,
          organization_id: organizationId,
          campaign_id: metadata.campaignId || null,
          call_type: metadata.campaignId ? 'campaign' : ((metadata as any).callType || 'manual_outbound'),
          lead_id: metadata.leadId || null,
          agent_id: metadata.agentId || null,
          created_by: (metadata.operatorId as string) || null,
          provider: 'live',
          retell_call_id: retellCallId,
          direction: 'outbound',
          from_number: call.from_number || null,
          to_number: call.to_number || (metadata as any).toNumber || null,
          status: 'registered',
          approved_at: approvedAt,
          started_at: call.start_timestamp ? new Date(call.start_timestamp).toISOString() : new Date().toISOString(),
        } as any);
        callId = rmCall.id;
      }

      let deferredAnalysis: (() => Promise<void>) | undefined;

      // 5. Handle Specific Retell Webhook Events
      switch (event) {
        case 'call_started': {
          if (callId && organizationId) {
            const startIso = call.start_timestamp ? new Date(call.start_timestamp).toISOString() : new Date().toISOString();
            const cur = rmCall?.status;
            const isAlreadyConnectedOrTerminal =
              cur === 'in_progress' ||
              cur === 'completed' ||
              cur === 'no_answer' ||
              cur === 'busy' ||
              cur === 'failed' ||
              cur === 'cancelled';

            if (!isAlreadyConnectedOrTerminal) {
              await this.callsRepo.update(callId, organizationId, {
                status: 'ringing',
                retell_call_id: retellCallId,
                started_at: rmCall?.started_at || startIso,
                ringing_started_at: (rmCall as any)?.ringing_started_at || startIso,
                ...(call.from_number && !rmCall?.from_number ? { from_number: call.from_number } : {}),
                ...(call.to_number && !rmCall?.to_number ? { to_number: call.to_number } : {}),
              } as any);

              // Update active concurrency slot state to ringing (not connected)
              try {
                await (this.supabase.from('call_concurrency_slots' as any) as any)
                  .update({ state: 'ringing', updated_at: new Date().toISOString() })
                  .eq('organization_id', organizationId)
                  .is('released_at', null)
                  .or(`call_session_id.eq.${callId},provider_call_id.eq.${retellCallId}`);
              } catch {
                // Non-blocking
              }
            }

            await this.callsRepo.logEvent({
              organization_id: organizationId,
              call_id: callId,
              event_type: retellEventToNormalizedType('call_started'),
              provider_event_id: externalEventId,
              payload: {
                retell_call_id: retellCallId,
                agent_id: call.agent_id,
                status: isAlreadyConnectedOrTerminal ? cur : 'ringing',
              },
            });
          }
          break;
        }

        case 'call_connected': {
          if (callId && organizationId) {
            const cur = rmCall?.status;
            const isTerminal =
              cur === 'completed' ||
              cur === 'no_answer' ||
              cur === 'busy' ||
              cur === 'failed' ||
              cur === 'cancelled';
            const connectedIso = rmCall?.connected_at || new Date().toISOString();
            const ringStartIso = (rmCall as any)?.ringing_started_at || rmCall?.started_at || null;
            const ringingDurationSec =
              ringStartIso && !Number.isNaN(Date.parse(ringStartIso))
                ? Math.max(0, Math.round((Date.parse(connectedIso) - Date.parse(ringStartIso)) / 1000))
                : null;

            if (!isTerminal) {
              await this.callsRepo.update(callId, organizationId, {
                status: 'in_progress',
                retell_call_id: retellCallId,
                connected_at: connectedIso,
                answered_by_human: true,
                ...(ringingDurationSec !== null ? { ringing_duration_seconds: ringingDurationSec } : {}),
              } as any);

              // Update active concurrency slot state to connected
              try {
                await (this.supabase.from('call_concurrency_slots' as any) as any)
                  .update({ state: 'connected', updated_at: new Date().toISOString() })
                  .eq('organization_id', organizationId)
                  .is('released_at', null)
                  .or(`call_session_id.eq.${callId},provider_call_id.eq.${retellCallId}`);
              } catch {
                // Non-blocking
              }

              // Immediate live pickup in-app notification (Section 5.7 #1)
              try {
                const leadForNotif = (metadata.leadId || rmCall?.lead_id)
                  ? await this.leadsRepo.getById((metadata.leadId || rmCall?.lead_id) as string, organizationId)
                  : null;
                const notifSvc = new NotificationsService(this.supabase);
                await notifSvc.notifyLivePickup({
                  organizationId,
                  callId,
                  leadId: leadForNotif?.id || rmCall?.lead_id || null,
                  leadName: leadForNotif?.full_name || leadForNotif?.name || rmCall?.to_number || 'Contact',
                  company: leadForNotif?.company_name || leadForNotif?.company || null,
                  phone: rmCall?.to_number || leadForNotif?.phone || null,
                });
              } catch {
                // Non-blocking notification
              }
            }

            await this.callsRepo.logEvent({
              organization_id: organizationId,
              call_id: callId,
              event_type: retellEventToNormalizedType('call_connected'),
              provider_event_id: externalEventId,
              payload: {
                retell_call_id: retellCallId,
                agent_id: call.agent_id,
                status: isTerminal ? cur : 'in_progress',
                connected_at: connectedIso,
                ringing_duration_seconds: ringingDurationSec,
              },
            });
          }
          break;
        }

        case 'call_ended': {
          if (callId && organizationId) {
            const mappedFields = RetellMapper.mapRetellCallToRMCallFields(call);

            let terminalStatus = mappedFields.status;
            if (terminalStatus === 'queued' || terminalStatus === 'in_progress') {
              terminalStatus = call.disconnection_reason
                ? mapDisconnectionToCallStatus(call.disconnection_reason)
                : 'completed';
            }

            const isNonConnected =
              terminalStatus === 'no_answer' ||
              terminalStatus === 'busy' ||
              terminalStatus === 'failed' ||
              terminalStatus === 'cancelled' ||
              ['dial_no_answer', 'dial_busy', 'dial_failed', 'user_no_answer'].includes(call.disconnection_reason || '');

            const durationSec = isNonConnected ? 0 : (call.duration_ms ? Math.round(call.duration_ms / 1000) : (mappedFields.duration_seconds ?? 0));
            const endedIso = call.end_timestamp ? new Date(call.end_timestamp).toISOString() : new Date().toISOString();
            const ringStartForEnded = (rmCall as any)?.ringing_started_at || rmCall?.started_at || null;
            const computedRingingSec =
              (rmCall as any)?.ringing_duration_seconds != null
                ? (rmCall as any).ringing_duration_seconds
                : ringStartForEnded && !rmCall?.connected_at && !Number.isNaN(Date.parse(ringStartForEnded))
                  ? Math.max(0, Math.round((Date.parse(endedIso) - Date.parse(ringStartForEnded)) / 1000))
                  : undefined;

            await this.callsRepo.update(callId, organizationId, {
              status: terminalStatus,
              ended_at: endedIso,
              duration_seconds: durationSec,
              disconnection_reason: call.disconnection_reason || null,
              ...(isNonConnected ? { connected_at: null, ai_analysis_status: 'skipped' } : {}),
              ...(computedRingingSec !== undefined ? { ringing_duration_seconds: computedRingingSec } : {}),
            } as any);

            // Immediately release the account-wide concurrency slot now that the call has ended
            try {
              const lockMgr = new CallConcurrencyLockManager(this.supabase);
              await lockMgr.releaseSlot({
                organizationId,
                callSessionId: callId,
                providerCallId: retellCallId,
                enrollmentId: (metadata.campaignLeadId as string) || null,
                reason: terminalStatus || 'call_ended',
              });
            } catch {
              // Non-blocking release
            }

            // If recording URL is available, save recording entry matching remote schema
            if (call.recording_url) {
              await this.callsRepo.saveRecording({
                organization_id: organizationId,
                call_session_id: callId,
                storage_path: call.recording_url,
                external_url: call.recording_url,
              });
            }

            // Ingest transcript utterances if available in call_ended payload
            try {
              if (call.transcript_object && call.transcript_object.length > 0) {
                const transcripts = RetellMapper.mapRetellTranscriptToRM(call.transcript_object, callId);
                for (const t of transcripts) {
                  await this.callsRepo.saveTranscriptSegment({
                    organization_id: organizationId,
                    call_session_id: callId,
                    body: `${t.speaker}: ${t.text}`,
                  });
                }
              } else if (call.transcript) {
                await this.callsRepo.saveTranscriptSegment({
                  organization_id: organizationId,
                  call_session_id: callId,
                  body: call.transcript,
                });
              }
            } catch (tErr) {
              console.warn('[RetellWebhookService] Non-blocking transcript ingestion notice in call_ended:', tErr);
            }

            // Log normalized RM call event
            await this.callsRepo.logEvent({
              organization_id: organizationId,
              call_id: callId,
              event_type: retellEventToNormalizedType('call_ended', call.disconnection_reason),
              provider_event_id: externalEventId,
              payload: {
                disconnection_reason: call.disconnection_reason,
                duration_ms: call.duration_ms,
                cost: call.call_cost?.combined_cost,
              },
            });

            // Check if an outcome is already recorded (e.g. from prior call_analyzed)
            const existingOutcome = await this.callsRepo.getOutcomeByCallSessionId(callId);

            if (!existingOutcome) {
              // If Retell included call_analysis inside call_ended, process analysis (deferred if requested)
              if (call.call_analysis) {
                if (options?.deferAnalysis) {
                  await this.callsRepo.update(callId, organizationId, { ai_analysis_status: 'queued' } as any);
                  const capturedCallId = callId;
                  const capturedOrgId = organizationId;
                  deferredAnalysis = async () => {
                    await this.processCallAnalysis({
                      callId: capturedCallId,
                      organizationId: capturedOrgId,
                      call,
                      externalEventId,
                      metadata,
                      rmCall,
                    });
                  };
                } else {
                  await this.processCallAnalysis({
                    callId,
                    organizationId,
                    call,
                    externalEventId,
                    metadata,
                    rmCall,
                  });
                }
              } else {
                // If no analysis yet, record non-connected outcome based on disconnection reason
                const reason = (call.disconnection_reason || '').toLowerCase();
                let nonConnectedOutcome: string | null = null;
                let nonConnectedNotes = '';

                if (reason.includes('invalid_number') || reason.includes('dial_invalid') || reason.includes('unallocated')) {
                  nonConnectedOutcome = 'INVALID_NUMBER';
                  nonConnectedNotes = 'Destination phone number is invalid or unreachable.';
                } else if (reason.includes('no_answer') || reason.includes('dial_no_answer')) {
                  nonConnectedOutcome = 'NO_ANSWER';
                  nonConnectedNotes = 'Prospect did not answer the phone.';
                } else if (reason.includes('busy') || reason.includes('dial_busy')) {
                  nonConnectedOutcome = 'BUSY';
                  nonConnectedNotes = 'Line was busy.';
                } else if (reason.includes('rejected') || reason.includes('declined') || reason.includes('call_rejected')) {
                  nonConnectedOutcome = 'REJECTED';
                  nonConnectedNotes = 'Call was rejected or declined before connection.';
                } else if (reason.includes('voicemail') || reason.includes('machine')) {
                  nonConnectedOutcome = 'VOICEMAIL';
                  nonConnectedNotes = 'Voicemail or answering machine reached.';
                } else if (reason.includes('dial_failed') || reason.includes('failed')) {
                  nonConnectedOutcome = 'FAILED';
                  nonConnectedNotes = 'Call connection failed at provider.';
                }

                if (nonConnectedOutcome) {
                  const canonicalCode = toCanonicalOutcome({
                    outcome: nonConnectedOutcome,
                    status: terminalStatus,
                    disconnectionReason: call.disconnection_reason,
                    durationSeconds: durationSec,
                  });
                  await this.callsRepo.recordOutcome({
                    call_session_id: callId,
                    organization_id: organizationId,
                    disposition: nonConnectedOutcome,
                    notes: nonConnectedNotes,
                  });
                  await this.callsRepo.update(callId, organizationId, {
                    qualification_status: nonConnectedOutcome === 'FAILED' ? 'FAILED_CALL' : nonConnectedOutcome,
                    canonical_outcome: canonicalCode,
                    answered_by_human: false,
                    summary: nonConnectedNotes,
                    ai_analysis_status: 'skipped',
                  } as any);

                  // Fix B2: Immediately update lead attempt count, last_call_at, last_outcome & status on unanswered call end
                  const targetLeadId = metadata.leadId || rmCall?.lead_id || null;
                  if (targetLeadId) {
                    try {
                      const existingLead = await this.leadsRepo.getById(targetLeadId, organizationId);
                      if (existingLead) {
                        const rawSt = String((existingLead as any).raw_db_status || existingLead.status || 'NEW').toUpperCase();
                        const nextAttempts = Number((existingLead as any).attempts_count || 0) + 1;
                        await this.leadsRepo.update(targetLeadId, organizationId, {
                          attempts_count: nextAttempts,
                          last_call_at: endedIso,
                          last_outcome: canonicalCode,
                          ...(rawSt === 'NEW' ? { status: 'CONTACTED' } : {}),
                        } as any);
                      }
                    } catch {
                      // Non-blocking sync
                    }
                  }

                  // If call turned out to be voicemail, update any live pickup notification
                  if (canonicalCode === 'voicemail') {
                    try {
                      const notifSvc = new NotificationsService(this.supabase);
                      await notifSvc.notifyCallCompleted({
                        organizationId,
                        callId,
                        leadId: targetLeadId,
                        leadName: rmCall?.to_number || 'Contact',
                        canonicalOutcome: 'voicemail',
                        summary: nonConnectedNotes,
                      });
                    } catch {
                      // non-blocking
                    }
                  }
                }
              }
            }

            // Sync campaign lead progress if part of an outbound campaign
            // IMPORTANT: For connected calls without call_analysis yet, do NOT prematurely finalize
            // the lead/enrollment — keep analysis pending for call_analyzed so Claude runs on full transcript.
            const effectiveCampaignIdForEnded = metadata.campaignId || rmCall?.campaign_id || null;
            const effectiveLeadIdForEnded = metadata.leadId || rmCall?.lead_id || null;
            if ((metadata.campaignLeadId || effectiveLeadIdForEnded) && effectiveCampaignIdForEnded && !call.call_analysis) {
              const reason = (call.disconnection_reason || '').toLowerCase();
              const isInvalidNumber = reason.includes('invalid_number') || reason.includes('dial_invalid') || reason.includes('unallocated');
              const isNoAnswer = reason.includes('no_answer');
              const isBusy = reason.includes('busy');
              const isRejectedTelephony = reason.includes('rejected') || reason.includes('declined') || reason.includes('call_rejected');
              const isFailed = reason.includes('dial_failed') || reason.includes('failed') || terminalStatus === 'failed';
              const isVoicemail = reason.includes('voicemail') || reason.includes('machine');

              if (isInvalidNumber) {
                await this.campaignsRepo.completeLeadByContext({
                  campaignId: effectiveCampaignIdForEnded,
                  leadId: effectiveLeadIdForEnded,
                  campaignLeadId: metadata.campaignLeadId,
                  callId,
                  outcome: 'invalid_number',
                  qualificationOutcome: 'INVALID_NUMBER',
                });
              } else if (isNoAnswer || isBusy || isRejectedTelephony || isFailed) {
                const retryOutcome = isBusy
                  ? 'busy'
                  : isRejectedTelephony
                    ? 'rejected'
                    : isFailed
                      ? 'failed'
                      : 'no_answer';
                const qualOutcome = isBusy
                  ? 'BUSY'
                  : isRejectedTelephony
                    ? 'REJECTED'
                    : isFailed
                      ? 'FAILED_CALL'
                      : 'NO_ANSWER';
                await this.campaignsRepo.recordAttemptAndScheduleRetry({
                  campaignId: effectiveCampaignIdForEnded,
                  leadId: effectiveLeadIdForEnded,
                  campaignLeadId: metadata.campaignLeadId,
                  callId,
                  outcome: retryOutcome,
                  qualificationOutcome: qualOutcome,
                });
                // Immediately trigger follow-up email on NO_ANSWER, BUSY, REJECTED, or eligible temporary FAILED call
                // without waiting for remaining campaign leads or next scheduler run!
                if (effectiveLeadIdForEnded && (isNoAnswer || isBusy || isRejectedTelephony || isFailed)) {
                  try {
                    const camp = await this.campaignsRepo.getById(effectiveCampaignIdForEnded, organizationId);
                    let handledByCombined = false;
                    if (camp) {
                      const combinedRes = await executeCombinedPostCallAutomation(this.supabase, {
                        organizationId,
                        campaignId: effectiveCampaignIdForEnded,
                        leadId: effectiveLeadIdForEnded,
                        callId,
                        rawOutcome: qualOutcome,
                      });
                      handledByCombined = combinedRes.handled;
                    }
                    if (!handledByCombined && (camp?.email_followup_enabled || (camp as any)?.emailFollowupEnabled)) {
                      await scheduleFollowUp(callId, 'analyzed');
                    }
                  } catch (e) {
                    console.warn('[RetellWebhookService] Immediate post-call follow-up email notice:', e);
                  }
                }
              } else if (isVoicemail) {
                await this.campaignsRepo.completeLeadByContext({
                  campaignId: effectiveCampaignIdForEnded,
                  leadId: effectiveLeadIdForEnded,
                  campaignLeadId: metadata.campaignLeadId,
                  callId,
                  outcome: 'voicemail',
                  qualificationOutcome: 'VOICEMAIL',
                });
                try {
                  const camp = await this.campaignsRepo.getById(effectiveCampaignIdForEnded, organizationId);
                  let handledByCombined = false;
                  if (effectiveLeadIdForEnded && camp && ((camp as any).campaign_type === 'combined' || ((camp as any).automation_rules && Object.keys((camp as any).automation_rules).length > 0))) {
                    const combinedRes = await executeCombinedPostCallAutomation(this.supabase, {
                      organizationId,
                      campaignId: effectiveCampaignIdForEnded,
                      leadId: effectiveLeadIdForEnded,
                      callId,
                      rawOutcome: 'VOICEMAIL',
                    });
                    handledByCombined = combinedRes.handled;
                  }
                  if (!handledByCombined && (camp?.email_followup_enabled || (camp as any)?.emailFollowupEnabled)) {
                    await scheduleFollowUp(callId, 'analyzed');
                  }
                } catch (e) {
                  console.warn('[RetellWebhookService] VOICEMAIL follow-up notice:', e);
                }
              }
              // Otherwise (connected call waiting for call_analyzed), preserve enrollment until call_analyzed arrives.

              // Autonomous chained dispatch on call_ended: if campaign is running, advance queue to next waiting lead
              try {
                const campaignRow = await this.campaignsRepo.getById(effectiveCampaignIdForEnded, organizationId);
                if (campaignRow?.status === 'running') {
                  await this.campaignsService.dispatchCampaignBatch(
                    effectiveCampaignIdForEnded,
                    `webhook_chain_${callId}`,
                    organizationId
                  );
                }
              } catch (chainErr) {
                console.warn('[RetellWebhookService] Chained dispatch on call_ended notice:', chainErr);
              }
            }
          }
          break;
        }

        case 'call_analyzed': {
          if (callId && organizationId) {
            // Update session status and completion; preserve recording & transcript BEFORE Claude analysis
            const durationSec = call.duration_ms ? Math.round(call.duration_ms / 1000) : undefined;
            const mappedTerminal = call.disconnection_reason
              ? mapDisconnectionToCallStatus(call.disconnection_reason)
              : 'completed';
            await this.callsRepo.update(callId, organizationId, {
              status: mappedTerminal,
              ended_at: call.end_timestamp ? new Date(call.end_timestamp).toISOString() : new Date().toISOString(),
              duration_seconds: durationSec,
              disconnection_reason: call.disconnection_reason || null,
              ai_analysis_status: options?.deferAnalysis ? 'queued' : 'processing',
            } as any);

            if (call.recording_url) {
              try {
                await this.callsRepo.saveRecording({
                  organization_id: organizationId,
                  call_session_id: callId,
                  storage_path: call.recording_url,
                  external_url: call.recording_url,
                });
              } catch {
                // non-blocking
              }
            }

            try {
              if (call.transcript) {
                await this.callsRepo.saveTranscriptSegment({
                  organization_id: organizationId,
                  call_session_id: callId,
                  body: call.transcript,
                });
              } else if (call.transcript_object && call.transcript_object.length > 0) {
                const transcripts = RetellMapper.mapRetellTranscriptToRM(call.transcript_object, callId);
                await this.callsRepo.saveTranscriptSegment({
                  organization_id: organizationId,
                  call_session_id: callId,
                  body: transcripts.map((t) => `${t.speaker}: ${t.text}`).join('\n'),
                });
              }
            } catch {
              // non-blocking
            }

            if (options?.deferAnalysis) {
              const capturedCallId = callId;
              const capturedOrgId = organizationId;
              deferredAnalysis = async () => {
                await this.processCallAnalysis({
                  callId: capturedCallId,
                  organizationId: capturedOrgId,
                  call,
                  externalEventId,
                  metadata,
                  rmCall,
                });
              };
            } else {
              await this.processCallAnalysis({
                callId,
                organizationId,
                call,
                externalEventId,
                metadata,
                rmCall,
              });
            }
          }
          break;
        }

        case 'transcript_updated': {
          if (callId && organizationId) {
            await this.callsRepo.update(callId, organizationId, {
              transcript_status: 'streaming',
            });

            if (call.transcript_object && call.transcript_object.length > 0) {
              const transcripts = RetellMapper.mapRetellTranscriptToRM(call.transcript_object, callId);
              for (const t of transcripts) {
                await this.callsRepo.saveTranscriptSegment({
                  organization_id: organizationId,
                  call_session_id: callId,
                  call_id: callId,
                  speaker: t.speaker,
                  sequence_number: t.sequenceNumber,
                  text: t.text,
                  body: `${t.speaker}: ${t.text}`,
                  started_at_ms: t.startedAtMs,
                  ended_at_ms: t.endedAtMs,
                  confidence: t.confidence,
                  metadata: (t.metadata || {}) as Json,
                });
              }
            } else if (call.transcript) {
              await this.callsRepo.saveTranscriptSegment({
                organization_id: organizationId,
                call_session_id: callId,
                call_id: callId,
                body: call.transcript,
                text: call.transcript,
                speaker: 'system',
                sequence_number: 0,
              });
            }

            await this.callsRepo.logEvent({
              organization_id: organizationId,
              call_id: callId,
              event_type: 'transcript_updated',
              provider_event_id: externalEventId,
              payload: {
                retell_call_id: retellCallId,
                turns_count: call.transcript_object?.length || 0,
              },
            });
          }
          break;
        }

        case 'call_failure':
        case 'call_failed': {
          if (callId && organizationId) {
            await this.callsRepo.update(callId, organizationId, {
              status: 'failed',
              disconnection_reason: call.disconnection_reason || 'Call failed at provider',
              ended_at: new Date().toISOString(),
            });

            await this.callsRepo.logEvent({
              organization_id: organizationId,
              call_id: callId,
              event_type: 'call_failed',
              provider_event_id: externalEventId,
              payload: {
                error: call.disconnection_reason || 'Call failed',
                provider: 'retell',
              },
            });

            if (metadata.campaignLeadId) {
              const nextAttempt = new Date(Date.now() + 3600000).toISOString();
              await this.campaignsRepo.updateAttempt(metadata.campaignLeadId, 'failed', nextAttempt);
            }
          }
          break;
        }

        default: {
          // Log unknown or other valid Retell events safely without failing
          if (callId && organizationId) {
            await this.callsRepo.logEvent({
              organization_id: organizationId,
              call_id: callId,
              event_type: `retell_${event}`,
              provider_event_id: externalEventId,
              payload: { raw_event: event },
            });
          }
          break;
        }
      }

      // 6. Mark webhook event as processed
      await this.callsRepo.updateWebhookEventStatus(webhookRecord.id, 'processed');

      return {
        success: true,
        eventType: event,
        callId: callId || null,
        message: `Retell event '${event}' processed successfully.`,
        deferredAnalysis,
      };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Webhook processing failure';
      await this.callsRepo.updateWebhookEventStatus(webhookRecord.id, 'failed', errorMsg);

      return {
        success: false,
        eventType: event,
        error: errorMsg,
      };
    }
  }

  /**
   * Centralized handler to process post-call analysis, invoke Claude CRM Intelligence Brain,
   * determine canonical outcome, persist to call_outcomes and call_transcripts,
   * update lead CRM record, create callback if requested, update campaign retry queue,
   * and trigger personalized Resend email for QUALIFIED leads.
   */
  async processCallAnalysis(params: {
    callId: string;
    organizationId: string;
    call: RetellCallResponse;
    externalEventId?: string;
    metadata?: Partial<RetellMetadata>;
    rmCall?: any;
  }): Promise<{
    outcome: string;
    isQualified: boolean;
    summary: string;
  }> {
    const { callId, organizationId, call, metadata = {}, rmCall } = params;
    const externalEventId = params.externalEventId || `retell_call_analyzed_${call.call_id}_${Date.now()}`;

    // 1. Map Retell analysis to normalized RM fields
    const analysis = RetellMapper.mapRetellAnalysisToRM(call.call_analysis);

    // 2. Load campaign configuration & lead context if associated
    let campaignCriteria: Record<string, any> | null = null;
    let campaignRow: any = null;
    let leadRow: any = null;
    const effectiveCampaignId =
      metadata.campaignId ||
      (metadata as any).campaign_id ||
      (call as any).campaign_id ||
      rmCall?.campaign_id ||
      null;
    const effectiveLeadId =
      metadata.leadId ||
      (metadata as any).lead_id ||
      (call as any).lead_id ||
      rmCall?.lead_id ||
      null;

    if (effectiveCampaignId) {
      try {
        campaignRow = await this.campaignsRepo.getById(effectiveCampaignId, organizationId);
        if (campaignRow) {
          const unpacked = unpackCampaignInstructions(campaignRow.email_instructions);
          campaignCriteria = (campaignRow as any).qualificationCriteria || unpacked.qualificationCriteria || null;
        }
      } catch (campErr) {
        console.warn('[RetellWebhookService] Campaign lookup failed for qualification:', campErr);
      }
    }

    if (effectiveLeadId) {
      try {
        leadRow = await this.leadsRepo.getById(effectiveLeadId, organizationId);
      } catch {
        // Optional lead lookup
      }
    }

    // Build transcript string for Claude analysis
    let transcriptText = call.transcript || '';
    if (!transcriptText && call.transcript_object && call.transcript_object.length > 0) {
      transcriptText = call.transcript_object
        .map((u) => `${u.role === 'agent' ? 'Agent' : 'Prospect'}: ${u.content}`)
        .join('\n');
    }

    const durationSec = call.duration_ms
      ? Math.round(call.duration_ms / 1000)
      : (rmCall?.duration_seconds ?? 0);

    // 3. Persist transcript & recording FIRST so they are never lost if Claude analysis fails
    try {
      if (call.recording_url) {
        const existingRec = await this.callsRepo.getRecordingByCallId(callId);
        if (!existingRec) {
          await this.callsRepo.saveRecording({
            organization_id: organizationId,
            call_session_id: callId,
            storage_path: call.recording_url,
            external_url: call.recording_url,
          });
        }
      }
      if (call.transcript) {
        await this.callsRepo.saveTranscriptSegment({
          organization_id: organizationId,
          call_session_id: callId,
          body: call.transcript,
        });
      } else if (call.transcript_object && call.transcript_object.length > 0) {
        const transcripts = RetellMapper.mapRetellTranscriptToRM(call.transcript_object, callId);
        const fullText = transcripts.map((t) => `${t.speaker}: ${t.text}`).join('\n');
        await this.callsRepo.saveTranscriptSegment({
          organization_id: organizationId,
          call_session_id: callId,
          body: fullText,
        });
      }
    } catch (tErr) {
      console.warn('[RetellWebhookService] Non-blocking pre-analysis media persistence notice:', tErr);
    }

    try {
      await this.callsRepo.update(callId, organizationId, {
        ai_analysis_status: 'processing',
        ai_analysis_error: null,
      } as any);
    } catch {
      // non-blocking
    }

    // 4. Run Claude CRM Intelligence Brain (with resilient failure capture)
    let claudeResult: Awaited<ReturnType<typeof claudeCrmIntelligenceService.analyzeCompletedCall>>;
    try {
      claudeResult = await claudeCrmIntelligenceService.analyzeCompletedCall({
        callId,
        retellCallId: call.call_id,
        transcriptText,
        retellSummary: analysis.summary,
        retellCustomData: analysis.qualificationData,
        retellCallOutcome: analysis.callOutcome,
        retellLeadStatus: analysis.leadStatus,
        retellSentiment: analysis.sentiment,
        retellInVoicemail: analysis.inVoicemail,
        disconnectionReason: call.disconnection_reason || null,
        durationSeconds: durationSec,
        callStatus: call.call_status,
        leadContext: leadRow
          ? {
            id: leadRow.id,
            name: leadRow.name || leadRow.full_name || null,
            company: leadRow.company || leadRow.company_name || null,
            title: leadRow.title || leadRow.job_title || null,
            email: leadRow.email || null,
            phone: leadRow.phone || null,
            city: leadRow.city || null,
            product: leadRow.product || null,
          }
          : undefined,
        campaignContext: campaignRow
          ? {
            id: campaignRow.id,
            name: campaignRow.name,
            desiredOutcome:
              (campaignRow as any).desiredOutcome ||
              (campaignCriteria as any)?.desiredOutcome ||
              null,
            qualificationCriteria: campaignCriteria,
            requiredCommercialInfo:
              (campaignRow as any).requiredCommercialInfo ||
              unpackCampaignInstructions(campaignRow.email_instructions).requiredCommercialInfo ||
              null,
          }
          : undefined,
      });
    } catch (analysisErr: unknown) {
      const errMsg = analysisErr instanceof Error ? analysisErr.message : 'Claude post-call analysis failed';
      try {
        await this.callsRepo.update(callId, organizationId, {
          ai_analysis_status: 'failed',
          ai_analysis_error: errMsg,
        } as any);
        await this.callsRepo.logEvent({
          organization_id: organizationId,
          call_id: callId,
          event_type: 'call_analysis_failed',
          provider_event_id: `${externalEventId}_failed`,
          payload: { error: errMsg } as unknown as Json,
        });
      } catch {
        // non-blocking
      }
      throw analysisErr;
    }

    const claudeAnalysis = claudeResult.claudeAnalysis;
    const usedClaude = claudeAnalysis.analysisSource === 'claude_live';

    // 4. Use authoritative Claude qualification evaluation when live Claude ran;
    //    otherwise run deterministic qualification evaluation enriched with Retell telemetry.
    const qualificationEval = usedClaude
      ? claudeResult.qualificationEval
      : evaluateCampaignPostCallQualification(
        {
          callOutcome: analysis.callOutcome || claudeAnalysis.qualificationStatus,
          leadStatus: analysis.leadStatus,
          summary: claudeAnalysis.callSummary || analysis.summary,
          sentiment: analysis.sentiment,
          dncRequested: analysis.dncRequested || claudeAnalysis.dncRequested || claudeAnalysis.qualificationStatus === 'DO_NOT_CALL',
          inVoicemail: analysis.inVoicemail || claudeAnalysis.technicalStatus === 'VOICEMAIL',
          disconnectionReason: call.disconnection_reason,
          decisionMakerIdentified: claudeAnalysis.decisionMakerIdentified || analysis.decisionMakerIdentified,
          contactName: claudeAnalysis.contactName || analysis.contactName,
          companyName: claudeAnalysis.companyName || analysis.companyName,
          jobTitle: claudeAnalysis.jobTitle || analysis.jobTitle,
          emailAddress: claudeAnalysis.email || analysis.emailAddress,
          directPhoneNumber: claudeAnalysis.phoneNumber || analysis.directPhoneNumber,
          interestLevel: claudeAnalysis.interestLevel !== 'unknown' ? claudeAnalysis.interestLevel : analysis.interestLevel,
          materialInterest: claudeAnalysis.materialOrProduct || analysis.materialInterest,
          estimatedVolume: claudeAnalysis.estimatedVolume || analysis.estimatedVolume,
          materialGrade: claudeAnalysis.materialGrade || analysis.materialGrade,
          purchaseIntent: claudeAnalysis.timeline || analysis.purchaseIntent,
          commercialRequirements:
            claudeAnalysis.requirements.length > 0
              ? claudeAnalysis.requirements.join('; ')
              : analysis.commercialRequirements,
          customerObjections:
            claudeAnalysis.objections.length > 0
              ? claudeAnalysis.objections.join('; ')
              : analysis.customerObjections,
          nextSteps: claudeAnalysis.nextSteps || analysis.nextSteps,
          callbackRequested: claudeAnalysis.callbackRequested || analysis.callbackRequested,
          callbackTime: claudeAnalysis.callbackDateTime || analysis.callbackTime,
          materialContext: analysis.materialContext,
          customData: analysis.qualificationData,
        },
        campaignCriteria
      );

    const finalSummary = claudeAnalysis.callSummary || qualificationEval.summary || analysis.summary || '';

    // 5. Persist call outcome to public.call_outcomes and structured analysis fields on call_sessions
    await this.callsRepo.recordOutcome({
      call_session_id: callId,
      organization_id: organizationId,
      disposition: qualificationEval.outcome,
      notes: finalSummary,
    });

    const extractedPayload = {
      contact_name: claudeAnalysis.contactName || analysis.contactName || null,
      email: claudeAnalysis.email || analysis.emailAddress || null,
      phone: claudeAnalysis.phoneNumber || analysis.directPhoneNumber || null,
      company: claudeAnalysis.companyName || analysis.companyName || null,
      job_title: claudeAnalysis.jobTitle || analysis.jobTitle || null,
      department: claudeAnalysis.department || null,
      material_category: claudeAnalysis.materialCategory || null,
      material_or_product: claudeAnalysis.materialOrProduct || analysis.materialInterest || null,
      polymer: claudeAnalysis.polymer || null,
      material_grade: claudeAnalysis.materialGrade || analysis.materialGrade || null,
      estimated_volume: claudeAnalysis.estimatedVolume || analysis.estimatedVolume || null,
      packaging: claudeAnalysis.packaging || null,
      location: claudeAnalysis.location || null,
      price: claudeAnalysis.price || null,
      price_terms: claudeAnalysis.priceTerms || null,
      tds_available: claudeAnalysis.tdsAvailable ?? null,
      photos_available: claudeAnalysis.photosAvailable ?? null,
      callback_requested: claudeAnalysis.callbackRequested || analysis.callbackRequested || false,
      callback_time: claudeAnalysis.callbackDateTime || analysis.callbackTime || null,
      interest_level: claudeAnalysis.interestLevel || null,
      next_action: claudeAnalysis.nextSteps || analysis.nextSteps || null,
      summary: finalSummary,
      confidence: claudeAnalysis.confidence ?? null,
      analysis_source: claudeAnalysis.analysisSource,
    };

    const canonicalCode = toCanonicalOutcome({
      outcome: qualificationEval.outcome,
      status: call.call_status,
      disconnectionReason: call.disconnection_reason,
      durationSeconds: durationSec,
    });
    const canonicalMeta = CANONICAL_OUTCOMES[canonicalCode];
    const isNeedsReviewFlag = String(qualificationEval.outcome || '').toUpperCase() === 'NEEDS_REVIEW';

    try {
      await this.callsRepo.update(callId, organizationId, {
        ai_analysis_status: 'completed',
        ai_analysis_error: null,
        qualification_status: qualificationEval.outcome,
        canonical_outcome: canonicalCode,
        answered_by_human: canonicalMeta.answeredByHuman,
        needs_review: isNeedsReviewFlag,
        summary: finalSummary,
        extracted_data: extractedPayload,
      } as any);
    } catch {
      // Non-blocking for older mock clients
    }

    // 6. Ingest transcript turns into call_transcripts if not already ingested
    try {
      if (call.transcript) {
        await this.callsRepo.saveTranscriptSegment({
          organization_id: organizationId,
          call_session_id: callId,
          body: call.transcript,
        });
      } else if (call.transcript_object && call.transcript_object.length > 0) {
        const transcripts = RetellMapper.mapRetellTranscriptToRM(call.transcript_object, callId);
        const fullText = transcripts.map(t => `${t.speaker}: ${t.text}`).join('\n');
        await this.callsRepo.saveTranscriptSegment({
          organization_id: organizationId,
          call_session_id: callId,
          body: fullText,
        });
      }
    } catch (tErr) {
      console.warn('[RetellWebhookService] Non-blocking transcript ingestion notice in processCallAnalysis:', tErr);
    }

    // 7. Log structured analysis event (including Claude CRM Intelligence Brain output) to audit_logs
    await this.callsRepo.logEvent({
      organization_id: organizationId,
      call_id: callId,
      event_type: retellEventToNormalizedType('call_analyzed'),
      provider_event_id: externalEventId,
      payload: {
        summary: finalSummary,
        call_outcome: qualificationEval.outcome,
        sentiment: analysis.sentiment,
        sentiment_score: analysis.sentimentScore,
        is_successful: qualificationEval.isQualified,
        in_voicemail: analysis.inVoicemail,
        claude_model: claudeAnalysis.modelUsed,
        used_claude: usedClaude,
        analysis_source: claudeAnalysis.analysisSource,
        token_usage: (claudeAnalysis as any).tokenUsage || null,
        request_timestamp: (claudeAnalysis as any).requestTimestamp || null,
        response_timestamp: (claudeAnalysis as any).responseTimestamp || null,
        qualification: {
          outcome: qualificationEval.outcome,
          isQualified: qualificationEval.isQualified,
          decisionMakerInvolved: qualificationEval.decisionMakerInvolved,
          decisionMakerRole: claudeAnalysis.jobTitle || analysis.jobTitle,
          department: claudeAnalysis.department || null,
          materialCategory: claudeAnalysis.materialCategory || null,
          materialInterest: qualificationEval.materialInterest,
          polymer: claudeAnalysis.polymer || null,
          estimatedVolume: qualificationEval.estimatedVolume,
          materialGrade: qualificationEval.materialGrade,
          packaging: claudeAnalysis.packaging || null,
          tdsAvailable: claudeAnalysis.tdsAvailable ?? null,
          photosAvailable: claudeAnalysis.photosAvailable ?? null,
          price: claudeAnalysis.price || null,
          priceTerms: claudeAnalysis.priceTerms || null,
          technicalSpecifications: claudeAnalysis.technicalSpecifications || null,
          supplyType: claudeAnalysis.supplyType || null,
          expectedAvailability: claudeAnalysis.expectedAvailability || null,
          frequency: claudeAnalysis.frequency,
          deliveryOrPickupLocation: claudeAnalysis.location,
          commercialTimeline: claudeAnalysis.timeline,
          purchaseIntent: qualificationEval.purchaseIntent,
          interestLevel: claudeAnalysis.interestLevel,
          buyerSellerRole: claudeAnalysis.buyerSellerRole || null,
          commercialRequirements: qualificationEval.commercialRequirements,
          customerObjections: qualificationEval.customerObjections,
          rejectionReason: claudeAnalysis.rejectionReason || null,
          nextSteps: qualificationEval.nextSteps,
          followupRequired: claudeAnalysis.followupRequired ?? false,
          callbackRequested: qualificationEval.callbackRequested,
          callbackTime: qualificationEval.callbackTime,
          desiredOutcomeMet: claudeAnalysis.desiredOutcomeAchieved,
          qualificationReason: claudeAnalysis.qualificationReasoning,
          confidence: claudeAnalysis.confidence,
          recommendedPipelineStage: claudeAnalysis.recommendedPipelineStage,
          recommendedEmailAction: claudeAnalysis.recommendedEmailAction || null,
          disqualificationReasons: qualificationEval.disqualificationReasons,
          evidence: qualificationEval.evidence,
          evidenceQuotes: claudeAnalysis.evidenceQuotes,
          contactName: claudeAnalysis.contactName || analysis.contactName,
          companyName: claudeAnalysis.companyName || analysis.companyName,
          jobTitle: claudeAnalysis.jobTitle || analysis.jobTitle,
          emailAddress: claudeAnalysis.email || analysis.emailAddress,
          directPhoneNumber: claudeAnalysis.phoneNumber || analysis.directPhoneNumber,
          customData: analysis.qualificationData,
        },
        extracted_contact: {
          source: usedClaude ? 'claude_call_analysis' : 'retell_call_analysis',
          confidence: claudeAnalysis.confidence,
          verification_status: 'unverified',
          contact_name: claudeAnalysis.contactName || analysis.contactName || null,
          extracted_email: claudeAnalysis.email || analysis.emailAddress || null,
          extracted_phone: claudeAnalysis.phoneNumber || analysis.directPhoneNumber || null,
          company_name: claudeAnalysis.companyName || analysis.companyName || null,
          job_title: claudeAnalysis.jobTitle || analysis.jobTitle || null,
          department: claudeAnalysis.department || null,
          imported_snapshot: leadRow
            ? {
              name: leadRow.name || leadRow.full_name || null,
              email: leadRow.email || null,
              phone: leadRow.phone || null,
              company: leadRow.company || leadRow.company_name || null,
              title: leadRow.title || leadRow.job_title || null,
            }
            : null,
          discrepancies: {
            email_differs: Boolean(
              (claudeAnalysis.email || analysis.emailAddress) &&
              leadRow?.email &&
              String(claudeAnalysis.email || analysis.emailAddress).trim().toLowerCase() !==
              String(leadRow.email).trim().toLowerCase()
            ),
            phone_differs: Boolean(
              (claudeAnalysis.phoneNumber || analysis.directPhoneNumber) &&
              leadRow?.phone &&
              String(claudeAnalysis.phoneNumber || analysis.directPhoneNumber).replace(/\D/g, '') !==
              String(leadRow.phone).replace(/\D/g, '')
            ),
          },
        },
        structured_commercial_facts: claudeAnalysis.toStructuredCommercialFacts
          ? claudeAnalysis.toStructuredCommercialFacts()
          : null,
      } as unknown as Json,
    });

    // 8. Persist qualification results & extracted fields directly to lead record
    if (effectiveLeadId) {
      // Invariant: Non-connected calls or inconclusive follow-ups MUST NEVER downgrade
      // an already established qualification (TECHNICAL_EVALUATION or COMMERCIAL_DISCUSSION) or ENGAGED status.
      // Note: LeadsRepository.enrichLeadRow maps DB status -> domain status while preserving raw_db_status.
      const rawCurrentStatus = String((leadRow as any)?.raw_db_status || leadRow?.status || '').toUpperCase();
      const domainCurrentStatus = String(leadRow?.status || '').toLowerCase();
      const currentDbStatus: LeadStatusDb | null =
        rawCurrentStatus === 'COMMERCIAL_DISCUSSION' || domainCurrentStatus === 'converted' || domainCurrentStatus === 'meeting-booked'
          ? 'COMMERCIAL_DISCUSSION'
          : rawCurrentStatus === 'TECHNICAL_EVALUATION' || domainCurrentStatus === 'qualified'
            ? 'TECHNICAL_EVALUATION'
            : rawCurrentStatus === 'ENGAGED' || domainCurrentStatus === 'needs-review'
              ? 'ENGAGED'
              : null;
      const isCurrentlyQualified =
        currentDbStatus === 'TECHNICAL_EVALUATION' || currentDbStatus === 'COMMERCIAL_DISCUSSION';
      const isCurrentlyEngaged = currentDbStatus === 'ENGAGED';
      const currentStatus = currentDbStatus || rawCurrentStatus || 'NEW';

      let targetStatus: LeadStatusDb = qualificationEval.recommendedDbStatus;

      if (isCurrentlyQualified) {
        if (qualificationEval.outcome === 'DO_NOT_CALL') {
          targetStatus = 'dnc';
        } else if (
          targetStatus === 'COMMERCIAL_DISCUSSION' ||
          claudeAnalysis.recommendedPipelineStage === 'COMMERCIAL_DISCUSSION'
        ) {
          targetStatus = 'COMMERCIAL_DISCUSSION';
        } else {
          // Preserve established qualification! Never downgrade to CONTACTED, NEW, or ENGAGED.
          targetStatus = currentDbStatus as LeadStatusDb;
        }
      } else if (isCurrentlyEngaged) {
        if (qualificationEval.outcome === 'DO_NOT_CALL') {
          targetStatus = 'dnc';
        } else if (
          targetStatus === 'TECHNICAL_EVALUATION' ||
          targetStatus === 'COMMERCIAL_DISCUSSION'
        ) {
          // Upgrade allowed
        } else {
          // Preserve ENGAGED! Never downgrade to CONTACTED or NEW.
          targetStatus = 'ENGAGED';
        }
      }

      const leadUpdate: Record<string, any> = {
        status: targetStatus,
        notes: `[Call ${qualificationEval.outcome}] ${finalSummary}`,
        attempts_count: Number((leadRow as any)?.attempts_count || 0) + 1,
        last_call_at: call.end_timestamp ? new Date(call.end_timestamp).toISOString() : new Date().toISOString(),
        last_outcome: canonicalCode,
        qualification: qualificationEval.isQualified
          ? 'qualified'
          : canonicalCode === 'not_interested'
            ? 'not_qualified'
            : (leadRow as any)?.qualification || 'unknown',
        captured_data: {
          ...((leadRow as any)?.captured_data && typeof (leadRow as any).captured_data === 'object'
            ? (leadRow as any).captured_data
            : {}),
          ...Object.fromEntries(Object.entries(extractedPayload).filter(([, v]) => v !== null && v !== undefined && v !== '')),
        },
      };

      const extractedName = claudeAnalysis.contactName || analysis.contactName;
      const extractedCompany = claudeAnalysis.companyName || analysis.companyName;
      const extractedTitle = claudeAnalysis.jobTitle || analysis.jobTitle;
      const extractedEmail = claudeAnalysis.email || analysis.emailAddress;
      const extractedPhone = claudeAnalysis.phoneNumber || analysis.directPhoneNumber;
      const extractedMaterial = claudeAnalysis.materialOrProduct || analysis.materialInterest;
      const extractedLocation = claudeAnalysis.location;

      // NON-OVERWRITE INVARIANT: Never silently overwrite existing imported contact details
      // with unverified AI-extracted values. Only fill fields that were missing/placeholder on the lead.
      // Extracted values are persisted in structured call analysis for user verification & promotion.
      const isPlaceholder = (val?: string | null, placeholders: string[] = []) => {
        const s = (val || '').trim().toLowerCase();
        return !s || placeholders.includes(s) || s.startsWith('direct dial (');
      };

      if (extractedName && isPlaceholder(leadRow?.name, ['unnamed lead', 'unknown'])) {
        leadUpdate.name = extractedName;
      }
      if (extractedCompany && isPlaceholder(leadRow?.company, ['commercial account', 'manual call', 'unknown'])) {
        leadUpdate.company = extractedCompany;
      }
      if (extractedTitle && isPlaceholder(leadRow?.title, ['decision maker', 'unknown'])) {
        leadUpdate.title = extractedTitle;
      }
      if (extractedEmail && isPlaceholder(leadRow?.email)) {
        leadUpdate.email = extractedEmail;
      }
      if (extractedPhone && isPlaceholder(leadRow?.phone)) {
        leadUpdate.phone = extractedPhone;
      }
      if (extractedMaterial) leadUpdate.product = extractedMaterial;
      if (extractedLocation && isPlaceholder(leadRow?.city)) leadUpdate.city = extractedLocation;
      if (qualificationEval.nextSteps) leadUpdate.next_action = qualificationEval.nextSteps;

      if (qualificationEval.outcome === 'DO_NOT_CALL') {
        await this.leadsRepo.markDnc(effectiveLeadId, organizationId, 'Prospect requested DNC during AI call');
      } else {
        await this.leadsRepo.update(effectiveLeadId, organizationId, leadUpdate);
      }

      // Log pipeline stage transition with reason in audit_logs
      if (currentStatus !== targetStatus) {
        try {
          await (this.supabase.from('audit_logs') as any).insert({
            organization_id: organizationId,
            action: 'lead.pipeline_stage_updated',
            entity: 'leads',
            entity_id: effectiveLeadId,
            metadata: {
              call_id: callId,
              previous_status: currentStatus || 'NEW',
              new_status: targetStatus,
              outcome: qualificationEval.outcome,
              reason: claudeAnalysis.qualificationReasoning || finalSummary,
              preserved_non_downgrade: isCurrentlyQualified || isCurrentlyEngaged,
              source: usedClaude ? 'claude_post_call' : 'deterministic_post_call',
            } as unknown as Json,
          });
        } catch {
          // non-blocking
        }
      }

      // 8b. Automatic Callback Creation (Part 10)
      if (
        qualificationEval.outcome === 'CALLBACK_REQUESTED' ||
        qualificationEval.callbackRequested ||
        claudeAnalysis.callbackRequested
      ) {
        try {
          const rawTime = qualificationEval.callbackTime || claudeAnalysis.callbackDateTime;
          let scheduledIso = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
          if (rawTime) {
            const parsedDate = Date.parse(rawTime);
            if (!Number.isNaN(parsedDate) && parsedDate > Date.now() - 3600 * 1000) {
              scheduledIso = new Date(parsedDate).toISOString();
            }
          }
          await this.callbacksRepo.create({
            organization_id: organizationId,
            lead_id: effectiveLeadId,
            campaign_id: effectiveCampaignId,
            call_session_id: callId,
            scheduled_for: scheduledIso,
            status: 'pending',
            priority: 'high',
            notes:
              qualificationEval.nextSteps ||
              claudeAnalysis.nextSteps ||
              `Callback requested during AI call (${rawTime || 'Follow up required'})`,
          } as any);
        } catch (cbErr) {
          console.warn('[RetellWebhookService] Callback creation notice:', cbErr);
        }
      }

      // 8c. Automatic Material Opportunity Score Recalculation (non-blocking)
      try {
        const scorer = new MaterialOpportunityScoringService(this.supabase);
        await scorer.recalculateAndPersistForLead({
          organizationId,
          leadId: effectiveLeadId,
          campaignId: effectiveCampaignId,
          triggerSource: 'call_analysis',
        });
      } catch {
        // Non-blocking in case unit-test mock client does not mock material_opportunity_scores
      }

      // 8d. Pickup & Hot-Lead Notifications (in-app + email alert per Settings -> Notifications, Section 5.7)
      try {
        const notifSvc = new NotificationsService(this.supabase);
        await notifSvc.notifyCallCompleted({
          organizationId,
          callId,
          leadId: effectiveLeadId,
          leadName: leadRow?.full_name || leadRow?.name || rmCall?.to_number || 'Contact',
          leadTitle: leadRow?.job_title || leadRow?.title || null,
          company: leadRow?.company_name || leadRow?.company || null,
          phone: leadRow?.phone || rmCall?.to_number || null,
          timezone: leadRow?.timezone || null,
          canonicalOutcome: canonicalCode,
          summary: finalSummary,
          extractedData: extractedPayload,
          recordingUrl: call.recording_url || null,
        });
      } catch {
        // Non-blocking notification
      }

      // 9. Update campaign enrollment state, retry queue & trigger email automation
      if (effectiveCampaignId) {
        const isAnsweredWithoutDetails = isAnsweredNoDetailsCall({
          outcome: qualificationEval.outcome,
          answeredByHuman: canonicalMeta.answeredByHuman,
          durationSeconds: durationSec,
          materialInterest: qualificationEval.materialInterest,
          estimatedVolume: qualificationEval.estimatedVolume,
          transcriptText,
          summary: finalSummary,
        });

        const effectiveOutcome = isAnsweredWithoutDetails
          ? 'ANSWERED_NO_DETAILS'
          : qualificationEval.outcome;

        const isUnansweredRejected =
          effectiveOutcome === 'REJECTED' && (!durationSec || durationSec === 0) && !canonicalMeta.answeredByHuman;

        const isRetryableOutcome =
          effectiveOutcome === 'NO_ANSWER' ||
          effectiveOutcome === 'BUSY' ||
          effectiveOutcome === 'FAILED' ||
          effectiveOutcome === 'FAILED_CALL' ||
          isUnansweredRejected;

        if (isRetryableOutcome) {
          await this.campaignsRepo.recordAttemptAndScheduleRetry({
            campaignId: effectiveCampaignId,
            leadId: effectiveLeadId,
            campaignLeadId: metadata.campaignLeadId,
            callId,
            outcome: effectiveOutcome.toLowerCase(),
            qualificationOutcome: effectiveOutcome,
          });
        } else {
          await this.campaignsRepo.completeLeadByContext({
            campaignId: effectiveCampaignId,
            leadId: effectiveLeadId,
            campaignLeadId: metadata.campaignLeadId,
            callId,
            outcome: effectiveOutcome.toLowerCase(),
            qualificationOutcome: effectiveOutcome,
          });
        }

        // Persist explicit answered_no_details classification on call_sessions when detected
        if (isAnsweredWithoutDetails) {
          try {
            await this.callsRepo.update(callId, organizationId, {
              qualification_status: 'ANSWERED_NO_DETAILS',
            } as any);
          } catch {
            // non-blocking
          }
        }

        // 9b. Autonomous event-driven chained dispatch: if campaign is running, immediately advance queue to next waiting lead
        try {
          const freshCamp = campaignRow || (await this.campaignsRepo.getById(effectiveCampaignId, organizationId));
          if (freshCamp?.status === 'running') {
            await this.campaignsService.dispatchCampaignBatch(
              effectiveCampaignId,
              `webhook_chain_${callId}`,
              organizationId
            );
          }
        } catch (chainErr) {
          console.warn('[RetellWebhookService] Chained dispatch non-blocking notice:', chainErr);
        }

        // 10. Event-driven immediate follow-up email trigger for finalized call outcome
        // Fires immediately for NO_ANSWER, BUSY, REJECTED, ANSWERED_NO_DETAILS, DISCONNECTED_NO_DETAILS, FAILED, VOICEMAIL, and DNC suppression
        // without waiting for remaining campaign leads or future scheduler runs.
        let handledByCombined = false;
        const normOutcome = String(effectiveOutcome || '').toUpperCase();
        const isImmediatePostCallOutcome =
          isAnsweredWithoutDetails ||
          [
            'NO_ANSWER',
            'BUSY',
            'REJECTED',
            'FAILED',
            'FAILED_CALL',
            'VOICEMAIL',
            'ANSWERED_NO_DETAILS',
            'DISCONNECTED_NO_DETAILS',
            'ANSWERED_INCOMPLETE',
            'HUNG_UP_EARLY',
            'DO_NOT_CALL',
            'DO_NOT_CONTACT',
            'QUALIFIED',
            'NOT_INTERESTED',
          ].includes(normOutcome);
        const hasCombinedAutomation = Boolean(
          (campaignRow as any)?.campaign_type === 'combined' ||
          ((campaignRow as any)?.automation_rules && Object.keys((campaignRow as any).automation_rules).length > 0) ||
          isImmediatePostCallOutcome
        );
        if (hasCombinedAutomation) {
          try {
            const combinedRes = await executeCombinedPostCallAutomation(this.supabase, {
              organizationId,
              campaignId: effectiveCampaignId,
              leadId: effectiveLeadId,
              callId,
              rawOutcome: effectiveOutcome,
            });
            handledByCombined = combinedRes.handled;
          } catch (combinedErr) {
            console.error('[RetellWebhookService] Combined / immediate post-call email automation failed:', combinedErr);
          }
        }

        const isCampaignEmailEnabled = Boolean(
          campaignRow?.email_followup_enabled || (campaignRow as any)?.emailFollowupEnabled
        );
        const isRmFollowUpOutcome =
          normOutcome === 'NO_ANSWER' ||
          normOutcome === 'ANSWERED_INCOMPLETE' ||
          normOutcome === 'HUNG_UP_EARLY' ||
          normOutcome === 'VOICEMAIL';
        if (!handledByCombined && isCampaignEmailEnabled && isRmFollowUpOutcome) {
          try {
            await scheduleFollowUp(callId, 'analyzed');
          } catch (followUpErr) {
            console.error('[RetellWebhookService] scheduleFollowUp invocation failed:', followUpErr);
          }
        }
      }
    }

    return {
      outcome: qualificationEval.outcome,
      isQualified: qualificationEval.isQualified,
      summary: finalSummary,
    };
  }

  /**
   * Reconciles a call's analysis directly with Retell API if webhook was missed or delayed.
   */
  async reconcileCallAnalysis(retellCallId: string, orgId?: string): Promise<{
    reconciled: boolean;
    outcome?: string;
    message: string;
  }> {
    const callRecord = await this.callsRepo.getByRetellCallId(retellCallId);
    if (!callRecord) {
      return { reconciled: false, message: `No call record found for Retell call ID ${retellCallId}` };
    }

    const organizationId = orgId || callRecord.organization_id;
    const client = new RetellClient();
    let retellCall: RetellCallResponse;
    try {
      retellCall = await client.getCall(retellCallId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Retell API call failed';
      if (msg.includes('404') || msg.includes('not found') || msg.includes('Not Found')) {
        await this.callsRepo.update(callRecord.id, organizationId, {
          status: 'failed',
          failure_reason: 'Call not found on Retell provider (404)',
          ended_at: new Date().toISOString(),
        });
        return { reconciled: true, outcome: 'FAILED', message: 'Call was not found on Retell provider (404). Released active lock.' };
      }
      return { reconciled: false, message: `Failed to fetch call from Retell: ${msg}` };
    }

    if (!retellCall) {
      return { reconciled: false, message: 'Call not found on Retell provider' };
    }

    if (!retellCall.call_analysis) {
      const status = normalizeRetellCallStatus(retellCall.call_status, retellCall.disconnection_reason);
      const isTerminal = status !== 'queued' && status !== 'in_progress';

      if (isTerminal) {
        const endedAt = retellCall.end_timestamp ? new Date(retellCall.end_timestamp).toISOString() : new Date().toISOString();
        const durationSec = retellCall.duration_ms ? Math.round(retellCall.duration_ms / 1000) : 0;

        await this.callsRepo.update(callRecord.id, organizationId, {
          status,
          ended_at: endedAt,
          duration_seconds: durationSec,
          disconnection_reason: retellCall.disconnection_reason || null,
        });

        const reason = (retellCall.disconnection_reason || '').toLowerCase();
        let disposition = 'NO_ANSWER';
        if (reason.includes('busy')) disposition = 'BUSY';
        else if (reason.includes('fail') || retellCall.call_status === 'error') disposition = 'FAILED';
        else if (reason.includes('voicemail')) disposition = 'VOICEMAIL';
        else if (status === 'completed') disposition = 'COMPLETED';

        const existingOutcome = await this.callsRepo.getOutcomeByCallSessionId(callRecord.id);
        if (!existingOutcome) {
          await this.callsRepo.recordOutcome({
            call_session_id: callRecord.id,
            organization_id: organizationId,
            disposition,
            notes: retellCall.disconnection_reason ? `Call ended with: ${retellCall.disconnection_reason}` : 'Call finished',
          });
        }

        return {
          reconciled: true,
          outcome: disposition,
          message: `Synchronized non-connected/ended call. Status: ${status}`,
        };
      }

      return { reconciled: false, message: 'Call has not completed analysis on Retell provider yet' };
    }

    const result = await this.processCallAnalysis({
      callId: callRecord.id,
      organizationId,
      call: retellCall,
      metadata: (retellCall.metadata || {}) as Partial<RetellMetadata>,
      rmCall: callRecord,
    });

    return {
      reconciled: true,
      outcome: result.outcome,
      message: `Successfully reconciled call analysis. Outcome: ${result.outcome}`,
    };
  }
}
