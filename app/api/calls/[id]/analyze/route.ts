import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { CallsService } from '@/services/calls/calls.service';
import { LeadsRepository } from '@/repositories/leads.repository';
import { CallsRepository } from '@/repositories/calls.repository';
import { claudeCrmIntelligenceService, toStructuredCommercialFacts } from '@/services/ai/claude-crm-intelligence.service';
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
    const supabase = await createServerClient();
    const callsService = new CallsService(supabase);
    const callsRepo = new CallsRepository(supabase);
    const leadsRepo = new LeadsRepository(supabase);

    const callDetails = await callsService.getCallFullDetails(id, auth.organizationId);
    if (!callDetails) {
      return NextResponse.json(
        { success: false, error: { message: 'Call record not found' } },
        { status: 404 }
      );
    }

    const lead = callDetails.lead_id ? await leadsRepo.getById(callDetails.lead_id, auth.organizationId) : null;
    const transcriptText = callDetails.transcript || '';

    const claudeResult = await claudeCrmIntelligenceService.analyzeCompletedCall({
      callId: id,
      retellCallId: callDetails.retell_call_id,
      transcriptText,
      disconnectionReason: callDetails.disconnection_reason,
      durationSeconds: callDetails.duration_seconds,
      callStatus: callDetails.status,
      leadContext: lead
        ? {
            id: lead.id,
            name: lead.name,
            company: lead.company,
            title: lead.title,
            email: lead.email,
            phone: lead.phone,
            city: lead.city,
            product: lead.product,
          }
        : null,
    });

    const analysis = claudeResult.claudeAnalysis;
    const structuredFacts = toStructuredCommercialFacts(analysis);

    // Save to call_outcomes
    await callsRepo.recordOutcome({
      call_session_id: id,
      organization_id: auth.organizationId,
      disposition: analysis.qualificationStatus,
      notes: analysis.commercialSummary || analysis.callSummary,
      recorded_by: auth.user.id,
    });

    // Update lead respecting non-downgrade invariant
    if (callDetails.lead_id) {
      const currentStatus = lead?.status;
      const isCurrentlyQualified =
        currentStatus === 'TECHNICAL_EVALUATION' || currentStatus === 'COMMERCIAL_DISCUSSION';
      const isCurrentlyEngaged = currentStatus === 'ENGAGED';

      let targetStatus: LeadStatusDb = analysis.recommendedPipelineStage;

      if (isCurrentlyQualified) {
        if (analysis.dncRequested || analysis.qualificationStatus === 'DO_NOT_CALL') {
          targetStatus = 'dnc';
        } else if (
          targetStatus === 'COMMERCIAL_DISCUSSION' ||
          analysis.recommendedPipelineStage === 'COMMERCIAL_DISCUSSION'
        ) {
          targetStatus = 'COMMERCIAL_DISCUSSION';
        } else {
          targetStatus = currentStatus as LeadStatusDb;
        }
      } else if (isCurrentlyEngaged) {
        if (analysis.dncRequested || analysis.qualificationStatus === 'DO_NOT_CALL') {
          targetStatus = 'dnc';
        } else if (
          targetStatus === 'TECHNICAL_EVALUATION' ||
          targetStatus === 'COMMERCIAL_DISCUSSION'
        ) {
          // Upgrade permitted
        } else {
          targetStatus = 'ENGAGED';
        }
      }

      const leadUpdate: Record<string, any> = {
        status: targetStatus,
        notes: `[AI Re-analysis: ${analysis.qualificationStatus}] ${analysis.commercialSummary || analysis.callSummary}`,
      };

      if (analysis.contactName) leadUpdate.name = analysis.contactName;
      if (analysis.companyName) leadUpdate.company = analysis.companyName;
      if (analysis.jobTitle) leadUpdate.title = analysis.jobTitle;
      if (analysis.email) leadUpdate.email = analysis.email;
      if (analysis.phoneNumber) leadUpdate.phone = analysis.phoneNumber;
      if (analysis.materialOrProduct) leadUpdate.product = analysis.materialOrProduct;
      if (analysis.location) leadUpdate.city = analysis.location;
      if (analysis.nextAction) leadUpdate.next_action = analysis.nextAction;

      if (analysis.qualificationStatus === 'DO_NOT_CALL' || analysis.dncRequested) {
        await leadsRepo.markDnc(callDetails.lead_id, auth.organizationId, 'Prospect requested DNC during AI call');
      } else {
        await leadsRepo.update(callDetails.lead_id, auth.organizationId, leadUpdate);
      }
    }

    // Log audit event
    await callsRepo.logEvent({
      organization_id: auth.organizationId,
      call_id: id,
      event_type: 'call_analyzed_on_demand',
      provider_event_id: `manual_analyze_${id}_${Date.now()}`,
      payload: {
        actor_id: auth.user.id,
        claude_model: analysis.modelUsed,
        analysis_source: analysis.analysisSource,
        structured_commercial_facts: structuredFacts as any,
      } as any,
    });

    return NextResponse.json({
      success: true,
      data: {
        callId: id,
        analysis,
        structuredFacts,
      },
    });
  } catch (err: unknown) {
    console.error('[API /api/calls/[id]/analyze POST] Error:', err);
    return NextResponse.json(
      { success: false, error: { message: err instanceof Error ? err.message : 'Internal Server Error' } },
      { status: 500 }
    );
  }
}
