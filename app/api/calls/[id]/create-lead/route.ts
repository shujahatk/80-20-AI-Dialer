import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { CallsRepository } from '@/repositories/calls.repository';
import { LeadsService, DuplicateLeadError } from '@/services/leads/leads.service';
import { MaterialOpportunityScoringService } from '@/services/intelligence/opportunity-scoring.service';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { isValidUuid } from '@/lib/validation/uuid';
import { sanitizeError } from '@/lib/errors';
import { ZodError } from 'zod';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/calls/[id]/create-lead
 * Authorized endpoint to create a genuine DB-UUID lead from an unlinked manual call
 * (or attach an existing verified lead UUID if explicitly requested) and link call_sessions.lead_id.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const { id: callId } = await context.params;
    if (!isValidUuid(callId)) {
      return NextResponse.json({ success: false, error: 'Invalid call ID (UUID required).' }, { status: 400 });
    }

    const supabase = await createServerClient(req);
    const callsRepo = new CallsRepository(supabase);
    const leadsService = new LeadsService(supabase);

    const call = await callsRepo.getCallDetails(callId, auth.organizationId);
    if (!call) {
      return NextResponse.json({ success: false, error: 'Call record not found in this organization.' }, { status: 404 });
    }

    if (call.lead_id) {
      return NextResponse.json(
        {
          success: false,
          code: 'ALREADY_LINKED',
          error: 'This call is already linked to a lead.',
          leadId: call.lead_id,
        },
        { status: 409 }
      );
    }

    const body = await req.json();

    // Option A: Explicitly attach an existing verified lead UUID from this organization
    if (body.existingLeadId) {
      if (!isValidUuid(body.existingLeadId)) {
        return NextResponse.json({ success: false, error: 'Invalid existingLeadId UUID.' }, { status: 400 });
      }
      const existingLead = await leadsService.getLeadById(body.existingLeadId, auth.organizationId);
      if (!existingLead) {
        return NextResponse.json({ success: false, error: 'Selected lead not found in this organization.' }, { status: 404 });
      }

      const updatedCall = await callsRepo.update(callId, auth.organizationId, {
        lead_id: existingLead.id,
      });

      await callsRepo.recordAuditLog({
        organization_id: auth.organizationId,
        actor_id: auth.user.id,
        action: 'call.lead_linked',
        entity: 'call_session',
        entity_id: callId,
        metadata: {
          lead_id: existingLead.id,
          linked_by: auth.user.id,
          mode: 'attach_existing',
        },
      });

      return NextResponse.json({
        success: true,
        data: {
          call: updatedCall,
          lead: existingLead,
        },
      });
    }

    // Option B: Create a brand new genuine-UUID lead from the unlinked call's details + user input
    const createdLead = await leadsService.createLead(
      {
        firstName: body.firstName || 'Contact',
        lastName: body.lastName || '',
        companyName: body.companyName || 'Direct Call Prospect',
        jobTitle: body.jobTitle || '',
        phone: body.phone || call.to_number || '',
        email: body.email || null,
        website: body.website || '',
        city: body.city || '',
        state: body.state || '',
        country: body.country || 'United States',
        source: body.source || 'manual_call',
        materialCategories: body.materialCategories || [],
        polymerTypes: body.polymerTypes || [],
        note: body.note || call.outcome_notes || null,
      },
      auth.organizationId,
      auth.user.id
    );

    const updatedCall = await callsRepo.update(callId, auth.organizationId, {
      lead_id: createdLead.id,
    });

    await callsRepo.recordAuditLog({
      organization_id: auth.organizationId,
      actor_id: auth.user.id,
      action: 'call.lead_created_and_linked',
      entity: 'call_session',
      entity_id: callId,
      metadata: {
        lead_id: createdLead.id,
        created_by: auth.user.id,
        phone: call.to_number,
      },
    });

    // Non-blocking opportunity score recalculation
    try {
      const scorer = new MaterialOpportunityScoringService(supabase);
      await scorer.recalculateAndPersistForLead({
        organizationId: auth.organizationId,
        leadId: createdLead.id,
        triggerSource: 'call_analysis',
      });
    } catch {
      // non-blocking
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          call: updatedCall,
          lead: createdLead,
        },
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    if (error instanceof DuplicateLeadError) {
      return NextResponse.json(
        {
          success: false,
          code: error.code,
          error: error.message,
          existingLead: error.existingLead,
        },
        { status: 409 }
      );
    }
    if (error instanceof ZodError) {
      const firstIssue = error.issues[0];
      return NextResponse.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          error: firstIssue ? `${firstIssue.path.join('.') || 'Input'}: ${firstIssue.message}` : 'Invalid lead data',
        },
        { status: 400 }
      );
    }
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
