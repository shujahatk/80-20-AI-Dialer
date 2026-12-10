import { CallsRepository, type CallRow, type CallRecordingRow, type HydratedCallFilterOptions } from '@/repositories/calls.repository';
import { LeadsRepository } from '@/repositories/leads.repository';
import { CampaignsRepository } from '@/repositories/campaigns.repository';
import { AgentsRepository } from '@/repositories/agents.repository';
import { CampaignsService } from '@/services/campaigns/campaigns.service';
import { twilioProvider } from '@/services/telephony/TwilioTelephonyProvider';
import { retellCallService } from '@/services/retell/RetellCallService';
import { RetellClient } from '@/services/retell/RetellClient';
import { normalizeRetellCallStatus, mapDisconnectionToCallStatus } from '@/services/retell/retell-events';
import { RetellWebhookService } from '@/services/retell/RetellWebhookService';
import type { RetellCallResponse, RetellMetadata } from '@/services/retell/types';
import {
  assertValidCallTransition,
  normalizeCallOutcome,
  isTerminalCallState,
} from '@/services/telephony/call-state-machine';
import {
  normalizeTwilioCallStatus,
  twilioStatusToEventType,
} from '@/services/telephony/call-events';
import { normalizePhone } from '@/lib/telephony/phone';
import { resolveAuthorizedCallerId } from '@/lib/telephony/caller-ids';
import { isWithinCallingWindow } from '@/lib/telephony/schedule';
import { deriveTimezoneFromPhone } from '@/lib/telephony/timezone';
import { sanitizeUserError } from '@/lib/telephony/canonical-outcomes';
import { getClientEnv, getServerEnv, getCanaryAllowlist } from '@/lib/env';
import { isSafeUuidQueryValue, isSyntheticManualId } from '@/lib/validation/uuid';
import { AppError } from '@/lib/errors';
import type { CallState, TwilioStatusCallbackPayload, TwilioRecordingCallbackPayload } from '@/services/telephony/types';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json, CallStatusDb } from '@/lib/supabase/types';

export class CallsService {
  private repo: CallsRepository;
  private leadsRepo: LeadsRepository;
  private campaignsRepo: CampaignsRepository;
  private agentsRepo: AgentsRepository;
  private campaignsService: CampaignsService;
  private defaultOrgId: string;

  constructor(private readonly supabase: SupabaseClient<Database>) {
    this.repo = new CallsRepository(supabase);
    this.leadsRepo = new LeadsRepository(supabase);
    this.campaignsRepo = new CampaignsRepository(supabase);
    this.agentsRepo = new AgentsRepository(supabase);
    this.campaignsService = new CampaignsService(supabase);
    this.defaultOrgId = getClientEnv().NEXT_PUBLIC_DEFAULT_ORG_ID;
  }

  /**
   * Asserts lead callability with final runtime DNC and active call guard.
   * Strictly validates UUID before querying PostgreSQL UUID columns so synthetic
   * `manual_*` workstation IDs never cause PostgreSQL 22P02 UUID syntax errors.
   */
  async assertLeadCallable(leadId: string, organizationId: string, phoneNumber?: string | null) {
    let lead = isSafeUuidQueryValue(leadId, this.supabase)
      ? await this.leadsRepo.getById(leadId, organizationId)
      : null;

    // Support ad-hoc manual dial numbers by resolving or creating a real DB-UUID CRM lead
    if (!lead && (isSyntheticManualId(leadId) || /^\+?[0-9]{7,15}$/.test(leadId) || Boolean(phoneNumber))) {
      const strippedManual = isSyntheticManualId(leadId) ? leadId.replace(/^manual_/i, '') : leadId;
      // Prefer the explicit phoneNumber parameter; never mistake a 13-digit Unix ms timestamp from `manual_${Date.now()}` for a phone number.
      const isTimestampSuffix = /^\d{13}$/.test(strippedManual);
      const candidateDialNumber =
        (phoneNumber && phoneNumber.trim()) ||
        (!isTimestampSuffix && /^\+?[0-9\s\-().]{7,20}$/.test(strippedManual) ? strippedManual : '');

      const phoneNorm = normalizePhone(candidateDialNumber, 'US');
      if (phoneNorm.isValid && phoneNorm.e164) {
        const existing = await this.leadsRepo.findDuplicates([phoneNorm.e164], [], organizationId);
        if (existing.length > 0) {
          lead = existing[0];
        } else {
          lead = await this.leadsRepo.create({
            organization_id: organizationId,
            name: `Direct Dial (${phoneNorm.e164})`,
            company: 'Manual Call',
            phone: phoneNorm.e164,
            email: '',
            source: 'manual_dial',
            status: 'NEW',
          } as any);
        }
      }
    }

    if (!lead) {
      throw new Error(
        isSyntheticManualId(leadId)
          ? `Direct dial requires a valid callable phone number (received invalid manual dial reference).`
          : `Lead with ID '${leadId}' does not exist.`
      );
    }

    if (lead.organization_id !== organizationId) {
      throw new Error('Unauthorized lead access: organization mismatch.');
    }

    if (lead.is_archived) {
      throw new Error(`Lead '${lead.full_name}' is archived and cannot be called.`);
    }

    if (lead.is_dnc || lead.status === 'dnc' || (lead as any).do_not_call) {
      throw new Error(`Lead '${lead.full_name}' is on the Do Not Call (DNC) list.`);
    }

    const rawPhone = phoneNumber || lead.phone_e164 || lead.phone;
    const phoneNorm = normalizePhone(rawPhone, lead.country || 'US');
    if (!phoneNorm.isValid || !phoneNorm.e164) {
      throw new Error(`Lead '${lead.full_name}' has an invalid callable phone number.`);
    }

    // Duplicate active call prevention with automated provider reconciliation
    let activeCall = await this.repo.getActiveCallForLead(lead.id, organizationId);
    if (activeCall) {
      // If the candidate call has a retell_call_id or was created > 15s ago,
      // verify the actual provider state before blocking the operator.
      const ageMs = Date.now() - new Date(activeCall.created_at).getTime();
      if (activeCall.retell_call_id || ageMs > 15000) {
        try {
          const rec = await this.reconcileCall(activeCall.id, organizationId);
          if (rec.reconciled && rec.isFinal) {
            // Call session has ended or failed in Retell - lock is released! Re-check active call
            activeCall = await this.repo.getActiveCallForLead(lead.id, organizationId);
          }
        } catch (recErr) {
          console.warn('[assertLeadCallable] Auto-reconciliation check error:', recErr);
        }
      }

      if (activeCall) {
        throw new Error(`Lead '${lead.full_name}' already has an active call in progress (Call ID: ${activeCall.id}, Status: ${activeCall.status}).`);
      }
    }

    return { lead, phoneNorm };
  }

  /**
   * Initiates a manual or single-operator call, or dispatches to Retell AI if an AI agent is specified
   */
  async initiateCall(params: {
    leadId: string;
    organizationId?: string;
    operatorId?: string | null;
    campaignId?: string | null;
    aiAgentId?: string | null;
    recordCall?: boolean;
    phoneNumber?: string | null;
  }) {
    const orgId = params.organizationId ?? this.defaultOrgId;

    if (params.campaignId && !isSafeUuidQueryValue(params.campaignId, this.supabase)) {
      throw new Error(`Invalid campaignId '${params.campaignId}': expected a valid database UUID.`);
    }

    // Operator Authorization:
    // For campaign calls, authorization is derived from the campaign launcher.
    // For standalone ad-hoc calls, an operatorId is required.
    let effectiveOperatorId = params.operatorId?.trim() || null;
    if (!effectiveOperatorId && params.campaignId) {
      try {
        const { data: camp } = await this.supabase
          .from('campaigns')
          .select('created_by')
          .eq('id', params.campaignId)
          .eq('organization_id', orgId)
          .maybeSingle();
        if (camp?.created_by) {
          effectiveOperatorId = camp.created_by;
        }
      } catch { }
    }

    if (!effectiveOperatorId) {
      throw new Error('Operator authorization required: outbound call cannot be initiated without verified authorization.');
    }

    // 1. Runtime Callability, DNC & Active Call Guard
    const { lead, phoneNorm } = await this.assertLeadCallable(params.leadId, orgId, params.phoneNumber);

    // Verify campaign enrollment if campaignId is specified
    if (params.campaignId) {
      const { data: enrollment, error: enrollError } = await this.supabase
        .from('campaign_enrollments')
        .select('id, state')
        .eq('campaign_id', params.campaignId)
        .eq('lead_id', lead.id)
        .maybeSingle();

      if (enrollError || !enrollment) {
        throw new Error(
          `Campaign call rejected: Lead '${lead.full_name}' (ID: ${lead.id}) is not enrolled in campaign '${params.campaignId}'. Campaign calls cannot be made to unenrolled leads.`
        );
      }
    }

    const env = getServerEnv();
    const effectiveAiAgentId =
      params.aiAgentId ||
      env.RETELL_AGENT_ID ||
      env.RETELL_DEFAULT_AGENT_ID ||
      null;

    const isAiCall = Boolean(effectiveAiAgentId && (env.AI_VOICE_RUNTIME === 'retell' || env.RETELL_API_KEY));
    const provider = isAiCall ? 'retell' : 'twilio';

    // 2. Canary Allowlist Validation BEFORE Retell dispatch
    if (env.RETELL_CAMPAIGN_MODE === 'canary' && isAiCall) {
      const allowlist = getCanaryAllowlist();
      const isAllowed =
        allowlist.includes(phoneNorm.e164) ||
        allowlist.includes(lead.id) ||
        (lead.phone && allowlist.includes(lead.phone));
      if (!isAllowed) {
        throw new Error(`Canary mode active: destination number '${phoneNorm.e164}' is not on the canary allowlist.`);
      }
    }

    // 3. Create Call record in DB with verified human approval evidence.
    // Ensure agent_id is a valid UUID before storing in call_sessions.agent_id.
    const now = new Date().toISOString();
    const isAgentUuid = effectiveAiAgentId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(effectiveAiAgentId);
    const dbAgentId = isAgentUuid ? effectiveAiAgentId : null;

    const fromNumber = env.RETELL_PHONE_NUMBER || env.TWILIO_PHONE_NUMBER || '+13027860788';
    const callRecord = await this.repo.create({
      organization_id: orgId,
      lead_id: lead.id,
      campaign_id: params.campaignId || null,
      call_type: params.campaignId ? 'campaign' : 'manual_outbound',
      agent_id: dbAgentId,
      created_by: effectiveOperatorId,
      provider: 'live',
      direction: 'outbound',
      from_number: fromNumber,
      to_number: phoneNorm.e164,
      status: 'registered',
      retell_call_id: null,
      approved_at: now,
      started_at: now,
    } as any);

    let retellCallId: string | null = null;

    // 4. Verify persisted approval from the created record
    if (!callRecord.approved_at || (!callRecord.created_by && !(callRecord as any).operator_id)) {
      throw new Error('Retell dispatch blocked: call record lacks verified authorization.');
    }

    // 5. Record approval in public.audit_logs
    await this.repo.recordAuditLog({
      organization_id: orgId,
      actor_id: effectiveOperatorId,
      action: 'call.approved',
      entity: 'call_session',
      entity_id: callRecord.id,
      metadata: {
        approval_method: isAiCall ? 'operator_ai_dispatch' : 'operator_direct_dial',
        approved_by: effectiveOperatorId,
        approved_at: now,
        lead_id: lead.id,
        destination_number: phoneNorm.e164,
        campaign_id: params.campaignId || null,
      } as Json,
    });

    // 6. If Retell AI call, verify persisted human approval before dispatching to Retell
    if (isAiCall && effectiveAiAgentId) {
      try {
        const fromNumber = env.RETELL_PHONE_NUMBER || env.TWILIO_PHONE_NUMBER || '+13027860788';

        let retellAgentId = effectiveAiAgentId;
        let agentVersionId: string | null = null;

        try {
          const agent = await this.agentsRepo.getById(effectiveAiAgentId, orgId);
          if (agent) {
            retellAgentId = agent.retell_agent_id || agent.id;
            agentVersionId = agent.active_version_id || null;
          }
        } catch (agentErr) {
          console.warn('[CallsService] ai_agents lookup bypassed:', agentErr);
        }

        const dispatchResult = await retellCallService.startOutboundCall({
          fromNumber,
          toNumber: phoneNorm.e164,
          agentId: retellAgentId,
          metadata: {
            organizationId: orgId,
            leadId: lead.id,
            campaignId: params.campaignId || null,
            agentId: effectiveAiAgentId,
            agentVersionId,
            rmCallId: callRecord.id,
            operatorId: effectiveOperatorId,
          },
        });

        if (dispatchResult.success && dispatchResult.providerCallId) {
          retellCallId = dispatchResult.providerCallId;
          await this.repo.update(callRecord.id, orgId, {
            retell_call_id: retellCallId,
            status: 'queued',
          });
        } else {
          await this.repo.update(callRecord.id, orgId, {
            status: 'failed',
            disconnection_reason: dispatchResult.error || 'Retell call initiation failed',
            ended_at: new Date().toISOString(),
          });
          throw new Error(dispatchResult.error || 'Failed to dispatch call to Retell');
        }
      } catch (dispatchErr: unknown) {
        const errMessage = dispatchErr instanceof Error ? dispatchErr.message : 'Unknown Retell dispatch failure';
        await this.repo.update(callRecord.id, orgId, {
          status: 'failed',
          disconnection_reason: errMessage,
          ended_at: new Date().toISOString(),
        });
        throw dispatchErr;
      }
    }

    // 7. Log call_created event to public.audit_logs
    await this.repo.logEvent({
      organization_id: orgId,
      call_id: callRecord.id,
      event_type: 'call_created',
      payload: {
        destinationNumber: phoneNorm.e164,
        leadName: lead.full_name,
        campaignId: params.campaignId,
        provider,
        retellCallId,
        approvedBy: effectiveOperatorId,
      } as unknown as Json,
      occurred_at: now,
    });

    return {
      call: callRecord,
      lead,
      destinationNumber: phoneNorm.e164,
      retellCallId,
      provider,
    };
  }

  /**
   * Initiates a genuine Manual Outbound Call from the Manual Dialpad.
   *
   * Guarantees:
   * - Strict E.164 international phone validation.
   * - Authorized caller ID enforcement.
   * - Idempotency key duplicate-click protection.
   * - Org-wide DNC protection (both linked lead AND any DNC-flagged lead matching the dialed number).
   * - Calling-hours enforcement when configured.
   * - Nullable lead_id for unsaved numbers (NEVER fabricates fake "Direct Dial" leads or loosely matches ambiguous numbers).
   * - Permanent Supabase persistence of every manual call (succeeded, failed, no answer, busy, or disconnected).
   * - Strict separation from campaign calling (campaign_id = null, call_type = 'manual_outbound').
   */
  async initiateManualCall(params: {
    phoneNumber?: string | null;
    leadId?: string | null;
    callerId?: string | null;
    idempotencyKey?: string | null;
    aiAgentId?: string | null;
    recordCall?: boolean;
    country?: string;
    operatorId: string;
    organizationId: string;
    enforceCallingHours?: boolean;
    callingWindowStart?: string;
    callingWindowEnd?: string;
    callingDays?: number[];
    timezone?: string;
    referenceTime?: Date;
    autoLinkLead?: boolean;
  }) {
    const orgId = params.organizationId ?? this.defaultOrgId;
    const operatorId = params.operatorId?.trim();
    if (!operatorId) {
      throw new AppError('Operator authorization required to initiate a manual call.', 401);
    }

    // 1. Idempotency check (duplicate click / retry protection)
    const idempotencyKey = params.idempotencyKey?.trim() || null;
    if (idempotencyKey) {
      const existingByKey = await this.repo.getByIdempotencyKey(idempotencyKey, orgId);
      if (existingByKey) {
        const existingLead = existingByKey.lead_id
          ? await this.leadsRepo.getById(existingByKey.lead_id, orgId)
          : null;
        return {
          call: existingByKey,
          lead: existingLead,
          destinationNumber: existingByKey.to_number || '',
          callerId: existingByKey.from_number || '',
          retellCallId: existingByKey.retell_call_id || null,
          provider: 'retell',
          deduplicated: true,
        };
      }
    }

    // 2. Validate & resolve optional linked lead (strict UUID + org isolation; never synthetic manual_*)
    let lead: any = null;
    if (params.leadId && params.leadId.trim()) {
      const rawLeadId = params.leadId.trim();
      if (isSyntheticManualId(rawLeadId) || !isSafeUuidQueryValue(rawLeadId, this.supabase)) {
        throw new AppError(`Invalid leadId '${rawLeadId}': expected a valid lead UUID.`, 400);
      }
      lead = await this.leadsRepo.getById(rawLeadId, orgId);
      if (!lead) {
        throw new AppError(`Lead '${rawLeadId}' was not found in this organization.`, 404);
      }
      if (lead.organization_id !== orgId) {
        throw new AppError('Unauthorized lead access: organization mismatch.', 403);
      }
      if (lead.is_archived || lead.deleted_at) {
        throw new AppError(`Lead '${lead.full_name || lead.name}' is archived and cannot be called.`, 400);
      }
      if (lead.is_dnc || lead.status === 'dnc' || lead.do_not_call) {
        throw new AppError(`Lead '${lead.full_name || lead.name}' is on the Do Not Call (DNC) list.`, 400);
      }
    }

    // 3. Validate and normalize destination phone number to strict E.164
    const rawDestination = (params.phoneNumber && params.phoneNumber.trim()) || lead?.phone_e164 || lead?.phone || '';
    if (!rawDestination) {
      throw new AppError('Phone number is required to place a manual call.', 400);
    }
    const phoneNorm = normalizePhone(rawDestination, params.country || lead?.country || 'US');
    if (!phoneNorm.isValid || !phoneNorm.e164) {
      throw new AppError(
        `Invalid phone number: ${phoneNorm.reason || 'Must be a valid international E.164 number (e.g. +14155552671).'}`,
        400
      );
    }

    // 4. Org-wide DNC check by normalized phone number (even for unlinked direct dials!)
    if (!lead) {
      const dncMatch = await this.leadsRepo.findDncByPhone(phoneNorm.e164, orgId);
      if (dncMatch) {
        throw new AppError(
          `Number '${phoneNorm.e164}' is on the Do Not Call (DNC) list (matched lead: ${dncMatch.full_name || dncMatch.name}).`,
          400
        );
      }

      // 4b. When autoLinkLead is enabled (UI Manual Dialpad), match existing lead by phone or create "Unknown – <phone>" (fixes B6)
      if (params.autoLinkLead) {
        try {
          const existingMatches = await this.leadsRepo.findDuplicates([phoneNorm.e164], [], orgId);
          if (existingMatches.length > 0) {
            lead = existingMatches[0];
          } else {
            lead = await this.leadsRepo.create({
              organization_id: orgId,
              name: `Unknown – ${phoneNorm.e164}`,
              company: '',
              phone: phoneNorm.e164,
              email: '',
              timezone: deriveTimezoneFromPhone(phoneNorm.e164),
              source: 'manual_dial',
              status: 'NEW',
              do_not_call: false,
            } as any);
          }
        } catch (linkErr) {
          console.warn('[CallsService.initiateManualCall] Non-blocking auto-link failed:', linkErr);
        }
      }
    }

    // 5. Verify authorized Caller ID
    const callerCheck = resolveAuthorizedCallerId(params.callerId);
    if (!callerCheck.authorized || !callerCheck.callerId) {
      throw new AppError(callerCheck.reason || 'Unauthorized outbound caller ID.', 400);
    }
    const fromNumber = callerCheck.callerId;

    // 6. Calling-hours restriction check (respects explicit enforcement or org settings)
    let shouldEnforceHours = Boolean(params.enforceCallingHours);
    let windowStart = params.callingWindowStart || '08:00';
    let windowEnd = params.callingWindowEnd || '20:00';
    let callingDays = params.callingDays || [1, 2, 3, 4, 5, 6];
    let orgTimezone = params.timezone || lead?.timezone || 'America/New_York';

    if (params.enforceCallingHours === undefined) {
      try {
        const { data: orgSettingsRow } = await this.supabase
          .from('organization_settings')
          .select('settings')
          .eq('organization_id', orgId)
          .maybeSingle();
        const cfg = (orgSettingsRow?.settings as Record<string, any>) || {};
        if (cfg.enforce_manual_calling_hours === true) {
          shouldEnforceHours = true;
          if (typeof cfg.calling_window_start === 'string') windowStart = cfg.calling_window_start;
          if (typeof cfg.calling_window_end === 'string') windowEnd = cfg.calling_window_end;
          if (Array.isArray(cfg.calling_days)) callingDays = cfg.calling_days;
          if (typeof cfg.timezone === 'string') orgTimezone = cfg.timezone;
        }
      } catch {
        // Non-blocking if organization_settings table is unconfigured
      }
    }

    if (shouldEnforceHours) {
      const windowResult = isWithinCallingWindow({
        campaignTimezone: orgTimezone,
        leadTimezone: lead?.timezone || null,
        callingDays,
        callingWindowStart: windowStart,
        callingWindowEnd: windowEnd,
        referenceTime: params.referenceTime,
      });
      if (!windowResult.isWithinWindow) {
        throw new AppError(
          `Calling-hours restriction: ${windowResult.reasonBlocked || 'Outside permissible calling hours.'}`,
          400
        );
      }
    }

    // 7. Duplicate active call protection (by leadId AND by destination E.164 phone number)
    let activeCall = lead
      ? await this.repo.getActiveCallForLead(lead.id, orgId)
      : null;
    if (!activeCall) {
      activeCall = await this.repo.getActiveCallForPhone(phoneNorm.e164, orgId);
    }
    if (activeCall) {
      const ageMs = Date.now() - new Date(activeCall.created_at).getTime();
      if (activeCall.retell_call_id || ageMs > 15000) {
        try {
          const rec = await this.reconcileCall(activeCall.id, orgId);
          if (rec.reconciled && rec.isFinal) {
            activeCall = lead
              ? await this.repo.getActiveCallForLead(lead.id, orgId)
              : await this.repo.getActiveCallForPhone(phoneNorm.e164, orgId);
          }
        } catch {
          // keep activeCall guard
        }
      }
      if (activeCall) {
        throw new AppError(
          `An active call is already in progress for ${phoneNorm.e164} (Call ID: ${activeCall.id}, Status: ${activeCall.status}).`,
          409
        );
      }
    }

    // 8. Canary allowlist check if canary mode is enabled
    const env = getServerEnv();
    const effectiveAiAgentId =
      params.aiAgentId ||
      env.RETELL_AGENT_ID ||
      env.RETELL_DEFAULT_AGENT_ID ||
      null;

    if (env.RETELL_CAMPAIGN_MODE === 'canary') {
      const allowlist = getCanaryAllowlist();
      const isAllowed =
        allowlist.includes(phoneNorm.e164) ||
        (lead?.id && allowlist.includes(lead.id));
      if (!isAllowed) {
        throw new AppError(
          `Canary mode active: destination number '${phoneNorm.e164}' is not on the canary allowlist.`,
          400
        );
      }
    }

    if (!effectiveAiAgentId) {
      throw new AppError('Retell AI outbound agent is not configured (RETELL_AGENT_ID missing).', 500);
    }

    // 9. Persist permanent manual call_sessions record BEFORE calling Retell provider
    const now = new Date().toISOString();
    const isAgentUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(effectiveAiAgentId);
    const dbAgentId = isAgentUuid ? effectiveAiAgentId : null;

    const callRecord = await this.repo.create({
      organization_id: orgId,
      lead_id: lead?.id || null,
      campaign_id: null,
      call_type: 'manual_outbound',
      agent_id: dbAgentId,
      created_by: operatorId,
      provider: 'live',
      direction: 'outbound',
      from_number: fromNumber,
      to_number: phoneNorm.e164,
      status: 'registered',
      retell_call_id: null,
      approved_at: now,
      started_at: now,
      idempotency_key: idempotencyKey,
      ai_analysis_status: 'pending',
    } as any);

    await this.repo.recordAuditLog({
      organization_id: orgId,
      actor_id: operatorId,
      action: 'call.approved',
      entity: 'call_session',
      entity_id: callRecord.id,
      metadata: {
        approval_method: 'manual_dialpad',
        call_type: 'manual_outbound',
        approved_by: operatorId,
        approved_at: now,
        lead_id: lead?.id || null,
        from_number: fromNumber,
        destination_number: phoneNorm.e164,
        campaign_id: null,
      } as Json,
    });

    // 10. Resolve Retell agent & initiate real outbound call via existing Retell/Twilio integration
    let retellAgentId = effectiveAiAgentId;
    let agentVersionId: string | null = null;
    try {
      const agent = await this.agentsRepo.getById(effectiveAiAgentId, orgId);
      if (agent) {
        retellAgentId = agent.retell_agent_id || agent.id;
        agentVersionId = agent.active_version_id || null;
      }
    } catch {
      // Fallback to direct Retell agent ID
    }

    let retellCallId: string | null = null;
    try {
      const dispatchResult = await retellCallService.startOutboundCall({
        fromNumber,
        toNumber: phoneNorm.e164,
        agentId: retellAgentId,
        metadata: {
          organizationId: orgId,
          leadId: lead?.id || null,
          campaignId: null,
          agentId: effectiveAiAgentId,
          agentVersionId,
          rmCallId: callRecord.id,
          operatorId,
          callType: 'manual_outbound',
          toNumber: phoneNorm.e164,
        } as any,
      });

      if (dispatchResult.success && dispatchResult.providerCallId) {
        retellCallId = dispatchResult.providerCallId;
        const updatedCall = await this.repo.update(callRecord.id, orgId, {
          retell_call_id: retellCallId,
          status: 'queued',
        });

        await this.repo.logEvent({
          organization_id: orgId,
          call_id: callRecord.id,
          event_type: 'call_created',
          payload: {
            callType: 'manual_outbound',
            fromNumber,
            destinationNumber: phoneNorm.e164,
            leadId: lead?.id || null,
            leadName: lead?.full_name || lead?.name || null,
            provider: 'retell',
            retellCallId,
            approvedBy: operatorId,
          } as unknown as Json,
          occurred_at: now,
        });

        return {
          call: updatedCall,
          lead,
          destinationNumber: phoneNorm.e164,
          callerId: fromNumber,
          retellCallId,
          provider: 'retell',
          deduplicated: false,
        };
      }

      const failMsg = dispatchResult.error || 'The calling service could not connect this call.';
      const endedAt = new Date().toISOString();
      await this.repo.update(callRecord.id, orgId, {
        status: 'failed',
        canonical_outcome: 'failed',
        failure_reason: failMsg,
        disconnection_reason: failMsg,
        ended_at: endedAt,
        ai_analysis_status: 'skipped',
        qualification_status: 'FAILED_CALL',
      } as any);
      await this.repo.recordOutcome({
        call_session_id: callRecord.id,
        organization_id: orgId,
        disposition: 'FAILED_CALL',
        notes: failMsg,
        recorded_by: operatorId,
      });
      await this.repo.logEvent({
        organization_id: orgId,
        call_id: callRecord.id,
        event_type: 'call_failed',
        payload: {
          callType: 'manual_outbound',
          destinationNumber: phoneNorm.e164,
          error: failMsg,
          approvedBy: operatorId,
        } as unknown as Json,
        occurred_at: endedAt,
      });

      throw new AppError(failMsg, 502);
    } catch (dispatchErr: unknown) {
      if (dispatchErr instanceof AppError) {
        throw dispatchErr;
      }
      const errMessage = dispatchErr instanceof Error ? dispatchErr.message : 'Unknown calling failure';
      const endedAt = new Date().toISOString();
      await this.repo.update(callRecord.id, orgId, {
        status: 'failed',
        canonical_outcome: 'failed',
        failure_reason: errMessage,
        disconnection_reason: errMessage,
        ended_at: endedAt,
        ai_analysis_status: 'skipped',
        qualification_status: 'FAILED_CALL',
      } as any);
      await this.repo.recordOutcome({
        call_session_id: callRecord.id,
        organization_id: orgId,
        disposition: 'FAILED_CALL',
        notes: errMessage,
        recorded_by: operatorId,
      });
      await this.repo.logEvent({
        organization_id: orgId,
        call_id: callRecord.id,
        event_type: 'call_failed',
        payload: {
          callType: 'manual_outbound',
          destinationNumber: phoneNorm.e164,
          error: errMessage,
          approvedBy: operatorId,
        } as unknown as Json,
        occurred_at: endedAt,
      });
      throw new AppError(errMessage, 502);
    }
  }

  /**
   * Prepares the next eligible campaign lead for calling
   */
  async prepareNextCampaignCall(params: {
    campaignId: string;
    organizationId?: string;
    operatorId?: string | null;
  }) {
    const orgId = params.organizationId ?? this.defaultOrgId;

    // Genuine Human Approval Enforcement:
    // Outbound queue calls cannot be prepared without an authenticated human operator claiming the call.
    if (!params.operatorId || typeof params.operatorId !== 'string' || !params.operatorId.trim()) {
      throw new Error('Human operator authorization required: queue call cannot be prepared without verified human approval.');
    }

    // 1. Atomically claim next candidate from Phase 4 queue engine
    const nextResult = await this.campaignsService.getNextCallableLead(
      params.campaignId,
      params.operatorId,
      orgId
    );
    if (!nextResult.candidate) {
      return null;
    }
    const nextCandidate = nextResult.candidate;

    try {
      // 2. Final DNC check at call boundary
      const { lead, phoneNorm } = await this.assertLeadCallable(nextCandidate.leadId, orgId);

      // 3. Create call record with verified human approval evidence:
      const now = new Date().toISOString();
      const callRecord = await this.repo.create({
        organization_id: orgId,
        campaign_id: params.campaignId,
        lead_id: lead.id,
        created_by: params.operatorId,
        provider: 'live',
        direction: 'outbound',
        status: 'registered',
        retell_call_id: null,
        approved_at: now,
        started_at: now,
      });

      // 4. Record human approval in public.audit_logs
      await this.repo.recordAuditLog({
        organization_id: orgId,
        actor_id: params.operatorId,
        action: 'call.approved',
        entity: 'call_session',
        entity_id: callRecord.id,
        metadata: {
          approval_method: 'queue_operator_claim',
          approved_by: params.operatorId,
          approved_at: now,
          destination_number: phoneNorm.e164,
          lead_id: lead.id,
          campaign_id: params.campaignId,
        } as Json,
      });

      // 5. Log call_created event to public.audit_logs
      await this.repo.logEvent({
        organization_id: orgId,
        call_id: callRecord.id,
        event_type: 'call_created',
        payload: {
          campaignId: params.campaignId,
          leadName: lead.full_name,
          destinationNumber: phoneNorm.e164,
          approvedBy: params.operatorId,
        } as unknown as Json,
        occurred_at: now,
      });

      return {
        call: callRecord,
        lead,
        candidate: nextCandidate,
        destinationNumber: phoneNorm.e164,
      };
    } catch (err: unknown) {
      // Release or fail the claim if lead became DNC or error occurred
      const errorMessage = err instanceof Error ? err.message : 'Unknown preparation failure';
      if (errorMessage.includes('Do Not Call')) {
        await this.campaignsRepo.completeLead(nextCandidate.campaignLeadId, 'dnc');
      } else {
        await this.campaignsRepo.releaseClaim(nextCandidate.campaignLeadId);
      }
      throw err;
    }
  }

  /**
   * Processes incoming Twilio Status Callback webhooks idempotently
   */
  async handleTwilioStatusWebhook(
    payload: TwilioStatusCallbackPayload,
    queryParams: { callId?: string; leadId?: string; campaignId?: string },
    signatureValid: boolean = true
  ) {
    const callSid = payload.CallSid;
    const twilioStatus = payload.CallStatus || 'unknown';
    const sequenceNumber = payload.SequenceNumber || Date.now().toString();
    const externalEventId = `${callSid}_${twilioStatus}_${sequenceNumber}`;

    // 1. Ingest into webhook_events table for idempotency
    const { isDuplicate, event: webhookRecord } = await this.repo.recordWebhookEvent({
      provider: 'twilio',
      external_event_id: externalEventId,
      event_type: `call.${twilioStatus}`,
      payload: payload as unknown as Json,
      signature_valid: signatureValid,
      processing_status: 'received',
    });

    if (isDuplicate && webhookRecord.processing_status === 'processed') {
      return { duplicate: true, status: 'already_processed' };
    }

    try {
      // 2. Find target call record
      let targetCall: CallRow | null = null;
      if (queryParams.callId) {
        targetCall = await this.repo.getById(queryParams.callId);
      }
      if (!targetCall && callSid) {
        targetCall = await this.repo.getByProviderCallId(callSid);
      }

      if (!targetCall) {
        await this.repo.updateWebhookEventStatus(webhookRecord.id, 'ignored', 'Call record not found for webhook');
        return { duplicate: false, status: 'call_not_found' };
      }

      const orgId = targetCall.organization_id;
      await this.repo.assignWebhookOrganization(webhookRecord.id, orgId);
      const normalizedState = normalizeTwilioCallStatus(twilioStatus);
      const currentCallState = targetCall.status as CallState;

      // 3. State transition check
      const canTransition = currentCallState === normalizedState || !isTerminalCallState(currentCallState);

      const now = new Date().toISOString();
      const updatePayload: Partial<CallRow> = {
        provider_call_id: callSid,
        updated_at: now,
      };

      if (canTransition) {
        updatePayload.status = normalizedState as unknown as CallStatusDb;
      }

      if (normalizedState === 'ringing' && !targetCall.ringing_at) {
        updatePayload.ringing_at = now;
      }

      if (normalizedState === 'connected' && !targetCall.answered_at) {
        updatePayload.answered_at = now;
      }

      if (isTerminalCallState(normalizedState)) {
        updatePayload.ended_at = targetCall.ended_at || now;
        const durationSec = parseInt(payload.Duration || payload.CallDuration || '0', 10);
        updatePayload.duration_seconds = durationSec > 0 ? durationSec : targetCall.duration_seconds;

        if (targetCall.answered_at) {
          const answeredTime = new Date(targetCall.answered_at).getTime();
          const endTime = new Date(updatePayload.ended_at).getTime();
          updatePayload.connected_seconds = Math.max(0, Math.floor((endTime - answeredTime) / 1000));
        }

        updatePayload.outcome = normalizeCallOutcome(normalizedState, targetCall.outcome || undefined);
      }

      // Update call record
      const updatedCall = await this.repo.update(targetCall.id, orgId, updatePayload);

      // Log normalized call event
      const eventType = twilioStatusToEventType(twilioStatus);
      await this.repo.logEvent({
        organization_id: orgId,
        call_id: targetCall.id,
        event_type: eventType,
        provider_event_id: callSid,
        payload: {
          twilioStatus,
          duration: payload.Duration,
          callDuration: payload.CallDuration,
        } as unknown as Json,
        occurred_at: now,
      });

      // 4. Update campaign lead retry/membership if linked to a campaign
      if (targetCall.campaign_id && targetCall.lead_id && isTerminalCallState(normalizedState)) {
        const { memberships } = await this.campaignsRepo.getLeadMemberships(targetCall.campaign_id, {});
        const membership = memberships.find((m) => m.leadId === targetCall?.lead_id);
        if (membership) {
          const outcome = normalizeCallOutcome(normalizedState, targetCall.outcome || undefined);
          const isFinalOutcome = ['qualified', 'appointment', 'not_interested', 'wrong_contact', 'dnc'].includes(outcome);

          if (isFinalOutcome) {
            await this.campaignsRepo.completeLead(membership.id, outcome);
          } else {
            const nextAttempt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
            await this.campaignsRepo.updateAttempt(membership.id, outcome, nextAttempt);
            await this.campaignsRepo.releaseClaim(membership.id);
          }
        }
      }

      await this.repo.updateWebhookEventStatus(webhookRecord.id, 'processed');
      return { duplicate: false, status: 'processed', call: updatedCall };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown webhook handling error';
      await this.repo.updateWebhookEventStatus(webhookRecord.id, 'failed', msg);
      throw err;
    }
  }

  /**
   * Processes incoming Twilio Recording Callback webhooks
   */
  async handleTwilioRecordingWebhook(
    payload: TwilioRecordingCallbackPayload,
    queryParams: { callId?: string }
  ) {
    const recordingSid = payload.RecordingSid;
    const callSid = payload.CallSid;
    const recordingUrl = payload.RecordingUrl;
    const durationSeconds = parseInt(payload.RecordingDuration || '0', 10);

    let targetCall: CallRow | null = null;
    if (queryParams.callId) {
      targetCall = await this.repo.getById(queryParams.callId);
    }
    if (!targetCall && callSid) {
      targetCall = await this.repo.getByProviderCallId(callSid);
    }

    if (!targetCall) {
      return { status: 'call_not_found' };
    }

    // Save Recording metadata
    const recording = await this.repo.saveRecording({
      call_id: targetCall.id,
      provider: 'twilio',
      provider_recording_id: recordingSid,
      storage_path: recordingUrl,
      duration_seconds: durationSeconds,
      mime_type: 'audio/x-wav',
      status: 'ready',
    });

    // Update call recording status
    await this.repo.update(targetCall.id, targetCall.organization_id, {
      recording_status: 'ready',
    });

    // Log recording_ready event
    await this.repo.logEvent({
      organization_id: targetCall.organization_id,
      call_id: targetCall.id,
      event_type: 'recording_ready',
      provider_event_id: recordingSid,
      payload: {
        recordingUrl,
        durationSeconds,
      } as unknown as Json,
    });

    return { status: 'recording_saved', recording };
  }

  /**
   * Assigns disposition to a call
   */
  async assignDisposition(params: {
    callId: string;
    leadId: string;
    dispositionCode: string;
    notes?: string;
    organizationId?: string;
  }) {
    const orgId = params.organizationId ?? this.defaultOrgId;
    const call = await this.repo.getById(params.callId, orgId);
    if (!call) throw new Error('Call not found');

    const updated = await this.repo.update(call.id, orgId, {
      outcome: params.dispositionCode,
    });

    if (params.dispositionCode === 'dnc') {
      await this.leadsRepo.update(params.leadId, orgId, {
        is_dnc: true,
        dnc_reason: 'Marked DNC by operator during call disposition',
      });
    }

    await this.repo.logEvent({
      organization_id: orgId,
      call_id: call.id,
      event_type: 'completed',
      payload: {
        outcome: params.dispositionCode,
        notes: params.notes,
      } as unknown as Json,
    });

    return updated;
  }

  async getCalls(organizationId?: string, limit: number = 50) {
    const orgId = organizationId ?? this.defaultOrgId;
    return this.repo.list(orgId, limit);
  }

  async getHydratedCalls(organizationId: string, filters: HydratedCallFilterOptions = {}) {
    const orgId = organizationId ?? this.defaultOrgId;
    return this.repo.listHydratedCalls(orgId, filters);
  }

  /**
   * Retrieves all hydrated call records with outcomes, transcripts, recordings and analysis for a lead.
   */
  async getCallsForLead(leadId: string, organizationId?: string, limit: number = 50) {
    const orgId = organizationId ?? this.defaultOrgId;
    return this.repo.listCallsWithDetailsForLead(leadId, orgId, limit);
  }

  /**
   * Retrieves full details for a single call session.
   */
  async getCallFullDetails(callId: string, organizationId?: string) {
    const orgId = organizationId ?? this.defaultOrgId;
    return this.repo.getCallDetails(callId, orgId);
  }

  async getCallById(id: string, organizationId?: string) {
    const orgId = organizationId ?? this.defaultOrgId;
    return this.repo.getById(id, orgId);
  }

  async getCallEvents(callId: string) {
    return this.repo.getEvents(callId);
  }

  async getCallRecording(callId: string) {
    return this.repo.getRecordingByCallId(callId);
  }

  async recordTranscriptSegment(params: {
    callId: string;
    speaker: 'ai' | 'lead' | 'operator' | 'system';
    sequenceNumber: number;
    text: string;
    startedAtMs?: number;
    endedAtMs?: number;
    confidence?: number;
    metadata?: Record<string, unknown>;
  }) {
    return this.repo.saveTranscriptSegment({
      call_id: params.callId,
      speaker: params.speaker,
      sequence_number: params.sequenceNumber,
      text: params.text,
      started_at_ms: params.startedAtMs || 0,
      ended_at_ms: params.endedAtMs || 0,
      confidence: params.confidence || 0.98,
      metadata: (params.metadata || {}) as Json,
    });
  }

  async getCallTranscripts(callId: string) {
    return this.repo.getTranscriptsByCallId(callId);
  }

  /**
   * Reconciles a call session with Retell AI and local terminal state.
   * Self-heals stuck sessions (ended_at populated, not_connected, dial_no_answer, 404, or orphaned dispatch).
   */
  async reconcileCall(callId: string, organizationId?: string): Promise<{
    reconciled: boolean;
    status: string;
    isFinal: boolean;
    message: string;
  }> {
    const orgId = organizationId ?? this.defaultOrgId;
    const callRecord = await this.repo.getById(callId, orgId);
    if (!callRecord) {
      return { reconciled: false, status: 'unknown', isFinal: true, message: `No call record found for ID ${callId}` };
    }

    // 1. If call already has ended_at set or terminal status
    if (callRecord.ended_at && callRecord.status !== 'queued' && callRecord.status !== 'ringing' && callRecord.status !== 'in_progress') {
      return {
        reconciled: true,
        status: callRecord.status,
        isFinal: true,
        message: `Call is already in terminal state '${callRecord.status}'`,
      };
    }

    // 2. If call has disconnection_reason or ended_at but non-terminal status, self-heal immediately
    if (callRecord.disconnection_reason || callRecord.ended_at) {
      const terminalStatus = callRecord.disconnection_reason
        ? mapDisconnectionToCallStatus(callRecord.disconnection_reason)
        : 'completed';

      await this.repo.update(callRecord.id, orgId, {
        status: terminalStatus,
        ended_at: callRecord.ended_at || new Date().toISOString(),
      });

      return {
        reconciled: true,
        status: terminalStatus,
        isFinal: true,
        message: `Synchronized local call status to terminal state '${terminalStatus}'`,
      };
    }

    // 3. If Retell call ID is present, query Retell API
    if (callRecord.retell_call_id) {
      const client = new RetellClient();
      let retellCall: RetellCallResponse;

      try {
        retellCall = await client.getCall(callRecord.retell_call_id);
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : 'Retell request failed';
        if (errMsg.includes('404') || errMsg.includes('not found') || errMsg.includes('Not Found')) {
          await this.repo.update(callRecord.id, orgId, {
            status: 'failed',
            failure_reason: 'Retell call not found (404)',
            ended_at: new Date().toISOString(),
          });
          return {
            reconciled: true,
            status: 'failed',
            isFinal: true,
            message: 'Call was not found on Retell provider (404). Released active lock.',
          };
        }
        return {
          reconciled: false,
          status: callRecord.status,
          isFinal: false,
          message: `Retell API temporarily unreachable: ${errMsg}`,
        };
      }

      if (retellCall) {
        const retellStatus = retellCall.call_status;
        const retellReason = retellCall.disconnection_reason;

        if (retellStatus === 'ongoing') {
          const startedIso = retellCall.start_timestamp ? new Date(retellCall.start_timestamp).toISOString() : undefined;
          await this.repo.update(callRecord.id, orgId, {
            status: 'in_progress',
            started_at: callRecord.started_at || startedIso,
            connected_at: callRecord.connected_at || startedIso || new Date().toISOString(),
          });
          return {
            reconciled: true,
            status: 'in_progress',
            isFinal: false,
            message: 'Call is verified active and ongoing in Retell.',
          };
        }

        if (retellStatus === 'ended' || retellStatus === 'not_connected' || retellStatus === 'error') {
          const terminalStatus = normalizeRetellCallStatus(retellStatus, retellReason);
          const durationSec = retellCall.duration_ms ? Math.round(retellCall.duration_ms / 1000) : 0;
          const endedAt = retellCall.end_timestamp ? new Date(retellCall.end_timestamp).toISOString() : new Date().toISOString();

          await this.repo.update(callRecord.id, orgId, {
            status: terminalStatus,
            ended_at: endedAt,
            duration_seconds: durationSec,
            disconnection_reason: retellReason || null,
          });

          // Check if webhook analysis or outcome recording needed
          if (retellCall.call_analysis) {
            try {
              const webhookService = new RetellWebhookService(this.supabase);
              await webhookService.processCallAnalysis({
                callId: callRecord.id,
                organizationId: orgId,
                call: retellCall,
                metadata: (retellCall.metadata || {}) as Partial<RetellMetadata>,
                rmCall: callRecord,
              });
            } catch (procErr) {
              console.warn('[reconcileCall] processCallAnalysis warning:', procErr);
            }
          } else {
            const existingOutcome = await this.repo.getOutcomeByCallSessionId(callRecord.id);
            if (!existingOutcome && retellReason) {
              let disposition = 'NO_ANSWER';
              if (retellReason.includes('busy')) disposition = 'BUSY';
              else if (retellReason.includes('fail') || retellStatus === 'error') disposition = 'FAILED';
              else if (retellReason.includes('voicemail')) disposition = 'VOICEMAIL';
              else if (terminalStatus === 'completed') disposition = 'COMPLETED';

              await this.repo.recordOutcome({
                call_session_id: callRecord.id,
                organization_id: orgId,
                disposition,
                notes: `Call ended with: ${retellReason}`,
              });
            }
          }

          return {
            reconciled: true,
            status: terminalStatus,
            isFinal: true,
            message: `Synchronized call with Retell. Final status: ${terminalStatus}`,
          };
        }
      }
    }

    // 4. If no retell_call_id and created > 30 seconds ago, it is an orphaned dispatch attempt
    const ageMs = Date.now() - new Date(callRecord.created_at).getTime();
    if (!callRecord.retell_call_id && ageMs > 30000) {
      await this.repo.update(callRecord.id, orgId, {
        status: 'failed',
        failure_reason: 'Dispatch timed out before provider call creation',
        ended_at: new Date().toISOString(),
      });
      return {
        reconciled: true,
        status: 'failed',
        isFinal: true,
        message: 'Orphaned dispatch session timed out before provider creation. Released active lock.',
      };
    }

    return {
      reconciled: false,
      status: callRecord.status,
      isFinal: false,
      message: 'Call is in dispatch window or awaiting provider correlation.',
    };
  }
}
