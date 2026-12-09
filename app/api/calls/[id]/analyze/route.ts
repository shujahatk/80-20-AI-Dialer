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

    await callsRepo.update(id, auth.organizationId, {
      ai_analysis_status: 'processing',
      ai_analysis_error: null,
    } as any);

    let claudeResult: Awaited<ReturnType<typeof claudeCrmIntelligenceService.analyzeCompletedCall>>;
    try {
      claudeResult = await claudeCrmIntelligenceService.analyzeCompletedCall({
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
    } catch (analysisErr: unknown) {
      const errMsg = analysisErr instanceof Error ? analysisErr.message : 'Claude analysis failed';
      await callsRepo.update(id, auth.organizationId, {
        ai_analysis_status: 'failed',
        ai_analysis_error: errMsg,
      } as any);
      throw analysisErr;
    }

    const analysis = claudeResult.claudeAnalysis;
    const structuredFacts = toStructuredCommercialFacts(analysis);

    // Save to call_outcomes & call_sessions extracted fields
    await callsRepo.recordOutcome({
      call_session_id: id,
      organization_id: auth.organizationId,
      disposition: analysis.qualificationStatus,
      notes: analysis.commercialSummary || analysis.callSummary,
      recorded_by: auth.user.id,
    });

    await callsRepo.update(id, auth.organizationId, {
      ai_analysis_status: 'completed',
      ai_analysis_error: null,
      qualification_status: analysis.qualificationStatus,
      extracted_data: {
        contact_name: analysis.contactName || null,
        email: analysis.email || null,
        phone: analysis.phoneNumber || null,
        company: analysis.companyName || null,
        job_title: analysis.jobTitle || null,
        department: analysis.department || null,
        material_or_product: analysis.materialOrProduct || null,
        polymer: analysis.polymer || null,
        material_grade: analysis.materialGrade || null,
        estimated_volume: analysis.estimatedVolume || null,
        packaging: analysis.packaging || null,
        location: analysis.location || null,
        price: analysis.price || null,
        price_terms: analysis.priceTerms || null,
        tds_available: analysis.tdsAvailable ?? null,
        photos_available: analysis.photosAvailable ?? null,
        next_action: analysis.nextAction || analysis.nextSteps || null,
        summary: analysis.commercialSummary || analysis.callSummary || '',
        confidence: analysis.confidence ?? null,
        analysis_source: analysis.analysisSource,
      },
    } as any);

    // Update lead respecting non-downgrade AND non-overwrite invariants
    if (callDetails.lead_id) {
      const rawCurrentStatus = String((lead as any)?.raw_db_status || lead?.status || '').toUpperCase();
      const domainCurrentStatus = String(lead?.status || '').toLowerCase();
      const currentDbStatus: LeadStatusDb | null =
        rawCurrentStatus === 'COMMERCIAL_DISCUSSION' || domainCurrentStatus === 'converted'
          ? 'COMMERCIAL_DISCUSSION'
          : rawCurrentStatus === 'TECHNICAL_EVALUATION' || domainCurrentStatus === 'qualified'
            ? 'TECHNICAL_EVALUATION'
            : rawCurrentStatus === 'ENGAGED' || domainCurrentStatus === 'needs-review'
              ? 'ENGAGED'
              : null;
      const isCurrentlyQualified =
        currentDbStatus === 'TECHNICAL_EVALUATION' || currentDbStatus === 'COMMERCIAL_DISCUSSION';
      const isCurrentlyEngaged = currentDbStatus === 'ENGAGED';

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
          targetStatus = currentDbStatus as LeadStatusDb;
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

      const isPlaceholder = (val?: string | null, placeholders: string[] = []) => {
        const s = (val || '').trim().toLowerCase();
        return !s || placeholders.includes(s) || s.startsWith('direct dial (');
      };

      const leadUpdate: Record<string, any> = {
        status: targetStatus,
        notes: `[AI Re-analysis: ${analysis.qualificationStatus}] ${analysis.commercialSummary || analysis.callSummary}`,
      };

      if (analysis.contactName && isPlaceholder(lead?.name, ['unnamed lead', 'unknown'])) leadUpdate.name = analysis.contactName;
      if (analysis.companyName && isPlaceholder(lead?.company, ['commercial account', 'manual call', 'unknown'])) leadUpdate.company = analysis.companyName;
      if (analysis.jobTitle && isPlaceholder(lead?.title, ['decision maker', 'unknown'])) leadUpdate.title = analysis.jobTitle;
      if (analysis.email && isPlaceholder(lead?.email)) leadUpdate.email = analysis.email;
      if (analysis.phoneNumber && isPlaceholder(lead?.phone)) leadUpdate.phone = analysis.phoneNumber;
      if (analysis.materialOrProduct) leadUpdate.product = analysis.materialOrProduct;
      if (analysis.location && isPlaceholder(lead?.city)) leadUpdate.city = analysis.location;
      if (analysis.nextAction || analysis.nextSteps) leadUpdate.next_action = analysis.nextAction || analysis.nextSteps;

      if (analysis.qualificationStatus === 'DO_NOT_CALL' || analysis.dncRequested) {
        await leadsRepo.markDnc(callDetails.lead_id, auth.organizationId, 'Prospect requested DNC during AI call');
      } else {
        await leadsRepo.update(callDetails.lead_id, auth.organizationId, leadUpdate);
      }
    }

    // Log audit event with extracted_contact discrepancy metadata
    await callsRepo.logEvent({
      organization_id: auth.organizationId,
      call_id: id,
      event_type: 'call_analyzed_on_demand',
      provider_event_id: `manual_analyze_${id}_${Date.now()}`,
      payload: {
        actor_id: auth.user.id,
        call_outcome: analysis.qualificationStatus,
        summary: analysis.commercialSummary || analysis.callSummary,
        claude_model: analysis.modelUsed,
        used_claude: analysis.analysisSource === 'claude_live',
        analysis_source: analysis.analysisSource,
        extracted_contact: {
          source: analysis.analysisSource === 'claude_live' ? 'claude_call_analysis' : 'deterministic_analysis',
          confidence: analysis.confidence,
          verification_status: 'unverified',
          contact_name: analysis.contactName || null,
          extracted_email: analysis.email || null,
          extracted_phone: analysis.phoneNumber || null,
          company_name: analysis.companyName || null,
          job_title: analysis.jobTitle || null,
          department: analysis.department || null,
          discrepancies: {
            email_differs: Boolean(
              analysis.email && lead?.email && analysis.email.trim().toLowerCase() !== lead.email.trim().toLowerCase()
            ),
            phone_differs: Boolean(
              analysis.phoneNumber && lead?.phone && analysis.phoneNumber.replace(/\D/g, '') !== lead.phone.replace(/\D/g, '')
            ),
          },
        },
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
