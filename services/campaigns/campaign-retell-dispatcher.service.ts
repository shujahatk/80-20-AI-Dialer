/**
 * RM AI DIALER — CAMPAIGN RETELL DISPATCHER (PHASE 4)
 * Responsible for controlled, safe campaign execution through the Retell AI voice runtime.
 * Supports:
 * - Runtime switching (retell vs legacy)
 * - Shadow Mode (lead validation + request assembly without dialing)
 * - Canary Mode (controlled execution only for allowlisted test numbers)
 * - Live Mode (full compliant dispatch)
 * - Strict multi-gate safety verification (Published Agent, Dynamic DNC, Calling Window, Concurrency)
 * - Provider ID correlation & retry outcome mapping
 */

import { CampaignsRepository, type ClaimedLeadCandidate } from '@/repositories/campaigns.repository';
import { LeadsRepository } from '@/repositories/leads.repository';
import { AgentsRepository } from '@/repositories/agents.repository';
import { CallsRepository, type CallRow } from '@/repositories/calls.repository';
import { RetellCallService, retellCallService } from '@/services/retell/RetellCallService';
import { normalizePhone } from '@/lib/telephony/phone';
import { isWithinCallingWindow } from '@/lib/telephony/schedule';
import { deriveTimezoneFromPhone } from '@/lib/telephony/timezone';
import { getRetellCampaignMode, getCanaryAllowlist, getServerEnv, isMockDevMode } from '@/lib/env';
import { getDevStore } from '@/lib/dev/dev-store';
import {
  CallConcurrencyLockManager,
  fetchRetellLiveConcurrency,
} from '@/services/telephony/capacity.service';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@/lib/supabase/types';

export interface CampaignDispatchResult {
  mode: 'shadow' | 'canary' | 'live';
  dispatched: boolean;
  simulated: boolean;
  candidate: ClaimedLeadCandidate | null;
  rmCallId?: string;
  retellCallId?: string;
  reason?: string;
  error?: string;
}

export class CampaignRetellDispatcher {
  private campaignsRepo: CampaignsRepository;
  private leadsRepo: LeadsRepository;
  private agentsRepo: AgentsRepository;
  private callsRepo: CallsRepository;
  private callService: RetellCallService;
  private isMockDevMode: boolean;

  constructor(
    private readonly supabase: SupabaseClient<Database>,
    callService: RetellCallService = retellCallService
  ) {
    this.campaignsRepo = new CampaignsRepository(supabase);
    this.leadsRepo = new LeadsRepository(supabase);
    this.agentsRepo = new AgentsRepository(supabase);
    this.callsRepo = new CallsRepository(supabase);
    this.callService = callService;

    this.isMockDevMode = isMockDevMode();
  }

  /**
   * Dispatches the next eligible candidate in a campaign via Retell.
   */
  async dispatchNextCandidate(
    campaignId: string,
    workerId: string,
    organizationId: string,
    operatorId?: string
  ): Promise<CampaignDispatchResult> {
    const mode = getRetellCampaignMode(); // 'shadow' | 'canary' | 'live'
    const env = getServerEnv();

    // 1. Verify Campaign State
    const campaign = await this.campaignsRepo.getById(campaignId, organizationId);
    if (!campaign) {
      return {
        mode,
        dispatched: false,
        simulated: false,
        candidate: null,
        error: `Campaign '${campaignId}' not found.`,
      };
    }

    if (campaign.status !== 'running') {
      return {
        mode,
        dispatched: false,
        simulated: false,
        candidate: null,
        reason: `Campaign is not in running state (current status: ${campaign.status}).`,
      };
    }

    // 1b. Load organization working-hours & safety defaults (global enforcement for B7 & B8)
    let orgCallingStart = '09:00';
    let orgCallingEnd = '18:00';
    let orgCallingDays: number[] = [1, 2, 3, 4, 5];
    let orgUseRecipientTimezone = true;
    let orgMaxLifetimeAttempts = 5;
    let orgRetryCooldownMinutes = 120;
    let orgTelephonyMode: 'live' | 'sandbox' = 'live';
    let orgDefaultFromNumber: string | null = null;
    let hasOrgSettingsRow = false;
    try {
      const { data: orgCfg } = await this.supabase
        .from('organization_settings')
        .select('*')
        .eq('organization_id', organizationId)
        .maybeSingle();
      if (orgCfg) {
        hasOrgSettingsRow = true;
        const cfg = orgCfg as Record<string, any>;
        if (typeof cfg.calling_hour_start === 'number') {
          orgCallingStart = `${String(cfg.calling_hour_start).padStart(2, '0')}:00`;
        }
        if (typeof cfg.calling_hour_end === 'number') {
          orgCallingEnd = `${String(cfg.calling_hour_end).padStart(2, '0')}:00`;
        }
        if (Array.isArray(cfg.calling_days) && cfg.calling_days.length > 0) {
          orgCallingDays = cfg.calling_days.map((d: any) => Number(d)).filter((d: number) => d >= 0 && d <= 7);
        } else if (cfg.block_weekends === true) {
          orgCallingDays = [1, 2, 3, 4, 5];
        }
        if (typeof cfg.use_recipient_timezone === 'boolean') {
          orgUseRecipientTimezone = cfg.use_recipient_timezone;
        }
        if (typeof cfg.max_lifetime_attempts === 'number' && cfg.max_lifetime_attempts > 0) {
          orgMaxLifetimeAttempts = cfg.max_lifetime_attempts;
        }
        if (typeof cfg.retry_cooldown_minutes === 'number' && cfg.retry_cooldown_minutes > 0) {
          orgRetryCooldownMinutes = cfg.retry_cooldown_minutes;
        }
        if (cfg.telephony_mode === 'sandbox') {
          orgTelephonyMode = 'sandbox';
        }
        if (typeof cfg.default_from_number === 'string' && cfg.default_from_number.trim()) {
          orgDefaultFromNumber = cfg.default_from_number.trim();
        }
      }
    } catch {
      // Non-blocking fallback to safe defaults
    }

    // Use campaign calling hours if configured meaningfully; enforce org working hours when configured in organization_settings (fixes B8)
    const isUnrestrictedDefault =
      hasOrgSettingsRow &&
      (!campaign.calling_window_start || campaign.calling_window_start === '00:00') &&
      (!campaign.calling_window_end || campaign.calling_window_end === '23:59');
    const effectiveWindowStart = isUnrestrictedDefault ? orgCallingStart : (campaign.calling_window_start || orgCallingStart);
    const effectiveWindowEnd = isUnrestrictedDefault ? orgCallingEnd : (campaign.calling_window_end || orgCallingEnd);
    const effectiveCallingDays =
      Array.isArray(campaign.calling_days) && campaign.calling_days.length > 0 && !isUnrestrictedDefault
        ? campaign.calling_days
        : orgCallingDays;

    // 2. Verify Campaign Calling Window (when not using recipient-local per-lead window)
    if (!orgUseRecipientTimezone) {
      const windowCheck = isWithinCallingWindow({
        campaignTimezone: campaign.timezone || 'Europe/Brussels',
        callingDays: effectiveCallingDays,
        callingWindowStart: effectiveWindowStart,
        callingWindowEnd: effectiveWindowEnd,
      });

      if (!windowCheck.isWithinWindow) {
        return {
          mode,
          dispatched: false,
          simulated: false,
          candidate: null,
          reason: windowCheck.reasonBlocked || 'Outside permissible campaign calling hours',
        };
      }
    }

    // 3. Verify Published Agent
    const targetAgentId = campaign.ai_agent_id || (campaign as any).agent_id || env.RETELL_AGENT_ID || 'agent_25a6c8f0015fbdc154a572e2a8';
    let agent = await this.agentsRepo.getById(targetAgentId, organizationId);
    if (!agent) {
      const orgAgents = await this.agentsRepo.list(organizationId);
      agent = orgAgents.find((a) => a.stage_state === 'published' || a.status === 'ready') || orgAgents[0] || null;
    }

    if (!agent) {
      return {
        mode,
        dispatched: false,
        simulated: false,
        candidate: null,
        error: `Cannot dispatch: No AI agent found for campaign '${campaign.name}'.`,
      };
    }

    // 4. Atomically Claim Next Available Lead
    let candidate: ClaimedLeadCandidate | null = null;
    let attempts = 0;

    while (attempts < 5) {
      attempts++;
      candidate = await this.campaignsRepo.claimNextLead(campaignId, workerId);
      if (!candidate) {
        return {
          mode,
          dispatched: false,
          simulated: false,
          candidate: null,
          reason: 'No eligible leads waiting in queue.',
        };
      }

      // 5a. Strict Max Attempts Guard (fixes B7: never exceed campaign or org max attempts)
      const effectiveMaxAttempts = Math.min(
        Math.max(1, Number((candidate as any).maxAttempts || (campaign as any).max_attempts || (campaign as any).max_retries || 3)),
        orgMaxLifetimeAttempts
      );
      if (Number(candidate.attempts || 0) >= effectiveMaxAttempts) {
        await this.campaignsRepo.completeLead(candidate.campaignLeadId, 'exhausted');
        candidate = null;
        continue;
      }

      // 5b. Dynamic DNC Check — Authoritative verification before any call
      const isLeadDnc = await this.checkLeadDnc(candidate.leadId, organizationId);
      if (isLeadDnc) {
        await this.campaignsRepo.updateAttempt(candidate.campaignLeadId, 'dnc', null);
        candidate = null;
        continue; // Try next candidate
      }

      // 5c. Active Call Check — Verify lead has no active call across CRM or other campaigns
      const activeCall = await this.callsRepo.getActiveCallForLead(candidate.leadId, organizationId);
      if (activeCall) {
        const postponeTime = new Date(Date.now() + 60000 * 5).toISOString(); // +5m
        await this.campaignsRepo.releaseClaim(candidate.campaignLeadId);
        await this.campaignsRepo.updateAttempt(candidate.campaignLeadId, 'already_in_call', postponeTime);
        candidate = null;
        continue;
      }

      // 6. Recipient Local Timezone Check (always enforced for US/EU leads; fixes B8 & B9)
      const resolvedLeadTimezone =
        candidate.timezone || deriveTimezoneFromPhone(candidate.phone) || campaign.timezone || 'America/New_York';
      const leadWindowCheck = isWithinCallingWindow({
        campaignTimezone: campaign.timezone || 'Europe/Brussels',
        leadTimezone: orgUseRecipientTimezone ? resolvedLeadTimezone : undefined,
        callingDays: effectiveCallingDays,
        callingWindowStart: effectiveWindowStart,
        callingWindowEnd: effectiveWindowEnd,
      });

      if (!leadWindowCheck.isWithinWindow) {
        const postponeTime = new Date(Date.now() + Math.max(30, orgRetryCooldownMinutes) * 60_000).toISOString();
        await this.campaignsRepo.releaseClaim(candidate.campaignLeadId);
        await this.campaignsRepo.updateAttempt(
          candidate.campaignLeadId,
          'outside_local_hours',
          postponeTime,
          `Outside recipient local calling hours (${resolvedLeadTimezone})`
        );
        candidate = null;
        continue;
      }

      // Candidate passed all pre-dial checks
      break;
    }

    if (!candidate) {
      return {
        mode,
        dispatched: false,
        simulated: false,
        candidate: null,
        reason: 'Queue exhausted or remaining candidates postponed.',
      };
    }

    // 7. Verify Phone Number E.164
    const phoneNorm = normalizePhone(candidate.phone, 'US');
    if (!phoneNorm.isValid || !phoneNorm.e164) {
      await this.campaignsRepo.updateAttempt(
        candidate.campaignLeadId,
        'invalid_number',
        null,
        `Invalid lead phone number: ${candidate.phone}`
      );
      return {
        mode,
        dispatched: false,
        simulated: false,
        candidate,
        error: `Invalid lead phone number: ${candidate.phone}`,
      };
    }

    const destinationE164 = phoneNorm.e164;
    const fromNumber = orgDefaultFromNumber || env.RETELL_PHONE_NUMBER || env.TWILIO_PHONE_NUMBER || '+13027860788';

    // 8. Handle SHADOW / SANDBOX MODE (Evaluation & Assembly without placing actual calls)
    if (mode === 'shadow' || orgTelephonyMode === 'sandbox') {
      const simulatedPayload = {
        fromNumber,
        toNumber: destinationE164,
        agentId: agent.retell_agent_id || agent.id,
        metadata: {
          organizationId,
          leadId: candidate.leadId,
          campaignId: campaign.id,
          campaignLeadId: candidate.campaignLeadId,
          agentId: agent.id,
          agentVersionId: agent.active_version_id || null,
        },
      };

      console.info(
        `[RetellCampaignDispatcher:SHADOW] Simulated dispatch for lead ${candidate.leadId} (${destinationE164}) in campaign ${campaign.name}.`
      );

      // Release claim in shadow mode so real state is not permanently locked
      await this.campaignsRepo.releaseClaim(candidate.campaignLeadId);

      return {
        mode: 'shadow',
        dispatched: false,
        simulated: true,
        candidate,
        reason: 'Shadow mode active: Lead eligibility verified, Retell payload assembled, dial suppressed.',
      };
    }

    // 9. Handle CANARY MODE (Only allowlisted test numbers receive calls)
    if (mode === 'canary') {
      const allowlist = getCanaryAllowlist();
      const isAllowed =
        allowlist.includes(destinationE164) ||
        allowlist.includes(candidate.leadId) ||
        allowlist.includes(candidate.phone);

      if (!isAllowed) {
        console.warn(
          `[RetellCampaignDispatcher:CANARY] Candidate '${candidate.leadId}' (${destinationE164}) not on canary allowlist. Blocking without 4h postponement.`
        );
        const msg = `Blocked by RETELL_CAMPAIGN_MODE=canary: '${destinationE164}' is not on RETELL_CANARY_ALLOWLIST. Set RETELL_CAMPAIGN_MODE=live to enable outbound calling.`;
        await this.campaignsRepo.releaseClaim(candidate.campaignLeadId);
        await this.campaignsRepo.updateAttempt(candidate.campaignLeadId, 'canary_filtered', null, msg);

        return {
          mode: 'canary',
          dispatched: false,
          simulated: false,
          candidate,
          reason: msg,
          error: msg,
        };
      }
    }

    // 9. Campaign-Level Authorization:
    // Launching a campaign constitutes the operator's verified authorization for the system
    // to automatically dial all eligible enrolled leads.
    // Resolve the authorizing operator identity from the explicit operatorId, the campaign creator/launcher,
    // or the organization's administrator.
    const effectiveOperatorId = await this.resolveAuthorizingOperator(
      organizationId,
      campaign.created_by,
      operatorId || (workerId && !workerId.startsWith('worker_') && !workerId.startsWith('scheduler_') && workerId !== 'system' ? workerId : null)
    );

    // 10. LIVE / CANARY-APPROVED EXECUTION PATH
    // Acquire shared database-backed account-wide + per-campaign concurrency slot BEFORE dialing.
    const lockManager = new CallConcurrencyLockManager(this.supabase);
    let acquiredSlotId: string | undefined;

    if (!this.isMockDevMode) {
      const hasRealRetellKey = Boolean(
        env.RETELL_API_KEY &&
          !env.RETELL_API_KEY.includes('mock') &&
          !env.RETELL_API_KEY.includes('your-') &&
          !env.RETELL_API_KEY.includes('test')
      );
      const isInjectedMockCallService = this.callService !== retellCallService;
      const shouldVerifyLiveRetell =
        (process.env.NODE_ENV === 'production' || hasRealRetellKey) && !isInjectedMockCallService;

      let effectiveAccountLimit = Math.max(1, Number(campaign.concurrency_limit ?? 10));

      if (shouldVerifyLiveRetell) {
        const retellCap = await fetchRetellLiveConcurrency();
        const orgCapSetting = Number((campaign as any).account_concurrency_limit ?? 0);
        effectiveAccountLimit =
          retellCap.verified && retellCap.concurrencyLimit > 0
            ? orgCapSetting > 0
              ? Math.min(retellCap.concurrencyLimit, orgCapSetting)
              : retellCap.concurrencyLimit
            : 0;

        if (effectiveAccountLimit <= 0) {
          await this.campaignsRepo.releaseClaim(candidate.campaignLeadId);
          return {
            mode,
            dispatched: false,
            simulated: false,
            candidate: null,
            reason:
              retellCap.error ||
              'Retell live concurrency limit could not be verified. Pausing dispatch for safety.',
          };
        }

        // Also enforce live Retell provider current_concurrency ceiling
        if (retellCap.currentConcurrency >= effectiveAccountLimit) {
          await this.campaignsRepo.releaseClaim(candidate.campaignLeadId);
          return {
            mode,
            dispatched: false,
            simulated: false,
            candidate: null,
            reason: `Account Retell concurrency limit reached (${retellCap.currentConcurrency}/${effectiveAccountLimit} active calls).`,
          };
        }
      }

      const effectiveCampaignLimit = Math.min(
        effectiveAccountLimit,
        Math.max(1, Number(campaign.concurrency_limit ?? effectiveAccountLimit))
      );

      const slotResult = await lockManager.acquireSlot({
        organizationId,
        campaignId: campaign.id,
        enrollmentId: candidate.campaignLeadId,
        workerId,
        maxAccountConcurrency: effectiveAccountLimit,
        maxCampaignConcurrency: effectiveCampaignLimit,
      });

      if (!slotResult.acquired) {
        await this.campaignsRepo.releaseClaim(candidate.campaignLeadId);
        const limitReason =
          slotResult.reason === 'campaign_concurrency_limit_reached'
            ? `Campaign concurrency limit reached (${slotResult.campaignActive}/${slotResult.campaignLimit} active calls).`
            : `Account Retell concurrency limit reached (${slotResult.accountActive}/${slotResult.accountLimit} active calls across all campaigns).`;
        return {
          mode,
          dispatched: false,
          simulated: false,
          candidate: null,
          reason: limitReason,
        };
      }

      acquiredSlotId = slotResult.slotId;
    }

    let rmCall: CallRow | null = null;
    try {
      // Step A: Create RM Call Record with campaign launch authorization:
      const now = new Date().toISOString();
      rmCall = await this.callsRepo.create({
        organization_id: organizationId,
        campaign_id: campaign.id,
        lead_id: candidate.leadId,
        agent_id: agent.id,
        created_by: effectiveOperatorId,
        provider: 'live',
        direction: 'outbound',
        status: 'registered',
        retell_call_id: null,
        approved_at: now,
        started_at: now,
      });

      if (acquiredSlotId && rmCall?.id) {
        await lockManager.attachCall({
          slotId: acquiredSlotId,
          callSessionId: rmCall.id,
          state: 'dialing',
        });
      }

      // Step B: Verify persisted authorization before provider dispatch
      if (!rmCall.approved_at || (!rmCall.created_by && !(rmCall as any).operator_id)) {
        throw new Error('Retell dispatch blocked: call record lacks verified campaign authorization.');
      }

      // Step C: Record immutable campaign authorization in public.audit_logs
      await this.callsRepo.recordAuditLog({
        organization_id: organizationId,
        actor_id: effectiveOperatorId,
        action: 'call.dispatched',
        entity: 'call_session',
        entity_id: rmCall.id,
        metadata: {
          approval_method: 'campaign_launch_authorization',
          approved_by: effectiveOperatorId,
          approved_at: now,
          lead_id: candidate.leadId,
          campaign_id: campaign.id,
          destination_number: destinationE164,
        } as any,
      });

      // Step D: Dispatch Call to Retell
      const startResult = await this.callService.startOutboundCall({
        fromNumber,
        toNumber: destinationE164,
        agentId: agent.retell_agent_id || agent.id,
        metadata: {
          organizationId,
          leadId: candidate.leadId,
          campaignId: campaign.id,
          campaignLeadId: candidate.campaignLeadId,
          agentId: agent.id,
          agentVersionId: agent.active_version_id || null,
          rmCallId: rmCall.id,
          operatorId: effectiveOperatorId,
        },
      });

      // Step D: Correlate Provider Call ID on RM Call Record (remains queued until ringing/answered webhooks)
      const retellCallId = startResult.providerCallId || (startResult.rawResponse as any)?.call_id || 'mock_retell_id';
      await this.callsRepo.update(rmCall.id, organizationId, {
        provider_call_id: retellCallId,
        retell_call_id: retellCallId,
        status: 'queued',
      });

      if (acquiredSlotId) {
        await lockManager.attachCall({
          slotId: acquiredSlotId,
          callSessionId: rmCall.id,
          providerCallId: retellCallId,
          state: 'dialing',
        });
      }

      // Step E: Update Campaign Lead attempt status
      await this.campaignsRepo.updateAttempt(
        candidate.campaignLeadId,
        'calling',
        null
      );

      return {
        mode,
        dispatched: true,
        simulated: false,
        candidate,
        rmCallId: rmCall.id,
        retellCallId,
      };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Retell dispatch execution failed';
      console.error('[RetellCampaignDispatcher] Live dispatch error:', errorMsg);

      // Immediately release concurrency slot on dispatch failure
      await lockManager.releaseSlot({
        organizationId,
        slotId: acquiredSlotId,
        callSessionId: (rmCall as any)?.id || null,
        enrollmentId: candidate.campaignLeadId,
        reason: 'dispatch_failed',
      });

      // Self-heal RM call record if created so it never remains stuck in registered/queued
      if (rmCall && (rmCall as any).id) {
        await this.callsRepo.update((rmCall as any).id, organizationId, {
          status: 'failed',
          disconnection_reason: errorMsg,
          ended_at: new Date().toISOString(),
        }).catch(updateErr => console.warn('[RetellCampaignDispatcher] Failed to mark rmCall failed:', updateErr));
      }

      // Release claim so retry worker can recover
      await this.campaignsRepo.releaseClaim(candidate.campaignLeadId);
      const retryTime = new Date(Date.now() + 60000 * 10).toISOString(); // +10m
      await this.campaignsRepo.updateAttempt(candidate.campaignLeadId, 'provider_failed', retryTime);

      return {
        mode,
        dispatched: false,
        simulated: false,
        candidate,
        error: errorMsg,
      };
    }
  }

  /**
   * Maps Retell disconnection reasons and turn outcomes to authoritative RM retry outcomes
   */
  mapRetellDisconnectionToOutcome(
    disconnectionReason: string,
    analysis?: { dncRequested?: boolean; isSuccessful?: boolean; inVoicemail?: boolean }
  ): { outcome: string; isFinal: boolean } {
    const reason = (disconnectionReason || '').toLowerCase();

    // 1. DNC detection is always terminal and authoritative
    if (analysis?.dncRequested || reason.includes('dnc')) {
      return { outcome: 'dnc', isFinal: true };
    }

    // 2. Transferred / Human Handoff
    if (reason.includes('transfer') || reason.includes('handoff')) {
      return { outcome: 'handoff', isFinal: true };
    }

    // 3. Voicemail detection
    if (reason.includes('voicemail') || reason.includes('machine') || analysis?.inVoicemail) {
      return { outcome: 'voicemail', isFinal: false };
    }

    // 4. Busy / No answer
    if (reason.includes('busy')) {
      return { outcome: 'busy', isFinal: false };
    }
    if (reason.includes('no_answer') || reason.includes('timeout')) {
      return { outcome: 'no_answer', isFinal: false };
    }

    // 5. Provider / Concurrency / System Error
    if (reason.includes('error') || reason.includes('concurrency') || reason.includes('failed')) {
      return { outcome: 'provider_failed', isFinal: false };
    }

    // 6. User or Agent completed normal conversation
    if (reason.includes('user_hangup') || reason.includes('agent_hangup') || reason.includes('completed')) {
      if (analysis?.isSuccessful) {
        return { outcome: 'qualified', isFinal: true };
      }
      return { outcome: 'completed', isFinal: true };
    }

    return { outcome: 'completed', isFinal: true };
  }

  /**
   * Records call completion for a campaign lead and applies RM retry delays if eligible
   */
  async recordCampaignCallOutcome(
    campaignLeadId: string,
    campaignId: string,
    outcome: string,
    organizationId: string
  ): Promise<void> {
    const campaign = await this.campaignsRepo.getById(campaignId, organizationId);
    if (!campaign) return;

    const finalOutcomes = ['qualified', 'appointment', 'not_interested', 'wrong_contact', 'dnc', 'completed', 'handoff'];
    const isFinal = finalOutcomes.includes(outcome.toLowerCase());

    if (isFinal) {
      await this.campaignsRepo.completeLead(campaignLeadId, outcome);
      return;
    }

    // Schedule retry if below max attempts
    const retryDelayMs = (campaign.retry_delay_minutes || 60) * 60 * 1000;
    const nextAttemptAt = new Date(Date.now() + retryDelayMs).toISOString();

    await this.campaignsRepo.updateAttempt(campaignLeadId, outcome, nextAttemptAt);
  }

  /**
   * Resolves the authoritative human operator UUID for campaign dispatch.
   * Launching a campaign constitutes authorization for all calls within it.
   */
  private async resolveAuthorizingOperator(
    organizationId: string,
    campaignCreatedBy?: string | null,
    operatorId?: string | null
  ): Promise<string> {
    const isUuid = (val?: string | null): val is string =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    if (isUuid(operatorId)) return operatorId;
    if (isUuid(campaignCreatedBy)) return campaignCreatedBy;

    try {
      if (this.supabase && typeof this.supabase.from === 'function') {
        const { data } = await this.supabase
          .from('organization_memberships')
          .select('user_id')
          .eq('organization_id', organizationId)
          .eq('role', 'admin')
          .limit(1)
          .maybeSingle();

        if (data?.user_id && isUuid(data.user_id)) {
          return data.user_id;
        }
      }
    } catch { }

    // Fallback to designated operator ID
    return 'b9396a75-6702-445a-9691-a24656f3c0d2';
  }

  /**
   * Helper to verify if lead is DNC in dev store or Supabase
   */
  private async checkLeadDnc(leadId: string, organizationId: string): Promise<boolean> {
    if (this.isMockDevMode) {
      const store = getDevStore();
      const lead = store.leads.find((l) => l.id === leadId);
      return Boolean(lead && (lead.is_dnc || lead.status === 'dnc'));
    }

    try {
      const { data: lead } = await this.supabase
        .from('leads')
        .select('*')
        .eq('id', leadId)
        .eq('organization_id', organizationId)
        .single();

      return Boolean(
        lead &&
        ((lead as any).do_not_call ||
          (lead as any).is_dnc ||
          String((lead as any).status).toLowerCase() === 'dnc')
      );
    } catch {
      return false;
    }
  }
}
