import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, CampaignStatusDb } from '@/lib/supabase/types';
import { isMockDevMode } from '@/lib/env';
import { getDevStore } from '@/lib/dev/dev-store';
import { isSafeUuidQueryValue, filterValidUuids } from '@/lib/validation/uuid';

export type CampaignRow = Database['public']['Tables']['campaigns']['Row'];
export type CampaignInsert = Database['public']['Tables']['campaigns']['Insert'];
export type CampaignUpdate = Database['public']['Tables']['campaigns']['Update'];

export interface CampaignProgressMetrics {
  totalLeads: number;
  attempted: number;
  remaining: number;
  pending?: number;
  dispatching?: number;
  dialing?: number;
  ringing?: number;
  connected: number;
  unanswered?: number;
  qualified: number;
  technicalEvaluation?: number;
  commercialDiscussion?: number;
  appointments: number;
  callbacks: number;
  dnc: number;
  noAnswer?: number;
  rejected?: number;
  blocked?: number;
  failed: number;
  failedAnalyses?: number;
  completed: number;
  progressPercent: number;
  unqualified?: number;
  pendingRetries?: number;
  nextRetryAt?: string | null;
  activeCalls?: number;
  lastDispatchedAt?: string | null;
  lastError?: string | null;
  nextEligibleLead?: { name: string; phone: string; nextAttemptAt?: string | null } | null;
  emailsQueued?: number;
  emailsSent?: number;
  emailsDelivered?: number;
  emailsOpened?: number;
  emailsClicked?: number;
  emailsBounced?: number;
  emailsFailed?: number;
  emailsSuppressed?: number;
  emailBounceRate?: number;
}

/**
 * Deterministic outcome-specific retry backoff calculation (in minutes).
 * Supports No Answer, Busy, Failed (temporary telephony error), and telephony Rejected.
 * Returns null for terminal or non-retryable outcomes (INVALID_NUMBER, NOT_INTERESTED, QUALIFIED, INTERESTED, ANSWERED_NO_DETAILS, DNC, CALLBACK_REQUESTED).
 */
export function computeRetryDelayMinutes(
  outcome: string,
  attemptCount: number = 1,
  configuredNoAnswerMinutes?: number | null,
  options?: { retryOnRejected?: boolean }
): number | null {
  const norm = (outcome || '').trim().toLowerCase();
  if (norm === 'no_answer' || norm === 'dial_no_answer') {
    if (configuredNoAnswerMinutes && configuredNoAnswerMinutes >= 5) {
      return configuredNoAnswerMinutes;
    }
    return 240; // 4 hours default for No Answer
  }
  if (norm === 'busy' || norm === 'dial_busy') {
    return 45; // 45 minutes (30-60m window) for Busy
  }
  if (
    norm === 'call_rejected' ||
    norm === 'dial_rejected' ||
    (norm === 'rejected' && options?.retryOnRejected === true)
  ) {
    return configuredNoAnswerMinutes && configuredNoAnswerMinutes >= 5 ? configuredNoAnswerMinutes : 60;
  }
  if (norm === 'failed' || norm === 'failed_call' || norm === 'dial_failed' || norm === 'temporary_failure') {
    return 60 * Math.max(1, Math.min(attemptCount, 3)); // 60m backoff for transient provider failures
  }
  return null;
}

export interface CampaignLeadMembership {
  id: string;
  campaignId: string;
  leadId: string;
  state: 'queued' | 'calling' | 'completed' | 'abandoned' | string;
  callingStatus?: string;
  retryStatus?: string | null;
  attemptCount: number;
  maxAttempts?: number;
  attemptLabel?: string;
  outcome?: string | null;
  qualificationOutcome?: string | null;
  priority?: number;
  nextAttemptAt?: string | null;
  lastAttemptAt?: string | null;
  lastError?: string | null;
  emailStatus?: string | null;
  emailSubject?: string | null;
  emailSentAt?: string | null;
  emailDeliveredAt?: string | null;
  emailOpenedAt?: string | null;
  emailClickedAt?: string | null;
  emailBouncedAt?: string | null;
  emailLastError?: string | null;
  emailAttempts?: number;
  emailResendId?: string | null;
  emailAutomationEventId?: string | null;
  lead: {
    id: string;
    fullName: string;
    phone: string;
    companyName: string;
    email?: string | null;
    jobTitle?: string | null;
    status?: string;
  };
}

export interface ClaimedLeadCandidate {
  campaignLeadId: string;
  leadId: string;
  phone: string;
  timezone?: string | null;
  fullName?: string;
  firstName?: string;
  lastName?: string;
  companyName?: string;
  jobTitle?: string;
  customFields?: Record<string, unknown>;
  attempts?: number;
}

export interface CampaignEmailConfig {
  instructions?: string | null;
  desiredOutcome?: string | null;
  qualificationCriteria?: Record<string, unknown> | null;
  requiredCommercialInfo?: string[] | null;
  emailSubject?: string | null;
  emailBody?: string | null;
  companySignature?: string | null;
  attachments?: string[] | null;
  outcomeTemplates?: Record<string, any> | null;
}

export function packCampaignInstructions(input: Record<string, any>): string | null {
  const qualCriteria = input.qualificationCriteria
    ? {
      ...input.qualificationCriteria,
      ...(input.desiredOutcome ? { desiredOutcome: input.desiredOutcome } : {}),
    }
    : input.desiredOutcome
      ? { desiredOutcome: input.desiredOutcome }
      : null;

  const structured: CampaignEmailConfig = {
    instructions: input.emailInstructions ?? input.email_instructions ?? null,
    desiredOutcome: input.desiredOutcome ?? input.qualificationCriteria?.desiredOutcome ?? null,
    qualificationCriteria: qualCriteria,
    requiredCommercialInfo: input.requiredCommercialInfo ?? null,
    emailSubject: input.emailSubject ?? null,
    emailBody: input.emailBody ?? null,
    companySignature: input.companySignature ?? null,
    attachments: input.attachments ?? [],
    outcomeTemplates: input.outcomeTemplates ?? null,
  };
  if (
    structured.desiredOutcome ||
    structured.qualificationCriteria ||
    (structured.requiredCommercialInfo && structured.requiredCommercialInfo.length > 0) ||
    structured.emailSubject ||
    structured.emailBody ||
    structured.companySignature ||
    structured.outcomeTemplates ||
    (structured.attachments && structured.attachments.length > 0)
  ) {
    return JSON.stringify(structured);
  }
  return structured.instructions ?? null;
}

export function unpackCampaignInstructions(raw?: string | null): CampaignEmailConfig {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as CampaignEmailConfig;
      if (!parsed.desiredOutcome && parsed.qualificationCriteria && typeof parsed.qualificationCriteria === 'object') {
        parsed.desiredOutcome = (parsed.qualificationCriteria as any).desiredOutcome ?? null;
      }
      return parsed;
    } catch {
      return { instructions: raw };
    }
  }
  return { instructions: raw };
}

export class CampaignsRepository {
  constructor(private readonly supabase: SupabaseClient<Database>) { }

  private enrichCampaignRow(row: any): CampaignRow {
    if (!row) return row;
    row.ai_agent_id = row.agent_id ?? row.ai_agent_id ?? null;
    row.aiAgentId = row.agent_id ?? row.ai_agent_id ?? null;

    if (row.retry_policy && typeof row.retry_policy === 'string' && row.retry_policy.trim().startsWith('{')) {
      try {
        const rp = JSON.parse(row.retry_policy.trim());
        row.max_attempts_per_lead = rp.maxAttempts ?? row.max_attempts_per_lead ?? 3;
        row.retry_delay_minutes = rp.retryDelayMinutes ?? row.retry_delay_minutes ?? 60;
        row.concurrency_limit = rp.concurrencyLimit ?? row.concurrency_limit ?? 10;
        row.daily_attempt_limit = rp.dailyAttemptLimit ?? row.daily_attempt_limit ?? 500;
      } catch { }
    } else {
      row.max_attempts_per_lead = row.max_attempts_per_lead ?? 3;
      row.retry_delay_minutes = row.retry_delay_minutes ?? 60;
      row.concurrency_limit = row.concurrency_limit ?? 10;
    }

    if (row.schedule_window && typeof row.schedule_window === 'string' && row.schedule_window.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(row.schedule_window.trim());
        const win = parsed.window || parsed;
        row.calling_window_start = win.start ?? row.calling_window_start ?? '09:00';
        row.calling_window_end = win.end ?? row.calling_window_end ?? '17:00';
        row.calling_days = win.days ?? row.calling_days ?? [1, 2, 3, 4, 5];
        row.timezone = win.timezone ?? row.timezone ?? 'UTC';

        if (parsed.description !== undefined) row.description = parsed.description;
        if (parsed.scheduledAt !== undefined) {
          row.scheduled_at = parsed.scheduledAt;
          row.scheduledAt = parsed.scheduledAt;
          row.start_date = parsed.scheduledAt || row.start_date || null;
        }
        if (parsed.startedAt !== undefined) {
          row.started_at = parsed.startedAt;
          row.startedAt = parsed.startedAt;
        }
        if (parsed.completedAt !== undefined) {
          row.completed_at = parsed.completedAt;
          row.completedAt = parsed.completedAt;
        }
        if (parsed.desiredOutcome !== undefined) {
          row.desiredOutcome = parsed.desiredOutcome;
        }
        if (parsed.emailFollowupEnabled !== undefined) {
          row.email_followup_enabled = Boolean(parsed.emailFollowupEnabled);
          row.emailFollowupEnabled = Boolean(parsed.emailFollowupEnabled);
        }
        if (parsed.emailLawfulBasis !== undefined) {
          row.email_lawful_basis = parsed.emailLawfulBasis;
          row.emailLawfulBasis = parsed.emailLawfulBasis;
        }
        if (parsed.emailLawfulBasisNote !== undefined) {
          row.email_lawful_basis_note = parsed.emailLawfulBasisNote;
          row.emailLawfulBasisNote = parsed.emailLawfulBasisNote;
        }
        if (parsed.emailInstructions !== undefined) {
          row.email_instructions = parsed.emailInstructions;
          row.emailInstructions = parsed.emailInstructions;
          const unpacked = unpackCampaignInstructions(parsed.emailInstructions);
          row.emailSubject = unpacked.emailSubject;
          row.emailBody = unpacked.emailBody;
          row.companySignature = unpacked.companySignature;
          row.attachments = unpacked.attachments;
          row.outcomeTemplates = unpacked.outcomeTemplates;
          row.qualificationCriteria = unpacked.qualificationCriteria;
          row.requiredCommercialInfo = unpacked.requiredCommercialInfo;
          if (!row.desiredOutcome && unpacked.desiredOutcome) {
            row.desiredOutcome = unpacked.desiredOutcome;
          }
        }
      } catch { }
    }
    return row as CampaignRow;
  }

  async enrollLeads(campaignId: string, leadIds: string[], orgId?: string, actorId?: string): Promise<number> {
    return this.addLeads(campaignId, leadIds, orgId, actorId);
  }

  async list(
    orgId: string,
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
  ): Promise<{ campaigns: CampaignRow[]; totalCount: number }> {
    let query = this.supabase
      .from('campaigns')
      .select('*', { count: 'exact' })
      .eq('organization_id', orgId);

    if (options.campaignType && options.campaignType !== 'all') {
      query = (query as any).eq('campaign_type', options.campaignType);
    }

    if (options.status && options.status !== 'all') {
      if (options.status === 'active') {
        query = query.neq('status', 'archived');
      } else if (options.status === 'live' || options.status === 'running') {
        query = query.in('status', ['ready', 'running']);
      } else if (options.status === 'archived') {
        query = query.eq('status', 'archived');
      } else if (options.status === 'completed') {
        query = query.eq('status', 'completed');
      } else if (options.status === 'cancelled') {
        query = query.eq('status', 'cancelled');
      } else {
        query = query.eq('status', options.status as CampaignStatusDb);
      }
    } else if (!options.status) {
      // Default view: exclude archived campaigns from active campaign lists
      query = query.neq('status', 'archived');
    }

    if (options.search && options.search.trim()) {
      query = query.ilike('name', `%${options.search.trim()}%`);
    }

    if (options.dateFrom) {
      query = query.gte('created_at', options.dateFrom);
    }
    if (options.dateTo) {
      query = query.lte('created_at', options.dateTo);
    }

    const sortColumn = options.sortBy === 'name' || options.sortBy === 'status' ? options.sortBy : 'created_at';
    const ascending = options.sortOrder === 'asc';
    query = query.order(sortColumn, { ascending });

    const limit = options.limit ?? 25;
    const offset = options.offset ?? 0;
    query = query.range(offset, offset + limit - 1);

    const { data, count, error } = await query;
    if (error) throw error;

    return {
      campaigns: ((data as any[]) ?? []).map((row) => this.enrichCampaignRow(row)),
      totalCount: count ?? 0,
    };
  }

  async getById(id: string, orgId?: string): Promise<CampaignRow | null> {
    if (!isSafeUuidQueryValue(id, this.supabase)) {
      return null;
    }
    let query = this.supabase.from('campaigns').select('*').eq('id', id);
    if (orgId) {
      query = query.eq('organization_id', orgId);
    }
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    return data ? this.enrichCampaignRow(data) : null;
  }

  async create(input: CampaignInsert): Promise<CampaignRow> {
    const instructions = packCampaignInstructions(input as any);
    const followupEnabled = Boolean((input as any).emailFollowupEnabled ?? (input as any).email_followup_enabled);
    const lawfulBasis = (input as any).emailLawfulBasis ?? (input as any).email_lawful_basis ?? 'legitimate_interest_documented';
    const lawfulBasisNote = (input as any).emailLawfulBasisNote ?? (input as any).email_lawful_basis_note ?? 'B2B commercial discussion';
    const scheduledAt = (input as any).scheduledAt ?? (input as any).scheduled_at ?? (input as any).start_date ?? (input as any).startDate ?? null;
    const desiredOutcome = (input as any).desiredOutcome ?? (input as any).qualificationCriteria?.desiredOutcome ?? null;

    const scheduleWindowData = {
      window: {
        start: (input as any).calling_window_start ?? (input as any).callingWindowStart ?? '00:00',
        end: (input as any).calling_window_end ?? (input as any).callingWindowEnd ?? '23:59',
        days: (input as any).calling_days ?? (input as any).callingDays ?? [0, 1, 2, 3, 4, 5, 6],
        timezone: (input as any).timezone ?? 'UTC',
      },
      description: (input as any).description ?? '',
      scheduledAt,
      startedAt: input.status === 'running' ? new Date().toISOString() : null,
      completedAt: null,
      desiredOutcome,
      emailFollowupEnabled: followupEnabled,
      emailLawfulBasis: lawfulBasis,
      emailLawfulBasisNote: lawfulBasisNote,
      emailInstructions: instructions,
    };

    const rawAutoRetry = (input as any).auto_retry_enabled ?? (input as any).autoRetryEnabled;
    const autoRetryEnabled = rawAutoRetry !== undefined ? Boolean(rawAutoRetry) : true;
    const rawMaxRetries = (input as any).max_retries ?? (input as any).maxRetries;
    const rawMaxAttempts = (input as any).max_attempts_per_lead ?? (input as any).maxAttemptsPerLead;
    const resolvedMaxRetries =
      typeof rawMaxRetries === 'number'
        ? Math.max(0, Math.min(5, rawMaxRetries))
        : typeof rawMaxAttempts === 'number'
          ? Math.max(0, Math.min(5, rawMaxAttempts - 1))
          : 2;
    const resolvedMaxAttempts = autoRetryEnabled ? 1 + resolvedMaxRetries : 1;

    const payload: Record<string, unknown> = {
      organization_id: input.organization_id ?? (input as any).organizationId ?? (input as any).orgId,
      name: input.name,
      status: input.status ?? 'draft',
      campaign_type: (input as any).campaign_type ?? (input as any).campaignType ?? 'calling',
      agent_id: input.agent_id ?? (input as any).ai_agent_id ?? null,
      email_template_id: (input as any).email_template_id ?? (input as any).emailTemplateId ?? null,
      email_sender_name: (input as any).email_sender_name ?? (input as any).emailSenderName ?? null,
      email_sender_address: (input as any).email_sender_address ?? (input as any).emailSenderAddress ?? null,
      email_reply_to: (input as any).email_reply_to ?? (input as any).emailReplyTo ?? null,
      automation_rules: (input as any).automation_rules ?? (input as any).automationRules ?? {},
      auto_retry_enabled: autoRetryEnabled,
      max_retries: resolvedMaxRetries,
      answered_no_details_email_enabled:
        (input as any).answered_no_details_email_enabled ?? (input as any).answeredNoDetailsEmailEnabled ?? true,
      answered_no_details_template_id:
        (input as any).answered_no_details_template_id ?? (input as any).answeredNoDetailsTemplateId ?? null,
      answered_no_details_subject:
        (input as any).answered_no_details_subject ?? (input as any).answeredNoDetailsSubject ?? null,
      created_by: input.created_by ?? null,
      schedule_window: JSON.stringify(scheduleWindowData),
      retry_policy:
        input.retry_policy ??
        JSON.stringify({
          maxAttempts: resolvedMaxAttempts,
          maxRetries: resolvedMaxRetries,
          autoRetryEnabled,
          retryDelayMinutes: (input as any).retry_delay_minutes ?? (input as any).retryDelayMinutes ?? 60,
          concurrencyLimit: (input as any).concurrency_limit ?? (input as any).concurrencyLimit ?? 10,
          dailyAttemptLimit: (input as any).daily_attempt_limit ?? (input as any).dailyAttemptLimit ?? 500,
        }),
    };

    const { data, error } = await this.supabase
      .from('campaigns')
      .insert(payload as any)
      .select()
      .single();
    if (error) throw error;
    return this.enrichCampaignRow(data);
  }

  async update(id: string, orgId: string, input: CampaignUpdate): Promise<CampaignRow> {
    const payload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (input.name !== undefined) payload.name = input.name;
    if (input.status !== undefined) payload.status = input.status;
    if ((input as any).campaign_type !== undefined || (input as any).campaignType !== undefined) {
      payload.campaign_type = (input as any).campaign_type ?? (input as any).campaignType;
    }
    if ((input as any).email_template_id !== undefined || (input as any).emailTemplateId !== undefined) {
      payload.email_template_id = (input as any).email_template_id ?? (input as any).emailTemplateId ?? null;
    }
    if ((input as any).email_sender_name !== undefined || (input as any).emailSenderName !== undefined) {
      payload.email_sender_name = (input as any).email_sender_name ?? (input as any).emailSenderName ?? null;
    }
    if ((input as any).email_sender_address !== undefined || (input as any).emailSenderAddress !== undefined) {
      payload.email_sender_address = (input as any).email_sender_address ?? (input as any).emailSenderAddress ?? null;
    }
    if ((input as any).email_reply_to !== undefined || (input as any).emailReplyTo !== undefined) {
      payload.email_reply_to = (input as any).email_reply_to ?? (input as any).emailReplyTo ?? null;
    }
    if ((input as any).automation_rules !== undefined || (input as any).automationRules !== undefined) {
      payload.automation_rules = (input as any).automation_rules ?? (input as any).automationRules ?? {};
    }
    if ((input as any).auto_retry_enabled !== undefined || (input as any).autoRetryEnabled !== undefined) {
      payload.auto_retry_enabled = Boolean((input as any).auto_retry_enabled ?? (input as any).autoRetryEnabled);
    }
    if ((input as any).max_retries !== undefined || (input as any).maxRetries !== undefined) {
      payload.max_retries = Math.max(0, Math.min(5, Number((input as any).max_retries ?? (input as any).maxRetries)));
    }
    if (
      (input as any).answered_no_details_email_enabled !== undefined ||
      (input as any).answeredNoDetailsEmailEnabled !== undefined
    ) {
      payload.answered_no_details_email_enabled = Boolean(
        (input as any).answered_no_details_email_enabled ?? (input as any).answeredNoDetailsEmailEnabled
      );
    }
    if (
      (input as any).answered_no_details_template_id !== undefined ||
      (input as any).answeredNoDetailsTemplateId !== undefined
    ) {
      payload.answered_no_details_template_id =
        (input as any).answered_no_details_template_id ?? (input as any).answeredNoDetailsTemplateId ?? null;
    }
    if (
      (input as any).answered_no_details_subject !== undefined ||
      (input as any).answeredNoDetailsSubject !== undefined
    ) {
      payload.answered_no_details_subject =
        (input as any).answered_no_details_subject ?? (input as any).answeredNoDetailsSubject ?? null;
    }
    if ((input as any).email_campaign_status !== undefined) {
      payload.email_campaign_status = (input as any).email_campaign_status;
    }
    if (input.agent_id !== undefined || (input as any).ai_agent_id !== undefined || (input as any).aiAgentId !== undefined) {
      payload.agent_id = input.agent_id ?? (input as any).ai_agent_id ?? (input as any).aiAgentId ?? null;
    }
    if (input.created_by !== undefined) payload.created_by = input.created_by;

    const existing = await this.getById(id, orgId);
    const existingWindow =
      existing?.schedule_window && typeof existing.schedule_window === 'string' && existing.schedule_window.trim().startsWith('{')
        ? JSON.parse(existing.schedule_window.trim())
        : {};
    const existingRetry =
      existing?.retry_policy && typeof existing.retry_policy === 'string' && existing.retry_policy.trim().startsWith('{')
        ? JSON.parse(existing.retry_policy.trim())
        : {};

    if (input.retry_policy !== undefined) {
      payload.retry_policy = input.retry_policy;
    } else if (
      (input as any).maxAttemptsPerLead !== undefined ||
      (input as any).max_attempts_per_lead !== undefined ||
      (input as any).maxRetries !== undefined ||
      (input as any).max_retries !== undefined ||
      (input as any).autoRetryEnabled !== undefined ||
      (input as any).auto_retry_enabled !== undefined ||
      (input as any).retryDelayMinutes !== undefined ||
      (input as any).retry_delay_minutes !== undefined ||
      (input as any).concurrencyLimit !== undefined ||
      (input as any).concurrency_limit !== undefined
    ) {
      const nextAutoRetry =
        (input as any).autoRetryEnabled ?? (input as any).auto_retry_enabled ?? existingRetry.autoRetryEnabled ?? true;
      const nextMaxRetries =
        (input as any).maxRetries ??
        (input as any).max_retries ??
        (typeof ((input as any).maxAttemptsPerLead ?? (input as any).max_attempts_per_lead) === 'number'
          ? Math.max(0, Number((input as any).maxAttemptsPerLead ?? (input as any).max_attempts_per_lead) - 1)
          : existingRetry.maxRetries ?? 2);
      const nextMaxAttempts = nextAutoRetry ? 1 + Number(nextMaxRetries) : 1;
      payload.retry_policy = JSON.stringify({
        ...existingRetry,
        maxAttempts: nextMaxAttempts,
        maxRetries: Number(nextMaxRetries),
        autoRetryEnabled: Boolean(nextAutoRetry),
        retryDelayMinutes: (input as any).retryDelayMinutes ?? (input as any).retry_delay_minutes ?? existingRetry.retryDelayMinutes ?? 60,
        concurrencyLimit: (input as any).concurrencyLimit ?? (input as any).concurrency_limit ?? existingRetry.concurrencyLimit ?? 10,
      });
    }

    const instructions = packCampaignInstructions(input as any) || existingWindow.emailInstructions;
    const followupEnabled =
      (input as any).emailFollowupEnabled ??
      (input as any).email_followup_enabled ??
      existingWindow.emailFollowupEnabled ??
      false;
    const lawfulBasis =
      (input as any).emailLawfulBasis ??
      (input as any).email_lawful_basis ??
      existingWindow.emailLawfulBasis ??
      'legitimate_interest_documented';
    const lawfulBasisNote =
      (input as any).emailLawfulBasisNote ??
      (input as any).email_lawful_basis_note ??
      existingWindow.emailLawfulBasisNote ??
      'B2B commercial discussion';

    const win = existingWindow.window || {};
    const updatedWindow = {
      ...existingWindow,
      window: {
        start: (input as any).callingWindowStart ?? (input as any).calling_window_start ?? win.start ?? '09:00',
        end: (input as any).callingWindowEnd ?? (input as any).calling_window_end ?? win.end ?? '17:00',
        days: (input as any).callingDays ?? (input as any).calling_days ?? win.days ?? [1, 2, 3, 4, 5],
        timezone: (input as any).timezone ?? win.timezone ?? 'UTC',
      },
      description: (input as any).description ?? existingWindow.description ?? '',
      scheduledAt:
        (input as any).scheduledAt !== undefined
          ? (input as any).scheduledAt
          : (input as any).startDate !== undefined
            ? (input as any).startDate
            : existingWindow.scheduledAt ?? null,
      startedAt: (input as any).started_at ?? (input as any).startedAt ?? existingWindow.startedAt ?? null,
      completedAt: (input as any).completed_at ?? (input as any).completedAt ?? existingWindow.completedAt ?? null,
      desiredOutcome: (input as any).desiredOutcome ?? existingWindow.desiredOutcome ?? null,
      emailFollowupEnabled: followupEnabled,
      emailLawfulBasis: lawfulBasis,
      emailLawfulBasisNote: lawfulBasisNote,
      emailInstructions: instructions,
    };

    payload.schedule_window = input.schedule_window ?? JSON.stringify(updatedWindow);

    const { data, error } = await this.supabase
      .from('campaigns')
      .update(payload as any)
      .eq('id', id)
      .eq('organization_id', orgId)
      .select()
      .single();
    if (error) throw error;
    return this.enrichCampaignRow(data);
  }

  async setStatus(
    id: string,
    orgId: string,
    status: string,
    additionalUpdates: Partial<CampaignUpdate> = {}
  ): Promise<CampaignRow> {
    return this.update(id, orgId, {
      status: status as CampaignStatusDb,
      ...additionalUpdates,
    });
  }

  async checkActiveCalls(campaignId: string, orgId?: string): Promise<{ hasActiveCalls: boolean; callId?: string }> {
    let query = this.supabase
      .from('call_sessions')
      .select('id, status')
      .eq('campaign_id', campaignId)
      .in('status', ['queued', 'ringing', 'in_progress'] as any)
      .is('ended_at', null)
      .limit(1);

    if (orgId) {
      query = query.eq('organization_id', orgId);
    }

    const { data: activeSessions } = await query;
    if (activeSessions && activeSessions.length > 0) {
      return { hasActiveCalls: true, callId: activeSessions[0].id };
    }

    return { hasActiveCalls: false };
  }

  async cancelPendingWork(campaignId: string, _orgId?: string): Promise<{
    cancelledEnrollments: number;
    cancelledCallbacks: number;
    cancelledEmailJobs: number;
    cancelledEmailMessages: number;
  }> {
    // 1. Cancel queued/calling enrollments
    const { data: cancelledEnrollments } = await this.supabase
      .from('campaign_enrollments')
      .update({
        state: 'cancelled',
        next_attempt_at: null,
        claimed_by: null,
        claimed_at: null,
        updated_at: new Date().toISOString(),
      } as any)
      .eq('campaign_id', campaignId)
      .in('state', ['queued', 'calling'])
      .select('id');

    // 2. Cancel pending callbacks
    const { data: cancelledCallbacks } = await this.supabase
      .from('callbacks')
      .update({
        status: 'cancelled',
        updated_at: new Date().toISOString(),
      } as any)
      .eq('campaign_id', campaignId)
      .eq('status', 'pending')
      .select('id');

    // 3. Cancel unsent queued email jobs
    const { data: cancelledEmailJobs } = await this.supabase
      .from('email_jobs')
      .update({
        status: 'cancelled',
        updated_at: new Date().toISOString(),
      } as any)
      .eq('campaign_id', campaignId)
      .in('status', ['queued', 'draft'])
      .select('id');

    // 4. Cancel unsent queued email messages
    const { data: cancelledEmailMessages } = await this.supabase
      .from('email_messages')
      .update({
        status: 'cancelled',
        updated_at: new Date().toISOString(),
      } as any)
      .eq('campaign_id', campaignId)
      .in('status', ['queued', 'sending'])
      .select('id');

    // 5. Dissociate completed call records and accepted emails so transcripts/recordings are 100% preserved
    await this.supabase
      .from('call_sessions')
      .update({ campaign_id: null } as any)
      .eq('campaign_id', campaignId);

    await this.supabase
      .from('email_jobs')
      .update({ campaign_id: null } as any)
      .eq('campaign_id', campaignId);

    await this.supabase
      .from('email_messages')
      .update({ campaign_id: null } as any)
      .eq('campaign_id', campaignId);

    return {
      cancelledEnrollments: cancelledEnrollments?.length ?? 0,
      cancelledCallbacks: cancelledCallbacks?.length ?? 0,
      cancelledEmailJobs: cancelledEmailJobs?.length ?? 0,
      cancelledEmailMessages: cancelledEmailMessages?.length ?? 0,
    };
  }

  async getStatusCounts(orgId: string): Promise<{ archived: number; active: number }> {
    const [archivedRes, activeRes] = await Promise.all([
      this.supabase
        .from('campaigns')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('status', 'archived'),
      this.supabase
        .from('campaigns')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .neq('status', 'archived'),
    ]);
    return {
      archived: archivedRes.count ?? 0,
      active: activeRes.count ?? 0,
    };
  }

  async getProgressBatch(
    campaignIds: string[],
    orgId: string
  ): Promise<Record<string, CampaignProgressMetrics>> {
    if (campaignIds.length === 0) return {};

    // 1. Fast single-round-trip RPC path
    try {
      const { data, error } = await (this.supabase.rpc as any)('get_campaigns_progress_batch', {
        p_campaign_ids: campaignIds,
        p_org_id: orgId,
      });
      if (!error && data && typeof data === 'object') {
        return data as Record<string, CampaignProgressMetrics>;
      }
    } catch {
      // Fallback to batched queries below
    }

    // 2. Fallback: 3 batched queries in parallel instead of 4N queries
    const [enrollsRes, callsRes, emailsRes] = await Promise.all([
      this.supabase
        .from('campaign_enrollments')
        .select('campaign_id, lead_id, state, attempt_count, next_attempt_at, last_attempt_at, outcome, qualification_outcome, last_error')
        .in('campaign_id', campaignIds),
      this.supabase
        .from('call_sessions')
        .select('id, campaign_id, lead_id, status, failure_reason, created_at')
        .in('campaign_id', campaignIds)
        .order('created_at', { ascending: false }),
      this.supabase
        .from('email_messages')
        .select('campaign_id, status')
        .in('campaign_id', campaignIds),
    ]);

    const enrolls = (enrollsRes.data as any[]) ?? [];
    const calls = (callsRes.data as any[]) ?? [];
    const emails = (emailsRes.data as any[]) ?? [];
    const callIds = calls.map((c) => c.id);

    let outcomes: any[] = [];
    if (callIds.length > 0) {
      const { data: oData } = await this.supabase
        .from('call_outcomes')
        .select('call_session_id, disposition')
        .in('call_session_id', callIds);
      outcomes = oData ?? [];
    }

    const outcomeByCallId = new Map<string, string>();
    for (const o of outcomes) {
      if (o.call_session_id && o.disposition) {
        outcomeByCallId.set(o.call_session_id, String(o.disposition).toUpperCase());
      }
    }

    const result: Record<string, CampaignProgressMetrics> = {};
    for (const id of campaignIds) {
      const cEnrolls = enrolls.filter((e) => e.campaign_id === id);
      const cCalls = calls.filter((c) => c.campaign_id === id);
      const cEmails = emails.filter((m) => m.campaign_id === id);

      const totalLeads = cEnrolls.length;
      const attemptedLeads = new Set<string>();
      let connected = 0;
      let completed = 0;
      let failed = 0;
      let noAnswer = 0;
      let dialing = 0;
      let ringing = 0;
      let activeCalls = 0;
      let qualified = 0;
      let unqualified = 0;
      let callbacks = 0;
      let dnc = 0;
      let lastDispatchedAt: string | null = null;
      let lastError: string | null = null;

      for (const call of cCalls) {
        if (call.lead_id) attemptedLeads.add(call.lead_id);
        if (!lastDispatchedAt && call.created_at) lastDispatchedAt = call.created_at;
        if (!lastError && call.failure_reason) lastError = call.failure_reason;
        const st = String(call.status || '');
        if (st === 'queued' || st === 'registered' || st === 'initiated') { dialing++; activeCalls++; }
        if (st === 'ringing') { ringing++; activeCalls++; }
        if (st === 'in_progress') { activeCalls++; }
        if (st === 'completed' || st === 'in_progress') connected++;
        if (st === 'completed') completed++;
        if (st === 'no_answer') noAnswer++;
        if (st === 'failed' || st === 'busy' || st === 'no_answer') failed++;

        const disp = outcomeByCallId.get(call.id) || '';
        if (disp === 'QUALIFIED') qualified++;
        else if (disp === 'NOT_QUALIFIED' || disp === 'NOT_INTERESTED' || disp === 'REJECTED') unqualified++;
        else if (disp === 'CALLBACK_REQUESTED' || disp === 'CALLBACK') callbacks++;
        else if (disp === 'DO_NOT_CALL' || disp === 'DNC') dnc++;
      }

      let pendingRetries = 0;
      let processedLeads = 0;
      let pending = 0;
      let dispatching = 0;
      let blocked = 0;
      let nextRetryAt: string | null = null;
      for (const e of cEnrolls) {
        const eState = String(e.state || 'queued');
        const eOutcome = String(e.outcome || '');
        const eAttempts = Number(e.attempt_count ?? 0);
        if (!lastError && (e as any).last_error) lastError = (e as any).last_error;
        if (['canary_filtered', 'dnc', 'invalid_number'].includes(eOutcome) || eState === 'dnc') {
          blocked++;
          if (eState === 'completed' || eState === 'dnc' || eState === 'abandoned') {
            processedLeads++;
          }
        } else if (eOutcome === 'outside_local_hours') {
          pendingRetries++;
          const nAt = (e as any).next_attempt_at;
          if (nAt && (!nextRetryAt || nAt < nextRetryAt)) {
            nextRetryAt = nAt;
          }
        } else if (eState === 'completed' || eState === 'abandoned') {
          processedLeads++;
        } else if (eState === 'calling') {
          dispatching++;
        } else if (eState === 'queued' && eAttempts > 0) {
          pendingRetries++;
          const nAt = (e as any).next_attempt_at;
          if (nAt && (!nextRetryAt || nAt < nextRetryAt)) {
            nextRetryAt = nAt;
          }
        } else if (eState === 'queued') {
          pending++;
        }
      }

      const attempted = Math.max(attemptedLeads.size, processedLeads + pendingRetries);
      const remaining = Math.max(0, totalLeads - processedLeads);
      const effectiveCompleted = Math.max(completed, processedLeads);
      const emailsQueued = cEnrolls.filter((e: any) => ['queued', 'sending', 'retry'].includes(String(e.email_status || ''))).length;
      const emailsOpened = cEnrolls.filter((e: any) => e.email_status === 'opened' || e.email_status === 'clicked' || Boolean(e.email_opened_at)).length;
      const emailsClicked = cEnrolls.filter((e: any) => e.email_status === 'clicked' || Boolean(e.email_clicked_at)).length;
      const emailsSuppressed = cEnrolls.filter((e: any) => e.email_status === 'suppressed').length;
      const enrollEmailsFailed = cEnrolls.filter((e: any) => e.email_status === 'failed').length;
      const enrollEmailsDone = cEnrolls.filter((e: any) =>
        ['sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained', 'failed', 'suppressed', 'skipped'].includes(String(e.email_status || ''))
      ).length;
      const emailsSent = Math.max(
        cEmails.filter((m) => ['accepted', 'delivered', 'delivery_delayed', 'sending', 'bounced', 'complained'].includes(String(m.status))).length,
        cEnrolls.filter((e: any) => ['sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained'].includes(String(e.email_status || ''))).length
      );
      const emailsDelivered = Math.max(
        cEmails.filter((m) => m.status === 'delivered' || m.status === 'accepted').length,
        cEnrolls.filter((e: any) => ['delivered', 'opened', 'clicked'].includes(String(e.email_status || ''))).length
      );
      const emailsBounced = Math.max(
        cEmails.filter((m) => m.status === 'bounced' || m.status === 'complained').length,
        cEnrolls.filter((e: any) => ['bounced', 'complained'].includes(String(e.email_status || ''))).length
      );
      const emailsFailed = Math.max(
        cEmails.filter((m) => m.status === 'failed').length,
        enrollEmailsFailed
      );
      const emailBounceRate = emailsSent > 0 ? Math.round(((emailsBounced + emailsFailed) / emailsSent) * 1000) / 10 : 0;
      const effectiveDoneForProgress = effectiveCompleted > 0 ? effectiveCompleted : enrollEmailsDone;
      const progressPercent = totalLeads > 0 ? Math.min(100, Math.round((effectiveDoneForProgress / totalLeads) * 100)) : 0;

      result[id] = {
        totalLeads,
        attempted: attempted > 0 ? attempted : emailsSent + emailsFailed + emailsSuppressed,
        remaining: effectiveCompleted > 0 ? remaining : Math.max(0, totalLeads - enrollEmailsDone),
        pending,
        dispatching: Math.max(0, dispatching - activeCalls),
        dialing,
        ringing,
        connected,
        unanswered: noAnswer + failed,
        qualified,
        appointments: qualified,
        callbacks,
        dnc,
        noAnswer,
        rejected: unqualified,
        blocked,
        failed,
        failedAnalyses: 0,
        completed: effectiveDoneForProgress,
        progressPercent,
        unqualified,
        pendingRetries,
        nextRetryAt,
        activeCalls,
        lastDispatchedAt,
        lastError,
        emailsQueued,
        emailsSent,
        emailsDelivered,
        emailsOpened,
        emailsClicked,
        emailsBounced,
        emailsFailed,
        emailsSuppressed,
        emailBounceRate,
      };
    }

    return result;
  }

  async delete(id: string, orgId: string): Promise<boolean> {
    if (!isSafeUuidQueryValue(id, this.supabase)) {
      throw new Error('Invalid campaign ID: expected a valid UUID.');
    }
    const { error } = await this.supabase
      .from('campaigns')
      .delete()
      .eq('id', id)
      .eq('organization_id', orgId);
    if (error) throw error;
    return true;
  }

  async getProgress(id: string): Promise<CampaignProgressMetrics> {
    if (!isSafeUuidQueryValue(id, this.supabase)) {
      return {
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
      };
    }
    const { data: enrollments } = await this.supabase
      .from('campaign_enrollments')
      .select('*')
      .eq('campaign_id', id);

    const enrollmentList = (enrollments as any[]) ?? [];
    const totalLeads = enrollmentList.length;

    const { data: calls } = await this.supabase
      .from('call_sessions')
      .select('id, lead_id, status')
      .eq('campaign_id', id);

    const callList = calls ?? [];
    const callIds = callList.map((c) => c.id);

    let outcomeList: any[] = [];
    if (callIds.length > 0) {
      const { data: outcomes } = await this.supabase
        .from('call_outcomes')
        .select('call_session_id, disposition')
        .in('call_session_id', callIds);
      outcomeList = outcomes ?? [];
    }

    let emailList: any[] = [];
    try {
      const { data: emails } = await this.supabase
        .from('email_messages')
        .select('id, status')
        .eq('campaign_id', id);
      emailList = emails ?? [];
    } catch { }

    const outcomeByCallId = new Map<string, string>();
    for (const o of outcomeList) {
      if (o.call_session_id && o.disposition) {
        outcomeByCallId.set(o.call_session_id, String(o.disposition).toUpperCase());
      }
    }

    const attemptedLeads = new Set<string>();
    let connected = 0;
    let completed = 0;
    let failed = 0;
    let qualified = 0;
    let unqualified = 0;
    let callbacks = 0;
    let dnc = 0;

    for (const call of callList) {
      if (call.lead_id) attemptedLeads.add(call.lead_id);
      if (call.status === 'completed' || call.status === 'in_progress') connected++;
      if (call.status === 'completed') completed++;
      if (call.status === 'failed' || call.status === 'busy' || call.status === 'no_answer') failed++;

      const disp = outcomeByCallId.get(call.id) || '';
      if (disp === 'QUALIFIED') qualified++;
      else if (disp === 'NOT_QUALIFIED' || disp === 'NOT_INTERESTED' || disp === 'REJECTED') unqualified++;
      else if (disp === 'CALLBACK_REQUESTED' || disp === 'CALLBACK') callbacks++;
      else if (disp === 'DO_NOT_CALL' || disp === 'DNC') dnc++;
    }

    let pendingRetries = 0;
    let processedLeads = 0;
    for (const e of enrollmentList) {
      const eState = String(e.state || 'queued');
      const eAttempts = Number(e.attempt_count ?? 0);
      if (eState === 'completed' || eState === 'dnc' || eState === 'abandoned') {
        processedLeads++;
      } else if (eState === 'queued' && eAttempts > 0) {
        pendingRetries++;
      }
    }

    const attempted = Math.max(attemptedLeads.size, processedLeads + pendingRetries);
    const remaining = Math.max(0, totalLeads - processedLeads);
    const effectiveCompleted = Math.max(completed, processedLeads);
    const progressPercent = totalLeads > 0 ? Math.min(100, Math.round((effectiveCompleted / totalLeads) * 100)) : 0;

    const emailsQueued = enrollmentList.filter((e: any) => ['queued', 'sending', 'retry'].includes(String(e.email_status || ''))).length;
    const emailsOpened = enrollmentList.filter((e: any) => e.email_status === 'opened' || e.email_status === 'clicked' || Boolean(e.email_opened_at)).length;
    const emailsClicked = enrollmentList.filter((e: any) => e.email_status === 'clicked' || Boolean(e.email_clicked_at)).length;
    const emailsSuppressed = enrollmentList.filter((e: any) => e.email_status === 'suppressed').length;
    const emailsFailed = Math.max(
      emailList.filter((m) => m.status === 'failed').length,
      enrollmentList.filter((e: any) => e.email_status === 'failed').length
    );
    const enrollEmailsDone = enrollmentList.filter((e: any) =>
      ['sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained', 'failed', 'suppressed', 'skipped'].includes(String(e.email_status || ''))
    ).length;

    const emailsSent = Math.max(
      emailList.filter((m) => ['accepted', 'delivered', 'sending', 'bounced', 'complained'].includes(String(m.status))).length,
      enrollmentList.filter((e: any) => ['sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained'].includes(String(e.email_status || ''))).length
    );
    const emailsDelivered = Math.max(
      emailList.filter((m) => m.status === 'delivered' || m.status === 'accepted').length,
      enrollmentList.filter((e: any) => ['delivered', 'opened', 'clicked'].includes(String(e.email_status || ''))).length
    );
    const emailsBounced = Math.max(
      emailList.filter((m) => m.status === 'bounced' || m.status === 'complained').length,
      enrollmentList.filter((e: any) => ['bounced', 'complained'].includes(String(e.email_status || ''))).length
    );

    const effectiveDone = effectiveCompleted > 0 ? effectiveCompleted : enrollEmailsDone;
    const effectiveProgress = totalLeads > 0 ? Math.min(100, Math.round((effectiveDone / totalLeads) * 100)) : 0;

    return {
      totalLeads,
      attempted: attempted > 0 ? attempted : emailsSent + emailsFailed + emailsSuppressed,
      remaining: effectiveCompleted > 0 ? remaining : Math.max(0, totalLeads - enrollEmailsDone),
      connected,
      qualified,
      appointments: qualified,
      callbacks,
      dnc,
      failed,
      completed: effectiveDone,
      progressPercent: effectiveProgress,
      unqualified,
      pendingRetries,
      emailsQueued,
      emailsSent,
      emailsDelivered,
      emailsOpened,
      emailsClicked,
      emailsBounced,
      emailsFailed,
      emailsSuppressed,
    };
  }

  async addLeads(campaignId: string, leadIds: string[], orgId?: string, actorId?: string): Promise<number> {
    if (leadIds.length === 0) return 0;
    if (!isMockDevMode() && !isSafeUuidQueryValue(campaignId, this.supabase)) {
      throw new Error('Invalid campaignId: expected a valid database UUID.');
    }
    const validLeadIds = isMockDevMode() ? leadIds : filterValidUuids(leadIds, this.supabase);
    if (validLeadIds.length === 0) return 0;
    let resolvedOrgId = orgId;
    if (!resolvedOrgId) {
      const camp = await this.getById(campaignId);
      resolvedOrgId = camp?.organization_id;
    }
    if (!resolvedOrgId) throw new Error('Cannot add leads without organization_id');

    if (isMockDevMode()) {
      const store = getDevStore();
      const existingMemberships = new Set(
        store.campaignLeads.filter((cl) => cl.campaign_id === campaignId).map((cl) => cl.lead_id)
      );
      let added = 0;
      for (const leadId of validLeadIds) {
        if (!existingMemberships.has(leadId)) {
          store.campaignLeads.push({
            id: `cl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            organization_id: resolvedOrgId,
            campaign_id: campaignId,
            lead_id: leadId,
            state: 'queued',
            attempt_count: 0,
            outcome: null,
            next_attempt_at: null,
            created_at: new Date().toISOString(),
          } as any);
          existingMemberships.add(leadId);
          added++;
        }
      }
      return added;
    }

    const records = validLeadIds.map((leadId) => ({
      organization_id: resolvedOrgId,
      campaign_id: campaignId,
      lead_id: leadId,
      enrolled_by: actorId && isSafeUuidQueryValue(actorId, this.supabase) ? actorId : null,
    }));

    // Chunked upsert (500 rows/chunk) so 1,000-5,000+ lead campaigns enroll reliably without payload limits
    const INSERT_CHUNK = 500;
    for (let i = 0; i < records.length; i += INSERT_CHUNK) {
      const chunk = records.slice(i, i + INSERT_CHUNK);
      const { error } = await this.supabase
        .from('campaign_enrollments')
        .upsert(chunk, { onConflict: 'campaign_id,lead_id', ignoreDuplicates: true });
      if (error) throw error;
    }

    return validLeadIds.length;
  }

  async findActiveCampaign(orgId: string, excludeId?: string): Promise<CampaignRow | null> {
    if (isMockDevMode()) {
      const store = getDevStore();
      const match = store.campaigns.find(
        (c) =>
          c.organization_id === orgId &&
          (c.status === 'running' || (c.status as string) === 'active') &&
          (!excludeId || c.id !== excludeId)
      );
      return (match as CampaignRow) ?? null;
    }

    let query = this.supabase
      .from('campaigns')
      .select('*')
      .eq('organization_id', orgId)
      .eq('status', 'running');

    if (excludeId) {
      query = query.neq('id', excludeId);
    }

    const { data, error } = await query.limit(1).maybeSingle();
    if (error) throw error;
    return (data as CampaignRow) ?? null;
  }

  async getEnrolledCount(campaignId: string): Promise<number> {
    if (isMockDevMode()) {
      const store = getDevStore();
      return store.campaignLeads.filter((cl) => cl.campaign_id === campaignId).length;
    }
    if (!isSafeUuidQueryValue(campaignId, this.supabase)) return 0;

    const { count, error } = await this.supabase
      .from('campaign_enrollments')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_id', campaignId);

    if (error) throw error;
    return count ?? 0;
  }

  async removeLead(campaignId: string, leadId: string): Promise<boolean> {
    if (!isSafeUuidQueryValue(campaignId, this.supabase) || !isSafeUuidQueryValue(leadId, this.supabase)) {
      return false;
    }
    const { error } = await this.supabase
      .from('campaign_enrollments')
      .delete()
      .eq('campaign_id', campaignId)
      .eq('lead_id', leadId);
    if (error) throw error;
    return true;
  }

  async getLeadMemberships(
    campaignId: string,
    options: { status?: string; state?: string; emailStatus?: string; search?: string; orgId?: string; limit?: number; offset?: number } = {}
  ): Promise<{ memberships: CampaignLeadMembership[]; totalCount: number }> {
    if (!isMockDevMode() && !isSafeUuidQueryValue(campaignId, this.supabase)) {
      return { memberships: [], totalCount: 0 };
    }

    // Optional server-side search by lead name/company/email/phone (scales across 5,000+ leads!)
    let searchLeadIds: string[] | null = null;
    if (options.search && options.search.trim().length > 0) {
      const q = options.search.trim().replace(/[,%()]/g, '');
      if (q.length > 0) {
        let leadSearchQuery = this.supabase
          .from('leads')
          .select('id')
          .or(`name.ilike.%${q}%,company.ilike.%${q}%,email.ilike.%${q}%,phone.ilike.%${q}%`)
          .limit(500);
        if (options.orgId) {
          leadSearchQuery = leadSearchQuery.eq('organization_id', options.orgId);
        }
        const { data: matchedLeads } = await leadSearchQuery;
        searchLeadIds = (matchedLeads ?? []).map((l: any) => l.id);
        if (searchLeadIds.length === 0) {
          return { memberships: [], totalCount: 0 };
        }
      }
    }

    let query = (this.supabase as any)
      .from('campaign_enrollments')
      .select('*', {
        count: 'exact',
      })
      .eq('campaign_id', campaignId);

    if (options.state && options.state !== 'all') {
      query = query.eq('state', options.state);
    }

    if (options.emailStatus && options.emailStatus !== 'all') {
      const es = options.emailStatus.toLowerCase();
      if (es === 'queued') {
        query = query.in('email_status', ['pending', 'queued']);
      } else if (es === 'processing') {
        query = query.in('email_status', ['sending', 'processing']);
      } else if (es === 'retrying') {
        query = query.in('email_status', ['retry', 'retrying']);
      } else if (es === 'skipped') {
        query = query.in('email_status', ['skipped', 'skipped_no_email', 'suppressed', 'cancelled']);
      } else if (es === 'bounced') {
        query = query.in('email_status', ['bounced', 'complained']);
      } else {
        query = query.eq('email_status', es);
      }
    }

    if (searchLeadIds !== null) {
      query = query.in('lead_id', searchLeadIds);
    }

    query = query.order('created_at', { ascending: true });

    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const offset = Math.max(options.offset ?? 0, 0);
    query = query.range(offset, offset + limit - 1);

    const { data: rows, count, error } = await query;
    if (error) throw error;
    if (!rows || rows.length === 0) {
      return { memberships: [], totalCount: count ?? 0 };
    }

    const enrollmentRows = rows as any[];
    const leadIds = enrollmentRows.map((r) => r.lead_id);

    // Fetch leads, calls, and durable campaign_email_jobs in parallel for this page only
    const [leadsRes, callsRes, emailJobsRes] = await Promise.all([
      this.supabase
        .from('leads')
        .select('id, name, phone, company, email, title, status')
        .in('id', leadIds),
      this.supabase
        .from('call_sessions')
        .select('id, lead_id, status, failure_reason, created_at')
        .eq('campaign_id', campaignId)
        .in('lead_id', leadIds)
        .order('created_at', { ascending: false }),
      (this.supabase as any)
        .from('campaign_email_jobs')
        .select('lead_id, status, attempts, last_error, resend_id, sent_at, delivered_at, opened_at, clicked_at, bounced_at, next_attempt_at, updated_at')
        .eq('campaign_id', campaignId)
        .in('lead_id', leadIds),
    ]);

    const leadMap = new Map((leadsRes.data ?? []).map((l) => [l.id, l]));
    const emailJobByLead = new Map<string, any>(((emailJobsRes.data as any[]) ?? []).map((j) => [j.lead_id, j]));
    const callsData = callsRes.data;

    const callsByLead = new Map<string, number>();
    const latestCallStatus = new Map<string, string>();
    const latestCallFailure = new Map<string, string>();
    const latestCallTime = new Map<string, string>();
    for (const c of callsData ?? []) {
      if (c.lead_id) {
        callsByLead.set(c.lead_id, (callsByLead.get(c.lead_id) ?? 0) + 1);
        if (!latestCallStatus.has(c.lead_id)) {
          latestCallStatus.set(c.lead_id, c.status);
          if (c.created_at) latestCallTime.set(c.lead_id, c.created_at);
          if ((c as any).failure_reason) latestCallFailure.set(c.lead_id, (c as any).failure_reason);
        }
      }
    }

    const memberships: CampaignLeadMembership[] = enrollmentRows.map((r) => {
      const lead = leadMap.get(r.lead_id);
      const callAttempts = callsByLead.get(r.lead_id) ?? 0;
      const attempts = Math.max(Number(r.attempt_count ?? 0), callAttempts);
      const latestCallSt = latestCallStatus.get(r.lead_id);
      const status = r.outcome || latestCallSt;
      const state =
        r.state && r.state !== 'queued'
          ? r.state
          : attempts > 0 && !r.next_attempt_at
            ? status === 'completed' || status === 'qualified'
              ? 'completed'
              : r.state || 'queued'
            : 'queued';

      const maxAtt = Number(r.max_attempts ?? 3);
      const isExhausted =
        r.retry_status === 'exhausted' ||
        (state === 'completed' &&
          attempts >= maxAtt &&
          ['no_answer', 'busy', 'rejected', 'call_rejected', 'dial_rejected', 'failed', 'failed_call', 'temporary_failure'].includes(
            String(r.outcome || '').toLowerCase()
          ));

      let callingStatus = 'pending';
      if (latestCallSt === 'ringing') callingStatus = 'ringing';
      else if (latestCallSt === 'in_progress') callingStatus = 'connected';
      else if (latestCallSt === 'registered' || latestCallSt === 'queued' || latestCallSt === 'initiated') callingStatus = 'dialing';
      else if (state === 'calling') callingStatus = 'dispatching';
      else if (['canary_filtered', 'dnc', 'invalid_number'].includes(String(r.outcome || '')) || state === 'dnc') callingStatus = 'blocked';
      else if (String(r.outcome || '') === 'outside_local_hours') callingStatus = 'retry_pending';
      else if (isExhausted) callingStatus = 'exhausted';
      else if (state === 'queued' && attempts > 0) callingStatus = 'retry_pending';
      else if (r.qualification_outcome === 'ANSWERED_NO_DETAILS' || String(r.outcome || '').toLowerCase() === 'answered_no_details') callingStatus = 'answered_no_details';
      else if (r.qualification_outcome === 'QUALIFIED') callingStatus = 'qualified';
      else if (['NOT_QUALIFIED', 'NOT_INTERESTED'].includes(String(r.qualification_outcome || '').toUpperCase())) callingStatus = 'rejected';
      else if (latestCallSt === 'no_answer' || r.outcome === 'no_answer') callingStatus = 'no_answer';
      else if (latestCallSt === 'failed' || r.outcome === 'provider_failed' || r.outcome === 'failed') callingStatus = 'failed';
      else if (state === 'completed') callingStatus = 'completed';

      return {
        id: r.id,
        campaignId: r.campaign_id,
        leadId: r.lead_id,
        state,
        callingStatus,
        retryStatus: r.retry_status ?? (isExhausted ? 'exhausted' : state === 'queued' && attempts > 0 ? 'retry_scheduled' : state === 'completed' ? 'completed' : 'pending'),
        attemptCount: attempts,
        maxAttempts: maxAtt,
        attemptLabel: attempts > 0 ? `Attempt ${Math.min(attempts, maxAtt)} of ${maxAtt}` : `0 of ${maxAtt}`,
        outcome: status ?? null,
        qualificationOutcome: r.qualification_outcome ?? null,
        nextAttemptAt: r.next_attempt_at ?? null,
        lastAttemptAt: r.last_attempt_at ?? latestCallTime.get(r.lead_id) ?? null,
        lastError: r.last_error ?? latestCallFailure.get(r.lead_id) ?? null,
        emailStatus: emailJobByLead.get(r.lead_id)?.status ?? r.email_status ?? 'pending',
        emailSubject: r.email_subject ?? null,
        emailSentAt: emailJobByLead.get(r.lead_id)?.sent_at ?? r.email_sent_at ?? null,
        emailDeliveredAt: emailJobByLead.get(r.lead_id)?.delivered_at ?? r.email_delivered_at ?? null,
        emailOpenedAt: emailJobByLead.get(r.lead_id)?.opened_at ?? r.email_opened_at ?? null,
        emailClickedAt: emailJobByLead.get(r.lead_id)?.clicked_at ?? r.email_clicked_at ?? null,
        emailBouncedAt: emailJobByLead.get(r.lead_id)?.bounced_at ?? r.email_bounced_at ?? null,
        emailLastError: emailJobByLead.get(r.lead_id)?.last_error ?? r.email_last_error ?? null,
        emailAttempts: Number(emailJobByLead.get(r.lead_id)?.attempts ?? r.email_attempts ?? 0),
        emailResendId: emailJobByLead.get(r.lead_id)?.resend_id ?? r.email_resend_id ?? null,
        emailAutomationEventId: r.email_automation_event_id ?? null,
        lead: {
          id: r.lead_id,
          fullName: lead?.name || 'Unknown Contact',
          phone: lead?.phone || '',
          companyName: lead?.company || 'Unknown Company',
          email: lead?.email ?? null,
          jobTitle: lead?.title ?? null,
          status: lead?.status ?? 'NEW',
        },
      };
    });

    return { memberships, totalCount: count ?? 0 };
  }

  /**
   * Atomically claims the next eligible lead candidate from the campaign queue.
   * Supports up to maxAttempts (default 3) retries for 'no_answer' and 'busy' outcomes
   * after the configured retry delay, while never retrying qualified, DNC, voicemail, or terminal leads.
   */
  async claimNextLead(
    campaignId: string,
    workerId: string = 'worker_default'
  ): Promise<ClaimedLeadCandidate | null> {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (isMockDevMode()) {
      const store = getDevStore();
      const candidateRow = store.campaignLeads.find((cl: any) => {
        if (cl.campaign_id !== campaignId) return false;
        if (cl.state === 'completed' || cl.state === 'dnc' || cl.state === 'abandoned') return false;
        if (cl.state === 'calling') return false;
        const maxAtt = Number(cl.max_attempts ?? 3);
        const att = Number(cl.attempt_count ?? 0);
        if (att >= maxAtt) return false;
        if (cl.next_attempt_at && new Date(cl.next_attempt_at).getTime() > nowMs) return false;
        return true;
      });
      if (!candidateRow) return null;
      candidateRow.state = 'calling';
      const lead = store.leads.find((l) => l.id === candidateRow.lead_id);
      if (!lead) return null;
      const [firstName = '', ...rest] = (lead.full_name ?? '').split(' ');
      return {
        campaignLeadId: candidateRow.id,
        leadId: lead.id,
        phone: lead.phone,
        timezone: lead.timezone || 'UTC',
        fullName: lead.full_name,
        firstName,
        lastName: rest.join(' '),
        companyName: lead.company_name || '',
        jobTitle: lead.job_title || '',
        customFields: {},
        attempts: Number(candidateRow.attempt_count ?? 0),
      };
    }

    const campaign = await this.getById(campaignId).catch(() => null);
    if (campaign && campaign.status !== 'running') {
      return null;
    }
    const autoRetryEnabled = (campaign as any)?.auto_retry_enabled !== false;
    const configuredMaxRetries =
      typeof (campaign as any)?.max_retries === 'number'
        ? Math.max(0, Math.min(5, (campaign as any).max_retries))
        : Math.max(0, Number((campaign as any)?.max_attempts_per_lead ?? 3) - 1);
    const campaignMaxAttempts = autoRetryEnabled ? 1 + configuredMaxRetries : 1;

    const { data: enrollments, error: enrollError } = await this.supabase
      .from('campaign_enrollments')
      .select('*')
      .eq('campaign_id', campaignId)
      .order('created_at', { ascending: true });

    if (enrollError || !enrollments || enrollments.length === 0) return null;

    const { data: calls } = await this.supabase
      .from('call_sessions')
      .select('id, lead_id, status, disconnection_reason, created_at')
      .eq('campaign_id', campaignId)
      .order('created_at', { ascending: true });

    const callsByLead = new Map<string, any[]>();
    const activeLeadIds = new Set<string>();
    const activeStatuses = new Set(['queued', 'in_progress', 'ringing', 'initiated', 'registered']);

    for (const c of calls ?? []) {
      if (!c.lead_id) continue;
      const list = callsByLead.get(c.lead_id) ?? [];
      list.push(c);
      callsByLead.set(c.lead_id, list);
      if (activeStatuses.has(String(c.status))) {
        activeLeadIds.add(c.lead_id);
      }
    }

    const retryableOutcomes = new Set([
      'no_answer',
      'busy',
      'rejected',
      'call_rejected',
      'dial_rejected',
      'failed',
      'failed_call',
      'temporary_failure',
      'outside_local_hours',
      'already_in_call',
      'canary_filtered',
      'provider_failed',
    ]);

    const terminalQualificationOutcomes = new Set([
      'QUALIFIED',
      'INTERESTED',
      'TECHNICAL_EVALUATION',
      'COMMERCIAL_DISCUSSION',
      'ANSWERED_NO_DETAILS',
      'DO_NOT_CALL',
      'DNC',
      'INVALID_NUMBER',
      'CALLBACK_REQUESTED',
      'NOT_INTERESTED',
      'NOT_QUALIFIED',
      'VOICEMAIL',
    ]);

    for (const rawEnrollment of enrollments as any[]) {
      const leadId = rawEnrollment.lead_id;
      if (!leadId || activeLeadIds.has(leadId)) continue;

      const state = String(rawEnrollment.state || 'queued');
      if (state === 'completed' || state === 'dnc' || state === 'abandoned' || rawEnrollment.retry_status === 'exhausted') continue;

      if (state === 'calling' && rawEnrollment.claimed_at) {
        const claimedAgeMs = nowMs - new Date(rawEnrollment.claimed_at).getTime();
        if (claimedAgeMs < 5 * 60 * 1000) {
          continue;
        }
      }

      const qualOutcome = String(rawEnrollment.qualification_outcome || '').toUpperCase();
      if (qualOutcome && terminalQualificationOutcomes.has(qualOutcome)) {
        continue;
      }

      const leadCalls = callsByLead.get(leadId) ?? [];
      const attemptCount = Math.max(Number(rawEnrollment.attempt_count ?? 0), leadCalls.length);
      const enrollmentMax = Number(rawEnrollment.max_attempts ?? campaignMaxAttempts ?? 3);
      const maxAttempts = autoRetryEnabled ? Math.min(enrollmentMax, campaignMaxAttempts) : 1;

      if (attemptCount >= maxAttempts) {
        continue;
      }

      // Per-attempt idempotency check prevents duplicate dispatch for the same attempt slot
      const nextAttemptNumber = attemptCount + 1;
      const attemptIdempotencyKey = `camp:${campaignId}:lead:${leadId}:attempt:${nextAttemptNumber}`;
      if (rawEnrollment.last_attempt_idempotency_key === attemptIdempotencyKey && leadCalls.length >= nextAttemptNumber) {
        continue;
      }

      if (attemptCount > 0) {
        if (!autoRetryEnabled) {
          continue;
        }
        const lastCall = leadCalls[leadCalls.length - 1];
        const lastOutcome = String(
          rawEnrollment.outcome ||
          lastCall?.status ||
          lastCall?.disconnection_reason ||
          ''
        ).toLowerCase();

        const isRetryable =
          retryableOutcomes.has(lastOutcome) ||
          lastOutcome.includes('no_answer') ||
          lastOutcome.includes('busy') ||
          lastOutcome.includes('rejected') ||
          lastOutcome.includes('failed');

        if (!isRetryable) {
          continue;
        }

        if (rawEnrollment.next_attempt_at) {
          const nextMs = new Date(rawEnrollment.next_attempt_at).getTime();
          if (!Number.isNaN(nextMs) && nextMs > nowMs) {
            continue;
          }
        }
      }

      const { data: lead, error: leadError } = await this.supabase
        .from('leads')
        .select('id, phone, name, company, title, notes, do_not_call, status, deleted_at')
        .eq('id', leadId)
        .single();

      if (leadError || !lead || (lead as any).deleted_at) {
        continue;
      }

      if ((lead as any).do_not_call || String((lead as any).status).toUpperCase() === 'DNC') {
        try {
          await this.supabase
            .from('campaign_enrollments')
            .update({ state: 'completed', retry_status: 'dnc', outcome: 'dnc', next_attempt_at: null, updated_at: nowIso } as any)
            .eq('id', rawEnrollment.id);
        } catch { }
        continue;
      }

      // Claim enrollment row atomically (concurrency-safe: cannot claim if already calling)
      try {
        const { data: claimed } = await this.supabase
          .from('campaign_enrollments')
          .update({
            state: 'calling',
            claimed_by: workerId,
            claimed_at: nowIso,
            last_attempt_idempotency_key: attemptIdempotencyKey,
            updated_at: nowIso,
          } as any)
          .eq('id', rawEnrollment.id)
          .neq('state', 'calling')
          .select('id');

        if (!claimed || (Array.isArray(claimed) && claimed.length === 0)) {
          continue;
        }
      } catch {
        continue;
      }

      const [firstName = '', ...rest] = (lead.name ?? '').split(' ');
      const lastName = rest.join(' ');

      return {
        campaignLeadId: rawEnrollment.id,
        leadId: lead.id,
        phone: lead.phone,
        timezone: 'UTC',
        fullName: lead.name,
        firstName,
        lastName,
        companyName: lead.company,
        jobTitle: lead.title,
        customFields: {},
        attempts: attemptCount,
      };
    }

    return null;
  }

  async clearPostponedBlocks(campaignId: string): Promise<void> {
    if (isMockDevMode()) return;
    try {
      await this.supabase
        .from('campaign_enrollments')
        .update({
          next_attempt_at: null,
          last_error: null,
          updated_at: new Date().toISOString(),
        } as any)
        .eq('campaign_id', campaignId)
        .eq('state', 'queued')
        .eq('attempt_count', 0)
        .in('outcome', ['canary_filtered', 'outside_local_hours']);
    } catch {
      // Non-blocking
    }
  }

  async updateAttempt(
    campaignLeadId: string,
    outcome: string,
    nextAttemptAt: string | null,
    lastError?: string | null,
    eligibilityMeta?: { resolvedTimezone?: string | null; eligibilityReason?: string | null }
  ): Promise<void> {
    const nowIso = new Date().toISOString();

    if (isMockDevMode()) {
      const store = getDevStore();
      const row = store.campaignLeads.find((cl) => cl.id === campaignLeadId) as any;
      if (row) {
        if (outcome === 'calling') {
          row.state = 'calling';
          row.last_attempt_at = nowIso;
        } else if (outcome === 'dnc' || outcome === 'invalid_number') {
          row.state = 'completed';
          row.outcome = outcome;
          row.next_attempt_at = null;
        } else {
          if (!['outside_local_hours', 'already_in_call', 'canary_filtered'].includes(outcome)) {
            row.attempt_count = Number(row.attempt_count ?? 0) + 1;
          }
          row.outcome = outcome;
          row.next_attempt_at = nextAttemptAt;
          row.state = nextAttemptAt && row.attempt_count < Number(row.max_attempts ?? 3) ? 'queued' : 'completed';
        }
      }
      return;
    }

    try {
      const { data: existing } = await this.supabase
        .from('campaign_enrollments')
        .select('*')
        .eq('id', campaignLeadId)
        .maybeSingle();

      const row = existing as any;
      if (!row) return;

      if (outcome === 'calling') {
        await this.supabase
          .from('campaign_enrollments')
          .update({
            state: 'calling',
            last_attempt_at: nowIso,
            ...(eligibilityMeta?.resolvedTimezone ? { resolved_timezone: eligibilityMeta.resolvedTimezone } : {}),
            ...(eligibilityMeta?.eligibilityReason ? { eligibility_reason: eligibilityMeta.eligibilityReason } : {}),
            ...(eligibilityMeta ? { eligibility_checked_at: nowIso } : {}),
            updated_at: nowIso,
          } as any)
          .eq('id', campaignLeadId);
        return;
      }

      if (outcome === 'dnc' || outcome === 'invalid_number') {
        await this.supabase
          .from('campaign_enrollments')
          .update({
            state: 'completed',
            outcome,
            last_error: lastError ?? null,
            ...(eligibilityMeta?.resolvedTimezone ? { resolved_timezone: eligibilityMeta.resolvedTimezone } : {}),
            ...(eligibilityMeta?.eligibilityReason ? { eligibility_reason: eligibilityMeta.eligibilityReason } : {}),
            ...(eligibilityMeta ? { eligibility_checked_at: nowIso } : {}),
            next_attempt_at: null,
            claimed_by: null,
            claimed_at: null,
            updated_at: nowIso,
          } as any)
          .eq('id', campaignLeadId);
        return;
      }

      const isPostpone = ['outside_local_hours', 'already_in_call', 'canary_filtered'].includes(outcome);
      const currentAttempts = Number(row.attempt_count ?? 0);
      const maxAttempts = Number(row.max_attempts ?? 3);
      const nextAttempts = isPostpone ? currentAttempts : currentAttempts + 1;
      const canRetry = Boolean(nextAttemptAt) && nextAttempts < maxAttempts;

      await this.supabase
        .from('campaign_enrollments')
        .update({
          state: isPostpone ? 'queued' : canRetry ? 'queued' : 'completed',
          ...(eligibilityMeta?.resolvedTimezone ? { resolved_timezone: eligibilityMeta.resolvedTimezone } : {}),
          ...(eligibilityMeta?.eligibilityReason ? { eligibility_reason: eligibilityMeta.eligibilityReason } : {}),
          ...(eligibilityMeta ? { eligibility_checked_at: nowIso } : {}),
          attempt_count: nextAttempts,
          outcome,
          last_error: lastError ?? null,
          next_attempt_at: isPostpone ? nextAttemptAt : canRetry ? nextAttemptAt : null,
          last_attempt_at: isPostpone ? row.last_attempt_at : nowIso,
          claimed_by: null,
          claimed_at: null,
          updated_at: nowIso,
        } as any)
        .eq('id', campaignLeadId);
    } catch { }
  }

  async recordAttemptAndScheduleRetry(params: {
    campaignId: string;
    leadId?: string | null;
    campaignLeadId?: string | null;
    callId?: string | null;
    outcome: string;
    qualificationOutcome?: string | null;
  }): Promise<{ state: string; retryStatus: string; attemptCount: number; maxAttempts: number; nextAttemptAt: string | null }> {
    const nowIso = new Date().toISOString();
    const campaign = await this.getById(params.campaignId).catch(() => null);
    const autoRetryEnabled = (campaign as any)?.auto_retry_enabled !== false;
    const configuredMaxRetries =
      typeof (campaign as any)?.max_retries === 'number'
        ? Math.max(0, Math.min(5, (campaign as any).max_retries))
        : Math.max(0, Number((campaign as any)?.max_attempts_per_lead ?? 3) - 1);
    const maxAttempts = autoRetryEnabled ? 1 + configuredMaxRetries : 1;
    const retryDelayMinutes = Number((campaign as any)?.retry_delay_minutes ?? 60);

    let enrollmentRow: any = null;
    try {
      if (params.campaignLeadId) {
        const { data } = await this.supabase
          .from('campaign_enrollments')
          .select('*')
          .eq('id', params.campaignLeadId)
          .maybeSingle();
        enrollmentRow = data;
      }
      if (!enrollmentRow && params.leadId) {
        const { data } = await this.supabase
          .from('campaign_enrollments')
          .select('*')
          .eq('campaign_id', params.campaignId)
          .eq('lead_id', params.leadId)
          .maybeSingle();
        enrollmentRow = data;
      }
    } catch { }

    let callCount = 0;
    if (params.leadId) {
      try {
        const { count } = await this.supabase
          .from('call_sessions')
          .select('*', { count: 'exact', head: true })
          .eq('campaign_id', params.campaignId)
          .eq('lead_id', params.leadId);
        callCount = count ?? 0;
      } catch { }
    }

    const prevAttempts = Number(enrollmentRow?.attempt_count ?? 0);
    const newAttemptCount = Math.max(prevAttempts + 1, callCount || 1);
    const enrollmentMax = Number(enrollmentRow?.max_attempts ?? maxAttempts);
    const effectiveMax = autoRetryEnabled ? Math.min(enrollmentMax, maxAttempts) : 1;

    const normalizedOutcome = params.outcome.toLowerCase();
    const delayMinutes = computeRetryDelayMinutes(normalizedOutcome, newAttemptCount, retryDelayMinutes, {
      retryOnRejected: true,
    });
    const isCampaignStillRunning = !campaign || campaign.status === 'running';
    const shouldRetry = isCampaignStillRunning && autoRetryEnabled && delayMinutes !== null && newAttemptCount < effectiveMax;
    const nextAttemptAt = shouldRetry
      ? new Date(Date.now() + delayMinutes * 60 * 1000).toISOString()
      : null;
    const nextState = shouldRetry ? 'queued' : 'completed';
    const retryStatus = shouldRetry
      ? 'retry_scheduled'
      : delayMinutes !== null && newAttemptCount >= effectiveMax
        ? 'exhausted'
        : 'completed';

    if (enrollmentRow?.id) {
      try {
        await this.supabase
          .from('campaign_enrollments')
          .update({
            state: nextState,
            retry_status: retryStatus,
            attempt_count: newAttemptCount,
            max_attempts: effectiveMax,
            outcome: normalizedOutcome,
            qualification_outcome: params.qualificationOutcome ?? params.outcome.toUpperCase(),
            last_call_id: params.callId ?? enrollmentRow.last_call_id ?? null,
            last_attempt_at: nowIso,
            next_attempt_at: nextAttemptAt,
            claimed_by: null,
            claimed_at: null,
            updated_at: nowIso,
          } as any)
          .eq('id', enrollmentRow.id);
      } catch { }
    }

    return {
      state: nextState,
      retryStatus,
      attemptCount: newAttemptCount,
      maxAttempts: effectiveMax,
      nextAttemptAt,
    };
  }

  async completeLeadByContext(params: {
    campaignId: string;
    leadId?: string | null;
    campaignLeadId?: string | null;
    callId?: string | null;
    outcome: string;
    qualificationOutcome?: string | null;
  }): Promise<void> {
    const nowIso = new Date().toISOString();
    let enrollmentRow: any = null;
    try {
      if (params.campaignLeadId) {
        const { data } = await this.supabase
          .from('campaign_enrollments')
          .select('*')
          .eq('id', params.campaignLeadId)
          .maybeSingle();
        enrollmentRow = data;
      }
      if (!enrollmentRow && params.leadId) {
        const { data } = await this.supabase
          .from('campaign_enrollments')
          .select('*')
          .eq('campaign_id', params.campaignId)
          .eq('lead_id', params.leadId)
          .maybeSingle();
        enrollmentRow = data;
      }
    } catch { }

    let callCount = 0;
    if (params.leadId) {
      try {
        const { count } = await this.supabase
          .from('call_sessions')
          .select('*', { count: 'exact', head: true })
          .eq('campaign_id', params.campaignId)
          .eq('lead_id', params.leadId);
        callCount = count ?? 0;
      } catch { }
    }

    if (enrollmentRow?.id) {
      const attemptCount = Math.max(Number(enrollmentRow.attempt_count ?? 0) + 1, callCount || 1);
      const normOut = params.outcome.toLowerCase();
      const retryStatus = normOut === 'dnc' || normOut === 'do_not_call' ? 'dnc' : 'completed';
      try {
        await this.supabase
          .from('campaign_enrollments')
          .update({
            state: 'completed',
            retry_status: retryStatus,
            attempt_count: attemptCount,
            outcome: normOut,
            qualification_outcome: params.qualificationOutcome ?? params.outcome.toUpperCase(),
            last_call_id: params.callId ?? enrollmentRow.last_call_id ?? null,
            last_attempt_at: nowIso,
            next_attempt_at: null,
            claimed_by: null,
            claimed_at: null,
            updated_at: nowIso,
          } as any)
          .eq('id', enrollmentRow.id);
      } catch { }
    }
  }

  async releaseClaim(campaignLeadId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    if (isMockDevMode()) {
      const store = getDevStore();
      const row = store.campaignLeads.find((cl) => cl.id === campaignLeadId) as any;
      if (row && row.state === 'calling') {
        row.state = 'queued';
      }
      return;
    }

    try {
      await this.supabase
        .from('campaign_enrollments')
        .update({
          state: 'queued',
          claimed_by: null,
          claimed_at: null,
          updated_at: nowIso,
        } as any)
        .eq('id', campaignLeadId);
    } catch { }
  }

  async completeLead(campaignLeadId: string, outcome: string): Promise<void> {
    const nowIso = new Date().toISOString();
    if (isMockDevMode()) {
      const store = getDevStore();
      const row = store.campaignLeads.find((cl) => cl.id === campaignLeadId) as any;
      if (row) {
        row.state = 'completed';
        row.outcome = outcome;
        row.next_attempt_at = null;
      }
      return;
    }

    try {
      const { data: existing } = await this.supabase
        .from('campaign_enrollments')
        .select('attempt_count')
        .eq('id', campaignLeadId)
        .maybeSingle();

      const attempts = Math.max(1, Number((existing as any)?.attempt_count ?? 0) + 1);
      await this.supabase
        .from('campaign_enrollments')
        .update({
          state: 'completed',
          attempt_count: attempts,
          outcome,
          next_attempt_at: null,
          claimed_by: null,
          claimed_at: null,
          updated_at: nowIso,
        } as any)
        .eq('id', campaignLeadId);
    } catch { }
  }
}
