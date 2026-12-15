import {
  CampaignsRepository,
  type CampaignRow,
  type CampaignInsert,
  type CampaignUpdate,
  type CampaignProgressMetrics,
  type CampaignLeadMembership,
  type ClaimedLeadCandidate,
  unpackCampaignInstructions,
  packCampaignInstructions,
} from '@/repositories/campaigns.repository';
import { LeadsRepository } from '@/repositories/leads.repository';
import { AgentsRepository } from '@/repositories/agents.repository';
import {
  campaignCreateSchema,
  campaignUpdateSchema,
  type CampaignCreateInput,
  type CampaignUpdateInput,
  type CampaignStatusType,
} from '@/lib/validation';
import { evaluateCallEligibility } from '@/lib/telephony/calling-eligibility';
import { loadOrgCallingPolicy } from '@/services/telephony/org-calling-policy';
import { getClientEnv, getServerEnv, isMockDevMode } from '@/lib/env';
import { getDevStore } from '@/lib/dev/dev-store';
import { CampaignRetellDispatcher, type CampaignDispatchResult } from './campaign-retell-dispatcher.service';
import { fetchRetellLiveConcurrency } from '@/services/telephony/capacity.service';
import type { Campaign, CampaignStatus } from '@/types';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@/lib/supabase/types';

export interface CampaignEnrollmentResult {
  added: number;
  skipped: number;
  dncProtected: number;
  invalid: number;
  alreadyAdded: number;
  skippedCapacity: number;
  totalProcessed: number;
}

export interface HydratedCampaignDetails extends Campaign {
  callingDays: number[];
  callingWindowStart: string;
  callingWindowEnd: string;
  maxAttemptsPerLead: number;
  retryDelayMinutes: number;
  concurrencyLimit: number;
  dailyAttemptLimit: number;
  startDate: string | null;
  endDate: string | null;
  startedAt: string | null;
  completedAt: string | null;
  metrics: CampaignProgressMetrics;
}

/**
 * Authoritative Campaign State Machine Transitions.
 */
const VALID_TRANSITIONS: Record<CampaignStatusType, CampaignStatusType[]> = {
  draft: ['ready', 'running', 'scheduled', 'paused', 'archived', 'cancelled', 'failed'],
  ready: ['running', 'paused', 'archived', 'completed', 'cancelled', 'failed'],
  scheduled: ['ready', 'running', 'cancelled', 'archived', 'failed'],
  running: ['ready', 'paused', 'completed', 'cancelled', 'archived', 'failed'],
  paused: ['ready', 'running', 'completed', 'cancelled', 'archived', 'failed'],
  completed: ['archived'],
  cancelled: ['archived'],
  failed: ['draft', 'ready', 'running', 'archived'],
  archived: ['ready', 'draft'],
};

function toDbCampaignStatus(status: CampaignStatusType): string {
  return status;
}

export class CampaignsService {
  private repo: CampaignsRepository;
  private leadsRepo: LeadsRepository;
  private agentsRepo: AgentsRepository;
  private retellDispatcher: CampaignRetellDispatcher;
  private defaultOrgId: string;
  private isMockDevMode: boolean;

  constructor(private readonly supabase: SupabaseClient<Database>) {
    this.repo = new CampaignsRepository(supabase);
    this.leadsRepo = new LeadsRepository(supabase);
    this.agentsRepo = new AgentsRepository(supabase);
    this.retellDispatcher = new CampaignRetellDispatcher(supabase);
    const env = getClientEnv();
    this.defaultOrgId = env.NEXT_PUBLIC_DEFAULT_ORG_ID;
    this.isMockDevMode = isMockDevMode();
  }

  private toDomain(row: CampaignRow, progress?: CampaignProgressMetrics): Campaign {
    const metrics = progress || {
      totalLeads: 0,
      attempted: 0,
      remaining: 0,
      connected: 0,
      qualified: 0,
      appointments: 0,
      callbacks: 0,
      dnc: 0,
      failed: 0,
      completed: 0,
      progressPercent: 0,
    };

    const pickupRate = metrics.attempted > 0 ? (metrics.connected / metrics.attempted) * 100 : 0;
    const qualifiedRate = metrics.connected > 0 ? (metrics.qualified / metrics.connected) * 100 : 0;
    const conversionRate = metrics.connected > 0 ? (metrics.appointments / metrics.connected) * 100 : 0;

    let winStart = row.calling_window_start ?? '00:00';
    let winEnd = row.calling_window_end ?? '23:59';
    let tz = row.timezone ?? 'UTC';
    let days = row.calling_days ?? [0, 1, 2, 3, 4, 5, 6];
    if (row.schedule_window) {
      try {
        const parsed = JSON.parse(row.schedule_window);
        const w = parsed.window || parsed;
        if (w.start) winStart = w.start;
        if (w.end) winEnd = w.end;
        if (w.timezone) tz = w.timezone;
        if (w.days) days = w.days;
      } catch {
        // Plain string
      }
    }

    let maxAttempts = row.max_attempts_per_lead ?? 3;
    let maxRetries = typeof (row as any).max_retries === 'number' ? (row as any).max_retries : Math.max(0, maxAttempts - 1);
    let autoRetryEnabled = (row as any).auto_retry_enabled !== false;
    let retryDelay = row.retry_delay_minutes ?? 60;
    let concurrency = row.concurrency_limit ?? 10;
    if (row.retry_policy) {
      try {
        const parsed = JSON.parse(row.retry_policy);
        if (typeof parsed.maxRetries === 'number') maxRetries = parsed.maxRetries;
        if (typeof parsed.autoRetryEnabled === 'boolean') autoRetryEnabled = parsed.autoRetryEnabled;
        if (parsed.maxAttempts) maxAttempts = parsed.maxAttempts;
        if (parsed.retryDelayMinutes) retryDelay = parsed.retryDelayMinutes;
        if (parsed.concurrencyLimit) concurrency = parsed.concurrencyLimit;
      } catch {
        // Plain string
      }
    }
    const effectiveMaxAttempts = autoRetryEnabled ? 1 + maxRetries : 1;

    return {
      id: row.id,
      name: row.name,
      description: row.description ?? '',
      campaignType: ((row as any).campaign_type || 'calling') as any,
      status: row.status as CampaignStatus,
      emailCampaignStatus: (row as any).email_campaign_status || 'idle',
      emailTemplateId: (row as any).email_template_id ?? null,
      emailSenderName: (row as any).email_sender_name ?? null,
      emailSenderAddress: (row as any).email_sender_address ?? null,
      emailReplyTo: (row as any).email_reply_to ?? null,
      automationRules: ((row as any).automation_rules as Record<string, any>) ?? null,
      createdAt: row.created_at ?? null,
      createdBy: row.created_by ?? null,
      leadCount: metrics.totalLeads,
      completedLeads: metrics.completed,
      attemptedLeads: metrics.attempted,
      remainingLeads: metrics.remaining,
      connectedLeads: metrics.connected,
      qualifiedLeads: metrics.qualified,
      failedLeads: metrics.failed,
      emailsQueued: metrics.emailsQueued ?? 0,
      emailsSent: metrics.emailsSent ?? 0,
      emailsDelivered: metrics.emailsDelivered ?? 0,
      emailsOpened: metrics.emailsOpened ?? 0,
      emailsClicked: metrics.emailsClicked ?? 0,
      emailsBounced: metrics.emailsBounced ?? 0,
      emailsFailed: metrics.emailsFailed ?? 0,
      emailsSuppressed: metrics.emailsSuppressed ?? 0,
      progressPercent: metrics.progressPercent,
      agentId: row.agent_id ?? row.ai_agent_id ?? 'ag_rachel',
      agentName: 'Astra (Autonomous Telephony Voice)',
      voiceModel: 'RM Voice Engine v2',
      concurrentLines: concurrency,
      maxConcurrentLines: concurrency * 2,
      pacingMultiplier: 1.5,
      scheduleWindow: `${winStart} - ${winEnd} ${tz.split('/')[1]?.replace(/_/g, ' ') ?? tz}`,
      retryRule: `${retryDelay}m retry delay, max ${maxAttempts} attempts`,
      stats: {
        connectedPickups: metrics.connected,
        pickupRate: Math.round(pickupRate * 10) / 10,
        aiQualified: metrics.qualified,
        qualifiedRate: Math.round(qualifiedRate * 10) / 10,
        bookedAppointments: metrics.appointments,
        conversionRate: Math.round(conversionRate * 10) / 10,
      },
      callingDays: days,
      callingWindowStart: winStart,
      callingWindowEnd: winEnd,
      timezone: tz,
      maxAttempts: effectiveMaxAttempts,
      maxRetries,
      autoRetryEnabled,
      retryDelayMinutes: retryDelay,
      answeredNoDetailsEmailEnabled: (row as any).answered_no_details_email_enabled !== false,
      answeredNoDetailsTemplateId: (row as any).answered_no_details_template_id ?? null,
      answeredNoDetailsSubject: (row as any).answered_no_details_subject ?? null,
      startDate: row.start_date ?? (row as any).scheduled_at ?? null,
      endDate: row.end_date ?? null,
      scheduledAt: (row as any).scheduled_at ?? row.start_date ?? null,
      startedAt: row.started_at ?? (row as any).startedAt ?? null,
      completedAt: row.completed_at ?? (row as any).completedAt ?? null,
      desiredOutcome:
        (row as any).desiredOutcome ??
        unpackCampaignInstructions(row.email_instructions).desiredOutcome ??
        null,
      detailedMetrics: metrics,
      emailFollowupEnabled: Boolean(row.email_followup_enabled),
      emailSubject: unpackCampaignInstructions(row.email_instructions).emailSubject ?? null,
      emailBody: unpackCampaignInstructions(row.email_instructions).emailBody ?? null,
      companySignature: unpackCampaignInstructions(row.email_instructions).companySignature ?? null,
      attachments: unpackCampaignInstructions(row.email_instructions).attachments ?? [],
      qualificationCriteria: unpackCampaignInstructions(row.email_instructions).qualificationCriteria ?? null,
      requiredCommercialInfo: unpackCampaignInstructions(row.email_instructions).requiredCommercialInfo ?? [],
      emailInstructions: unpackCampaignInstructions(row.email_instructions).instructions ?? row.email_instructions ?? null,
      emailLawfulBasis: row.email_lawful_basis ?? null,
      emailLawfulBasisNote: row.email_lawful_basis_note ?? null,
      outcomeTemplates: unpackCampaignInstructions(row.email_instructions).outcomeTemplates ?? null,
    };
  }

  // =========================================================================
  // CAMPAIGN CRUD & QUERIES
  // =========================================================================

  async getCampaigns(
    organizationId?: string,
    options: {
      status?: string;
      campaignType?: string;
      search?: string;
      dateFrom?: string;
      dateTo?: string;
      sortBy?: 'created_at' | 'name' | 'status';
      sortOrder?: 'asc' | 'desc';
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<{ campaigns: Campaign[]; totalCount: number; counts?: { archived: number; active: number } }> {
    const orgId = organizationId ?? this.defaultOrgId;
    const [{ campaigns: rows, totalCount }, counts] = await Promise.all([
      this.repo.list(orgId, options),
      this.repo.getStatusCounts(orgId).catch(() => undefined),
    ]);

    const progressMap = await this.repo.getProgressBatch(
      rows.map((r) => r.id),
      orgId
    );

    const domains = rows.map((row) =>
      this.toDomain(row, progressMap[row.id] ?? {
        totalLeads: 0,
        attempted: 0,
        remaining: 0,
        connected: 0,
        qualified: 0,
        appointments: 0,
        callbacks: 0,
        dnc: 0,
        failed: 0,
        completed: 0,
        progressPercent: 0,
        unqualified: 0,
        pendingRetries: 0,
        emailsSent: 0,
        emailsDelivered: 0,
        emailsBounced: 0,
      })
    );

    return { campaigns: domains, totalCount, counts };
  }

  async getCampaignById(id: string, organizationId?: string): Promise<HydratedCampaignDetails | null> {
    const orgId = organizationId ?? this.defaultOrgId;
    const row = await this.repo.getById(id, orgId);
    if (!row) return null;

    const progress = await this.repo.getProgress(id);
    const domain = this.toDomain(row, progress);

    return {
      ...domain,
      callingDays: row.calling_days || [1, 2, 3, 4, 5],
      callingWindowStart: row.calling_window_start,
      callingWindowEnd: row.calling_window_end,
      maxAttemptsPerLead: row.max_attempts_per_lead,
      retryDelayMinutes: row.retry_delay_minutes,
      concurrencyLimit: row.concurrency_limit,
      dailyAttemptLimit: row.daily_attempt_limit,
      startDate: row.start_date,
      endDate: row.end_date,
      startedAt: row.started_at || null,
      completedAt: row.completed_at || null,
      metrics: progress,
    };
  }

  /**
   * Asserts that an AI Agent is published and eligible for assignment to campaigns (STEP 29)
   */
  async assertAgentEligibleForCampaign(agentId: string, organizationId?: string): Promise<void> {
    const orgId = organizationId ?? this.defaultOrgId;
    const agent = await this.agentsRepo.getById(agentId, orgId);
    if (!agent) {
      throw new Error(`AI Agent '${agentId}' not found.`);
    }

    if (agent.stage_state !== 'published') {
      throw new Error(
        `Cannot assign AI Agent "${agent.name}": Only published agents can be assigned to campaigns (Current status: ${agent.stage_state}). Please complete training, simulations, and publishing in Agent Studio first.`
      );
    }
  }

  async createCampaign(input: CampaignCreateInput, organizationId?: string, actorId?: string): Promise<Campaign> {
    const validated = campaignCreateSchema.parse(input);
    const orgId = organizationId ?? this.defaultOrgId;

    if (validated.aiAgentId) {
      await this.assertAgentEligibleForCampaign(validated.aiAgentId, orgId);
    }

    // Enforce campaign concurrency <= live verified Retell account concurrency limit
    let effectiveConcurrencyLimit = validated.concurrencyLimit;
    if ((validated.campaignType || 'calling') !== 'email' && effectiveConcurrencyLimit) {
      try {
        const retellCap = await fetchRetellLiveConcurrency();
        if (retellCap.verified && retellCap.concurrencyLimit > 0 && effectiveConcurrencyLimit > retellCap.concurrencyLimit) {
          throw new Error(
            `Campaign concurrency (${effectiveConcurrencyLimit}) exceeds the verified Retell account limit (${retellCap.concurrencyLimit}). Please select a value up to ${retellCap.concurrencyLimit}.`
          );
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('exceeds the verified Retell account limit')) {
          throw err;
        }
      }
    }

    const campaignInsert: CampaignInsert = {
      organization_id: orgId,
      name: validated.name,
      description: validated.description,
      campaign_type: validated.campaignType || 'calling',
      status: validated.status,
      ai_agent_id: validated.campaignType === 'email' ? null : validated.aiAgentId || null,
      email_template_id: validated.emailTemplateId || null,
      email_sender_name: validated.emailSenderName || null,
      email_sender_address: validated.emailSenderAddress || null,
      email_reply_to: validated.emailReplyTo || null,
      automation_rules: validated.automationRules || {},
      timezone: validated.timezone,
      calling_days: validated.callingDays,
      start_date: validated.startDate || null,
      end_date: validated.endDate || null,
      calling_window_start: validated.callingWindowStart,
      calling_window_end: validated.callingWindowEnd,
      max_attempts_per_lead: validated.maxAttemptsPerLead,
      retry_delay_minutes: validated.retryDelayMinutes,
      concurrency_limit: validated.concurrencyLimit,
      daily_attempt_limit: validated.dailyAttemptLimit,
      created_by: actorId || null,
      email_followup_enabled: Boolean(validated.emailFollowupEnabled),
      email_lawful_basis: validated.emailLawfulBasis || 'legitimate_interest_documented',
      email_lawful_basis_note: validated.emailLawfulBasisNote || 'B2B commercial discussion',
      email_instructions: packCampaignInstructions(validated as any),
      ...(validated.scheduledAt ? { scheduledAt: validated.scheduledAt } : {}),
      ...(validated.desiredOutcome ? { desiredOutcome: validated.desiredOutcome } : {}),
    } as CampaignInsert;

    const row = await this.repo.create(campaignInsert);

    await this.logEvent(row.id, orgId, 'campaign.created', { name: row.name }, actorId);
    await this.logAudit(orgId, actorId, 'campaign.created', 'campaign', row.id, { name: row.name });

    return this.toDomain(row);
  }

  async updateCampaign(
    id: string,
    input: CampaignUpdateInput,
    organizationId?: string,
    actorId?: string
  ): Promise<Campaign> {
    const validated = campaignUpdateSchema.parse(input);
    const orgId = organizationId ?? this.defaultOrgId;

    const existing = await this.repo.getById(id, orgId);
    if (!existing) throw new Error('Campaign not found');

    if (validated.aiAgentId && validated.aiAgentId !== existing.ai_agent_id) {
      await this.assertAgentEligibleForCampaign(validated.aiAgentId, orgId);
    }

    // State machine editing constraints (STEP 5)
    if (existing.status === 'completed' || existing.status === 'cancelled') {
      throw new Error(`Cannot modify campaign in terminal status "${existing.status}".`);
    }

    if (existing.status === 'running') {
      // Disallow changing structural rules while campaign is actively dialing
      if (
        validated.maxAttemptsPerLead !== undefined &&
        validated.maxAttemptsPerLead !== existing.max_attempts_per_lead
      ) {
        throw new Error('Cannot change maximum attempts while campaign is running. Pause campaign first.');
      }
      if (validated.aiAgentId !== undefined && validated.aiAgentId !== existing.ai_agent_id) {
        throw new Error('Cannot switch AI agent while campaign is running. Pause campaign first.');
      }
    }

    if (validated.concurrencyLimit !== undefined && validated.concurrencyLimit > 0) {
      const retellCap = await fetchRetellLiveConcurrency().catch(() => null);
      if (retellCap?.verified && retellCap.concurrencyLimit > 0 && validated.concurrencyLimit > retellCap.concurrencyLimit) {
        throw new Error(
          `Campaign concurrency (${validated.concurrencyLimit}) exceeds the verified Retell account limit (${retellCap.concurrencyLimit}).`
        );
      }
    }

    const row = await this.repo.update(id, orgId, validated as CampaignUpdate);

    await this.logEvent(id, orgId, 'campaign.updated', { changedFields: Object.keys(validated) }, actorId);
    await this.logAudit(orgId, actorId, 'campaign.updated', 'campaign', id, { changedFields: Object.keys(validated) });

    const progress = await this.repo.getProgress(id);
    return this.toDomain(row, progress);
  }

  // =========================================================================
  // STATE MACHINE TRANSITIONS (STEP 8, 9, 10)
  // =========================================================================

  async transitionState(
    id: string,
    targetStatus: CampaignStatusType,
    organizationId?: string,
    actorId?: string
  ): Promise<Campaign> {
    const orgId = organizationId ?? this.defaultOrgId;
    const campaign = await this.repo.getById(id, orgId);
    if (!campaign) throw new Error('Campaign not found');

    const currentStatus = campaign.status as CampaignStatusType;

    // Check valid transitions
    const allowed = VALID_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(targetStatus)) {
      throw new Error(
        `Invalid state transition: Cannot change campaign from "${currentStatus}" to "${targetStatus}". Permitted transitions: [${allowed.join(', ')}]`
      );
    }

    const timestamps: { started_at?: string; completed_at?: string } = {};

    // Starting requirements (STEP 9)
    if (targetStatus === 'running' || targetStatus === 'scheduled') {
      if (campaign.ai_agent_id) {
        await this.assertAgentEligibleForCampaign(campaign.ai_agent_id, orgId);
      }
    }

    if (targetStatus === 'running') {
      // Multiple campaigns are permitted to run concurrently and share the database-backed
      // account-wide Retell concurrency pool enforced by acquire_call_concurrency_slot().
      const progress = await this.repo.getProgress(id);
      if (progress.totalLeads === 0) {
        throw new Error('Cannot start campaign: No leads have been enrolled. Please assign leads first.');
      }
      if (progress.remaining === 0) {
        throw new Error('Cannot start campaign: All enrolled leads have already completed dialing attempts.');
      }
      if (!campaign.started_at) {
        timestamps.started_at = new Date().toISOString();
      }
    }

    if (targetStatus === 'completed') {
      timestamps.completed_at = new Date().toISOString();
    }

    const dbStatus = toDbCampaignStatus(targetStatus);
    const updated = await this.repo.setStatus(id, orgId, dbStatus, timestamps);

    await this.logEvent(id, orgId, `campaign.${targetStatus}`, { fromStatus: currentStatus }, actorId);
    await this.logAudit(orgId, actorId, `campaign.${targetStatus}`, 'campaign', id, { fromStatus: currentStatus });

    const progress = await this.repo.getProgress(id);
    return this.toDomain(updated, progress);
  }

  async startCampaign(id: string, organizationId?: string, actorId?: string): Promise<Campaign> {
    return this.transitionState(id, 'running', organizationId, actorId);
  }

  async scheduleCampaign(
    id: string,
    scheduledAt: string,
    organizationId?: string,
    actorId?: string
  ): Promise<Campaign> {
    const orgId = organizationId ?? this.defaultOrgId;
    await this.repo.update(id, orgId, {
      scheduledAt,
      startDate: scheduledAt,
      ...(actorId ? { created_by: actorId } : {}),
    } as any);
    return this.transitionState(id, 'scheduled', orgId, actorId);
  }

  async pauseCampaign(id: string, organizationId?: string, actorId?: string): Promise<Campaign> {
    return this.transitionState(id, 'paused', organizationId, actorId);
  }

  async resumeCampaign(id: string, organizationId?: string, actorId?: string): Promise<Campaign> {
    return this.transitionState(id, 'running', organizationId, actorId);
  }

  async completeCampaign(id: string, organizationId?: string, actorId?: string): Promise<Campaign> {
    return this.transitionState(id, 'completed', organizationId, actorId);
  }

  async cancelCampaign(id: string, organizationId?: string, actorId?: string): Promise<Campaign> {
    const orgId = organizationId ?? this.defaultOrgId;
    const transitioned = await this.transitionState(id, 'cancelled', orgId, actorId);
    try {
      await this.supabase
        .from('campaign_enrollments')
        .update({
          next_attempt_at: null,
          retry_status: 'cancelled',
          updated_at: new Date().toISOString(),
        } as any)
        .eq('campaign_id', id)
        .eq('state', 'queued');
    } catch {
      // Non-blocking cleanup
    }
    return transitioned;
  }

  async archiveCampaign(id: string, organizationId?: string, actorId?: string): Promise<Campaign> {
    const orgId = organizationId ?? this.defaultOrgId;
    // Check active calls before archiving
    const { hasActiveCalls, callId } = await this.repo.checkActiveCalls(id, orgId);
    if (hasActiveCalls) {
      const err = new Error(`Cannot archive campaign while an active call is in progress (Call ID: ${callId}). Please wait for all calls to finish.`);
      (err as any).statusCode = 409;
      throw err;
    }

    // Cancel pending dispatches, callbacks, and unsent queued emails
    await this.repo.cancelPendingWork(id, orgId);

    // Transition state to 'archived'
    return this.transitionState(id, 'archived', orgId, actorId);
  }

  async restoreCampaign(
    id: string,
    targetStatus: 'ready' | 'draft' = 'draft',
    organizationId?: string,
    actorId?: string
  ): Promise<Campaign> {
    const orgId = organizationId ?? this.defaultOrgId;
    const existing = await this.repo.getById(id, orgId);
    if (!existing) {
      const err = new Error(`Campaign ${id} not found.`);
      (err as any).statusCode = 404;
      throw err;
    }

    if (existing.status !== 'archived') {
      const err = new Error(`Campaign "${existing.name}" is not archived (current status: ${existing.status}).`);
      (err as any).statusCode = 400;
      throw err;
    }

    // Attempt RPC restore if available
    try {
      const { data, error } = await (this.supabase.rpc as any)('restore_archived_campaign', {
        p_campaign_id: id,
        p_org_id: orgId,
        p_target_status: targetStatus,
      });
      if (!error && data) {
        const updated = await this.getCampaignById(id, orgId);
        if (updated) return updated;
      }
    } catch {
      // Fall back to transitionState
    }

    return this.transitionState(id, targetStatus, orgId, actorId);
  }

  async deleteCampaign(
    id: string,
    organizationId: string,
    actorId?: string,
    options: { permanent?: boolean } = { permanent: true }
  ): Promise<{
    success: boolean;
    message: string;
    details: {
      action: 'deleted_permanently' | 'archived';
      campaignId: string;
      campaignName: string;
      cancelledEnrollments: number;
      cancelledCallbacks: number;
      cancelledEmailJobs: number;
      cancelledEmailMessages: number;
      retainedCalls: boolean;
      retainedLeads: boolean;
      retainedAuditLogs: boolean;
    };
  }> {
    const orgId = organizationId || this.defaultOrgId;
    const existing = await this.repo.getById(id, orgId);
    if (!existing) {
      const err = new Error(`Campaign ${id} not found in organization ${orgId}.`);
      (err as any).statusCode = 404;
      throw err;
    }

    // 1. SAFEGUARD: Active call check
    const { hasActiveCalls, callId } = await this.repo.checkActiveCalls(id, orgId);
    if (hasActiveCalls) {
      const err = new Error(
        `Cannot delete campaign "${existing.name}" while an active call is in progress (Call ID: ${callId}). Please wait for all calls to finish.`
      );
      (err as any).statusCode = 409;
      throw err;
    }

    // 2. Try atomic database RPC first
    try {
      const { data, error } = await (this.supabase.rpc as any)('delete_campaign_with_safeguards', {
        p_campaign_id: id,
        p_org_id: orgId,
        p_permanent: Boolean(options.permanent),
      });

      if (!error && data) {
        return {
          success: true,
          message: options.permanent
            ? `Campaign "${existing.name}" permanently deleted with full audit retention.`
            : `Campaign "${existing.name}" archived successfully.`,
          details: {
            action: (data as any).action || (options.permanent ? 'deleted_permanently' : 'archived'),
            campaignId: id,
            campaignName: existing.name,
            cancelledEnrollments: (data as any).cancelled_enrollments ?? 0,
            cancelledCallbacks: (data as any).cancelled_callbacks ?? 0,
            cancelledEmailJobs: (data as any).cancelled_email_jobs ?? 0,
            cancelledEmailMessages: (data as any).cancelled_email_messages ?? 0,
            retainedCalls: true,
            retainedLeads: true,
            retainedAuditLogs: true,
          },
        };
      }
      if (error) {
        if (error.message?.includes('Cannot delete campaign while active call')) {
          const err = new Error(error.message);
          (err as any).statusCode = 409;
          throw err;
        }
        console.error('[CampaignsService.deleteCampaign] RPC error, falling back:', error.message);
      }
    } catch (rpcErr: any) {
      if (rpcErr?.statusCode === 409 || rpcErr?.message?.includes('Cannot delete campaign while active call')) {
        const err = new Error(rpcErr.message);
        (err as any).statusCode = 409;
        throw err;
      }
    }

    // 3. Fallback direct execution with safeguards
    const cancelStats = await this.repo.cancelPendingWork(id, orgId);

    // Delete enrollments specific to this campaign
    await this.supabase.from('campaign_enrollments').delete().eq('campaign_id', id);

    if (options.permanent) {
      await this.repo.delete(id, orgId);
      const stillExists = await this.repo.getById(id, orgId);
      if (stillExists) {
        const err = new Error(`Failed to delete campaign "${existing.name}" from database.`);
        (err as any).statusCode = 500;
        throw err;
      }
    } else {
      await this.repo.setStatus(id, orgId, 'archived');
    }

    return {
      success: true,
      message: options.permanent
        ? `Campaign "${existing.name}" permanently deleted with full audit retention.`
        : `Campaign "${existing.name}" archived successfully.`,
      details: {
        action: options.permanent ? 'deleted_permanently' : 'archived',
        campaignId: id,
        campaignName: existing.name,
        cancelledEnrollments: cancelStats.cancelledEnrollments,
        cancelledCallbacks: cancelStats.cancelledCallbacks,
        cancelledEmailJobs: cancelStats.cancelledEmailJobs,
        cancelledEmailMessages: cancelStats.cancelledEmailMessages,
        retainedCalls: true,
        retainedLeads: true,
        retainedAuditLogs: true,
      },
    };
  }

  async bulkCampaignAction(
    input: {
      action: 'archive' | 'restore' | 'delete';
      campaignIds: string[];
      permanent?: boolean;
    },
    organizationId: string,
    actorId?: string
  ): Promise<{
    succeeded: Array<{
      id: string;
      name: string;
      action: string;
      cancelledEnrollments: number;
      cancelledCallbacks: number;
      cancelledEmailJobs: number;
      cancelledEmailMessages: number;
    }>;
    blocked: Array<{ id: string; name: string; reason: string; callId?: string }>;
    summary: {
      requested: number;
      succeededCount: number;
      blockedCount: number;
      action: string;
    };
  }> {
    const orgId = organizationId || this.defaultOrgId;
    const uniqueIds = Array.from(new Set(input.campaignIds));

    const succeeded: Array<{
      id: string;
      name: string;
      action: string;
      cancelledEnrollments: number;
      cancelledCallbacks: number;
      cancelledEmailJobs: number;
      cancelledEmailMessages: number;
    }> = [];
    const blocked: Array<{ id: string; name: string; reason: string; callId?: string }> = [];

    for (const id of uniqueIds) {
      try {
        if (input.action === 'restore') {
          const restored = await this.restoreCampaign(id, 'draft', orgId, actorId);
          succeeded.push({
            id,
            name: restored.name,
            action: 'restored',
            cancelledEnrollments: 0,
            cancelledCallbacks: 0,
            cancelledEmailJobs: 0,
            cancelledEmailMessages: 0,
          });
        } else {
          const permanent = input.action === 'delete' && Boolean(input.permanent);
          const res = await this.deleteCampaign(id, orgId, actorId, { permanent });
          succeeded.push({
            id,
            name: res.details.campaignName,
            action: res.details.action,
            cancelledEnrollments: res.details.cancelledEnrollments,
            cancelledCallbacks: res.details.cancelledCallbacks,
            cancelledEmailJobs: res.details.cancelledEmailJobs,
            cancelledEmailMessages: res.details.cancelledEmailMessages,
          });
        }
      } catch (err: any) {
        const msg = err?.message || 'Operation blocked';
        const match = msg.match(/Call ID:\s*([0-9a-f-]{36})/i);
        const nameMatch = msg.match(/Campaign\s+"([^"]+)"/i);
        blocked.push({
          id,
          name: nameMatch ? nameMatch[1] : id,
          reason: msg,
          callId: match ? match[1] : undefined,
        });
      }
    }

    await this.logAudit(orgId, actorId, `campaign.bulk_${input.action}`, 'campaigns', null, {
      requested: uniqueIds.length,
      succeededCount: succeeded.length,
      blockedCount: blocked.length,
      permanent: Boolean(input.permanent),
    });

    return {
      succeeded,
      blocked,
      summary: {
        requested: uniqueIds.length,
        succeededCount: succeeded.length,
        blockedCount: blocked.length,
        action: input.action,
      },
    };
  }

  // =========================================================================
  // LEAD ELIGIBILITY & ENROLLMENT (STEP 6, 7, 19, 20)
  // =========================================================================

  /**
   * Asserts whether a lead is strictly eligible for campaign assignment.
   * Throws friendly user-facing error on any violation.
   */
  async assertLeadEligibleForCampaign(
    leadId: string,
    campaignId: string,
    organizationId?: string
  ): Promise<{ eligible: boolean; reason?: string }> {
    const orgId = organizationId ?? this.defaultOrgId;

    if (this.isMockDevMode) {
      const store = getDevStore();
      const lead = store.leads.find((l) => l.id === leadId);
      if (!lead || lead.organization_id !== orgId) {
        throw new Error('Lead not found or organization access denied');
      }
      if (lead.is_archived) {
        throw new Error(`Cannot assign "${lead.full_name}": Lead is archived.`);
      }
      if (lead.is_dnc || lead.status === 'dnc') {
        throw new Error(`Cannot assign "${lead.full_name}": Lead is protected on Do-Not-Call (DNC) list.`);
      }
      if (!lead.phone || lead.phone.trim().length < 7) {
        throw new Error(`Cannot assign "${lead.full_name}": Invalid telephone number.`);
      }

      const alreadyEnrolled = store.campaignLeads.some(
        (cl) => cl.campaign_id === campaignId && cl.lead_id === leadId
      );
      if (alreadyEnrolled) {
        throw new Error(`Lead "${lead.full_name}" is already assigned to this campaign.`);
      }

      return { eligible: true };
    }

    const lead = await this.leadsRepo.getById(leadId, orgId);
    if (!lead) {
      throw new Error('Lead not found or organization access denied');
    }
    const leadName = lead.name || lead.full_name || 'Contact';
    if (lead.deleted_at || lead.is_archived) {
      throw new Error(`Cannot assign "${leadName}": Lead is archived.`);
    }
    if (lead.do_not_call || lead.is_dnc || String(lead.status).toUpperCase() === 'DNC') {
      throw new Error(`Cannot assign "${leadName}": Lead is protected on Do-Not-Call (DNC) list.`);
    }
    if (!lead.phone || lead.phone.trim().length < 7) {
      throw new Error(`Cannot assign "${leadName}": Invalid telephone number.`);
    }

    const { data: existing } = await this.supabase
      .from('campaign_enrollments')
      .select('id')
      .eq('campaign_id', campaignId)
      .eq('lead_id', leadId)
      .maybeSingle();

    if (existing) {
      throw new Error(`Lead "${leadName}" is already assigned to this campaign.`);
    }

    return { eligible: true };
  }

  /**
   * Bulk enrolls leads into a campaign with comprehensive validation and DNC protection.
   */
  async enrollLeads(
    campaignId: string,
    leadIds: string[],
    organizationId?: string,
    actorId?: string
  ): Promise<CampaignEnrollmentResult> {
    const orgId = organizationId ?? this.defaultOrgId;
    const campaign = await this.repo.getById(campaignId, orgId);
    if (!campaign) throw new Error('Campaign not found');

    if (campaign.status === 'completed' || campaign.status === 'cancelled') {
      throw new Error(`Cannot add leads to campaign in terminal state "${campaign.status}".`);
    }

    if (leadIds.length === 0) {
      return {
        added: 0,
        skipped: 0,
        dncProtected: 0,
        invalid: 0,
        alreadyAdded: 0,
        skippedCapacity: 0,
        totalProcessed: 0,
      };
    }

    // 1. Support large-scale campaigns (up to 10,000 leads per campaign — progressive batched enrollment)
    const MAX_CAMPAIGN_LEADS = 10_000;
    const currentEnrolledCount = await this.repo.getEnrolledCount(campaignId);
    if (currentEnrolledCount >= MAX_CAMPAIGN_LEADS) {
      throw new Error(
        `Cannot enroll leads: Campaign "${campaign.name}" has reached its maximum capacity of ${MAX_CAMPAIGN_LEADS} leads (Current: ${currentEnrolledCount}).`
      );
    }

    const availableSlots = Math.max(0, MAX_CAMPAIGN_LEADS - currentEnrolledCount);
    const campaignType = String((campaign as any).campaign_type || (campaign as any).campaignType || 'calling');
    const isEmailOnlyCampaign = campaignType === 'email';
    const isCombinedCampaign = campaignType === 'combined';

    let validLeadIdsToAdd: string[] = [];
    let skipped = 0;
    let dncProtected = 0;
    let invalid = 0;
    let alreadyAdded = 0;

    if (this.isMockDevMode) {
      const store = getDevStore();
      const existingMemberships = new Set(
        store.campaignLeads.filter((cl) => cl.campaign_id === campaignId).map((cl) => cl.lead_id)
      );

      for (const id of leadIds) {
        const lead = store.leads.find((l) => l.id === id && l.organization_id === orgId);
        if (!lead || lead.is_archived) {
          invalid++;
          continue;
        }
        if (lead.is_dnc || lead.status === 'dnc') {
          dncProtected++;
          continue;
        }
        const hasPhone = Boolean(lead.phone && lead.phone.trim().length >= 7);
        const hasEmail = Boolean((lead as any).email && String((lead as any).email).includes('@'));
        if (!isEmailOnlyCampaign && !isCombinedCampaign && !hasPhone) {
          invalid++;
          continue;
        }
        if (isCombinedCampaign && !hasPhone && !hasEmail) {
          invalid++;
          continue;
        }
        if (existingMemberships.has(id)) {
          alreadyAdded++;
          continue;
        }
        validLeadIdsToAdd.push(id);
      }
    } else {
      // Chunked lookup (500 IDs/chunk) to scale cleanly to 5,000+ lead campaigns without URL limits
      const uniqueLeadIds = Array.from(new Set(leadIds));
      const leadsList: any[] = [];
      const LOOKUP_CHUNK = 500;
      for (let i = 0; i < uniqueLeadIds.length; i += LOOKUP_CHUNK) {
        const chunk = uniqueLeadIds.slice(i, i + LOOKUP_CHUNK);
        const { data: chunkRows } = await this.supabase
          .from('leads')
          .select('id, name, do_not_call, status, deleted_at, phone, email')
          .eq('organization_id', orgId)
          .in('id', chunk);
        if (chunkRows) leadsList.push(...chunkRows);
      }

      // Check existing memberships ONLY for THIS campaign (never exclude leads enrolled in other campaigns!)
      const existingMemberships = new Set<string>();
      for (let i = 0; i < uniqueLeadIds.length; i += LOOKUP_CHUNK) {
        const chunk = uniqueLeadIds.slice(i, i + LOOKUP_CHUNK);
        const { data: existingCl } = await this.supabase
          .from('campaign_enrollments')
          .select('lead_id')
          .eq('campaign_id', campaignId)
          .in('lead_id', chunk);
        for (const cl of existingCl || []) {
          existingMemberships.add(cl.lead_id);
        }
      }

      const leadMap = new Map(leadsList.map((l) => [l.id, l]));

      for (const id of uniqueLeadIds) {
        const lead = leadMap.get(id);
        if (!lead || lead.deleted_at) {
          invalid++;
          continue;
        }
        if (lead.do_not_call || String(lead.status).toUpperCase() === 'DNC') {
          dncProtected++;
          continue;
        }
        const hasPhone = Boolean(lead.phone && String(lead.phone).trim().length >= 7);
        const hasEmail = Boolean(lead.email && String(lead.email).trim().includes('@'));
        // Calling campaigns require a valid phone; combined require phone or email;
        // email campaigns accept all assigned leads (invalid emails are tracked cleanly as skipped in the email queue).
        if (!isEmailOnlyCampaign && !isCombinedCampaign && !hasPhone) {
          invalid++;
          continue;
        }
        if (isCombinedCampaign && !hasPhone && !hasEmail) {
          invalid++;
          continue;
        }
        if (existingMemberships.has(id)) {
          alreadyAdded++;
          continue;
        }
        validLeadIdsToAdd.push(id);
      }
    }

    // Apply campaign capacity slice (up to MAX_CAMPAIGN_LEADS)
    const toEnroll = validLeadIdsToAdd.slice(0, availableSlots);
    const skippedCapacity = validLeadIdsToAdd.length - toEnroll.length;

    const added = await this.repo.addLeads(campaignId, toEnroll, orgId, actorId);

    await this.logEvent(campaignId, orgId, 'campaign.leads_enrolled', {
      added,
      dncProtected,
      invalid,
      alreadyAdded,
      skippedCapacity,
    }, actorId);

    await this.logAudit(orgId, actorId, 'campaign.leads_enrolled', 'campaign', campaignId, {
      count: added,
      dncProtected,
      skippedCapacity,
    });

    return {
      added,
      skipped,
      dncProtected,
      invalid,
      alreadyAdded,
      skippedCapacity,
      totalProcessed: leadIds.length,
    };
  }

  async removeLeadFromCampaign(campaignId: string, leadId: string, organizationId?: string): Promise<boolean> {
    const orgId = organizationId ?? this.defaultOrgId;
    const campaign = await this.repo.getById(campaignId, orgId);
    if (!campaign) throw new Error('Campaign not found');

    const removed = await this.repo.removeLead(campaignId, leadId);
    return removed;
  }

  async getEnrolledLeads(
    campaignId: string,
    options: { limit?: number; offset?: number; state?: string; emailStatus?: string; search?: string; orgId?: string } = {}
  ): Promise<{ memberships: CampaignLeadMembership[]; totalCount: number }> {
    return this.repo.getLeadMemberships(campaignId, options);
  }

  // =========================================================================
  // QUEUE ENGINE & ATOMIC CANDIDATE SELECTION (STEP 11 - 15, 20 - 22)
  // =========================================================================

  /**
   * Retrieves and atomically claims the next eligible lead candidate for dialing.
   * Enforces calling hours, timezone rules, DNC dynamic checks, and concurrency leases.
   */
  async getNextCallableLead(
    campaignId: string,
    workerId: string = 'worker_local',
    organizationId?: string
  ): Promise<{ candidate: ClaimedLeadCandidate | null; reason?: string }> {
    const orgId = organizationId ?? this.defaultOrgId;
    const campaign = await this.repo.getById(campaignId, orgId);

    if (!campaign) {
      return { candidate: null, reason: 'Campaign not found' };
    }

    if (campaign.status !== 'running') {
      return {
        candidate: null,
        reason: `Campaign is currently "${campaign.status}". Dialing queue only active when running.`,
      };
    }

    // 1. Load organization calling policy (no campaign-wide pause; evaluated per-lead via central engine)
    const orgPolicy = await loadOrgCallingPolicy(this.supabase, orgId);

    // 2. Atomically claim next eligible candidate (scan past deferred leads without stopping campaign)
    let attempts = 0;
    let lastDeferredReason: string | undefined;
    while (attempts < 50) {
      attempts++;
      const candidate = await this.repo.claimNextLead(campaignId, workerId);
      if (!candidate) {
        return { candidate: null, reason: lastDeferredReason || 'No eligible leads waiting in queue' };
      }

      // 3. Dynamic DNC + lead compliance metadata
      let isDnc = false;
      let leadCountry: string | null = null;
      let leadState: string | null = null;
      let leadTz: string | null = candidate.timezone || null;
      if (this.isMockDevMode) {
        const store = getDevStore();
        const liveLead = store.leads.find((l) => l.id === candidate.leadId) as any;
        if (liveLead) {
          isDnc = Boolean(liveLead.is_dnc || liveLead.status === 'dnc');
          leadCountry = liveLead.country || null;
          leadState = liveLead.state || liveLead.region || null;
          leadTz = liveLead.timezone || leadTz;
        }
      } else {
        const { data: liveLead } = await this.supabase
          .from('leads')
          .select('is_dnc, do_not_call, status, country, state, region, timezone')
          .eq('id', candidate.leadId)
          .single();
        if (liveLead) {
          const r = liveLead as any;
          isDnc = Boolean(r.is_dnc || r.do_not_call || String(r.status || '').toLowerCase() === 'dnc');
          leadCountry = r.country || null;
          leadState = r.state || r.region || null;
          leadTz = r.timezone || leadTz;
        }
      }

      // 4. Centralized Calling Eligibility Check
      const decision = evaluateCallEligibility({
        phone: candidate.phone,
        country: leadCountry,
        state: leadState,
        leadTimezone: leadTz,
        isDnc,
        orgPolicy,
        campaignWindow: {
          timezone: campaign.timezone,
          callingDays: campaign.calling_days,
          callingWindowStart: campaign.calling_window_start,
          callingWindowEnd: campaign.calling_window_end,
        },
        isManualCall: false,
      });

      if (!decision.eligible) {
        if (decision.action === 'block') {
          await this.repo.updateAttempt(
            candidate.campaignLeadId,
            decision.reasonCode === 'dnc_blocked' ? 'dnc' : 'invalid_number',
            null,
            decision.reasonMessage,
            { resolvedTimezone: decision.resolvedTimezone, eligibilityReason: decision.reasonMessage }
          );
          continue;
        }
        const postponeTime = decision.nextEligibleAt || new Date(Date.now() + 30 * 60_000).toISOString();
        lastDeferredReason = decision.reasonMessage;
        await this.repo.releaseClaim(candidate.campaignLeadId);
        await this.repo.updateAttempt(
          candidate.campaignLeadId,
          'outside_local_hours',
          postponeTime,
          decision.reasonMessage,
          { resolvedTimezone: decision.resolvedTimezone, eligibilityReason: decision.reasonMessage }
        );
        if (decision.reasonCode === 'calling_disabled') {
          return { candidate: null, reason: decision.reasonMessage };
        }
        continue;
      }

      // Lead is fully eligible and atomically claimed
      return { candidate };
    }

    return { candidate: null, reason: lastDeferredReason || 'Queue exhausted or remaining candidates deferred until next legal calling window' };
  }

  /**
   * Dispatches the next campaign lead based on the active AI_VOICE_RUNTIME ('retell' vs 'legacy').
   */
  async dispatchCampaignLead(
    campaignId: string,
    workerId: string = 'worker_campaign_queue',
    organizationId?: string,
    operatorId?: string
  ): Promise<CampaignDispatchResult | { mode: 'legacy'; candidate: ClaimedLeadCandidate | null; reason?: string }> {
    const orgId = organizationId ?? this.defaultOrgId;
    let runtime: 'legacy' | 'retell' = 'legacy';
    try {
      const env = getServerEnv();
      runtime = env.AI_VOICE_RUNTIME || 'legacy';
    } catch {
      runtime = 'legacy';
    }

    if (runtime === 'retell') {
      return this.retellDispatcher.dispatchNextCandidate(campaignId, workerId, orgId, operatorId);
    }

    // Legacy Runtime Path: Just retrieves and claims candidate for legacy worker
    const { candidate, reason } = await this.getNextCallableLead(campaignId, workerId, orgId);
    return {
      mode: 'legacy',
      candidate,
      reason,
    };
  }

  /**
   * Immediately dispatches eligible leads up to available concurrency slots
   * (capped at 10 per burst for provider rate-limit safety).
   */
  async dispatchCampaignBatch(
    campaignId: string,
    workerId: string,
    organizationId?: string,
    operatorId?: string
  ): Promise<{
    dispatchedCount: number;
    blockedReason: string | null;
    lastError: string | null;
    results: unknown[];
  }> {
    const orgId = organizationId ?? this.defaultOrgId;
    await this.repo.clearPostponedBlocks(campaignId);

    const campaign = await this.repo.getById(campaignId, orgId);
    if (!campaign || campaign.status !== 'running') {
      return {
        dispatchedCount: 0,
        blockedReason: campaign ? `Campaign is ${campaign.status}` : 'Campaign not found',
        lastError: null,
        results: [],
      };
    }

    let concurrency = Number((campaign as any)?.concurrency_limit ?? 3);
    if ((campaign as any)?.retry_policy && typeof (campaign as any).retry_policy === 'string') {
      try {
        const rp = JSON.parse((campaign as any).retry_policy);
        if (rp.concurrencyLimit) concurrency = Number(rp.concurrencyLimit);
      } catch { }
    }

    let activeCallsCount = 0;
    if (!this.isMockDevMode) {
      const { count } = await this.supabase
        .from('call_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaignId)
        .in('status', ['queued', 'registered', 'initiated', 'ringing', 'in_progress'] as any);
      activeCallsCount = count ?? 0;
    }

    const maxAllowed = Math.max(1, Math.min(concurrency, 10));
    const batchSize = Math.max(0, maxAllowed - activeCallsCount);

    const results: unknown[] = [];
    let dispatchedCount = 0;
    let blockedReason: string | null = null;
    let lastError: string | null = null;

    for (let i = 0; i < batchSize; i++) {
      const res = await this.dispatchCampaignLead(
        campaignId,
        `${workerId}_${i}`,
        orgId,
        operatorId
      );
      results.push(res);
      if ((res as any)?.dispatched) {
        dispatchedCount++;
      } else {
        if ((res as any)?.error) lastError = String((res as any).error);
        if ((res as any)?.reason) blockedReason = String((res as any).reason);
        break;
      }
    }

    return { dispatchedCount, blockedReason, lastError, results };
  }

  /**
   * Records execution outcome for a dialed campaign lead, scheduling retries or marking final.
   */
  async recordCallOutcome(
    campaignLeadId: string,
    outcome: string,
    campaignId: string,
    organizationId?: string
  ): Promise<void> {
    const orgId = organizationId ?? this.defaultOrgId;
    const campaign = await this.repo.getById(campaignId, orgId);
    if (!campaign) throw new Error('Campaign not found');

    const finalOutcomes = ['qualified', 'appointment', 'not_interested', 'wrong_contact', 'dnc'];
    const isFinal = finalOutcomes.includes(outcome.toLowerCase());

    if (isFinal) {
      await this.repo.completeLead(campaignLeadId, outcome);
      return;
    }

    // Retryable outcome (STEP 13): schedule next attempt if below max
    const retryDelayMs = (campaign.retry_delay_minutes || 60) * 60 * 1000;
    const nextAttemptAt = new Date(Date.now() + retryDelayMs).toISOString();

    await this.repo.updateAttempt(campaignLeadId, outcome, nextAttemptAt);
  }

  async getCampaignProgress(campaignId: string): Promise<CampaignProgressMetrics> {
    return this.repo.getProgress(campaignId);
  }

  private async logEvent(
    campaignId: string,
    organizationId: string,
    eventType: string,
    metadata: Record<string, unknown>,
    actorId?: string
  ): Promise<void> {
    if (this.isMockDevMode) {
      const store = getDevStore();
      store.campaignEvents.push({
        id: `ce_${Date.now()}`,
        organization_id: organizationId,
        campaign_id: campaignId,
        event_type: eventType,
        metadata,
        actor_user_id: actorId || null,
        created_at: new Date().toISOString(),
      });
      return;
    }

    if (typeof this.supabase?.from !== 'function') {
      return;
    }

    try {
      await this.supabase.from('campaign_events').insert({
        organization_id: organizationId,
        campaign_id: campaignId,
        event_type: eventType,
        metadata: metadata as Json,
        actor_user_id: actorId || null,
      });
    } catch (err) {
      console.warn('Campaign event log notice:', err);
    }
  }

  private async logAudit(
    organizationId: string,
    actorId: string | undefined,
    action: string,
    entityType: string,
    entityId: string | null,
    metadata: Record<string, unknown>
  ): Promise<void> {
    if (this.isMockDevMode || typeof this.supabase?.from !== 'function') {
      return;
    }

    try {
      await (this.supabase.from('audit_logs') as any).insert({
        organization_id: organizationId,
        actor_id: actorId ?? null,
        action,
        entity: entityType,
        entity_id: entityId,
        metadata: (metadata || {}) as Json,
      });
    } catch (err) {
      console.warn('Audit logging notice:', err);
    }
  }
}
