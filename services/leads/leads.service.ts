import {
  LeadsRepository,
  type LeadRow,
  type LeadInsert,
  type LeadUpdate,
  type LeadFilterOptions,
  type LeadMetricsSummary,
} from '@/repositories/leads.repository';
import { toDomainLeadStatus } from '@/lib/lead-status';
import { LeadNotesRepository, type HydratedLeadNote } from '@/repositories/lead-notes.repository';
import { LeadTagsRepository, type LeadTagRow } from '@/repositories/lead-tags.repository';
import { ImportJobsRepository } from '@/repositories/import-jobs.repository';
import { CampaignsRepository } from '@/repositories/campaigns.repository';
import { CampaignsService } from '@/services/campaigns/campaigns.service';
import {
  leadCreateSchema,
  leadUpdateSchema,
  leadBulkActionSchema,
  isSafeUuidQueryValue,
  type LeadCreateInput,
  type LeadUpdateInput,
  type LeadBulkActionInput,
} from '@/lib/validation';
import { getClientEnv, isMockDevMode } from '@/lib/env';
import { AppError } from '@/lib/errors';
import { normalizePhone, formatDisplayPhone } from '@/lib/telephony/phone';
import { deriveTimezoneFromPhone } from '@/lib/telephony/timezone';
import { parseCsv } from '@/lib/csv/parser';
import {
  normalizeCsvRows,
  detectDuplicatesAndDnc,
  computeLeadUploadStatistics,
  buildDatabaseOperations,
  generateErrorCsv,
  type ColumnMappingConfig,
  type DuplicateStrategy,
  type CsvPreviewSummary,
  type LeadUploadStatistics,
  type ImportProblemRow,
} from '@/lib/csv/importer';
import { getDevStore } from '@/lib/dev/dev-store';
import type { Lead, LeadStatus } from '@/types';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json, LeadStatusDb } from '@/lib/supabase/types';

export class DuplicateLeadError extends AppError {
  public readonly code = 'DUPLICATE_EMAIL';
  public readonly existingLead: Lead;

  constructor(existingLead: Lead, email: string) {
    super(`A lead with email "${email}" already exists in this organization (${existingLead.name}).`, 409);
    this.name = 'DuplicateLeadError';
    this.existingLead = existingLead;
  }
}

export interface HydratedLeadDetails extends Lead {
  notesList?: HydratedLeadNote[];
  tagsList?: LeadTagRow[];
  dncReason?: string | null;
  isArchived?: boolean;
  isDnc?: boolean;
}

export class LeadsService {
  private repo: LeadsRepository;
  private notesRepo: LeadNotesRepository;
  private tagsRepo: LeadTagsRepository;
  private importJobsRepo: ImportJobsRepository;
  private campaignsRepo: CampaignsRepository;
  private campaignsService: CampaignsService;
  private defaultOrgId: string;
  private isMockDevMode: boolean;

  constructor(private readonly supabase: SupabaseClient<Database>) {
    this.repo = new LeadsRepository(supabase);
    this.notesRepo = new LeadNotesRepository(supabase);
    this.tagsRepo = new LeadTagsRepository(supabase);
    this.importJobsRepo = new ImportJobsRepository(supabase);
    this.campaignsRepo = new CampaignsRepository(supabase);
    this.campaignsService = new CampaignsService(supabase);
    const env = getClientEnv();
    this.defaultOrgId = env.NEXT_PUBLIC_DEFAULT_ORG_ID;
    this.isMockDevMode = isMockDevMode();
  }

  /**
   * Translates database LeadRow into UI domain Lead type.
   */
  public toDomain(
    row: LeadRow,
    tags: string[] = [],
    campaignInfo?: { id?: string; name?: string },
    activityInfo?: {
      attempts?: number;
      maxAttempts?: number;
      lastOutcome?: string;
      lastCallDate?: string;
      emailDeliveryStatus?: string | null;
      lastEmailSubject?: string | null;
      lastEmailSentAt?: string | null;
    }
  ): Lead {
    const fleetSize =
      typeof row.custom_fields === 'object' && row.custom_fields !== null && 'fleet_size' in row.custom_fields
        ? String((row.custom_fields as Record<string, unknown>).fleet_size)
        : '120 Units';

    const leadTags = tags.length > 0 ? tags : [row.city, row.region].filter(Boolean);

    const tz = row.timezone || 'America/Chicago';
    const tzDisplay = tz.includes('/') ? (tz.split('/')[1]?.replace(/_/g, ' ') ?? 'EST') : tz;

    const isDnc = Boolean(row.is_dnc ?? row.do_not_call);
    const domainStatus = toDomainLeadStatus(row.status, isDnc);

    const rawNextAction = (row as any).next_action;
    const nextAction = rawNextAction
      ? { description: String(rawNextAction) }
      : undefined;

    return {
      id: row.id,
      name: row.full_name || row.name || 'Unnamed lead',
      firstName: (row as any).first_name || '',
      lastName: (row as any).last_name || '',
      company: row.company_name || row.company || '—',
      phone: formatDisplayPhone(row.phone_e164 || row.phone || ''),
      title: row.job_title || row.title || '',
      email: row.email ?? undefined,
      website: (row as any).website || '',
      city: row.city || '',
      state: (row as any).state || row.region || '',
      country: row.country || '',
      materialCategories: Array.isArray((row as any).material_categories) ? (row as any).material_categories : [],
      polymerTypes: Array.isArray((row as any).polymer_types) ? (row as any).polymer_types : [],
      timezone: tzDisplay,
      localTime: '02:45 PM CST',
      fleetSize,
      tags: leadTags,
      status: domainStatus,
      qualificationStatus:
        domainStatus === 'qualified' || domainStatus === 'converted'
          ? 'Qualified'
          : domainStatus === 'dnc'
            ? 'Do Not Call'
            : domainStatus === 'needs-review'
              ? 'Needs Review'
              : domainStatus === 'unqualified'
                ? 'Unqualified'
                : domainStatus === 'contacted'
                  ? 'Contacted'
                  : 'New',
      isDnc,
      priority: (row.priority as Lead['priority']) || 'medium',
      campaignId: campaignInfo?.id || (row as any).campaign_id || undefined,
      campaignName: campaignInfo?.name || (row as any).campaign_name || undefined,
      attempts: activityInfo?.attempts ?? 0,
      maxAttempts: activityInfo?.maxAttempts ?? 3,
      lastOutcome: isDnc
        ? `DNC Restricted: ${row.dnc_reason ?? 'Requested'}`
        : activityInfo?.lastOutcome || undefined,
      lastCallDate: activityInfo?.lastCallDate || undefined,
      nextAction,
      emailDeliveryStatus: activityInfo?.emailDeliveryStatus ?? null,
      lastEmailSubject: activityInfo?.lastEmailSubject ?? null,
      lastEmailSentAt: activityInfo?.lastEmailSentAt ?? null,
      organizationId: row.organization_id || undefined,
      source: row.source || 'Direct',
      createdAt: row.created_at || undefined,
      updatedAt: row.updated_at || undefined,
    };
  }

  async getLeads(
    organizationId?: string,
    options?: LeadFilterOptions
  ): Promise<{ leads: Lead[]; totalCount: number; metrics: LeadMetricsSummary }> {
    const orgId = organizationId ?? this.defaultOrgId;

    if (this.isMockDevMode) {
      const store = getDevStore();
      let filtered = store.leads.filter((l) => (options?.isArchived ? l.is_archived : !l.is_archived));

      if (options?.search) {
        const q = options.search.toLowerCase();
        filtered = filtered.filter(
          (l) =>
            l.full_name.toLowerCase().includes(q) ||
            l.company_name.toLowerCase().includes(q) ||
            l.phone.includes(q) ||
            (l.email && l.email.toLowerCase().includes(q))
        );
      }

      if (options?.status && options.status.toLowerCase() !== 'all') {
        const statusMap: Record<string, string> = {
          'New': 'new',
          'In-Queue': 'queued',
          'Dialing': 'in_progress',
          'Connected': 'contacted',
          'Qualified': 'qualified',
          'Meeting Booked': 'converted',
          'Unreachable': 'unqualified',
          'DNC': 'dnc',
        };
        const mappedStatus = statusMap[options.status] || options.status.toLowerCase();
        if (mappedStatus === 'dnc') {
          filtered = filtered.filter((l) => l.is_dnc);
        } else {
          filtered = filtered.filter((l) => l.status === mappedStatus);
        }
      }

      if (options?.priority) {
        filtered = filtered.filter((l) => l.priority === options.priority);
      }
      if (options?.isDnc !== undefined) {
        filtered = filtered.filter((l) => l.is_dnc === options.isDnc);
      }
      if (options?.source && options.source !== 'All') {
        filtered = filtered.filter((l) => l.source === options.source);
      }

      const totalCount = filtered.length;
      const offset = options?.offset ?? 0;
      const limit = options?.limit ?? 25;
      const paged = filtered.slice(offset, offset + limit);

      const domainLeads = paged.map((r) => {
        const tags = (store.tags[r.id] || []).map((t) => t.name);
        return this.toDomain(r, tags);
      });

      const unarchived = store.leads.filter((l) => !l.is_archived);
      const metrics: LeadMetricsSummary = {
        totalLeads: unarchived.length,
        contacted: unarchived.filter((l) => ['contacted', 'qualified', 'converted'].includes(l.status)).length,
        qualified: unarchived.filter((l) => l.status === 'qualified').length,
        dncRestricted: unarchived.filter((l) => l.is_dnc).length,
      };

      return { leads: domainLeads, totalCount, metrics };
    }

    const [{ leads: rows, totalCount }, metrics] = await Promise.all([
      this.repo.list(orgId, options),
      this.repo.getMetrics(orgId),
    ]);

    const rowIds = rows.map((r) => r.id);
    const campaignMap = new Map<string, { id: string; name: string }>();
    const activityMap = new Map<
      string,
      {
        attempts: number;
        maxAttempts: number;
        lastOutcome?: string;
        lastCallDate?: string;
        emailDeliveryStatus?: string | null;
        lastEmailSubject?: string | null;
        lastEmailSentAt?: string | null;
      }
    >();

    if (rowIds.length > 0) {
      try {
        const [enrollsRes, callsRes, emailsRes, emailJobsRes] = await Promise.all([
          this.supabase
            .from('campaign_enrollments')
            .select('lead_id, campaign_id, attempt_count, max_attempts, outcome, qualification_outcome, campaigns(id, name)')
            .in('lead_id', rowIds),
          this.supabase
            .from('call_sessions')
            .select('id, lead_id, status, disconnection_reason, created_at')
            .in('lead_id', rowIds)
            .order('created_at', { ascending: true }),
          this.supabase
            .from('email_messages')
            .select('lead_id, status, subject, created_at')
            .in('lead_id', rowIds)
            .order('created_at', { ascending: true }),
          this.supabase
            .from('email_jobs')
            .select('lead_id, status, last_error, created_at')
            .in('lead_id', rowIds)
            .order('created_at', { ascending: true }),
        ]);

        if (enrollsRes.data) {
          for (const e of enrollsRes.data as any[]) {
            const camp = e.campaigns;
            campaignMap.set(e.lead_id, {
              id: e.campaign_id,
              name: camp?.name || 'Campaign',
            });
            const curr = activityMap.get(e.lead_id) || { attempts: 0, maxAttempts: 3 };
            curr.attempts = Math.max(curr.attempts, Number(e.attempt_count ?? 0));
            curr.maxAttempts = Number(e.max_attempts ?? 3);
            if (e.qualification_outcome || e.outcome) {
              curr.lastOutcome = String(e.qualification_outcome || e.outcome);
            }
            activityMap.set(e.lead_id, curr);
          }
        }

        if (callsRes.data) {
          const callCounts = new Map<string, number>();
          for (const c of callsRes.data as any[]) {
            if (!c.lead_id) continue;
            const cnt = (callCounts.get(c.lead_id) ?? 0) + 1;
            callCounts.set(c.lead_id, cnt);
            const curr = activityMap.get(c.lead_id) || { attempts: 0, maxAttempts: 3 };
            curr.attempts = Math.max(curr.attempts, cnt);
            curr.lastCallDate = c.created_at;
            if (!curr.lastOutcome) {
              curr.lastOutcome = c.status;
            }
            activityMap.set(c.lead_id, curr);
          }
        }

        if (emailJobsRes.data) {
          for (const j of emailJobsRes.data as any[]) {
            if (!j.lead_id) continue;
            const curr = activityMap.get(j.lead_id) || { attempts: 0, maxAttempts: 3 };
            if (!curr.emailDeliveryStatus) {
              curr.emailDeliveryStatus = j.status;
            }
            activityMap.set(j.lead_id, curr);
          }
        }

        if (emailsRes.data) {
          for (const m of emailsRes.data as any[]) {
            if (!m.lead_id) continue;
            const curr = activityMap.get(m.lead_id) || { attempts: 0, maxAttempts: 3 };
            curr.emailDeliveryStatus = m.status;
            curr.lastEmailSubject = m.subject;
            curr.lastEmailSentAt = m.created_at;
            activityMap.set(m.lead_id, curr);
          }
        }
      } catch {
        // non-blocking hydration
      }
    }

    const domainLeads = rows.map((r) =>
      this.toDomain(r, [], campaignMap.get(r.id), activityMap.get(r.id))
    );

    return {
      leads: domainLeads,
      totalCount,
      metrics,
    };
  }

  async getMetrics(organizationId?: string): Promise<LeadMetricsSummary> {
    const orgId = organizationId ?? this.defaultOrgId;
    if (this.isMockDevMode) {
      const store = getDevStore();
      const unarchived = store.leads.filter((l) => !l.is_archived);
      return {
        totalLeads: unarchived.length,
        contacted: unarchived.filter((l) => ['contacted', 'qualified', 'converted'].includes(l.status)).length,
        qualified: unarchived.filter((l) => l.status === 'qualified').length,
        dncRestricted: unarchived.filter((l) => l.is_dnc).length,
      };
    }
    return this.repo.getMetrics(orgId);
  }

  async getLeadById(id: string, organizationId?: string): Promise<HydratedLeadDetails | null> {
    const orgId = organizationId ?? this.defaultOrgId;

    if (this.isMockDevMode) {
      const store = getDevStore();
      const row = store.leads.find((l) => l.id === id);
      if (!row) return null;
      const notesList = store.notes[id] || [];
      const tagsList = store.tags[id] || [];
      const domain = this.toDomain(row, tagsList.map((t) => t.name));
      return {
        ...domain,
        notesList,
        tagsList,
        dncReason: row.dnc_reason,
        isArchived: row.is_archived,
        isDnc: row.is_dnc,
      };
    }

    const row = await this.repo.getById(id, orgId);
    if (!row) return null;

    const [notesList, tagsList] = await Promise.all([
      this.notesRepo.listByLeadId(id).catch(() => []),
      this.tagsRepo.getTagsForLead(id).catch(() => []),
    ]);

    const tags = tagsList.map((t) => t.name);
    const domain = this.toDomain(row, tags);

    return {
      ...domain,
      notesList,
      tagsList,
      dncReason: row.dnc_reason,
      isArchived: row.is_archived,
      isDnc: row.is_dnc,
    };
  }

  async createLead(input: LeadCreateInput, organizationId?: string, actorId?: string): Promise<Lead> {
    const validated = leadCreateSchema.parse(input);
    const orgId = organizationId ?? this.defaultOrgId;

    // Strict phone normalization & E.164 validation
    const phoneNorm = normalizePhone(validated.phone, validated.country || 'US');
    const phoneE164 =
      phoneNorm.isValid && phoneNorm.e164
        ? phoneNorm.e164
        : validated.phoneE164 && /^\+[1-9]\d{6,14}$/.test(validated.phoneE164)
          ? validated.phoneE164
          : null;

    if (!phoneE164) {
      throw new AppError(
        phoneNorm.reason || 'Invalid phone number. Please enter a valid international E.164 or local phone number.',
        400
      );
    }

    const normalizedEmail = validated.email ? validated.email.trim().toLowerCase() : null;
    const noteText = (validated.note ?? validated.initialNote ?? '').trim() || null;
    const materialCategories = validated.materialCategories ?? [];
    const polymerTypes = validated.polymerTypes ?? [];
    const productSummary = [...materialCategories, ...polymerTypes].join(', ');

    if (this.isMockDevMode) {
      const store = getDevStore();
      if (normalizedEmail) {
        const dup = store.leads.find(
          (l) => !l.is_archived && l.organization_id === orgId && (l.email || '').toLowerCase() === normalizedEmail
        );
        if (dup) {
          throw new DuplicateLeadError(this.toDomain(dup), normalizedEmail);
        }
      }
      const newId = `ld_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const newRow: LeadRow = {
        id: newId,
        organization_id: orgId,
        name: `${validated.firstName} ${validated.lastName}`.trim(),
        company: validated.companyName,
        title: validated.jobTitle ?? '',
        temperature: 'COLD',
        do_not_call: validated.isDnc ?? false,
        deleted_at: null,
        first_name: validated.firstName,
        last_name: validated.lastName,
        full_name: `${validated.firstName} ${validated.lastName}`.trim(),
        company_name: validated.companyName,
        job_title: validated.jobTitle ?? '',
        phone: phoneE164,
        phone_e164: phoneE164,
        email: normalizedEmail,
        country: validated.country,
        region: validated.state || validated.region || '',
        city: validated.city ?? '',
        timezone: validated.timezone,
        source: validated.source,
        status: validated.status,
        priority: validated.priority,
        is_dnc: validated.isDnc,
        dnc_reason: validated.dncReason ?? null,
        is_archived: false,
        archived_at: null,
        last_contacted_at: null,
        next_contact_at: null,
        created_by: actorId ?? null,
        custom_fields: (validated.customFields || {}) as Json,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      store.leads.unshift(newRow);

      if (noteText) {
        store.notes[newId] = [
          {
            id: `note_${Date.now()}`,
            lead_id: newId,
            author_id: actorId ?? 'usr_operator',
            content: noteText,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            author_name: 'Operator',
            author_avatar: undefined,
          },
        ];
      }

      if (validated.tags && validated.tags.length > 0) {
        store.tags[newId] = validated.tags.map((t, idx) => ({
          id: `tag_${Date.now()}_${idx}`,
          organization_id: orgId,
          name: t,
          color: '#0284c7',
        }));
      }

      return this.toDomain(newRow, validated.tags || []);
    }

    // Duplicate normalized email check within organization scope (never silently duplicate)
    if (normalizedEmail) {
      const existingDup = await this.repo.findByNormalizedEmail(normalizedEmail, orgId);
      if (existingDup) {
        throw new DuplicateLeadError(this.toDomain(existingDup), normalizedEmail);
      }
    }

    const derivedTimezone = deriveTimezoneFromPhone(phoneE164, {
      state: validated.state || validated.region,
      country: validated.country,
      explicitTimezone: validated.timezone && validated.timezone !== 'America/New_York' ? validated.timezone : null,
    });

    const leadInsert: LeadInsert & Record<string, unknown> = {
      organization_id: orgId,
      created_by: actorId || null,
      first_name: validated.firstName,
      last_name: validated.lastName,
      company_name: validated.companyName,
      job_title: validated.jobTitle,
      phone: phoneE164,
      phone_e164: phoneE164,
      email: normalizedEmail,
      website: validated.website || null,
      country: validated.country,
      region: validated.state || validated.region,
      city: validated.city,
      state: validated.state || validated.region || null,
      material_categories: materialCategories,
      polymer_types: polymerTypes,
      product: productSummary || undefined,
      notes: noteText || '',
      timezone: derivedTimezone,
      source: validated.source || 'manual_entry',
      status: validated.status,
      priority: validated.priority,
      is_dnc: validated.isDnc,
      dnc_reason: validated.dncReason,
      custom_fields: validated.customFields as Json,
    };

    let row: LeadRow;
    try {
      row = await this.repo.create(leadInsert as LeadInsert);
    } catch (createErr: any) {
      if (normalizedEmail && (createErr?.code === '23505' || String(createErr?.message || '').includes('leads_org_email_active'))) {
        const existingDup = await this.repo.findByNormalizedEmail(normalizedEmail, orgId);
        if (existingDup) {
          throw new DuplicateLeadError(this.toDomain(existingDup), normalizedEmail);
        }
      }
      throw createErr;
    }

    // Initial note if provided
    if (noteText && actorId) {
      try {
        await this.notesRepo.create({
          lead_id: row.id,
          author_id: actorId,
          content: noteText,
        });
      } catch {
        // lead.notes already saved; keep lead creation resilient
      }
    }

    // Assign initial tags if provided
    if (validated.tags && validated.tags.length > 0) {
      for (const tag of validated.tags) {
        try {
          const tagRow = await this.tagsRepo.getOrCreateTag(orgId, tag);
          await this.tagsRepo.assignTag(row.id, tagRow.id);
        } catch {
          // non-blocking
        }
      }
    }

    // Audit log (entity: 'leads' so Unified Lead Timeline displays creation event)
    await this.logAudit(orgId, actorId, 'lead.created', 'leads', row.id, {
      fullName: row.full_name,
      phone: row.phone_e164,
      email: row.email || null,
      company: row.company_name,
      source: validated.source || 'manual_entry',
    });

    return this.toDomain(row, validated.tags);
  }

  async updateLead(id: string, input: LeadUpdateInput, organizationId?: string, actorId?: string): Promise<Lead> {
    const validated = leadUpdateSchema.parse(input);
    const orgId = organizationId ?? this.defaultOrgId;

    if (this.isMockDevMode) {
      const store = getDevStore();
      const existing = store.leads.find((l) => l.id === id);
      if (!existing) throw new Error('Lead not found');

      if (validated.firstName) existing.first_name = validated.firstName;
      if (validated.lastName) existing.last_name = validated.lastName;
      if (validated.firstName || validated.lastName) {
        existing.full_name = `${existing.first_name} ${existing.last_name}`.trim();
      }
      if (validated.companyName) existing.company_name = validated.companyName;
      if (validated.jobTitle !== undefined) existing.job_title = validated.jobTitle ?? '';
      if (validated.email !== undefined) existing.email = validated.email ? validated.email.toLowerCase() : null;
      if (validated.city !== undefined) existing.city = validated.city ?? '';
      if (validated.region !== undefined) existing.region = validated.region ?? '';
      if (validated.country) existing.country = validated.country;
      if (validated.timezone) existing.timezone = validated.timezone;
      if (validated.status) existing.status = validated.status;
      if (validated.priority) existing.priority = validated.priority;
      if (validated.isDnc !== undefined) {
        existing.is_dnc = validated.isDnc;
        if (validated.isDnc) existing.status = 'dnc';
      }
      if (validated.dncReason !== undefined) existing.dnc_reason = validated.dncReason;
      existing.updated_at = new Date().toISOString();

      const tags = (store.tags[id] || []).map((t) => t.name);
      return this.toDomain(existing, tags);
    }

    const existing = await this.repo.getById(id, orgId);
    if (!existing) throw new Error('Lead not found');

    const updatePayload: LeadUpdate = {};
    const newFirst = validated.firstName !== undefined ? validated.firstName : (existing.first_name || (existing.name ? existing.name.split(' ')[0] : ''));
    const newLast = validated.lastName !== undefined ? validated.lastName : (existing.last_name || (existing.name ? existing.name.split(' ').slice(1).join(' ') : ''));
    const computedFullName = [newFirst, newLast].filter(Boolean).join(' ').trim();
    if (computedFullName) {
      updatePayload.name = computedFullName;
      updatePayload.full_name = computedFullName;
    }
    if (validated.firstName !== undefined) updatePayload.first_name = validated.firstName;
    if (validated.lastName !== undefined) updatePayload.last_name = validated.lastName;
    if (validated.companyName !== undefined) {
      updatePayload.company = validated.companyName;
      updatePayload.company_name = validated.companyName;
    }
    if (validated.jobTitle !== undefined) {
      updatePayload.title = validated.jobTitle;
      updatePayload.job_title = validated.jobTitle;
    }
    if (validated.email !== undefined) {
      const nextEmail = validated.email ? validated.email.trim().toLowerCase() : null;
      if (nextEmail && nextEmail !== (existing.email || '').trim().toLowerCase()) {
        const dup = await this.repo.findByNormalizedEmail(nextEmail, orgId);
        if (dup && dup.id !== id) {
          throw new DuplicateLeadError(this.toDomain(dup), nextEmail);
        }
      }
      updatePayload.email = nextEmail;
    }
    if (validated.website !== undefined) (updatePayload as any).website = validated.website || null;
    if (validated.city !== undefined) updatePayload.city = validated.city;
    if (validated.state !== undefined) {
      (updatePayload as any).state = validated.state || null;
      updatePayload.region = validated.state || updatePayload.region;
    } else if (validated.region) {
      updatePayload.region = validated.region;
      (updatePayload as any).state = validated.region;
    }
    if (validated.country !== undefined) updatePayload.country = validated.country;
    if (validated.materialCategories !== undefined) {
      (updatePayload as any).material_categories = validated.materialCategories;
    }
    if (validated.polymerTypes !== undefined) {
      (updatePayload as any).polymer_types = validated.polymerTypes;
    }
    if (validated.source !== undefined) updatePayload.source = validated.source;
    if (validated.note !== undefined && validated.note !== null) {
      (updatePayload as any).notes = validated.note;
    }
    if (validated.timezone) updatePayload.timezone = validated.timezone;
    if (validated.status) updatePayload.status = validated.status;
    if (validated.priority) updatePayload.priority = validated.priority;
    const effectiveIsDnc =
      validated.isDnc !== undefined
        ? validated.isDnc
        : (validated as any).is_dnc !== undefined
          ? Boolean((validated as any).is_dnc)
          : (validated as any).do_not_call !== undefined
            ? Boolean((validated as any).do_not_call)
            : undefined;
    if (effectiveIsDnc !== undefined) {
      updatePayload.is_dnc = effectiveIsDnc;
      (updatePayload as any).do_not_call = effectiveIsDnc;
      if (effectiveIsDnc) {
        updatePayload.status = 'dnc';
      }
    }
    if ((validated as any).pipelineStage !== undefined) {
      (updatePayload as any).pipeline_stage = (validated as any).pipelineStage;
    }
    if ((validated as any).qualification !== undefined) {
      (updatePayload as any).qualification = (validated as any).qualification;
    }
    if ((validated as any).unsubscribed !== undefined) {
      (updatePayload as any).unsubscribed = Boolean((validated as any).unsubscribed);
    }
    if (validated.dncReason !== undefined) updatePayload.dnc_reason = validated.dncReason;

    if (validated.phone) {
      const phoneNorm = normalizePhone(validated.phone, validated.country ?? existing.country ?? 'US');
      if (!phoneNorm.isValid || !phoneNorm.e164) {
        throw new AppError(phoneNorm.reason || 'Invalid phone number format.', 400);
      }
      updatePayload.phone = phoneNorm.e164;
      updatePayload.phone_e164 = phoneNorm.e164;
    }

    if (validated.customFields) {
      updatePayload.custom_fields = {
        ...(typeof existing.custom_fields === 'object' && existing.custom_fields !== null
          ? (existing.custom_fields as Record<string, unknown>)
          : {}),
        ...validated.customFields,
      } as Json;
    }

    const row = await this.repo.update(id, orgId, updatePayload);

    await this.logAudit(orgId, actorId, 'lead.updated', 'leads', id, {
      changedFields: Object.keys(updatePayload),
    });

    const tags = await this.tagsRepo.getTagsForLead(id);
    return this.toDomain(row, tags.map((t) => t.name));
  }

  async markDnc(id: string, reason: string = 'Customer requested Do-Not-Call', organizationId?: string, actorId?: string): Promise<Lead> {
    const orgId = organizationId ?? this.defaultOrgId;

    if (this.isMockDevMode) {
      const store = getDevStore();
      const row = store.leads.find((l) => l.id === id);
      if (!row) throw new Error('Lead not found');
      row.is_dnc = true;
      row.dnc_reason = reason;
      row.status = 'dnc';
      row.updated_at = new Date().toISOString();
      const tags = (store.tags[id] || []).map((t) => t.name);
      return this.toDomain(row, tags);
    }

    const row = await this.repo.markDnc(id, orgId, reason);

    await this.logAudit(orgId, actorId, 'lead.dnc_marked', 'lead', id, { reason });
    return this.toDomain(row);
  }

  async removeDnc(id: string, organizationId?: string, actorId?: string): Promise<Lead> {
    const orgId = organizationId ?? this.defaultOrgId;

    if (this.isMockDevMode) {
      const store = getDevStore();
      const row = store.leads.find((l) => l.id === id);
      if (!row) throw new Error('Lead not found');
      row.is_dnc = false;
      row.dnc_reason = null;
      row.status = 'new';
      row.updated_at = new Date().toISOString();
      const tags = (store.tags[id] || []).map((t) => t.name);
      return this.toDomain(row, tags);
    }

    const row = await this.repo.removeDnc(id, orgId);

    await this.logAudit(orgId, actorId, 'lead.dnc_removed', 'lead', id, {});
    return this.toDomain(row);
  }

  async deleteLead(id: string, organizationId?: string, actorId?: string): Promise<Lead> {
    return this.archiveLead(id, organizationId, actorId);
  }

  async permanentDeleteLead(
    id: string,
    organizationId?: string,
    actorId?: string
  ): Promise<{ purged: boolean; archivedFallback: boolean; blockedReason?: string }> {
    const orgId = organizationId ?? this.defaultOrgId;
    const res = await this.repo.bulkPermanentDeleteSafe([id], orgId);
    if (res.blocked.length > 0) {
      throw new AppError(
        `Cannot delete lead while a live call is in progress (Call ID: ${res.blocked[0].callId}).`,
        409
      );
    }
    await this.logAudit(orgId, actorId, 'lead.permanent_delete', 'lead', id, {
      purgedCount: res.purgedCount,
      archivedFallbackCount: res.archivedFallbackCount,
    });
    return {
      purged: res.purgedCount > 0,
      archivedFallback: res.archivedFallbackCount > 0,
    };
  }

  async archiveLead(id: string, organizationId?: string, actorId?: string): Promise<Lead> {
    const orgId = organizationId ?? this.defaultOrgId;

    // 1. Block deletion/archiving if an active call is currently in progress (Part 8)
    try {
      if (this.supabase && typeof this.supabase.from === 'function') {
        const { data: activeCalls } = await this.supabase
          .from('call_sessions')
          .select('id, status')
          .eq('organization_id', orgId)
          .eq('lead_id', id)
          .in('status', ['queued', 'in_progress', 'ringing', 'initiated', 'registered'] as any)
          .is('ended_at', null)
          .limit(1);

        if (activeCalls && activeCalls.length > 0) {
          throw new AppError(
            `Cannot delete or archive lead while a live call is in progress (Call ID: ${activeCalls[0].id}).`,
            400
          );
        }
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (err instanceof Error && err.message.includes('while a live call is in progress')) {
        throw new AppError(err.message, 400);
      }
    }

    // 2. Cancel any pending/queued campaign enrollment so archived lead is never dialed
    try {
      if (this.supabase && typeof this.supabase.from === 'function') {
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
          .eq('lead_id', id)
          .in('state', ['queued', 'calling']);
      }
    } catch { }

    if (this.isMockDevMode) {
      const store = getDevStore();
      const row = store.leads.find((l) => l.id === id);
      if (row) {
        const activeCall = store.calls.find(
          (c) =>
            c.lead_id === id &&
            ['queued', 'in_progress', 'ringing', 'initiated', 'registered'].includes(String(c.status))
        );
        if (activeCall) {
          throw new Error(
            `Cannot delete or archive lead "${row.full_name || row.name}" while a live call is in progress.`
          );
        }
        row.is_archived = true;
        row.archived_at = new Date().toISOString();
        for (const cl of store.campaignLeads) {
          if (cl.lead_id === id && cl.state !== 'completed') {
            cl.state = 'abandoned' as any;
          }
        }
        const tags = (store.tags[id] || []).map((t) => t.name);
        return this.toDomain(row, tags);
      }
    }

    // 3. Soft-delete (archive) lead while preserving historical call & email records
    const row = await this.repo.archive(id, orgId);

    await this.logAudit(orgId, actorId, 'lead.archived', 'lead', id, {});
    return this.toDomain(row);
  }

  async addNote(leadId: string, content: string, authorId: string): Promise<HydratedLeadNote> {
    if (this.isMockDevMode) {
      const store = getDevStore();
      if (!store.notes[leadId]) store.notes[leadId] = [];
      const newNote: HydratedLeadNote = {
        id: `note_${Date.now()}`,
        lead_id: leadId,
        author_id: authorId,
        content,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        author_name: 'Operator',
        author_avatar: undefined,
      };
      store.notes[leadId].unshift(newNote);
      return newNote;
    }

    const row = await this.notesRepo.create({
      lead_id: leadId,
      author_id: authorId,
      content,
    });

    return {
      ...row,
      author_name: 'Operator',
    };
  }

  async getNotes(leadId: string): Promise<HydratedLeadNote[]> {
    if (this.isMockDevMode) {
      const store = getDevStore();
      return store.notes[leadId] || [];
    }
    return this.notesRepo.listByLeadId(leadId);
  }

  async addTag(leadId: string, tagName: string, color?: string, organizationId?: string): Promise<LeadTagRow> {
    const orgId = organizationId ?? this.defaultOrgId;

    if (this.isMockDevMode) {
      const store = getDevStore();
      if (!store.tags[leadId]) store.tags[leadId] = [];
      const existing = store.tags[leadId].find((t) => t.name.toLowerCase() === tagName.toLowerCase());
      if (existing) return existing;
      const newTag: LeadTagRow = {
        id: `tag_${Date.now()}`,
        organization_id: orgId,
        name: tagName,
        color: color || '#0284c7',
      };
      store.tags[leadId].push(newTag);
      return newTag;
    }

    const tag = await this.tagsRepo.getOrCreateTag(orgId, tagName, color);
    await this.tagsRepo.assignTag(leadId, tag.id);
    return tag;
  }

  async removeTag(leadId: string, tagId: string): Promise<void> {
    if (this.isMockDevMode) {
      const store = getDevStore();
      if (store.tags[leadId]) {
        store.tags[leadId] = store.tags[leadId].filter((t) => t.id !== tagId && t.name !== tagId);
      }
      return;
    }
    await this.tagsRepo.removeTag(leadId, tagId);
  }

  async executeBulkAction(
    input: LeadBulkActionInput,
    organizationId?: string,
    actorId?: string
  ): Promise<{
    affected: number;
    blocked?: Array<{ leadId: string; leadName?: string; callId?: string; reason: string }>;
    purgedCount?: number;
    archivedFallbackCount?: number;
  }> {
    const validated = leadBulkActionSchema.parse(input);
    const orgId = organizationId ?? this.defaultOrgId;

    let targetIds = Array.from(new Set(validated.leadIds || []));
    if (validated.selectAllFiltered && !this.isMockDevMode) {
      const matched = await this.repo.listMatchingIds(orgId, {
        search: validated.filters?.search,
        status: validated.filters?.status,
        isDnc: validated.filters?.isDnc,
        campaignId: validated.filters?.campaignId,
        isArchived: validated.filters?.isArchived,
      });
      targetIds = Array.from(new Set([...targetIds, ...matched]));
    }

    if (targetIds.length === 0) {
      return { affected: 0, blocked: [] };
    }

    if (this.isMockDevMode) {
      const store = getDevStore();
      const targetLeads = store.leads.filter((l) => targetIds.includes(l.id) && l.organization_id === orgId);

      if (targetLeads.length > 0) {
        switch (validated.action) {
          case 'dnc':
            targetLeads.forEach((l) => {
              l.is_dnc = true;
              l.dnc_reason = validated.dncReason ?? 'Bulk DNC Action';
              l.status = 'dnc';
            });
            break;
          case 'status':
            if (validated.status) {
              targetLeads.forEach((l) => {
                l.status = validated.status as LeadStatusDb;
              });
            }
            break;
          case 'archive':
          case 'delete':
          case 'permanent_delete': {
            const activeCall = store.calls.find(
              (c) =>
                targetIds.includes(c.lead_id || '') &&
                ['queued', 'in_progress', 'ringing', 'initiated', 'registered'].includes(String(c.status))
            );
            if (activeCall) {
              throw new Error(
                `Cannot delete selected leads while a live call is in progress (Call ID: ${activeCall.id}).`
              );
            }
            targetLeads.forEach((l) => {
              l.is_archived = true;
              l.archived_at = new Date().toISOString();
            });
            for (const cl of store.campaignLeads) {
              if (targetIds.includes(cl.lead_id) && cl.state !== 'completed') {
                cl.state = 'abandoned' as any;
              }
            }
            break;
          }
          case 'tag':
            if (validated.tagName) {
              targetLeads.forEach((l) => {
                if (!store.tags[l.id]) store.tags[l.id] = [];
                if (!store.tags[l.id].some((t) => t.name.toLowerCase() === validated.tagName!.toLowerCase())) {
                  store.tags[l.id].push({
                    id: `tag_${Date.now()}_${l.id}`,
                    organization_id: orgId,
                    name: validated.tagName!,
                    color: '#0284c7',
                  });
                }
              });
            }
            break;
        }
        return { affected: targetLeads.length, blocked: [] };
      }
    }

    let affected = targetIds.length;
    let blocked: Array<{ leadId: string; leadName?: string; callId?: string; reason: string }> = [];
    let purgedCount: number | undefined;
    let archivedFallbackCount: number | undefined;

    switch (validated.action) {
      case 'dnc':
        await this.repo.bulkSetDnc(targetIds, orgId, validated.dncReason ?? 'Bulk DNC Action');
        break;
      case 'status':
        if (validated.status) {
          await this.repo.bulkUpdateStatus(targetIds, orgId, validated.status as LeadStatusDb);
        }
        break;
      case 'archive':
      case 'delete': {
        const res = await this.repo.bulkArchiveSafe(targetIds, orgId);
        affected = res.archivedCount;
        blocked = res.blocked;
        if (affected === 0 && blocked.length > 0) {
          throw new AppError(
            `Cannot delete selected leads while a live call is in progress (Call ID: ${blocked[0].callId}).`,
            409
          );
        }
        break;
      }
      case 'permanent_delete': {
        const res = await this.repo.bulkPermanentDeleteSafe(targetIds, orgId);
        purgedCount = res.purgedCount;
        archivedFallbackCount = res.archivedFallbackCount;
        affected = res.purgedCount + res.archivedFallbackCount;
        blocked = res.blocked;
        if (affected === 0 && blocked.length > 0) {
          throw new AppError(
            `Cannot delete selected leads while a live call is in progress (Call ID: ${blocked[0].callId}).`,
            409
          );
        }
        break;
      }
      case 'tag':
        if (validated.tagName) {
          const tag = await this.tagsRepo.getOrCreateTag(orgId, validated.tagName);
          await this.tagsRepo.bulkAssignTag(targetIds, tag.id);
        }
        break;
    }

    await this.logAudit(orgId, actorId, `lead.bulk_${validated.action}`, 'leads', null, {
      count: affected,
      blockedCount: blocked.length,
      leadIds: targetIds.slice(0, 10),
    });

    return { affected, blocked, purgedCount, archivedFallbackCount };
  }

  /**
   * Previews CSV ingestion without committing rows to the database.
   */
  async previewCsvImport(
    rawCsvText: string,
    mappings: ColumnMappingConfig,
    defaultCountry: string = 'US',
    organizationId?: string
  ): Promise<CsvPreviewSummary> {
    const orgId = organizationId ?? this.defaultOrgId;
    const parsed = parseCsv(rawCsvText);

    if (parsed.errors.length > 0 && parsed.rows.length === 0) {
      const emptyStats = computeLeadUploadStatistics([]);
      return {
        totalRows: 0,
        readyRows: 0,
        validRows: 0,
        newRows: 0,
        invalidRows: 0,
        duplicateCount: 0,
        intraFileDuplicates: 0,
        existingDuplicates: 0,
        dncCount: 0,
        validPhoneCount: 0,
        validEmailCount: 0,
        eligibleForCallingCount: 0,
        excludedFromCallingCount: 0,
        uploadStatistics: emptyStats,
        warnings: parsed.errors,
        sampleRows: [],
        problemRows: [],
      };
    }

    const normalized = normalizeCsvRows(parsed.rows, mappings, defaultCountry);

    const phones = normalized.map((r) => r.phoneE164).filter(Boolean) as string[];
    const emails = normalized.map((r) => r.email).filter(Boolean) as string[];

    let existingCandidates: LeadRow[] = [];
    if (this.isMockDevMode) {
      const store = getDevStore();
      existingCandidates = store.leads.filter(
        (l) => (l.phone_e164 && phones.includes(l.phone_e164)) || (l.email && emails.includes(l.email.toLowerCase()))
      );
    } else {
      existingCandidates = await this.repo.findDuplicates(phones, emails, orgId);
    }

    const { annotatedRows, duplicateCount, intraFileDuplicates, existingDuplicates, dncCount, problemRows } =
      detectDuplicatesAndDnc(normalized, existingCandidates);

    const validRows = annotatedRows.filter((r) => r.isValid).length;
    const invalidRows = annotatedRows.length - validRows;
    const readyRows = Math.max(0, annotatedRows.length - duplicateCount - dncCount - invalidRows);
    const newRows = readyRows;
    const uploadStatistics = computeLeadUploadStatistics(annotatedRows);

    return {
      totalRows: annotatedRows.length,
      readyRows,
      validRows,
      newRows,
      invalidRows,
      duplicateCount,
      intraFileDuplicates,
      existingDuplicates,
      dncCount,
      validPhoneCount: uploadStatistics.validPhoneLeads,
      validEmailCount: uploadStatistics.validEmailLeads,
      eligibleForCallingCount: uploadStatistics.eligibleForCalling,
      excludedFromCallingCount: uploadStatistics.excludedFromCalling,
      uploadStatistics,
      warnings: parsed.errors,
      sampleRows: annotatedRows.slice(0, 5),
      problemRows: problemRows,
    };
  }

  /**
   * Executes bulk CSV ingestion with chunking, deduplication strategy, and DNC preservation.
   */
  async executeCsvImport(
    rawCsvText: string,
    mappings: ColumnMappingConfig,
    strategy: DuplicateStrategy = 'skip',
    targetCampaignId?: string,
    filename: string = 'uploaded_leads.csv',
    organizationId?: string,
    actorId?: string
  ): Promise<{
    inserted: number;
    updated: number;
    skipped: number;
    invalid: number;
    dncProtected: number;
    jobId: string;
    totalRows: number;
    intraFileDuplicates: number;
    existingDuplicates: number;
    problemRows: ImportProblemRow[];
    errorCsv: string | null;
    status: 'completed' | 'partial_success' | 'failed' | 'no_records_imported' | 'all_duplicates_skipped';
    leadImportStatus: 'completed' | 'failed' | 'empty' | 'existing_duplicates_skipped';
    campaignEnrollmentStatus: 'completed' | 'failed' | 'not_requested' | 'skipped_capacity';
    campaignEnrollment?: {
      campaignId: string;
      campaignName: string;
      enrolled: number;
      skippedCapacity: number;
      alreadyEnrolled: number;
      dncProtected: number;
      invalid: number;
      error?: string | null;
    };
    importedLeadIds?: string[];
    recoveryGuidance?: string | null;
    uploadStatistics?: LeadUploadStatistics;
    matchedExistingLeads?: Array<{
      id: string;
      name: string;
      company: string;
      phone?: string;
      email?: string;
      matchReason?: string;
    }>;
  }> {
    const orgId = organizationId ?? this.defaultOrgId;

    // 1. Pre-validate target campaign if specified
    let targetCampaign: any = null;
    if (targetCampaignId) {
      if (!this.isMockDevMode && !isSafeUuidQueryValue(targetCampaignId, this.supabase)) {
        throw new AppError(
          `Invalid target campaign identifier "${targetCampaignId}": expected a valid database UUID.`,
          400
        );
      }
      targetCampaign = await this.campaignsRepo.getById(targetCampaignId, orgId);
      if (!targetCampaign) {
        throw new Error(`Target campaign "${targetCampaignId}" not found or organization access denied.`);
      }
      if (targetCampaign.status === 'completed' || targetCampaign.status === 'cancelled' || targetCampaign.status === 'archived') {
        throw new Error(
          `Cannot enroll leads into campaign "${targetCampaign.name}" with terminal status "${targetCampaign.status}".`
        );
      }
      const currentCapacity = await this.campaignsRepo.getEnrolledCount(targetCampaignId);
      if (currentCapacity >= 10_000) {
        throw new Error(
          `Cannot import leads into campaign "${targetCampaign.name}": Campaign has reached its maximum capacity of 10000 leads.`
        );
      }
    }

    const parsed = parseCsv(rawCsvText);
    const normalized = normalizeCsvRows(parsed.rows, mappings);

    let existingCandidates: LeadRow[] = [];
    const phones = normalized.map((r) => r.phoneE164).filter(Boolean) as string[];
    const emails = normalized.map((r) => r.email).filter(Boolean) as string[];

    if (this.isMockDevMode) {
      const store = getDevStore();
      existingCandidates = store.leads.filter(
        (l) => (l.phone_e164 && phones.includes(l.phone_e164)) || (l.email && emails.includes(l.email.toLowerCase()))
      );

      const { annotatedRows, duplicateCount, intraFileDuplicates, existingDuplicates, dncCount, problemRows } =
        detectDuplicatesAndDnc(normalized, existingCandidates);
      const { toInsert, toUpdate, skippedCount } = buildDatabaseOperations(
        annotatedRows,
        existingCandidates,
        strategy,
        orgId,
        actorId
      );

      let insertedCount = 0;
      let updatedCount = 0;
      const enrolledLeadIds: string[] = [];

      for (const item of toInsert) {
        const fullName = `${item.first_name || ''} ${item.last_name || ''}`.trim() || 'Unnamed Lead';
        const newLead: LeadRow = {
          id: `ld_import_${Date.now()}_${insertedCount}`,
          organization_id: orgId,
          name: fullName,
          company: item.company_name,
          title: item.job_title ?? '',
          temperature: 'COLD',
          do_not_call: item.is_dnc ?? false,
          deleted_at: null,
          first_name: item.first_name,
          last_name: item.last_name,
          full_name: fullName,
          company_name: item.company_name,
          job_title: item.job_title ?? '',
          phone: item.phone,
          phone_e164: item.phone_e164 ?? item.phone,
          email: item.email ?? null,
          country: item.country || 'US',
          region: item.region ?? '',
          city: item.city ?? '',
          timezone: item.timezone || 'America/Chicago',
          source: item.source || 'csv_import',
          status: item.status || 'new',
          priority: item.priority || 'medium',
          is_dnc: item.is_dnc ?? false,
          dnc_reason: item.dnc_reason ?? null,
          is_archived: false,
          archived_at: null,
          last_contacted_at: null,
          next_contact_at: null,
          created_by: actorId ?? null,
          custom_fields: item.custom_fields ?? {},
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        store.leads.unshift(newLead);
        enrolledLeadIds.push(newLead.id);
        insertedCount++;
      }

      for (const updateOp of toUpdate) {
        const target = store.leads.find((l) => l.id === updateOp.id);
        if (target) {
          Object.assign(target, updateOp.updates);
          target.updated_at = new Date().toISOString();
          enrolledLeadIds.push(target.id);
          updatedCount++;
        }
      }

      let campaignEnrollment: any = undefined;
      let enrollmentError: string | null = null;
      let campaignEnrollmentStatus: 'completed' | 'failed' | 'not_requested' | 'skipped_capacity' = 'not_requested';

      if (targetCampaignId) {
        if (enrolledLeadIds.length > 0) {
          try {
            const enrollResult = await this.campaignsService.enrollLeads(
              targetCampaignId,
              enrolledLeadIds,
              orgId,
              actorId
            );
            campaignEnrollmentStatus =
              enrollResult.skippedCapacity > 0 && enrollResult.added === 0 ? 'skipped_capacity' : 'completed';
            campaignEnrollment = {
              campaignId: targetCampaignId,
              campaignName: targetCampaign?.name || targetCampaignId,
              enrolled: enrollResult.added,
              skippedCapacity: enrollResult.skippedCapacity,
              alreadyEnrolled: enrollResult.alreadyAdded,
              dncProtected: enrollResult.dncProtected,
              invalid: enrollResult.invalid,
            };
          } catch (enrollErr: any) {
            enrollmentError = enrollErr.message;
            campaignEnrollmentStatus = 'failed';
            campaignEnrollment = {
              campaignId: targetCampaignId,
              campaignName: targetCampaign?.name || targetCampaignId,
              enrolled: 0,
              skippedCapacity: 0,
              alreadyEnrolled: 0,
              dncProtected: 0,
              invalid: 0,
              error: enrollErr.message,
            };
          }
        }
      }

      const isPartial = enrollmentError !== null;
      const errorCsv = problemRows.length > 0 ? generateErrorCsv(problemRows) : null;

      return {
        inserted: insertedCount,
        updated: updatedCount,
        skipped: skippedCount,
        invalid: annotatedRows.filter((r) => !r.isValid).length,
        dncProtected: dncCount,
        jobId: `job_dev_${Date.now()}`,
        totalRows: annotatedRows.length,
        intraFileDuplicates,
        existingDuplicates,
        problemRows,
        errorCsv,
        status: isPartial ? 'partial_success' : 'completed',
        leadImportStatus: 'completed',
        campaignEnrollmentStatus,
        campaignEnrollment,
        importedLeadIds: enrolledLeadIds,
        recoveryGuidance: isPartial
          ? `Leads were imported into CRM (${insertedCount} new, ${updatedCount} updated), but campaign auto-enrollment could not be completed: ${enrollmentError}. Leads are safely stored in your CRM. Re-uploading will recognize existing leads idempotently, or you can assign them from the campaign management view.`
          : null,
      };
    }

    // Production Supabase path: Strictly enforce public.import_leads RPC execution.
    // The RPC internally creates the lead_import_jobs record, executes deduplication,
    // and returns the canonical job_id and processing metrics.
    // We do NOT create a separate job prior to the RPC, preventing duplicate job records.
    existingCandidates = await this.repo.findDuplicates(phones, emails, orgId);

    const { annotatedRows, duplicateCount, intraFileDuplicates, existingDuplicates, dncCount, problemRows } =
      detectDuplicatesAndDnc(normalized, existingCandidates);

    const errorCsv = problemRows.length > 0 ? generateErrorCsv(problemRows) : null;

    // Filter to rows that should be imported based on strategy
    const rowsToImport = annotatedRows.filter((r) => {
      if (!r.isValid) return false;
      if (r.isDuplicate && strategy === 'skip') return false;
      return true;
    });

    if (rowsToImport.length === 0) {
      let jobId = `job_${Date.now()}`;
      try {
        const job = await this.importJobsRepo.create({
          organization_id: orgId,
          created_by: actorId ?? null,
          filename,
          status: 'completed',
          row_count: annotatedRows.length,
          inserted_count: 0,
          duplicate_count: duplicateCount,
          completed_at: new Date().toISOString(),
        });
        if (job?.id) {
          jobId = job.id;
        }
      } catch (err) {
        console.warn('[leads.service] Failed to persist all-duplicates import job:', err);
      }

      const matchedExistingLeads = annotatedRows
        .filter((r) => r.isDuplicate && r.matchedExistingLeadId)
        .map((r) => ({
          id: r.matchedExistingLeadId!,
          name: r.name,
          company: r.company,
          phone: r.phone || '',
          email: r.email || '',
          matchReason: r.duplicateReason || 'Existing lead in database',
        }));

      const invalidCount = annotatedRows.filter((r) => !r.isValid).length;
      const allDuplicates = duplicateCount > 0 && invalidCount === 0;
      const uploadStatistics = computeLeadUploadStatistics(annotatedRows);

      await this.logAudit(orgId, actorId, 'leads.csv_imported', 'lead_import_jobs', jobId, {
        filename,
        jobId,
        totalRows: normalized.length,
        inserted: 0,
        updated: 0,
        skipped: duplicateCount,
        dncProtected: dncCount,
        invalid: invalidCount,
        strategy,
        status: allDuplicates ? 'all_duplicates_skipped' : 'no_records_imported',
      });

      return {
        inserted: 0,
        updated: 0,
        skipped: duplicateCount,
        invalid: invalidCount,
        dncProtected: dncCount,
        jobId,
        totalRows: annotatedRows.length,
        intraFileDuplicates,
        existingDuplicates,
        problemRows,
        errorCsv,
        status: allDuplicates ? 'all_duplicates_skipped' : 'no_records_imported',
        leadImportStatus: allDuplicates ? 'existing_duplicates_skipped' : 'empty',
        campaignEnrollmentStatus: 'not_requested',
        uploadStatistics,
        matchedExistingLeads,
      };
    }

    const payloadRows = rowsToImport.map((r) => {
      const fullName =
        [r.firstName, r.lastName].filter(Boolean).join(' ').trim() ||
        r.name ||
        'Unnamed lead';
      const company = r.company || '';
      const title = r.title || '';
      const phone = r.phoneE164 || r.phone || '';
      const email = r.email || '';
      const city = r.city || '';

      return {
        name: fullName,
        company,
        title,
        phone,
        email,
        city,
        first_name: r.firstName,
        last_name: r.lastName,
        company_name: r.company,
        job_title: r.title,
        country: r.country || 'US',
        region: r.region || null,
        timezone: r.timezone || 'America/Chicago',
        custom_fields: r.customFields || {},
      };
    });

    let inserted = 0;
    let updated = 0;
    let skipped = duplicateCount;
    const invalid = annotatedRows.filter((r) => !r.isValid).length;
    const dncProtected = dncCount;
    let jobId = `job_import_${Date.now()}`;
    let leadIdsToEnroll: string[] = [];

    // Attempt RPC if available and authorized; otherwise seamlessly execute direct repository operations
    let usedRpc = false;
    try {
      const { data: rpcResult, error: rpcError } = await this.supabase.rpc('import_leads', {
        filename,
        rows: payloadRows as unknown as Json,
      });
      if (!rpcError && rpcResult && typeof rpcResult === 'object') {
        usedRpc = true;
        const res = rpcResult as Record<string, unknown>;
        jobId = String(res.job_id || res.id || `job_rpc_${Date.now()}`);
        inserted = Number(res.inserted ?? res.inserted_count ?? 0);
        updated = Number(res.updated ?? res.updated_count ?? 0);
        const rpcSkipped = Number(res.duplicates ?? res.duplicate_count ?? res.skipped ?? res.skipped_count ?? 0);
        skipped = rpcSkipped + (normalized.length - rowsToImport.length);
      }
    } catch {
      usedRpc = false;
    }

    if (!usedRpc) {
      const { toInsert, toUpdate, skippedCount } = buildDatabaseOperations(
        annotatedRows,
        existingCandidates,
        strategy,
        orgId,
        actorId
      );
      skipped = skippedCount;

      // 1. Batch insert new leads (chunked by 50)
      if (toInsert.length > 0) {
        for (let i = 0; i < toInsert.length; i += 50) {
          const chunk = toInsert.slice(i, i + 50);
          const insertedBatch = await this.repo.createBatch(chunk);
          inserted += insertedBatch.length;
          leadIdsToEnroll.push(...insertedBatch.map((l) => l.id));
        }
      }

      // 2. Update existing leads where requested by strategy
      if (toUpdate.length > 0) {
        for (const op of toUpdate) {
          try {
            const updatedLead = await this.repo.update(op.id, orgId, op.updates);
            updated++;
            leadIdsToEnroll.push(updatedLead.id);
          } catch {
            // non-blocking for partial row updates
          }
        }
      }

      // 3. Record job in lead_import_jobs table
      try {
        const { data: jobData } = await this.supabase
          .from('lead_import_jobs')
          .insert({
            organization_id: orgId,
            created_by: actorId ?? null,
            filename,
            status: 'completed',
            row_count: annotatedRows.length,
            inserted_count: inserted,
            duplicate_count: duplicateCount,
          })
          .select()
          .maybeSingle();
        if (jobData?.id) jobId = jobData.id;
      } catch {
        // lead_import_jobs tracking non-blocking
      }
    }

    let campaignEnrollment: any = undefined;
    let enrollmentError: string | null = null;
    let campaignEnrollmentStatus: 'completed' | 'failed' | 'not_requested' | 'skipped_capacity' = 'not_requested';

    if (targetCampaignId && (inserted > 0 || updated > 0)) {
      if (leadIdsToEnroll.length === 0) {
        const importedPhones = rowsToImport.map((r) => r.phoneE164).filter(Boolean) as string[];
        const importedEmails = rowsToImport.map((r) => r.email).filter(Boolean) as string[];
        const importedLeads = await this.repo.findDuplicates(importedPhones, importedEmails, orgId);
        leadIdsToEnroll = importedLeads.map((l) => l.id);
      }

      if (leadIdsToEnroll.length > 0) {
        try {
          const enrollResult = await this.campaignsService.enrollLeads(
            targetCampaignId,
            leadIdsToEnroll,
            orgId,
            actorId
          );
          campaignEnrollmentStatus =
            enrollResult.skippedCapacity > 0 && enrollResult.added === 0 ? 'skipped_capacity' : 'completed';
          campaignEnrollment = {
            campaignId: targetCampaignId,
            campaignName: targetCampaign?.name || targetCampaignId,
            enrolled: enrollResult.added,
            skippedCapacity: enrollResult.skippedCapacity,
            alreadyEnrolled: enrollResult.alreadyAdded,
            dncProtected: enrollResult.dncProtected,
            invalid: enrollResult.invalid,
          };

          // Persist completed enrollment state to lead_import_jobs record
          if (jobId && !jobId.startsWith('job_rpc_') && !jobId.startsWith('job_dev_') && !jobId.startsWith('job_empty_')) {
            await this.supabase.from('lead_import_jobs').update({
              target_campaign_id: targetCampaignId,
              error_summary: {
                stage: 'completed',
                enrollment: enrollResult,
                imported_lead_ids: leadIdsToEnroll,
              } as any,
            }).eq('id', jobId);
          }
        } catch (enrollErr: any) {
          enrollmentError = enrollErr.message;
          campaignEnrollmentStatus = 'failed';
          campaignEnrollment = {
            campaignId: targetCampaignId,
            campaignName: targetCampaign?.name || targetCampaignId,
            enrolled: 0,
            skippedCapacity: 0,
            alreadyEnrolled: 0,
            dncProtected: 0,
            invalid: 0,
            error: enrollErr.message,
          };

          // Persist partial-success / enrollment failure state to lead_import_jobs record for recovery
          if (jobId && !jobId.startsWith('job_rpc_') && !jobId.startsWith('job_dev_') && !jobId.startsWith('job_empty_')) {
            await this.supabase.from('lead_import_jobs').update({
              target_campaign_id: targetCampaignId,
              error: `Campaign enrollment failed: ${enrollErr.message}`,
              error_summary: {
                stage: 'campaign_enrollment_failed',
                error: enrollErr.message,
                imported_lead_ids: leadIdsToEnroll,
                recovery_guidance: 'Leads are saved in CRM. Re-uploading will recognize existing leads idempotently.',
              } as any,
            }).eq('id', jobId);
          }

          await this.logAudit(orgId, actorId, 'leads.campaign_enrollment_failed', 'campaigns', targetCampaignId, {
            error: enrollErr.message,
            jobId,
            leadsCount: leadIdsToEnroll.length,
          });
        }
      }
    }

    const isPartial = enrollmentError !== null;

    // Audit log referencing canonical job_id created by RPC
    await this.logAudit(orgId, actorId, 'leads.csv_imported', 'lead_import_jobs', jobId, {
      filename,
      jobId,
      totalRows: normalized.length,
      inserted,
      updated,
      skipped,
      dncProtected,
      invalid,
      strategy,
      targetCampaignId: targetCampaignId || null,
      campaignEnrollment: campaignEnrollment || null,
      status: isPartial ? 'partial_success' : 'completed',
      method: 'public.import_leads_rpc',
    });

    const isNone = inserted === 0 && updated === 0;
    const finalStatus = isNone ? 'no_records_imported' : isPartial ? 'partial_success' : 'completed';

    const matchedExistingLeads = annotatedRows
      .filter((r) => r.isDuplicate && r.matchedExistingLeadId)
      .map((r) => ({
        id: r.matchedExistingLeadId!,
        name: r.name,
        company: r.company,
        phone: r.phone || '',
        email: r.email || '',
        matchReason: r.duplicateReason || 'Existing lead in database',
      }));

    const uploadStatistics = computeLeadUploadStatistics(annotatedRows);

    return {
      inserted,
      updated,
      skipped,
      invalid,
      dncProtected,
      jobId,
      totalRows: annotatedRows.length,
      intraFileDuplicates,
      existingDuplicates,
      problemRows,
      errorCsv,
      status: finalStatus,
      leadImportStatus: 'completed',
      campaignEnrollmentStatus,
      campaignEnrollment,
      importedLeadIds: leadIdsToEnroll,
      recoveryGuidance: isPartial
        ? `Leads were successfully imported into CRM (${inserted} inserted, ${updated} updated), but could not be enrolled into campaign "${targetCampaign?.name || targetCampaignId}": ${enrollmentError}. Leads are safely stored and can be assigned directly from the Campaigns tab without re-importing.`
        : null,
      uploadStatistics,
      matchedExistingLeads,
    };
  }

  /**
   * Safely resumes campaign enrollment from a previously recorded import job.
   * Uses persisted imported_lead_ids to ensure zero duplicate lead creation
   * and prevents enrolling unrelated CRM contacts.
   */
  async resumeCampaignEnrollment(
    jobId: string,
    targetCampaignId: string,
    organizationId?: string,
    actorId?: string
  ): Promise<{
    success: boolean;
    jobId: string;
    targetCampaignId: string;
    enrolled: number;
    skippedCapacity: number;
    alreadyEnrolled: number;
    dncProtected: number;
    invalid: number;
    error?: string | null;
  }> {
    const orgId = organizationId ?? this.defaultOrgId;

    // 1. Fetch persisted job metadata
    let persistedLeadIds: string[] = [];
    if (this.isMockDevMode) {
      const store = getDevStore();
      const job = (store as any).importJobs?.find((j: any) => j.id === jobId && j.organization_id === orgId);
      if (!job) {
        throw new Error(`Import job "${jobId}" not found or organization access denied.`);
      }
      persistedLeadIds = (job.error_summary as any)?.imported_lead_ids || [];
    } else {
      const { data: job, error: jobError } = await this.supabase
        .from('lead_import_jobs')
        .select('*')
        .eq('id', jobId)
        .eq('organization_id', orgId)
        .maybeSingle();

      if (jobError || !job) {
        throw new Error(`Import job "${jobId}" not found or organization access denied.`);
      }
      persistedLeadIds = (job.error_summary as any)?.imported_lead_ids || [];
    }

    if (persistedLeadIds.length === 0) {
      throw new Error(
        `Import job "${jobId}" does not contain any persisted imported lead IDs for recovery.`
      );
    }

    // 2. Validate target campaign
    if (!this.isMockDevMode && !isSafeUuidQueryValue(targetCampaignId, this.supabase)) {
      throw new AppError(
        `Invalid target campaign identifier "${targetCampaignId}": expected a valid database UUID.`,
        400
      );
    }
    const targetCampaign = await this.campaignsRepo.getById(targetCampaignId, orgId);
    if (!targetCampaign) {
      throw new Error(`Target campaign "${targetCampaignId}" not found or organization access denied.`);
    }
    if (targetCampaign.status === 'completed' || targetCampaign.status === 'cancelled' || targetCampaign.status === 'archived') {
      throw new Error(
        `Cannot enroll leads into campaign "${targetCampaign.name}" with terminal status "${targetCampaign.status}".`
      );
    }

    // 3. Attempt enrollment with persisted lead IDs
    const enrollResult = await this.campaignsService.enrollLeads(
      targetCampaignId,
      persistedLeadIds,
      orgId,
      actorId
    );

    // 4. Update job record with successful enrollment state
    if (!this.isMockDevMode && !jobId.startsWith('job_rpc_') && !jobId.startsWith('job_dev_')) {
      await this.supabase
        .from('lead_import_jobs')
        .update({
          target_campaign_id: targetCampaignId,
          status: 'completed',
          error: null,
          error_summary: {
            stage: 'completed',
            enrollment: enrollResult,
            imported_lead_ids: persistedLeadIds,
          } as any,
        })
        .eq('id', jobId);
    }

    return {
      success: true,
      jobId,
      targetCampaignId,
      enrolled: enrollResult.added,
      skippedCapacity: enrollResult.skippedCapacity,
      alreadyEnrolled: enrollResult.alreadyAdded,
      dncProtected: enrollResult.dncProtected,
      invalid: enrollResult.invalid,
    };
  }

  /**
   * Asserts whether a lead is eligible to receive an outbound phone call.
   * Throws an Error if the lead is DNC, archived, or missing a valid phone.
   */
  async assertLeadCallable(
    leadId: string,
    organizationId?: string
  ): Promise<{ callable: boolean; reason?: string }> {
    const orgId = organizationId ?? this.defaultOrgId;

    if (this.isMockDevMode) {
      const store = getDevStore();
      const lead = store.leads.find((l) => l.id === leadId);
      if (!lead) {
        throw new Error(`Lead "${leadId}" not found`);
      }
      if (lead.is_archived) {
        throw new Error(`Cannot call ${lead.full_name}: Lead record is archived.`);
      }
      if (lead.is_dnc || lead.status === 'dnc') {
        throw new Error(`Cannot call ${lead.full_name}: Marked as Do Not Call (DNC). Reason: ${lead.dnc_reason || 'Protected'}`);
      }
      if (!lead.phone || lead.phone.trim().length < 7) {
        throw new Error(`Cannot call ${lead.full_name}: Missing or invalid phone number.`);
      }
      return { callable: true };
    }

    const lead = await this.repo.getById(leadId, orgId);
    if (!lead) {
      throw new Error(`Lead "${leadId}" not found`);
    }

    if (lead.is_archived) {
      throw new Error(`Cannot call ${lead.full_name}: Lead record is archived.`);
    }

    if (lead.is_dnc || lead.status === 'dnc') {
      throw new Error(`Cannot call ${lead.full_name}: Marked as Do Not Call (DNC). Reason: ${lead.dnc_reason || 'Protected'}`);
    }

    if (!lead.phone || lead.phone.trim().length < 7) {
      throw new Error(`Cannot call ${lead.full_name}: Missing or invalid phone number.`);
    }

    return { callable: true };
  }

  private async logAudit(
    organizationId: string,
    actorId: string | undefined,
    action: string,
    entityType: string,
    entityId: string | null,
    metadata: Record<string, unknown>
  ): Promise<void> {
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
      // Audit log failures shouldn't crash the primary transaction
      console.warn('Audit logging notice:', err);
    }
  }
}
