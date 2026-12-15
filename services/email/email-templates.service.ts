/**
 * RM DIALER — EMAIL TEMPLATE MANAGEMENT & SAFE VARIABLE RENDERING SERVICE
 * Supports full template CRUD, duplication, default selection, live preview,
 * and guaranteed placeholder-free rendering for:
 *   {{first_name}}, {{last_name}}, {{full_name}}, {{company_name}},
 *   {{email}}, {{phone}}, {{sender_name}}
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/types';
import {
  escapeDynamicTemplateValue,
  markdownToEmailHtmlFragment,
  markdownToPlainText,
} from '@/services/email/email-renderer';
import { RM_GROUP_FOLLOWUP_SUBJECT, RM_GROUP_FOLLOWUP_BODY } from '@/services/email/outcome-templates';

export const SUPPORTED_TEMPLATE_VARIABLES = [
  { key: 'first_name', token: '{{first_name}}', label: 'First Name' },
  { key: 'last_name', token: '{{last_name}}', label: 'Last Name' },
  { key: 'full_name', token: '{{full_name}}', label: 'Full Name' },
  { key: 'company_name', token: '{{company_name}}', label: 'Company Name' },
  { key: 'email', token: '{{email}}', label: 'Email' },
  { key: 'phone', token: '{{phone}}', label: 'Phone' },
  { key: 'sender_name', token: '{{sender_name}}', label: 'Sender Name' },
] as const;

export interface EmailTemplateRecord {
  id: string;
  organization_id: string;
  campaign_id: string | null;
  name: string;
  description: string;
  category: string;
  subject: string;
  body_text: string;
  body_html: string;
  is_default: boolean;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TemplateVariableContext {
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
  companyName?: string | null;
  email?: string | null;
  phone?: string | null;
  senderName?: string | null;
}

export interface RenderedTemplateResult {
  subject: string;
  textBody: string;
  htmlBody: string;
  valid: boolean;
  unresolvedTags: string[];
  warnings: string[];
}

const NON_NAME_PREFIXES = new Set([
  'mr', 'mr.', 'mrs', 'mrs.', 'ms', 'ms.', 'miss', 'dr', 'dr.', 'prof', 'prof.',
  'sir', 'madam', 'info', 'sales', 'admin', 'contact', 'support', 'team',
  'unnamed', 'unknown', 'direct', 'test', 'n/a', 'na', 'none', 'null',
]);

function cleanValue(val?: string | null): string {
  const s = String(val ?? '').trim();
  if (!s) return '';
  if (/^(n\/a|na|none|null|undefined|-|—)$/i.test(s)) return '';
  return s;
}

function resolveSafeFirstName(ctx: TemplateVariableContext): string {
  const rawFirst = cleanValue(ctx.firstName);
  const candidate = rawFirst || cleanValue(ctx.fullName).split(/\s+/)[0] || '';
  if (!candidate || candidate.length <= 1 || NON_NAME_PREFIXES.has(candidate.toLowerCase())) {
    return '';
  }
  return candidate;
}

function resolveSafeFullName(ctx: TemplateVariableContext, safeFirst: string): string {
  const rawFull = cleanValue(ctx.fullName);
  if (rawFull) {
    const firstWord = rawFull.split(/\s+/)[0]?.toLowerCase() || '';
    if (!NON_NAME_PREFIXES.has(firstWord) && !rawFull.toLowerCase().startsWith('unknown')) {
      return rawFull;
    }
  }
  const last = cleanValue(ctx.lastName);
  return [safeFirst, last].filter(Boolean).join(' ').trim();
}

export function findUnresolvedPlaceholders(text: string): string[] {
  const matches = String(text || '').match(/\{\{[^}]+\}\}/g);
  return matches ? Array.from(new Set(matches)) : [];
}

/**
 * Replaces supported variables with real lead fields.
 * Gracefully degrades missing values without ever producing broken greetings or unresolved {{...}} tags.
 */
export function renderTemplateWithVariables(
  subjectTemplate: string,
  bodyTemplate: string,
  ctx: TemplateVariableContext,
  signature?: string | null
): RenderedTemplateResult {
  const warnings: string[] = [];
  const safeFirst = resolveSafeFirstName(ctx);
  const safeLast = cleanValue(ctx.lastName);
  const safeFull = resolveSafeFullName(ctx, safeFirst);
  const safeCompany = cleanValue(ctx.companyName);
  const safeEmail = cleanValue(ctx.email);
  const safePhone = cleanValue(ctx.phone);
  const safeSender = cleanValue(ctx.senderName) || 'RM Group';

  if (!safeFirst) warnings.push('Lead first name missing or title-only; using neutral greeting.');
  if (!safeCompany) warnings.push('Company name missing; using neutral phrasing.');

  const map: Record<string, string> = {
    first_name: escapeDynamicTemplateValue(safeFirst),
    lead_first_name: escapeDynamicTemplateValue(safeFirst),
    last_name: escapeDynamicTemplateValue(safeLast),
    full_name: escapeDynamicTemplateValue(safeFull),
    contact_name: escapeDynamicTemplateValue(safeFull || safeFirst),
    company_name: escapeDynamicTemplateValue(safeCompany),
    company: escapeDynamicTemplateValue(safeCompany),
    email: escapeDynamicTemplateValue(safeEmail),
    phone: escapeDynamicTemplateValue(safePhone),
    sender_name: escapeDynamicTemplateValue(safeSender),
  };

  const replaceInString = (input: string): string => {
    let out = String(input || '');

    // Graceful greeting fallback when first_name / full_name is missing
    if (!safeFirst) {
      out = out.replace(/\b(Dear|Hi|Hello)\s+\{\{\s*(first_name|lead_first_name)\s*\}\}\s*,?/gi, (_, greet: string) =>
        greet.toLowerCase() === 'dear' ? 'Dear Sir or Madam,' : 'Hello,'
      );
    }
    if (!safeFull) {
      out = out.replace(/\b(Dear|Hi|Hello)\s+\{\{\s*(full_name|contact_name)\s*\}\}\s*,?/gi, (_, greet: string) =>
        greet.toLowerCase() === 'dear' ? 'Dear Sir or Madam,' : 'Hello,'
      );
    }

    // Replace all known tokens
    out = out.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, rawKey: string) => {
      const key = rawKey.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(map, key)) {
        const val = map[key];
        if (val) return val;
        if (key === 'company_name' || key === 'company') return 'your company';
        return '';
      }
      // Leave unknown placeholder untouched so validation catches and blocks it!
      return match;
    });

    // Clean accidental double spaces / dangling punctuation from empty replacements
    out = out
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/ +\n/g, '\n')
      .replace(/\s+,/g, ',')
      .replace(/\s+—\s*$/gm, '')
      .trim();

    return out;
  };

  const subject = replaceInString(subjectTemplate).replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  let rawMarkdownBody = replaceInString(bodyTemplate);
  const sig = cleanValue(signature);
  if (sig && !rawMarkdownBody.toLowerCase().includes(sig.toLowerCase().slice(0, 20))) {
    rawMarkdownBody = `${rawMarkdownBody}\n\n${sig}`;
  }

  const unresolvedTags = [
    ...findUnresolvedPlaceholders(subject),
    ...findUnresolvedPlaceholders(rawMarkdownBody),
  ];

  const htmlBody = rawMarkdownBody ? markdownToEmailHtmlFragment(rawMarkdownBody) : '';
  const textBody = rawMarkdownBody ? markdownToPlainText(rawMarkdownBody) : '';

  return {
    subject,
    textBody,
    htmlBody,
    valid: unresolvedTags.length === 0 && subject.length > 0 && textBody.length > 0 && htmlBody.length > 0,
    unresolvedTags: Array.from(new Set(unresolvedTags)),
    warnings,
  };
}

export class EmailTemplatesService {
  constructor(private readonly supabase: SupabaseClient<Database>) {}

  async list(orgId: string, options?: { activeOnly?: boolean; category?: string }): Promise<EmailTemplateRecord[]> {
    let query = this.supabase
      .from('email_templates')
      .select('*')
      .eq('organization_id', orgId)
      .order('is_default', { ascending: false })
      .order('updated_at', { ascending: false });

    if (options?.activeOnly) {
      query = (query as any).eq('is_active', true);
    }
    if (options?.category && options.category !== 'all') {
      query = (query as any).eq('category', options.category);
    }

    const { data, error } = await query;
    if (error) throw error;

    const rows = ((data as any[]) ?? []).map((r) => this.normalize(r));

    // Seed default RM Group starter template once if org has zero templates
    if (rows.length === 0 && !options?.category) {
      try {
        const seeded = await this.create(orgId, {
          name: 'RM Group Material Sourcing Intro',
          description: 'Default B2B plastic material sourcing introduction template.',
          category: 'sourcing',
          subject: RM_GROUP_FOLLOWUP_SUBJECT,
          bodyText: RM_GROUP_FOLLOWUP_BODY.replace('RM Group', '{{sender_name}}'),
          isDefault: true,
          isActive: true,
        });
        return [seeded];
      } catch {
        return rows;
      }
    }

    return rows;
  }

  async getById(id: string, orgId: string): Promise<EmailTemplateRecord | null> {
    const { data, error } = await this.supabase
      .from('email_templates')
      .select('*')
      .eq('id', id)
      .eq('organization_id', orgId)
      .maybeSingle();
    if (error) throw error;
    return data ? this.normalize(data) : null;
  }

  async create(
    orgId: string,
    input: {
      name: string;
      description?: string;
      category?: string;
      subject: string;
      bodyText: string;
      bodyHtml?: string;
      isDefault?: boolean;
      isActive?: boolean;
      campaignId?: string | null;
      createdBy?: string | null;
    }
  ): Promise<EmailTemplateRecord> {
    const name = input.name.trim();
    const subject = input.subject.trim();
    const bodyText = input.bodyText.trim();
    if (!name || !subject || !bodyText) {
      throw new Error('Template name, subject, and body are required.');
    }

    if (input.isDefault) {
      await this.supabase
        .from('email_templates')
        .update({ is_default: false })
        .eq('organization_id', orgId);
    }

    const { data, error } = await this.supabase
      .from('email_templates')
      .insert({
        organization_id: orgId,
        campaign_id: input.campaignId || null,
        name,
        description: (input.description || '').trim(),
        category: (input.category || 'general').trim(),
        subject,
        body_text: bodyText,
        body_html: input.bodyHtml || markdownToEmailHtmlFragment(bodyText),
        is_default: Boolean(input.isDefault),
        is_active: input.isActive !== false,
        created_by: input.createdBy || null,
      } as any)
      .select()
      .single();

    if (error) throw error;
    return this.normalize(data);
  }

  async update(
    id: string,
    orgId: string,
    patch: {
      name?: string;
      description?: string;
      category?: string;
      subject?: string;
      bodyText?: string;
      bodyHtml?: string;
      isDefault?: boolean;
      isActive?: boolean;
    }
  ): Promise<EmailTemplateRecord> {
    if (patch.isDefault === true) {
      await this.supabase
        .from('email_templates')
        .update({ is_default: false })
        .eq('organization_id', orgId)
        .neq('id', id);
    }

    const payload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (patch.name !== undefined) payload.name = patch.name.trim();
    if (patch.description !== undefined) payload.description = patch.description.trim();
    if (patch.category !== undefined) payload.category = patch.category.trim();
    if (patch.subject !== undefined) payload.subject = patch.subject.trim();
    if (patch.bodyText !== undefined) {
      payload.body_text = patch.bodyText.trim();
      payload.body_html = patch.bodyHtml || markdownToEmailHtmlFragment(patch.bodyText.trim());
    }
    if (patch.isDefault !== undefined) payload.is_default = patch.isDefault;
    if (patch.isActive !== undefined) payload.is_active = patch.isActive;

    const { data, error } = await this.supabase
      .from('email_templates')
      .update(payload as any)
      .eq('id', id)
      .eq('organization_id', orgId)
      .select()
      .single();

    if (error) throw error;
    return this.normalize(data);
  }

  async duplicate(id: string, orgId: string, actorId?: string | null): Promise<EmailTemplateRecord> {
    const existing = await this.getById(id, orgId);
    if (!existing) throw new Error('Template not found.');
    const suffix = new Date().toISOString().slice(11, 19).replace(/:/g, '');
    return this.create(orgId, {
      name: `${existing.name} (Copy ${suffix})`,
      description: existing.description,
      category: existing.category,
      subject: existing.subject,
      bodyText: existing.body_text,
      isDefault: false,
      isActive: existing.is_active,
      createdBy: actorId || null,
    });
  }

  async delete(id: string, orgId: string): Promise<{ deleted: boolean }> {
    const existing = await this.getById(id, orgId);
    if (!existing) throw new Error('Template not found.');

    // Block deletion if actively attached to a running or scheduled campaign
    const { data: activeRefs } = await (this.supabase.from('campaigns') as any)
      .select('id, name, status')
      .eq('organization_id', orgId)
      .eq('email_template_id', id)
      .in('status', ['running', 'scheduled', 'ready'])
      .limit(1);

    if (activeRefs && activeRefs.length > 0) {
      throw new Error(
        `Cannot delete template "${existing.name}": it is currently in use by active campaign "${activeRefs[0].name}".`
      );
    }

    const { error } = await this.supabase
      .from('email_templates')
      .delete()
      .eq('id', id)
      .eq('organization_id', orgId);

    if (error) throw error;
    return { deleted: true };
  }

  private normalize(r: any): EmailTemplateRecord {
    return {
      id: r.id,
      organization_id: r.organization_id,
      campaign_id: r.campaign_id ?? null,
      name: r.name,
      description: r.description ?? '',
      category: r.category ?? 'general',
      subject: r.subject,
      body_text: r.body_text ?? '',
      body_html: r.body_html ?? '',
      is_default: Boolean(r.is_default),
      is_active: r.is_active !== false,
      created_by: r.created_by ?? null,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }
}
