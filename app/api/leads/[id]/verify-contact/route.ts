import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { LeadsRepository } from '@/repositories/leads.repository';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { isValidUuid } from '@/lib/validation/uuid';
import { MaterialOpportunityScoringService } from '@/services/intelligence/opportunity-scoring.service';
import { sanitizeError } from '@/lib/errors';
import type { Json } from '@/lib/supabase/types';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/leads/[id]/verify-contact
 * Allows an authorized user to confirm/promote AI-extracted contact details
 * (name, email, phone, company, title) as the lead's primary verified contact information,
 * preserving a complete audit trail without silently overwriting imported data.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: 'Invalid lead ID (UUID required).' }, { status: 400 });
    }

    const body = await req.json();
    const {
      name,
      email,
      phone,
      company,
      title,
      callId,
      source = 'claude_call_analysis',
    } = body as {
      name?: string | null;
      email?: string | null;
      phone?: string | null;
      company?: string | null;
      title?: string | null;
      callId?: string | null;
      source?: string;
    };

    const supabase = await createServerClient(req);
    const repo = new LeadsRepository(supabase);
    const existing = await repo.getById(id, auth.organizationId);
    if (!existing) {
      return NextResponse.json({ success: false, error: 'Lead not found.' }, { status: 404 });
    }

    const patch: Record<string, unknown> = {};
    const changedFields: Record<string, { before: string | null; after: string }> = {};

    if (typeof name === 'string' && name.trim()) {
      const val = name.trim();
      patch.name = val;
      const parts = val.split(/\s+/);
      patch.first_name = parts[0] || '';
      patch.last_name = parts.slice(1).join(' ') || '';
      changedFields.name = { before: existing.name || null, after: val };
    }
    if (typeof email === 'string' && email.trim()) {
      const val = email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
        return NextResponse.json({ success: false, error: 'Invalid email address format.' }, { status: 400 });
      }
      patch.email = val;
      changedFields.email = { before: existing.email || null, after: val };
    }
    if (typeof phone === 'string' && phone.trim()) {
      const val = phone.trim();
      patch.phone = val;
      changedFields.phone = { before: existing.phone || null, after: val };
    }
    if (typeof company === 'string' && company.trim()) {
      const val = company.trim();
      patch.company = val;
      changedFields.company = { before: existing.company || null, after: val };
    }
    if (typeof title === 'string' && title.trim()) {
      const val = title.trim();
      patch.title = val;
      changedFields.title = { before: existing.title || null, after: val };
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ success: false, error: 'No contact fields provided to verify.' }, { status: 400 });
    }

    const updated = await repo.update(id, auth.organizationId, patch as any);

    try {
      await (supabase.from('audit_logs') as any).insert({
        organization_id: auth.organizationId,
        actor_id: auth.user.id,
        action: 'lead.contact_verified',
        entity: 'leads',
        entity_id: id,
        metadata: {
          call_id: callId || null,
          source,
          changed_fields: changedFields,
          verified_at: new Date().toISOString(),
        } as unknown as Json,
      });
    } catch {
      // non-blocking audit log
    }

    // Recalculate Material Opportunity Score with newly verified contact evidence
    try {
      const scorer = new MaterialOpportunityScoringService(supabase);
      await scorer.recalculateAndPersistForLead({
        organizationId: auth.organizationId,
        leadId: id,
        triggerSource: 'contact_verified',
      });
    } catch {
      // non-blocking
    }

    return NextResponse.json({
      success: true,
      message: 'Verified contact details updated as primary.',
      data: updated,
      changedFields,
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
