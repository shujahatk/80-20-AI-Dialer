import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { CallsRepository } from '@/repositories/calls.repository';
import { LeadsRepository } from '@/repositories/leads.repository';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import type { LeadStatusDb } from '@/lib/supabase/types';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const { disposition, reason } = body;

    if (!disposition || typeof disposition !== 'string') {
      return NextResponse.json(
        { success: false, error: { message: 'Missing or invalid disposition' } },
        { status: 400 }
      );
    }

    if (!reason || typeof reason !== 'string' || reason.trim().length < 3) {
      return NextResponse.json(
        { success: false, error: { message: 'A valid reason (minimum 3 characters) is required for admin outcome override' } },
        { status: 400 }
      );
    }

    const supabase = await createServerClient();
    const callsRepo = new CallsRepository(supabase);
    const leadsRepo = new LeadsRepository(supabase);

    const callRecord = await callsRepo.getById(id, auth.organizationId);
    if (!callRecord) {
      return NextResponse.json(
        { success: false, error: { message: 'Call record not found' } },
        { status: 404 }
      );
    }

    const previousOutcome = await callsRepo.getOutcomeByCallSessionId(id);
    const prevDisposition = previousOutcome?.disposition || 'UNKNOWN';

    // 1. Record the overridden outcome
    await callsRepo.recordOutcome({
      call_session_id: id,
      organization_id: auth.organizationId,
      disposition: disposition.toUpperCase(),
      notes: `[Admin Override by ${auth.user.id}] ${reason.trim()} (Previous: ${prevDisposition})`,
      recorded_by: auth.user.id,
    });

    // 2. Map disposition to lead pipeline status
    if (callRecord.lead_id) {
      const upper = disposition.toUpperCase();
      let targetStatus: LeadStatusDb = 'CONTACTED';
      if (upper === 'QUALIFIED') targetStatus = 'TECHNICAL_EVALUATION';
      else if (upper === 'PROPOSAL_REQUESTED' || upper === 'MEETING_BOOKED') targetStatus = 'COMMERCIAL_DISCUSSION';
      else if (upper === 'NEEDS_REVIEW' || upper === 'INTERESTED') targetStatus = 'ENGAGED';
      else if (upper === 'DO_NOT_CALL' || upper === 'DNC') targetStatus = 'dnc';

      if (targetStatus === 'dnc') {
        await leadsRepo.markDnc(callRecord.lead_id, auth.organizationId, `Admin Override: ${reason.trim()}`);
      } else {
        await leadsRepo.update(callRecord.lead_id, auth.organizationId, {
          status: targetStatus,
          notes: `[Admin Outcome Override to ${upper}] Reason: ${reason.trim()}`,
        });
      }
    }

    // 3. Log override in audit log
    await callsRepo.logEvent({
      organization_id: auth.organizationId,
      call_id: id,
      event_type: 'admin_outcome_override',
      provider_event_id: `override_${id}_${Date.now()}`,
      payload: {
        actor_id: auth.user.id,
        previous_outcome: prevDisposition,
        new_outcome: disposition.toUpperCase(),
        reason: reason.trim(),
        overridden_at: new Date().toISOString(),
      } as any,
    });

    return NextResponse.json({
      success: true,
      data: {
        callId: id,
        previousOutcome: prevDisposition,
        newOutcome: disposition.toUpperCase(),
        reason: reason.trim(),
      },
    });
  } catch (err: unknown) {
    console.error('[API /api/calls/[id]/override-outcome POST] Error:', err);
    return NextResponse.json(
      { success: false, error: { message: err instanceof Error ? err.message : 'Internal Server Error' } },
      { status: 500 }
    );
  }
}
