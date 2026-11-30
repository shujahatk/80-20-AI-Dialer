import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  claudeCrmIntelligenceService,
  type ModeAUploadedEmailInput,
  type ModeBGeneratedEmailInput,
} from '@/services/ai/claude-crm-intelligence.service';

export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator', 'agent'],
  });
  if (!isAuthContext(auth)) {
    return auth;
  }

  try {
    const body = await request.json();
    const {
      mode,
      campaignId,
      leadIds,
      originalSubject,
      originalBody,
      objective,
      targetAudience,
      purpose,
      tone = 'professional',
      productInfo,
      cta,
      referenceMaterial,
      senderName = 'RM Commercial Desk',
      companySignature,
      attachments = [],
    } = body;

    if (!mode || (mode !== 'mode_a_uploaded' && mode !== 'mode_b_generated')) {
      return NextResponse.json(
        { success: false, error: 'Valid mode ("mode_a_uploaded" or "mode_b_generated") is required.' },
        { status: 400 }
      );
    }

    if (!Array.isArray(leadIds) || leadIds.length === 0) {
      return NextResponse.json(
        { success: false, error: 'At least one lead must be selected for email personalization.' },
        { status: 400 }
      );
    }

    if (mode === 'mode_a_uploaded' && (!originalSubject?.trim() || !originalBody?.trim())) {
      return NextResponse.json(
        { success: false, error: 'Original subject and body are required for Mode A uploaded email.' },
        { status: 400 }
      );
    }

    if (mode === 'mode_b_generated' && (!objective?.trim() || !cta?.trim())) {
      return NextResponse.json(
        { success: false, error: 'Campaign objective and call to action are required for Mode B generative email.' },
        { status: 400 }
      );
    }

    const db = createAdminClient();

    // 1. Fetch leads strictly scoped to organization
    const { data: leads, error: leadsError } = await db
      .from('leads')
      .select('id, name, company, email, phone, city, product, status, do_not_call')
      .eq('organization_id', auth.organizationId)
      .in('id', leadIds);

    if (leadsError || !leads || leads.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Failed to retrieve eligible leads from database.' },
        { status: 404 }
      );
    }

    // 2. Fetch campaign name if campaignId provided
    let campaignName: string | null = null;
    if (campaignId) {
      const { data: campaign } = await db
        .from('campaigns')
        .select('name')
        .eq('id', campaignId)
        .eq('organization_id', auth.organizationId)
        .maybeSingle();
      if (campaign) campaignName = campaign.name;
    }

    // 3. Fetch recent call session data for each lead to extract verified call context
    const { data: calls } = await db
      .from('call_sessions')
      .select('id, lead_id, duration_seconds, status, disconnection_reason, connected_at, created_at')
      .eq('organization_id', auth.organizationId)
      .in('lead_id', leadIds)
      .order('created_at', { ascending: false });

    const callsByLeadId = new Map<string, any>();
    if (calls) {
      for (const call of calls) {
        if (!callsByLeadId.has(call.lead_id)) {
          callsByLeadId.set(call.lead_id, call);
        }
      }
    }

    // 4. Fetch suppressions for checking eligibility
    const emailsToCheck = leads.map((l) => l.email).filter(Boolean);
    const { data: suppressions } = await db
      .from('email_suppressions')
      .select('email, reason')
      .eq('organization_id', auth.organizationId)
      .in('email', emailsToCheck);

    const suppressedEmails = new Set(suppressions?.map((s) => s.email.toLowerCase()) || []);

    // 5. Generate personalizations for each lead
    const previews = await Promise.all(
      leads.map(async (lead) => {
        const call = callsByLeadId.get(lead.id);
        const callContext = call
          ? {
              materialOrProduct: lead.product || null,
              location: lead.city || null,
              callSummary: `Call session of ${call.duration_seconds || 0}s (${call.status})`,
              qualificationStatus: lead.status,
            }
          : null;

        // Eligibility assessment
        const eligibilityBlockers: string[] = [];
        const hasEmail = Boolean(lead.email && lead.email.includes('@'));
        const isDnc = Boolean(lead.do_not_call);
        const isSuppressed = lead.email ? suppressedEmails.has(lead.email.toLowerCase()) : false;

        if (!hasEmail) eligibilityBlockers.push('No valid email address recorded');
        if (isDnc) eligibilityBlockers.push('Lead is marked Do Not Call (DNC)');
        if (isSuppressed) eligibilityBlockers.push('Email is suppressed (unsubscribe/bounce)');

        const eligible = eligibilityBlockers.length === 0;

        let personalizationResult;
        if (mode === 'mode_a_uploaded') {
          const inputA: ModeAUploadedEmailInput = {
            originalSubject,
            originalBody,
            lead: {
              id: lead.id,
              name: lead.name || 'Valued Prospect',
              company: lead.company || null,
              email: lead.email || null,
              city: lead.city || null,
              product: lead.product || null,
            },
            callContext,
            campaignName,
            senderName,
            companySignature,
            attachments,
          };
          personalizationResult = await claudeCrmIntelligenceService.personalizeUploadedEmail(inputA);
        } else {
          const inputB: ModeBGeneratedEmailInput = {
            objective,
            targetAudience: targetAudience || 'B2B Procurement & Materials Directors',
            purpose: purpose || 'Commercial Introduction',
            tone,
            productInfo: productInfo || lead.product || 'Industrial raw materials and commercial trading',
            cta,
            referenceMaterial,
            companySignature,
            lead: {
              id: lead.id,
              name: lead.name || 'Valued Prospect',
              company: lead.company || null,
              email: lead.email || null,
              city: lead.city || null,
              product: lead.product || null,
            },
            callContext,
            campaignName,
            senderName,
            attachments,
          };
          personalizationResult = await claudeCrmIntelligenceService.composeAiEmail(inputB);
        }

        return {
          leadId: lead.id,
          leadName: lead.name || 'Unnamed Contact',
          leadCompany: lead.company || '—',
          leadEmail: lead.email || '—',
          leadStatus: lead.status,
          subject: personalizationResult.subject,
          textBody: personalizationResult.textBody,
          htmlBody: personalizationResult.htmlBody,
          sourceFactsUsed: personalizationResult.sourceFactsUsed,
          missingInfoWarnings: personalizationResult.missingInfoWarnings,
          eligible,
          eligibilityBlockers,
          confidence: personalizationResult.confidence,
        };
      })
    );

    const totalEligible = previews.filter((p) => p.eligible).length;

    return NextResponse.json({
      success: true,
      data: {
        mode,
        campaignId: campaignId || null,
        campaignName,
        totalSelected: previews.length,
        totalEligible,
        previews,
      },
    });
  } catch (error) {
    console.error('Error in /api/email/compose:', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Failed to compose email previews.' },
      { status: 500 }
    );
  }
}
