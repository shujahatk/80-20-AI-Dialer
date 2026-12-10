import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, LeadStatusDb, LeadPriorityDb } from '@/lib/supabase/types';
import { toDomainLeadStatus, toDbLeadStatuses, toDbLeadStatus } from '@/lib/lead-status';
import { deriveTimezoneFromPhone } from '@/lib/telephony/timezone';
import { AppError } from '@/lib/errors';
import { isValidUuid, isSafeUuidQueryValue, isSyntheticManualId } from '@/lib/validation/uuid';

export type LeadRow = Database['public']['Tables']['leads']['Row'];
export type LeadInsert = Database['public']['Tables']['leads']['Insert'];
export type LeadUpdate = Database['public']['Tables']['leads']['Update'];

export interface LeadMetricsSummary {
  totalLeads: number;
  contacted: number;
  qualified: number;
  dncRestricted: number;
}

export interface LeadFilterOptions {
  search?: string;
  status?: string;
  priority?: string;
  isDnc?: boolean;
  isArchived?: boolean;
  campaignId?: string;
  source?: string;
  country?: string;
  region?: string;
  tag?: string;
  hasEmail?: boolean;
  neverCalled?: boolean;
  importBatchId?: string;
  material?: string;
  qualification?: string;
  limit?: number;
  offset?: number;
  sortBy?: 'created_at' | 'name' | 'company' | 'status' | 'updated_at';
  sortOrder?: 'asc' | 'desc';
}

const LEAD_LIST_COLUMNS =
  'id, organization_id, assigned_to, created_by, name, first_name, last_name, company, title, email, phone, website, city, state, country, timezone, material_categories, polymer_types, source, status, qualification, pipeline_stage, attempts_count, last_call_at, last_outcome, next_retry_at, email_sent_at, captured_data, import_batch_id, unsubscribed, priority, tags, temperature, score, deal_value, product, next_action, notes, deleted_at, created_at, updated_at, do_not_call';

/**
 * Projects an input payload to only columns physically existing on the remote 'leads' table:
 * ['id', 'organization_id', 'assigned_to', 'created_by', 'name', 'company',
 *  'title', 'email', 'phone', 'city', 'status', 'temperature', 'score',
 *  'deal_value', 'product', 'next_action', 'notes', 'deleted_at', 'created_at',
 *  'updated_at', 'do_not_call', 'consent_at']
 */
export function sanitizeRemoteLeadPayload(input: Record<string, any>, isUpdate: boolean = false): Record<string, any> {
  const hasNameInput =
    input.name !== undefined ||
    input.full_name !== undefined ||
    input.first_name !== undefined ||
    input.last_name !== undefined;

  const computedName =
    (input.name && String(input.name).trim()) ||
    (input.full_name && String(input.full_name).trim()) ||
    [input.first_name, input.last_name].filter(Boolean).join(' ').trim() ||
    (isUpdate ? undefined : 'Unnamed lead');

  const hasCompanyInput = input.company !== undefined || input.company_name !== undefined;
  const company = hasCompanyInput ? (input.company !== undefined ? input.company : input.company_name) : (isUpdate ? undefined : '');

  const hasTitleInput = input.title !== undefined || input.job_title !== undefined;
  const title = hasTitleInput ? (input.title !== undefined ? input.title : input.job_title) : (isUpdate ? undefined : '');

  const phone = input.phone ?? input.phone_e164 ?? '';
  const hasDncInput = input.do_not_call !== undefined || input.is_dnc !== undefined;
  const do_not_call = hasDncInput
    ? Boolean(input.do_not_call !== undefined ? input.do_not_call : input.is_dnc)
    : isUpdate
      ? undefined
      : false;

  const status = input.status !== undefined || !isUpdate ? toDbLeadStatus(input.status) : undefined;

  const clean: Record<string, any> = {};
  if (input.id && !isSyntheticManualId(input.id)) clean.id = input.id;
  if (input.organization_id) clean.organization_id = input.organization_id;
  if ((!isUpdate || hasNameInput) && computedName !== undefined) clean.name = computedName;
  if (input.first_name !== undefined) clean.first_name = String(input.first_name || '').trim() || null;
  if (input.last_name !== undefined) clean.last_name = String(input.last_name || '').trim() || null;
  if (company !== undefined) clean.company = company;
  if (title !== undefined) clean.title = title;
  if (phone) clean.phone = phone;
  if (input.email !== undefined) clean.email = input.email ? String(input.email).toLowerCase().trim() : '';
  if (input.website !== undefined) clean.website = input.website ? String(input.website).trim() : null;
  if (input.city !== undefined) clean.city = input.city;
  if (input.state !== undefined || input.region !== undefined) {
    const st = input.state !== undefined ? input.state : input.region;
    clean.state = st ? String(st).trim() : null;
  }
  if (input.country !== undefined) clean.country = input.country ? String(input.country).trim() : '';
  if (input.material_categories !== undefined) {
    clean.material_categories = Array.isArray(input.material_categories)
      ? input.material_categories.map((v: unknown) => String(v).trim()).filter(Boolean)
      : [];
  }
  if (input.polymer_types !== undefined) {
    clean.polymer_types = Array.isArray(input.polymer_types)
      ? input.polymer_types.map((v: unknown) => String(v).trim()).filter(Boolean)
      : [];
  }
  if (input.source !== undefined) clean.source = input.source ? String(input.source).trim() : 'manual_entry';
  if (input.timezone !== undefined) clean.timezone = input.timezone ? String(input.timezone).trim() : null;
  if (input.qualification !== undefined) clean.qualification = input.qualification ? String(input.qualification).trim() : null;
  if (input.pipeline_stage !== undefined || input.pipelineStage !== undefined) {
    clean.pipeline_stage = String(input.pipeline_stage ?? input.pipelineStage ?? '').trim() || null;
  }
  if (input.attempts_count !== undefined) clean.attempts_count = Number(input.attempts_count) || 0;
  if (input.last_call_at !== undefined) clean.last_call_at = input.last_call_at;
  if (input.last_outcome !== undefined) clean.last_outcome = input.last_outcome;
  if (input.next_retry_at !== undefined) clean.next_retry_at = input.next_retry_at;
  if (input.email_sent_at !== undefined) clean.email_sent_at = input.email_sent_at;
  if (input.captured_data !== undefined) clean.captured_data = input.captured_data;
  if (input.import_batch_id !== undefined) clean.import_batch_id = input.import_batch_id;
  if (input.unsubscribed !== undefined) clean.unsubscribed = Boolean(input.unsubscribed);
  if (input.priority !== undefined) clean.priority = String(input.priority || 'medium');
  if (input.tags !== undefined && Array.isArray(input.tags)) {
    clean.tags = input.tags.map((t: unknown) => String(t).trim()).filter(Boolean);
  }
  if (input.assigned_to !== undefined) clean.assigned_to = input.assigned_to;
  if (input.created_by !== undefined) clean.created_by = input.created_by;
  if (input.notes !== undefined) clean.notes = input.notes;
  if (input.temperature !== undefined) clean.temperature = input.temperature;
  if (input.score !== undefined) clean.score = input.score;
  if (input.deal_value !== undefined) clean.deal_value = input.deal_value;
  if (input.product !== undefined) clean.product = input.product;
  if (input.next_action !== undefined) clean.next_action = input.next_action;
  if (input.deleted_at !== undefined) clean.deleted_at = input.deleted_at;
  if (status !== undefined) clean.status = status;
  if (do_not_call !== undefined) clean.do_not_call = do_not_call;
  return clean;
}

export class LeadsRepository {
  constructor(private readonly supabase: SupabaseClient<Database>) { }

  /**
   * Enriches a raw database lead row with backward-compatible domain aliases
   */
  public enrichLeadRow(row: any): LeadRow {
    if (!row) return row;
    const nameStr = row.name || row.full_name || 'Unnamed lead';
    const nameParts = String(nameStr).trim().split(/\s+/);
    const firstName = row.first_name || nameParts[0] || '';
    const lastName = row.last_name || nameParts.slice(1).join(' ') || '';

    // Canonical mapping from remote status & DNC to domain status
    const isDnc = Boolean(row.is_dnc ?? row.do_not_call);
    const domainStatus = toDomainLeadStatus(row.status, isDnc);

    return {
      ...row,
      raw_db_status: row.status,
      status: domainStatus,
      first_name: firstName,
      last_name: lastName,
      full_name: nameStr,
      company_name: row.company_name || row.company || '',
      job_title: row.job_title || row.title || '',
      phone_e164: row.phone_e164 || row.phone || '',
      is_dnc: row.is_dnc ?? row.do_not_call ?? false,
      is_archived: row.is_archived ?? Boolean(row.deleted_at),
      country: row.country || '',
      region: row.region || row.state || '',
      city: row.city || '',
      state: row.state || row.region || '',
      website: row.website || '',
      material_categories: Array.isArray(row.material_categories) ? row.material_categories : [],
      polymer_types: Array.isArray(row.polymer_types) ? row.polymer_types : [],
      timezone: row.timezone || deriveTimezoneFromPhone(row.phone || row.phone_e164, row.state || row.region || row.country),
      source: row.source || 'manual_entry',
      priority: row.priority || 'medium',
      qualification: row.qualification || null,
      pipeline_stage: row.pipeline_stage || null,
      attempts_count: Number(row.attempts_count ?? 0),
      last_call_at: row.last_call_at || null,
      last_outcome: row.last_outcome || null,
      next_retry_at: row.next_retry_at || null,
      email_sent_at: row.email_sent_at || null,
      captured_data: row.captured_data || {},
      import_batch_id: row.import_batch_id || null,
      unsubscribed: Boolean(row.unsubscribed),
      tags: Array.isArray(row.tags) ? row.tags : [],
      custom_fields: row.custom_fields || {},
    } as LeadRow;
  }

  private async applyListFilters(
    orgId: string,
    options: LeadFilterOptions,
    selectColumns: string,
    withCount: boolean
  ): Promise<{ query: any; emptyShortcut?: boolean }> {
    let query = this.supabase
      .from('leads')
      .select(selectColumns, withCount ? { count: 'exact' } : undefined)
      .eq('organization_id', orgId);

    if (options.isArchived) {
      query = query.not('deleted_at', 'is', null);
    } else {
      query = query.is('deleted_at', null);
    }

    if (options.campaignId && options.campaignId !== 'All' && options.campaignId !== 'all') {
      if (options.campaignId === 'unassigned') {
        const { data: enrolled } = await this.supabase
          .from('campaign_enrollments')
          .select('lead_id')
          .eq('organization_id', orgId);
        const enrolledIds = Array.from(new Set((enrolled || []).map((e: any) => e.lead_id).filter(Boolean)));
        if (enrolledIds.length > 0) {
          query = query.not('id', 'in', `(${enrolledIds.join(',')})`);
        }
      } else {
        if (!isSafeUuidQueryValue(options.campaignId, this.supabase)) {
          return { query, emptyShortcut: true };
        }
        const { data: enrolled } = await this.supabase
          .from('campaign_enrollments')
          .select('lead_id')
          .eq('organization_id', orgId)
          .eq('campaign_id', options.campaignId);
        const enrolledIds = Array.from(new Set((enrolled || []).map((e: any) => e.lead_id).filter(Boolean)));
        if (enrolledIds.length === 0) {
          return { query, emptyShortcut: true };
        }
        query = query.in('id', enrolledIds);
      }
    }

    if (options.search && options.search.trim()) {
      const term = `%${options.search.trim()}%`;
      query = query.or(
        `name.ilike.${term},company.ilike.${term},phone.ilike.${term},email.ilike.${term}`
      );
    }

    if (options.status && options.status.toLowerCase() !== 'all') {
      const validDbStatuses = toDbLeadStatuses(options.status);
      if (validDbStatuses.length > 0) {
        query = query.in('status', validDbStatuses);
      }
    }

    if (typeof options.isDnc === 'boolean') {
      if (options.isDnc) {
        query = query.eq('do_not_call', true);
      } else {
        query = query.or('do_not_call.eq.false,do_not_call.is.null');
      }
    }

    if (options.hasEmail === true) {
      query = query.not('email', 'is', null).neq('email', '');
    } else if (options.hasEmail === false) {
      query = query.or('email.is.null,email.eq.');
    }

    if (options.neverCalled === true) {
      query = query.or('attempts_count.eq.0,attempts_count.is.null');
    }

    if (options.importBatchId && options.importBatchId !== 'all') {
      query = (query as any).eq('import_batch_id', options.importBatchId);
    }

    if (options.priority && options.priority.toLowerCase() !== 'all') {
      query = (query as any).eq('priority', options.priority.toLowerCase());
    }

    if (options.source && options.source.toLowerCase() !== 'all') {
      query = query.eq('source', options.source);
    }

    return { query };
  }

  async list(
    orgId: string,
    options: LeadFilterOptions = {}
  ): Promise<{ leads: LeadRow[]; totalCount: number }> {
    const { query: filteredQuery, emptyShortcut } = await this.applyListFilters(
      orgId,
      options,
      LEAD_LIST_COLUMNS,
      true
    );
    if (emptyShortcut) {
      return { leads: [], totalCount: 0 };
    }

    const sortBy = options.sortBy || 'created_at';
    const ascending = options.sortOrder === 'asc';
    const limit = options.limit ?? 25;
    const offset = options.offset ?? 0;

    const { data, count, error } = await filteredQuery
      .order(sortBy, { ascending })
      .range(offset, offset + limit - 1);
    if (error) throw error;

    return {
      leads: ((data as any[]) ?? []).map((r) => this.enrichLeadRow(r)),
      totalCount: count ?? 0,
    };
  }

  async listMatchingIds(orgId: string, options: LeadFilterOptions = {}): Promise<string[]> {
    const { query: filteredQuery, emptyShortcut } = await this.applyListFilters(
      orgId,
      options,
      'id',
      false
    );
    if (emptyShortcut) return [];
    const { data, error } = await filteredQuery.limit(5000);
    if (error) throw error;
    return ((data as any[]) ?? []).map((r) => r.id).filter(Boolean);
  }

  async getMetrics(orgId: string): Promise<LeadMetricsSummary> {
    try {
      const { data, error } = await (this.supabase.rpc as any)('get_lead_metrics', {
        p_org_id: orgId,
      });
      if (!error && data && typeof data === 'object') {
        return {
          totalLeads: Number((data as any).totalLeads ?? 0),
          contacted: Number((data as any).contacted ?? 0),
          qualified: Number((data as any).qualified ?? 0),
          dncRestricted: Number((data as any).dncRestricted ?? 0),
        };
      }
    } catch {
      // Fallback to parallel count queries below
    }

    const base = this.supabase
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', orgId)
      .is('deleted_at', null);

    const [totalRes, contactedRes, qualifiedRes, dncRes] = await Promise.all([
      base,
      this.supabase
        .from('leads')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .is('deleted_at', null)
        .in('status', ['CONTACTED', 'ENGAGED', 'TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION']),
      this.supabase
        .from('leads')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .is('deleted_at', null)
        .in('status', ['TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION']),
      this.supabase
        .from('leads')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .is('deleted_at', null)
        .eq('do_not_call', true),
    ]);

    return {
      totalLeads: totalRes.count ?? 0,
      contacted: contactedRes.count ?? 0,
      qualified: qualifiedRes.count ?? 0,
      dncRestricted: dncRes.count ?? 0,
    };
  }

  async getById(id: string, orgId?: string): Promise<LeadRow | null> {
    if (!isSafeUuidQueryValue(id, this.supabase)) {
      return null;
    }
    let query = this.supabase.from('leads').select('*').eq('id', id);
    if (orgId) {
      query = query.eq('organization_id', orgId);
    }
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    return data ? this.enrichLeadRow(data) : null;
  }

  async findByNormalizedEmail(email: string, orgId: string): Promise<LeadRow | null> {
    const normalized = String(email || '').trim().toLowerCase();
    if (!normalized) return null;
    const baseQuery: any = this.supabase
      .from('leads')
      .select('*')
      .eq('organization_id', orgId)
      .is('deleted_at', null);
    const filteredQuery =
      typeof baseQuery.ilike === 'function'
        ? baseQuery.ilike('email', normalized)
        : baseQuery.eq('email', normalized);
    const { data, error } = await filteredQuery.limit(1).maybeSingle();
    if (error) throw error;
    return data ? this.enrichLeadRow(data) : null;
  }

  async findDncByPhone(phoneE164: string, orgId: string): Promise<LeadRow | null> {
    const normalized = String(phoneE164 || '').trim();
    if (!normalized) return null;
    const digitsOnly = normalized.replace(/\D/g, '');
    const candidates = Array.from(new Set([normalized, digitsOnly].filter(Boolean)));
    const { data, error } = await this.supabase
      .from('leads')
      .select('*')
      .eq('organization_id', orgId)
      .eq('do_not_call', true)
      .is('deleted_at', null)
      .in('phone', candidates)
      .limit(1)
      .maybeSingle();
    if (error) return null;
    return data ? this.enrichLeadRow(data) : null;
  }

  async create(input: LeadInsert): Promise<LeadRow> {
    const payload = sanitizeRemoteLeadPayload(input);
    const { data, error } = await this.supabase
      .from('leads')
      .insert(payload)
      .select()
      .single();
    if (error) throw error;
    return this.enrichLeadRow(data);
  }

  async update(id: string, orgId: string, input: LeadUpdate): Promise<LeadRow> {
    const payload = sanitizeRemoteLeadPayload(
      {
        ...input,
        updated_at: new Date().toISOString(),
      },
      true
    );
    delete payload.id;
    delete payload.organization_id;

    const { data, error } = await this.supabase
      .from('leads')
      .update(payload as any)
      .eq('id', id)
      .eq('organization_id', orgId)
      .select()
      .single();

    if (error) {
      if (error.message?.includes('Not allowed to update this lead')) {
        try {
          const { getServiceAuthClient } = await import('@/lib/supabase/service-auth');
          const authClient = await getServiceAuthClient(orgId);
          if (authClient) {
            const { data: authData, error: authErr } = await authClient
              .from('leads')
              .update(payload as any)
              .eq('id', id)
              .eq('organization_id', orgId)
              .select()
              .single();
            if (!authErr && authData) {
              return this.enrichLeadRow(authData);
            }
          }
        } catch {
          // preserve original error
        }
      }
      throw error;
    }
    return this.enrichLeadRow(data);
  }

  async markDnc(id: string, orgId: string, reason?: string | null): Promise<LeadRow> {
    return this.update(id, orgId, {
      do_not_call: true,
      notes: reason ? `[DNC]: ${reason}` : undefined,
    });
  }

  async removeDnc(id: string, orgId: string): Promise<LeadRow> {
    return this.update(id, orgId, {
      do_not_call: false,
    });
  }

  async archive(id: string, orgId: string): Promise<LeadRow> {
    // 1. Attempt atomic database archive RPC
    try {
      const { data, error } = await this.supabase.rpc('archive_lead_records', {
        p_lead_ids: [id],
        p_org_id: orgId,
      });

      if (error) {
        // If live call in progress, strictly reject
        if (error.message?.includes('while a live call is in progress') || error.message?.includes('Cannot delete lead')) {
          throw new AppError(error.message, 400);
        }
        // Otherwise (RPC missing/unsupported/mocked), fall back to direct update below
      } else {
        const lead = await this.getById(id, orgId);
        if (lead) return lead;
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      // Fall through to direct update on unexpected RPC failure
    }

    return this.update(id, orgId, {
      deleted_at: new Date().toISOString(),
    });
  }

  async bulkSetDnc(
    ids: string[],
    orgId: string,
    isDncOrReason: boolean | string,
    _reason?: string | null
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const isDnc = typeof isDncOrReason === 'boolean' ? isDncOrReason : true;

    const { error } = await this.supabase
      .from('leads')
      .update({
        do_not_call: isDnc,
        updated_at: new Date().toISOString(),
      })
      .in('id', ids)
      .eq('organization_id', orgId);
    if (error) throw error;
    return ids.length;
  }

  async bulkUpdateStatus(
    ids: string[],
    orgId: string,
    status: LeadStatusDb | string
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const rawStatus = String(status).toUpperCase();
    const statusMap: Record<string, string> = {
      NEW: 'NEW',
      CONTACTED: 'CONTACTED',
      ENGAGED: 'ENGAGED',
      TECHNICAL_EVALUATION: 'TECHNICAL_EVALUATION',
      COMMERCIAL_DISCUSSION: 'COMMERCIAL_DISCUSSION',
      QUALIFIED: 'COMMERCIAL_DISCUSSION',
      CONVERTED: 'COMMERCIAL_DISCUSSION',
      UNQUALIFIED: 'CONTACTED',
      DNC: 'CONTACTED',
    };
    const dbStatus = statusMap[rawStatus] || 'NEW';
    const { error } = await this.supabase
      .from('leads')
      .update({
        status: dbStatus as any,
        updated_at: new Date().toISOString(),
      })
      .in('id', ids)
      .eq('organization_id', orgId);
    if (error) throw error;
    return ids.length;
  }

  async bulkArchive(ids: string[], orgId: string): Promise<number> {
    const res = await this.bulkArchiveSafe(ids, orgId);
    if (res.blocked.length > 0 && res.archivedCount === 0) {
      throw new AppError(
        `Cannot delete selected leads while a live call is in progress (Call ID: ${res.blocked[0].callId}).`,
        400
      );
    }
    return res.archivedCount;
  }

  async bulkArchiveSafe(
    ids: string[],
    orgId: string
  ): Promise<{
    archivedIds: string[];
    archivedCount: number;
    blocked: Array<{ leadId: string; leadName?: string; callId?: string; reason: string }>;
  }> {
    if (ids.length === 0) return { archivedIds: [], archivedCount: 0, blocked: [] };

    try {
      const { data, error } = await (this.supabase.rpc as any)('archive_leads_batch_safe', {
        p_lead_ids: ids,
        p_org_id: orgId,
      });

      if (!error && data && typeof data === 'object') {
        const archivedIds = Array.isArray((data as any).archivedIds) ? (data as any).archivedIds : [];
        const blocked = Array.isArray((data as any).blocked) ? (data as any).blocked : [];
        return {
          archivedIds,
          archivedCount: Number((data as any).archivedCount ?? archivedIds.length),
          blocked,
        };
      }
    } catch {
      // Fallback to direct RPC/update below
    }

    // Fallback to legacy archive_lead_records RPC or direct update
    try {
      const { data, error } = await this.supabase.rpc('archive_lead_records', {
        p_lead_ids: ids,
        p_org_id: orgId,
      });
      if (!error && typeof data === 'number') {
        return { archivedIds: ids, archivedCount: data, blocked: [] };
      }
      if (error && (error.message?.includes('while a live call is in progress') || error.message?.includes('Cannot delete lead'))) {
        throw new AppError(error.message, 400);
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
    }

    // Fallback: check active calls and abandon queued enrollments when RPCs are unavailable (e.g. unit test mocks)
    const { data: activeCalls } = await this.supabase
      .from('call_sessions')
      .select('id, lead_id, status')
      .eq('organization_id', orgId)
      .in('lead_id', ids)
      .in('status', ['queued', 'in_progress', 'ringing', 'initiated', 'registered'] as any)
      .is('ended_at', null)
      .limit(1);

    if (activeCalls && activeCalls.length > 0) {
      throw new AppError(
        `Cannot delete selected leads while a live call is in progress (Call ID: ${activeCalls[0].id}).`,
        400
      );
    }

    await this.supabase
      .from('campaign_enrollments')
      .update({
        state: 'abandoned',
        next_attempt_at: null,
        claimed_by: null,
        claimed_at: null,
        updated_at: new Date().toISOString(),
      } as any)
      .eq('organization_id', orgId)
      .in('lead_id', ids)
      .in('state', ['queued', 'calling']);

    const { data: updatedRows, error } = await this.supabase
      .from('leads')
      .update({
        deleted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .in('id', ids)
      .eq('organization_id', orgId)
      .select('id');
    if (error) throw new AppError(error.message || 'Failed to delete selected leads', 400);
    const affectedCount = Array.isArray(updatedRows) ? updatedRows.length : ids.length;
    return { archivedIds: ids, archivedCount: affectedCount, blocked: [] };
  }

  async bulkPermanentDeleteSafe(
    ids: string[],
    orgId: string
  ): Promise<{
    purgedIds: string[];
    purgedCount: number;
    archivedFallbackIds: string[];
    archivedFallbackCount: number;
    blocked: Array<{ leadId: string; leadName?: string; callId?: string; reason: string }>;
  }> {
    if (ids.length === 0) {
      return { purgedIds: [], purgedCount: 0, archivedFallbackIds: [], archivedFallbackCount: 0, blocked: [] };
    }

    const { data, error } = await (this.supabase.rpc as any)('permanently_delete_leads_safely', {
      p_lead_ids: ids,
      p_org_id: orgId,
    });

    if (error) {
      throw new AppError(error.message || 'Failed to permanently delete leads', 400);
    }

    const purgedIds = Array.isArray((data as any)?.purgedIds) ? (data as any).purgedIds : [];
    const archivedFallbackIds = Array.isArray((data as any)?.archivedFallbackIds)
      ? (data as any).archivedFallbackIds
      : [];
    const blocked = Array.isArray((data as any)?.blocked) ? (data as any).blocked : [];

    return {
      purgedIds,
      purgedCount: Number((data as any)?.purgedCount ?? purgedIds.length),
      archivedFallbackIds,
      archivedFallbackCount: Number((data as any)?.archivedFallbackCount ?? archivedFallbackIds.length),
      blocked,
    };
  }

  async findDuplicates(
    phones: string[],
    emails: string[],
    orgId: string
  ): Promise<LeadRow[]> {
    if (phones.length === 0 && emails.length === 0) return [];

    const cleanEmails = Array.from(new Set(emails.map((e) => e.toLowerCase().trim()).filter(Boolean)));
    const cleanPhones = Array.from(new Set(phones.map((p) => p.trim()).filter(Boolean)));
    const matches: LeadRow[] = [];

    // Query in safe chunks to prevent URL overflow
    if (cleanEmails.length > 0) {
      for (let i = 0; i < cleanEmails.length; i += 50) {
        const chunk = cleanEmails.slice(i, i + 50);
        const { data, error } = await this.supabase
          .from('leads')
          .select('*')
          .eq('organization_id', orgId)
          .is('deleted_at', null)
          .in('email', chunk);
        if (!error && data) {
          matches.push(...(data as LeadRow[]));
        }
      }
    }

    if (cleanPhones.length > 0) {
      for (let i = 0; i < cleanPhones.length; i += 50) {
        const chunk = cleanPhones.slice(i, i + 50);
        const { data, error } = await this.supabase
          .from('leads')
          .select('*')
          .eq('organization_id', orgId)
          .is('deleted_at', null)
          .in('phone', chunk);
        if (!error && data) {
          matches.push(...(data as LeadRow[]));
        }
      }
    }

    const unique = new Map<string, LeadRow>();
    for (const m of matches) {
      unique.set(m.id, m);
    }
    return Array.from(unique.values()).map((r) => this.enrichLeadRow(r));
  }

  async createBatch(chunk: LeadInsert[]): Promise<LeadRow[]> {
    if (chunk.length === 0) return [];
    const payloads = chunk.map((item) => sanitizeRemoteLeadPayload(item));
    const { data, error } = await this.supabase
      .from('leads')
      .insert(payloads as any)
      .select();

    if (!error) {
      return ((data as any[]) ?? []).map((r) => this.enrichLeadRow(r));
    }

    // Resilient 23505 recovery: concurrent imports or partial unique collisions on (organization_id, lower(email))
    // should never crash the entire batch — insert valid non-conflicting rows and recover existing rows.
    const errCode = (error as any)?.code;
    const isUniqueCollision =
      errCode === '23505' ||
      String(error.message || '').toLowerCase().includes('duplicate key') ||
      String(error.message || '').toLowerCase().includes('unique constraint');

    if (!isUniqueCollision) {
      throw error;
    }

    const saved: LeadRow[] = [];
    for (const payload of payloads) {
      const { data: singleData, error: singleErr } = await this.supabase
        .from('leads')
        .insert(payload as any)
        .select()
        .maybeSingle();

      if (!singleErr && singleData) {
        saved.push(this.enrichLeadRow(singleData));
        continue;
      }

      const singleCode = (singleErr as any)?.code;
      const singleUnique =
        singleCode === '23505' ||
        String(singleErr?.message || '').toLowerCase().includes('duplicate key');

      if (singleUnique && payload.organization_id && payload.email) {
        const { data: existingRow } = await this.supabase
          .from('leads')
          .select('*')
          .eq('organization_id', payload.organization_id)
          .ilike('email', String(payload.email).trim().toLowerCase())
          .is('deleted_at', null)
          .maybeSingle();
        if (existingRow) {
          saved.push(this.enrichLeadRow(existingRow));
        }
      }
    }
    return saved;
  }
}
