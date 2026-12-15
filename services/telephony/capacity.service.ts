/**
 * RM DIALER — LIVE RETELL CALL CONCURRENCY & CAMPAIGN CAPACITY SERVICE
 *
 * Responsibilities:
 * 1. Queries the live Retell API (/get-concurrency) to determine actual verified account concurrency
 *    limits without inventing or hardcoding available capacity.
 * 2. Provides atomic database-backed account-wide concurrency slot acquisition, attachment, release,
 *    and stale-lease recovery shared across all running campaigns.
 * 3. Computes real-time capacity telemetry for Dashboard, Campaign Creation, and Scheduler enforcement.
 *    - Never counts queued calls as active calls.
 *    - Never counts ringing calls as connected conversations.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/types';
import { getServerEnv } from '@/lib/env';
import {
  evaluateCallEligibility,
  parseOrgCallingPolicy,
} from '@/lib/telephony/calling-eligibility';

export interface RetellConcurrencySnapshot {
  verified: boolean;
  source: 'retell_api' | 'unavailable';
  fetchedAt: string;
  currentConcurrency: number;
  concurrencyLimit: number;
  baseConcurrency: number;
  purchasedConcurrency: number;
  remainingPurchaseLimit: number;
  burstEnabled: boolean;
  burstLimit: number | null;
  outboundPhoneNumber: string | null;
  phoneNumberRestrictionNote: string | null;
  error: string | null;
}

export interface CampaignConcurrencyBreakdown {
  campaignId: string;
  campaignName: string;
  status: string;
  campaignType: string;
  concurrencyLimit: number;
  activeCalls: number;
  dialingCalls: number;
  ringingCalls: number;
  connectedCalls: number;
  queuedLeads: number;
  completedLeads: number;
  failedLeads: number;
  totalLeads: number;
}

export interface DeferredOrBlockedLeadItem {
  enrollmentId: string;
  leadId: string | null;
  leadName: string;
  company: string;
  phone: string;
  campaignId: string;
  campaignName: string;
  status: 'waiting_window' | 'dnc_blocked' | 'invalid_number' | 'restricted';
  resolvedTimezone: string;
  destinationCountry: string;
  reason: string;
  nextEligibleAt: string | null;
}

export interface CallingEligibilityOverview {
  callingEnabled: boolean;
  continuousExecution: boolean;
  eligibleLeadsNow: number;
  waitingForWindowLeads: number;
  blockedByDncOrRestrictions: number;
  nextEligibleCallingTime: string | null;
  deferredOrBlockedLeads: DeferredOrBlockedLeadItem[];
}

export interface LiveCapacitySnapshot {
  timestamp: string;
  retell: RetellConcurrencySnapshot;
  maxConcurrentCalls: number;
  activeCalls: number;
  availableSlots: number;
  dialingCalls: number;
  ringingCalls: number;
  connectedCalls: number;
  queuedCalls: number;
  completedCalls: number;
  completedCallsToday: number;
  failedCalls: number;
  failedCallsToday: number;
  leadsUploadedToday: number;
  totalLeadsAcrossCampaigns: number;
  averageCallDurationSeconds: number;
  estimatedCompletionMinutes: number | null;
  activeCampaignsCount: number;
  reclaimedStaleSlots: number;
  campaigns: CampaignConcurrencyBreakdown[];
  callingEligibility?: CallingEligibilityOverview;
}

export interface AcquireSlotResult {
  acquired: boolean;
  slotId?: string;
  reason?: string;
  accountActive: number;
  accountLimit: number;
  availableSlots: number;
  campaignActive: number;
  campaignLimit: number;
}

const DIALING_STATUSES = new Set(['initiated', 'registered', 'dialing', 'reserved']);
const RINGING_STATUSES = new Set(['ringing']);
const CONNECTED_STATUSES = new Set(['in_progress', 'answered', 'ai_active', 'connected']);
const FAILED_STATUSES = new Set(['failed', 'no_answer', 'busy', 'cancelled', 'rejected']);

const RETELL_CONCURRENCY_CACHE_MS = 15_000;
let retellConcurrencyCache: { snapshot: RetellConcurrencySnapshot; expiresAt: number } | null = null;
const capacitySnapshotCache = new Map<string, { snapshot: LiveCapacitySnapshot; expiresAt: number }>();
const CAPACITY_SNAPSHOT_CACHE_MS = 4_000;

export function clearRetellConcurrencyCache(): void {
  retellConcurrencyCache = null;
  capacitySnapshotCache.clear();
}

/**
 * Fetches actual live simultaneous call capacity from Retell's /get-concurrency API.
 * Never invents or hardcodes a fake limit if Retell is unreachable or unconfigured.
 */
export async function fetchRetellLiveConcurrency(options?: {
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<RetellConcurrencySnapshot> {
  if (!options?.forceRefresh && !options?.fetchImpl && retellConcurrencyCache && retellConcurrencyCache.expiresAt > Date.now()) {
    return retellConcurrencyCache.snapshot;
  }

  const fetchedAt = new Date().toISOString();
  let apiKey = '';
  let outboundPhoneNumber: string | null = null;
  try {
    const env = getServerEnv();
    apiKey = (env.RETELL_API_KEY || '').trim();
    outboundPhoneNumber = (env.RETELL_PHONE_NUMBER || env.TWILIO_PHONE_NUMBER || '').trim() || null;
  } catch {
    apiKey = '';
  }

  if (!apiKey || apiKey.includes('mock') || apiKey.includes('your-')) {
    return {
      verified: false,
      source: 'unavailable',
      fetchedAt,
      currentConcurrency: 0,
      concurrencyLimit: 0,
      baseConcurrency: 0,
      purchasedConcurrency: 0,
      remainingPurchaseLimit: 0,
      burstEnabled: false,
      burstLimit: null,
      outboundPhoneNumber,
      phoneNumberRestrictionNote: outboundPhoneNumber
        ? `Outbound caller ID ${outboundPhoneNumber} configured.`
        : 'No outbound phone number configured.',
      error: 'RETELL_API_KEY is not configured; cannot verify live Retell concurrency limit.',
    };
  }

  const doFetch = options?.fetchImpl
    ? (url: string) =>
        options.fetchImpl!(url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        })
    : async (url: string) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        try {
          return await fetch(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            signal: controller.signal,
            cache: 'no-store',
          });
        } finally {
          clearTimeout(timer);
        }
      };

  try {
    const res = await doFetch('https://api.retellai.com/get-concurrency');
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return {
        verified: false,
        source: 'unavailable',
        fetchedAt,
        currentConcurrency: 0,
        concurrencyLimit: 0,
        baseConcurrency: 0,
        purchasedConcurrency: 0,
        remainingPurchaseLimit: 0,
        burstEnabled: false,
        burstLimit: null,
        outboundPhoneNumber,
        phoneNumberRestrictionNote: outboundPhoneNumber
          ? `Outbound caller ID ${outboundPhoneNumber} configured.`
          : null,
        error: `Retell /get-concurrency returned HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 120)}` : ''}.`,
      };
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const concurrencyLimit = Number(json.concurrency_limit);
    const currentConcurrency = Math.max(0, Number(json.current_concurrency ?? 0));
    const baseConcurrency = Math.max(0, Number(json.base_concurrency ?? concurrencyLimit ?? 0));
    const purchasedConcurrency = Math.max(0, Number(json.purchased_concurrency ?? 0));
    const remainingPurchaseLimit = Math.max(0, Number(json.remaining_purchase_limit ?? 0));
    const burstEnabled = Boolean(json.concurrency_burst_enabled);
    const burstLimit =
      typeof json.concurrency_burst_limit === 'number' && Number.isFinite(json.concurrency_burst_limit)
        ? json.concurrency_burst_limit
        : null;

    if (!Number.isFinite(concurrencyLimit) || concurrencyLimit <= 0) {
      return {
        verified: false,
        source: 'unavailable',
        fetchedAt,
        currentConcurrency: 0,
        concurrencyLimit: 0,
        baseConcurrency: 0,
        purchasedConcurrency: 0,
        remainingPurchaseLimit: 0,
        burstEnabled: false,
        burstLimit: null,
        outboundPhoneNumber,
        phoneNumberRestrictionNote: null,
        error: 'Retell /get-concurrency response did not contain a valid positive concurrency_limit.',
      };
    }

    const snapshot: RetellConcurrencySnapshot = {
      verified: true,
      source: 'retell_api',
      fetchedAt,
      currentConcurrency,
      concurrencyLimit,
      baseConcurrency,
      purchasedConcurrency,
      remainingPurchaseLimit,
      burstEnabled,
      burstLimit,
      outboundPhoneNumber,
      phoneNumberRestrictionNote: outboundPhoneNumber
        ? `Verified Twilio/Retell SIP trunk (${outboundPhoneNumber}). Sustained account concurrency: ${concurrencyLimit}${burstEnabled && burstLimit ? ` (burst up to ${burstLimit} available)` : ''}.`
        : `Sustained account concurrency: ${concurrencyLimit}.`,
      error: null,
    };

    if (!options?.fetchImpl) {
      retellConcurrencyCache = {
        snapshot,
        expiresAt: Date.now() + RETELL_CONCURRENCY_CACHE_MS,
      };
    }

    return snapshot;
  } catch (err: unknown) {
    return {
      verified: false,
      source: 'unavailable',
      fetchedAt,
      currentConcurrency: 0,
      concurrencyLimit: 0,
      baseConcurrency: 0,
      purchasedConcurrency: 0,
      remainingPurchaseLimit: 0,
      burstEnabled: false,
      burstLimit: null,
      outboundPhoneNumber,
      phoneNumberRestrictionNote: null,
      error: err instanceof Error ? err.message : 'Failed to reach Retell /get-concurrency API.',
    };
  }
}

/**
 * Atomic Database-Backed Account Concurrency Lock Manager
 * Coordinates simultaneous calls across multiple running campaigns and workers.
 */
export class CallConcurrencyLockManager {
  constructor(private readonly supabase: SupabaseClient<Database>) {}

  async reclaimStaleSlots(organizationId: string): Promise<number> {
    try {
      if (typeof (this.supabase as any).rpc === 'function') {
        const { data, error } = await (this.supabase as any).rpc('reclaim_stale_call_concurrency_slots', {
          p_organization_id: organizationId,
        });
        if (!error && typeof data === 'number') return data;
      }
    } catch {
      // Fall through cleanly in mock/test environments
    }
    return 0;
  }

  async acquireSlot(params: {
    organizationId: string;
    campaignId?: string | null;
    enrollmentId?: string | null;
    workerId?: string;
    maxAccountConcurrency: number;
    maxCampaignConcurrency?: number;
    leaseTtlSeconds?: number;
  }): Promise<AcquireSlotResult> {
    const accountLimit = Math.max(1, Math.floor(params.maxAccountConcurrency));
    const campaignLimit = Math.min(
      accountLimit,
      Math.max(1, Math.floor(params.maxCampaignConcurrency ?? accountLimit))
    );

    if (typeof (this.supabase as any).rpc === 'function') {
      const { data, error } = await (this.supabase as any).rpc('acquire_call_concurrency_slot', {
        p_organization_id: params.organizationId,
        p_campaign_id: params.campaignId || null,
        p_enrollment_id: params.enrollmentId || null,
        p_worker_id: params.workerId || 'scheduler',
        p_max_account_concurrency: accountLimit,
        p_max_campaign_concurrency: campaignLimit,
        p_lease_ttl_seconds: params.leaseTtlSeconds ?? 600,
      });

      if (!error && data && typeof data === 'object') {
        const res = data as Record<string, any>;
        return {
          acquired: Boolean(res.acquired),
          slotId: typeof res.slot_id === 'string' ? res.slot_id : undefined,
          reason: typeof res.reason === 'string' ? res.reason : undefined,
          accountActive: Number(res.account_active ?? 0),
          accountLimit: Number(res.account_limit ?? accountLimit),
          availableSlots: Number(res.available_slots ?? 0),
          campaignActive: Number(res.campaign_active ?? 0),
          campaignLimit: Number(res.campaign_limit ?? campaignLimit),
        };
      }
    }

    // Fallback path ONLY when RPC is unavailable (e.g. lightweight mock unit tests)
    const { data: activeRows } = await this.supabase
      .from('call_sessions')
      .select('id, campaign_id, status, ended_at')
      .eq('organization_id', params.organizationId);

    const live = ((activeRows ?? []) as any[]).filter((r) => {
      if (r.ended_at) return false;
      const st = String(r.status || '').toLowerCase();
      return DIALING_STATUSES.has(st) || RINGING_STATUSES.has(st) || CONNECTED_STATUSES.has(st);
    });

    const accountActive = live.length;
    const campaignActive = params.campaignId
      ? live.filter((r) => r.campaign_id === params.campaignId).length
      : 0;

    if (accountActive >= accountLimit) {
      return {
        acquired: false,
        reason: 'account_concurrency_limit_reached',
        accountActive,
        accountLimit,
        availableSlots: 0,
        campaignActive,
        campaignLimit,
      };
    }

    if (params.campaignId && campaignActive >= campaignLimit) {
      return {
        acquired: false,
        reason: 'campaign_concurrency_limit_reached',
        accountActive,
        accountLimit,
        availableSlots: Math.max(0, accountLimit - accountActive),
        campaignActive,
        campaignLimit,
      };
    }

    return {
      acquired: true,
      slotId: `fallback_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      accountActive: accountActive + 1,
      accountLimit,
      availableSlots: Math.max(0, accountLimit - (accountActive + 1)),
      campaignActive: campaignActive + 1,
      campaignLimit,
    };
  }

  async attachCall(params: {
    slotId?: string | null;
    callSessionId: string;
    providerCallId?: string | null;
    state?: 'reserved' | 'dialing' | 'ringing' | 'connected';
  }): Promise<void> {
    if (!params.slotId || params.slotId.startsWith('fallback_')) return;
    try {
      if (typeof (this.supabase as any).rpc === 'function') {
        await (this.supabase as any).rpc('attach_call_to_concurrency_slot', {
          p_slot_id: params.slotId,
          p_call_session_id: params.callSessionId,
          p_provider_call_id: params.providerCallId || null,
          p_state: params.state || 'dialing',
        });
      }
    } catch {
      // Non-fatal
    }
  }

  async releaseSlot(params: {
    organizationId: string;
    slotId?: string | null;
    callSessionId?: string | null;
    providerCallId?: string | null;
    enrollmentId?: string | null;
    reason?: string;
  }): Promise<number> {
    try {
      if (typeof (this.supabase as any).rpc === 'function') {
        const { data, error } = await (this.supabase as any).rpc('release_call_concurrency_slot', {
          p_organization_id: params.organizationId,
          p_slot_id: params.slotId && !params.slotId.startsWith('fallback_') ? params.slotId : null,
          p_call_session_id: params.callSessionId || null,
          p_provider_call_id: params.providerCallId || null,
          p_enrollment_id: params.enrollmentId || null,
          p_reason: params.reason || 'call_ended',
        });
        if (!error && typeof data === 'number') return data;
      }
    } catch {
      // Non-fatal
    }
    return 0;
  }
}

/**
 * Pure calculator for estimated campaign completion time (in minutes).
 * Uses average call duration + ~25s dial/wrap overhead divided by effective active concurrency.
 */
export function estimateCompletionMinutes(params: {
  queuedCalls: number;
  averageCallDurationSeconds: number;
  effectiveConcurrency: number;
}): number | null {
  if (params.queuedCalls <= 0) return null;
  const concurrency = Math.max(1, params.effectiveConcurrency);
  const perCallSeconds = Math.max(30, (params.averageCallDurationSeconds > 0 ? params.averageCallDurationSeconds : 90) + 25);
  const totalMinutes = (params.queuedCalls * perCallSeconds) / (concurrency * 60);
  return Math.max(1, Math.ceil(totalMinutes));
}

/**
 * Computes the complete live campaign capacity & Retell concurrency snapshot for an organization.
 */
export async function getLiveCapacitySnapshot(
  supabase: SupabaseClient<Database>,
  organizationId: string,
  options?: {
    forceRefreshRetell?: boolean;
    fetchImpl?: typeof fetch;
  }
): Promise<LiveCapacitySnapshot> {
  const now = new Date();
  if (!options?.forceRefreshRetell && !options?.fetchImpl) {
    const cached = capacitySnapshotCache.get(organizationId);
    if (cached && cached.expiresAt > now.getTime()) {
      return cached.snapshot;
    }
  }
  const startOfTodayIso = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0)
  ).toISOString();
  const activeLookbackIso = new Date(now.getTime() - 30 * 60 * 1000).toISOString();

  const lockManager = new CallConcurrencyLockManager(supabase);

  const [
    retell,
    reclaimedStaleSlots,
    activeSlotsRes,
    recentCallsRes,
    campaignsRes,
    enrollmentsRes,
    leadsTodayRes,
    orgSettingsRes,
  ] = await Promise.all([
    fetchRetellLiveConcurrency({
      forceRefresh: options?.forceRefreshRetell,
      fetchImpl: options?.fetchImpl,
    }),
    lockManager.reclaimStaleSlots(organizationId),
    Promise.resolve(
      (supabase.from('call_concurrency_slots' as any) as any)
        .select('id, campaign_id, call_session_id, state, expires_at, released_at')
        .eq('organization_id', organizationId)
        .is('released_at', null)
    ).catch(() => ({ data: [] })),
    supabase
      .from('call_sessions')
      .select('id, campaign_id, status, duration_seconds, created_at, ended_at')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .limit(500),
    supabase
      .from('campaigns')
      .select('id, name, status, campaign_type, retry_policy, deleted_at')
      .eq('organization_id', organizationId)
      .is('deleted_at', null)
      .limit(200),
    supabase
      .from('campaign_enrollments')
      .select('id, campaign_id, lead_id, state, attempts, max_attempts, outcome, last_outcome, last_error, next_attempt_at, resolved_timezone, eligibility_reason')
      .eq('organization_id', organizationId)
      .limit(2000),
    supabase
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      .gte('created_at', startOfTodayIso),
    Promise.resolve(
      supabase
        .from('organization_settings')
        .select('*')
        .eq('organization_id', organizationId)
        .maybeSingle()
    ).catch(() => ({ data: null })),
  ]);

  const activeSlots = ((activeSlotsRes?.data ?? []) as any[]).filter(
    (s) => !s.released_at && (!s.expires_at || Date.parse(s.expires_at) > now.getTime())
  );
  const calls = (recentCallsRes?.data ?? []) as any[];
  const campaigns = ((campaignsRes?.data ?? []) as any[]).filter((c) => !c.deleted_at);
  const enrollments = (enrollmentsRes?.data ?? []) as any[];
  const orgSettings = (orgSettingsRes?.data ?? null) as Record<string, any> | null;

  // Determine effective maximum simultaneous call limit:
  // Always grounded in live verified Retell account concurrency (never fabricated).
  let maxConcurrentCalls = retell.verified ? retell.concurrencyLimit : 0;
  const orgExplicitCap = Number(orgSettings?.max_concurrent_calls ?? 0);
  if (retell.verified && Number.isFinite(orgExplicitCap) && orgExplicitCap > 0) {
    maxConcurrentCalls = Math.min(retell.concurrencyLimit, Math.floor(orgExplicitCap));
  }

  // Deduplicate active calls across live call_sessions + active reserved slots.
  // Explicitly NEVER count 'queued' calls as active!
  const activeKeyMap = new Map<string, { campaignId: string | null; bucket: 'dialing' | 'ringing' | 'connected' }>();

  let completedCalls = 0;
  let completedCallsToday = 0;
  let failedCalls = 0;
  let failedCallsToday = 0;
  let durationSum = 0;
  let durationCount = 0;

  for (const cs of calls) {
    const st = String(cs.status || '').toLowerCase();
    const isToday = Boolean(cs.created_at && cs.created_at >= startOfTodayIso);

    if (st === 'completed') {
      completedCalls++;
      if (isToday) completedCallsToday++;
      const dur = Number(cs.duration_seconds ?? 0);
      if (Number.isFinite(dur) && dur > 0) {
        durationSum += dur;
        durationCount++;
      }
    } else if (FAILED_STATUSES.has(st)) {
      failedCalls++;
      if (isToday) failedCallsToday++;
    } else if (!cs.ended_at && (!cs.created_at || cs.created_at >= activeLookbackIso)) {
      if (CONNECTED_STATUSES.has(st)) {
        activeKeyMap.set(`cs:${cs.id}`, { campaignId: cs.campaign_id || null, bucket: 'connected' });
      } else if (RINGING_STATUSES.has(st)) {
        activeKeyMap.set(`cs:${cs.id}`, { campaignId: cs.campaign_id || null, bucket: 'ringing' });
      } else if (DIALING_STATUSES.has(st)) {
        activeKeyMap.set(`cs:${cs.id}`, { campaignId: cs.campaign_id || null, bucket: 'dialing' });
      }
    }
  }

  for (const slot of activeSlots) {
    const key = slot.call_session_id ? `cs:${slot.call_session_id}` : `slot:${slot.id}`;
    if (!activeKeyMap.has(key)) {
      const st = String(slot.state || 'reserved').toLowerCase();
      const bucket: 'dialing' | 'ringing' | 'connected' = CONNECTED_STATUSES.has(st)
        ? 'connected'
        : RINGING_STATUSES.has(st)
          ? 'ringing'
          : 'dialing';
      activeKeyMap.set(key, { campaignId: slot.campaign_id || null, bucket });
    }
  }

  let dialingCalls = 0;
  let ringingCalls = 0;
  let connectedCalls = 0;
  const activeByCampaign = new Map<string, { active: number; dialing: number; ringing: number; connected: number }>();

  for (const entry of activeKeyMap.values()) {
    if (entry.bucket === 'connected') connectedCalls++;
    else if (entry.bucket === 'ringing') ringingCalls++;
    else dialingCalls++;

    if (entry.campaignId) {
      const cur = activeByCampaign.get(entry.campaignId) || { active: 0, dialing: 0, ringing: 0, connected: 0 };
      cur.active++;
      cur[entry.bucket]++;
      activeByCampaign.set(entry.campaignId, cur);
    }
  }

  const dbActiveCalls = dialingCalls + ringingCalls + connectedCalls;
  const activeCalls = Math.max(dbActiveCalls, retell.verified ? retell.currentConcurrency : 0);
  const availableSlots = retell.verified ? Math.max(0, maxConcurrentCalls - activeCalls) : 0;

  // Enrollment aggregations across active/non-archived campaigns
  const activeCampaignIds = new Set(
    campaigns
      .filter((c) => ['running', 'scheduled', 'ready', 'paused'].includes(String(c.status || '').toLowerCase()))
      .map((c) => c.id)
  );
  const enrollStatsByCampaign = new Map<
    string,
    { total: number; queued: number; completed: number; failed: number }
  >();

  let queuedCalls = 0;
  let totalLeadsAcrossCampaigns = 0;

  for (const e of enrollments) {
    const campId = e.campaign_id;
    const stats = enrollStatsByCampaign.get(campId) || { total: 0, queued: 0, completed: 0, failed: 0 };
    stats.total++;
    const state = String(e.state || '').toLowerCase();
    if (state === 'queued' || state === 'pending') {
      stats.queued++;
      if (activeCampaignIds.has(campId)) {
        queuedCalls++;
      }
    } else if (state === 'completed') {
      stats.completed++;
    } else if (state === 'failed' || state === 'exhausted') {
      stats.failed++;
    }
    enrollStatsByCampaign.set(campId, stats);
    totalLeadsAcrossCampaigns++;
  }

  const campaignBreakdown: CampaignConcurrencyBreakdown[] = campaigns
    .filter((c) => ['running', 'scheduled', 'ready', 'paused'].includes(String(c.status || '').toLowerCase()) || activeByCampaign.has(c.id))
    .map((c) => {
      let campLimit = maxConcurrentCalls || 10;
      if (c.retry_policy) {
        try {
          const parsed = typeof c.retry_policy === 'string' ? JSON.parse(c.retry_policy) : c.retry_policy;
          if (typeof parsed?.concurrencyLimit === 'number' && parsed.concurrencyLimit > 0) {
            campLimit = maxConcurrentCalls > 0 ? Math.min(parsed.concurrencyLimit, maxConcurrentCalls) : parsed.concurrencyLimit;
          }
        } catch {
          // Ignore malformed policy
        }
      }
      const act = activeByCampaign.get(c.id) || { active: 0, dialing: 0, ringing: 0, connected: 0 };
      const enr = enrollStatsByCampaign.get(c.id) || { total: 0, queued: 0, completed: 0, failed: 0 };
      return {
        campaignId: c.id,
        campaignName: c.name,
        status: c.status,
        campaignType: c.campaign_type || 'calling',
        concurrencyLimit: campLimit,
        activeCalls: act.active,
        dialingCalls: act.dialing,
        ringingCalls: act.ringing,
        connectedCalls: act.connected,
        queuedLeads: enr.queued,
        completedLeads: enr.completed,
        failedLeads: enr.failed,
        totalLeads: enr.total,
      };
    })
    .sort((a, b) => b.activeCalls - a.activeCalls || b.queuedLeads - a.queuedLeads);

  const runningCampaigns = campaignBreakdown.filter((c) => c.status === 'running');
  const effectiveDispatchConcurrency =
    maxConcurrentCalls > 0
      ? Math.min(
          maxConcurrentCalls,
          Math.max(1, runningCampaigns.reduce((sum, c) => sum + c.concurrencyLimit, 0) || maxConcurrentCalls)
        )
      : 1;

  const averageCallDurationSeconds = durationCount > 0 ? Math.round(durationSum / durationCount) : 0;
  const estimatedCompletionMinutes = estimateCompletionMinutes({
    queuedCalls,
    averageCallDurationSeconds,
    effectiveConcurrency: effectiveDispatchConcurrency,
  });

  // Compute live per-lead calling eligibility & deferral breakdown across active campaigns
  const orgPolicy = parseOrgCallingPolicy(orgSettings);
  const campaignNameMap = new Map<string, string>(campaigns.map((c) => [c.id, c.name]));
  const activeEnrollments = enrollments.filter((e) => activeCampaignIds.has(e.campaign_id));
  const leadIdsForEligibility = Array.from(
    new Set(activeEnrollments.map((e) => e.lead_id).filter(Boolean))
  ).slice(0, 100) as string[];

  const leadMap = new Map<string, any>();
  if (leadIdsForEligibility.length > 0) {
    try {
      const { data: leadRows } = await Promise.resolve(
        supabase
          .from('leads')
          .select('id, name, full_name, company, company_name, phone, phone_e164, country, state, region, timezone, is_dnc, do_not_call, status')
          .eq('organization_id', organizationId)
          .in('id', leadIdsForEligibility)
      ).catch(() => ({ data: [] }));
      for (const lr of (leadRows ?? []) as any[]) {
        leadMap.set(lr.id, lr);
      }
    } catch {
      // Graceful fallback when mock builder lacks .in()
    }
  }

  let eligibleLeadsNow = 0;
  let waitingForWindowLeads = 0;
  let blockedByDncOrRestrictions = 0;
  let earliestNextEligibleMs: number | null = null;
  const deferredOrBlockedLeads: DeferredOrBlockedLeadItem[] = [];

  for (const e of activeEnrollments) {
    const state = String(e.state || '').toLowerCase();
    const outcome = String(e.outcome || e.last_outcome || '').toLowerCase();
    const lead = e.lead_id ? leadMap.get(e.lead_id) : null;
    const leadName = lead?.full_name || lead?.name || 'Lead';
    const company = lead?.company_name || lead?.company || '';
    const phone = lead?.phone_e164 || lead?.phone || '';
    const campName = campaignNameMap.get(e.campaign_id) || 'Campaign';

    if (outcome === 'dnc' || outcome === 'invalid_number') {
      blockedByDncOrRestrictions++;
      if (deferredOrBlockedLeads.length < 30) {
        deferredOrBlockedLeads.push({
          enrollmentId: e.id,
          leadId: e.lead_id || null,
          leadName,
          company,
          phone,
          campaignId: e.campaign_id,
          campaignName: campName,
          status: outcome === 'dnc' ? 'dnc_blocked' : 'invalid_number',
          resolvedTimezone: e.resolved_timezone || lead?.timezone || 'UTC',
          destinationCountry: lead?.country || 'OTHER',
          reason: e.eligibility_reason || e.last_error || (outcome === 'dnc' ? 'Lead is on Do Not Call (DNC) list.' : 'Invalid destination phone number.'),
          nextEligibleAt: null,
        });
      }
      continue;
    }

    if (state !== 'queued' && state !== 'pending') continue;

    if (lead) {
      const decision = evaluateCallEligibility({
        phone,
        country: lead.country || null,
        state: lead.state || lead.region || null,
        leadTimezone: lead.timezone || e.resolved_timezone || null,
        isDnc: Boolean(lead.is_dnc || lead.do_not_call || String(lead.status || '').toLowerCase() === 'dnc'),
        orgPolicy,
        referenceTime: now,
      });

      if (decision.eligible) {
        // Also respect pending retry cooldown if next_attempt_at is in the future
        const nextRetryMs = e.next_attempt_at ? Date.parse(e.next_attempt_at) : NaN;
        if (!Number.isNaN(nextRetryMs) && nextRetryMs > now.getTime() && outcome !== 'outside_local_hours') {
          waitingForWindowLeads++;
          if (earliestNextEligibleMs === null || nextRetryMs < earliestNextEligibleMs) {
            earliestNextEligibleMs = nextRetryMs;
          }
          if (deferredOrBlockedLeads.length < 30) {
            deferredOrBlockedLeads.push({
              enrollmentId: e.id,
              leadId: e.lead_id || null,
              leadName,
              company,
              phone,
              campaignId: e.campaign_id,
              campaignName: campName,
              status: 'waiting_window',
              resolvedTimezone: decision.resolvedTimezone,
              destinationCountry: decision.destinationCountry,
              reason: `Scheduled retry after ${outcome || 'previous attempt'}`,
              nextEligibleAt: e.next_attempt_at,
            });
          }
        } else {
          eligibleLeadsNow++;
        }
      } else if (decision.action === 'block') {
        blockedByDncOrRestrictions++;
        if (deferredOrBlockedLeads.length < 30) {
          deferredOrBlockedLeads.push({
            enrollmentId: e.id,
            leadId: e.lead_id || null,
            leadName,
            company,
            phone,
            campaignId: e.campaign_id,
            campaignName: campName,
            status: decision.reasonCode === 'dnc_blocked' ? 'dnc_blocked' : 'invalid_number',
            resolvedTimezone: decision.resolvedTimezone,
            destinationCountry: decision.destinationCountry,
            reason: decision.reasonMessage,
            nextEligibleAt: null,
          });
        }
      } else {
        waitingForWindowLeads++;
        const nextIso = decision.nextEligibleAt || e.next_attempt_at || null;
        const nextMs = nextIso ? Date.parse(nextIso) : NaN;
        if (!Number.isNaN(nextMs) && (earliestNextEligibleMs === null || nextMs < earliestNextEligibleMs)) {
          earliestNextEligibleMs = nextMs;
        }
        if (deferredOrBlockedLeads.length < 30) {
          deferredOrBlockedLeads.push({
            enrollmentId: e.id,
            leadId: e.lead_id || null,
            leadName,
            company,
            phone,
            campaignId: e.campaign_id,
            campaignName: campName,
            status: decision.reasonCode === 'calling_disabled' ? 'restricted' : 'waiting_window',
            resolvedTimezone: decision.resolvedTimezone,
            destinationCountry: decision.destinationCountry,
            reason: decision.reasonMessage,
            nextEligibleAt: nextIso,
          });
        }
      }
    } else if (outcome === 'outside_local_hours') {
      waitingForWindowLeads++;
      const nextMs = e.next_attempt_at ? Date.parse(e.next_attempt_at) : NaN;
      if (!Number.isNaN(nextMs) && (earliestNextEligibleMs === null || nextMs < earliestNextEligibleMs)) {
        earliestNextEligibleMs = nextMs;
      }
    } else {
      eligibleLeadsNow++;
    }
  }

  const snapshot: LiveCapacitySnapshot = {
    timestamp: now.toISOString(),
    retell,
    maxConcurrentCalls,
    activeCalls,
    availableSlots,
    dialingCalls,
    ringingCalls,
    connectedCalls,
    queuedCalls,
    completedCalls,
    completedCallsToday,
    failedCalls,
    failedCallsToday,
    leadsUploadedToday: Number(leadsTodayRes?.count ?? 0),
    totalLeadsAcrossCampaigns,
    averageCallDurationSeconds,
    estimatedCompletionMinutes,
    activeCampaignsCount: runningCampaigns.length,
    reclaimedStaleSlots,
    campaigns: campaignBreakdown,
    callingEligibility: {
      callingEnabled: orgPolicy.callingEnabled,
      continuousExecution: orgPolicy.continuousExecution,
      eligibleLeadsNow,
      waitingForWindowLeads,
      blockedByDncOrRestrictions,
      nextEligibleCallingTime: earliestNextEligibleMs ? new Date(earliestNextEligibleMs).toISOString() : null,
      deferredOrBlockedLeads,
    },
  };

  if (!options?.fetchImpl) {
    capacitySnapshotCache.set(organizationId, {
      snapshot,
      expiresAt: Date.now() + CAPACITY_SNAPSHOT_CACHE_MS,
    });
  }

  return snapshot;
}
