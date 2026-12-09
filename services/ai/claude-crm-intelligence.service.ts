/**
 * RM AI DIALER — CLAUDE CRM INTELLIGENCE BRAIN
 * Central LLM service powering post-call analysis, structured commercial extraction,
 * campaign desired-outcome evaluation, qualification decisions, callback detection,
 * and personalized qualified-lead email drafting.
 *
 * Strictly server-side. Never expose ANTHROPIC_API_KEY to the browser.
 */

import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { getServerEnv } from '@/lib/env';
import type { LeadStatusDb } from '@/lib/supabase/types';
import {
  evaluateCampaignPostCallQualification,
  type CampaignQualificationCriteria,
  type CampaignQualificationEvaluation,
  type CanonicalQualificationOutcome,
} from '@/services/campaigns/campaign-qualification.service';
import { sanitizeProspectUtterance } from './safety-rules';

export const BUSINESS_QUALIFICATION_STATUSES = [
  'QUALIFIED',
  'TECHNICAL_EVALUATION',
  'COMMERCIAL_DISCUSSION',
  'NOT_QUALIFIED',
  'NEEDS_REVIEW',
  'FOLLOW_UP_REQUIRED',
  'CALLBACK_REQUESTED',
  'ANSWERED_INCOMPLETE',
  'HUNG_UP_EARLY',
  'INTERESTED',
  'NOT_INTERESTED',
  'REJECTED',
  'DO_NOT_CALL',
  'UNKNOWN',
] as const;

export type BusinessQualificationStatus = (typeof BUSINESS_QUALIFICATION_STATUSES)[number];

export const TECHNICAL_CALL_STATUSES = [
  'COMPLETED',
  'NO_ANSWER',
  'BUSY',
  'VOICEMAIL',
  'INVALID_NUMBER',
  'FAILED',
  'FAILED_CALL',
] as const;

export type TechnicalCallStatus = (typeof TECHNICAL_CALL_STATUSES)[number];

export type RecommendedEmailAction = 'SEND_RM_GROUP_FOLLOWUP' | 'DO_NOT_SEND' | 'MANUAL_REVIEW';

/**
 * Resolves the authoritative RM Group automated follow-up email action from a canonical outcome.
 * - SEND_RM_GROUP_FOLLOWUP: ONLY NO_ANSWER, ANSWERED_INCOMPLETE, HUNG_UP_EARLY
 * - DO_NOT_SEND: QUALIFIED, TECHNICAL_EVALUATION, COMMERCIAL_DISCUSSION, REJECTED, NOT_INTERESTED, DO_NOT_CALL, CALLBACK_REQUESTED, BUSY
 * - MANUAL_REVIEW: VOICEMAIL, INVALID_NUMBER, UNKNOWN, FAILED, FAILED_CALL
 */
export function resolveRecommendedEmailAction(outcome?: string | null): RecommendedEmailAction {
  const norm = (outcome || '').trim().toUpperCase();
  if (norm === 'NO_ANSWER' || norm === 'ANSWERED_INCOMPLETE' || norm === 'HUNG_UP_EARLY') {
    return 'SEND_RM_GROUP_FOLLOWUP';
  }
  if (
    norm === 'QUALIFIED' ||
    norm === 'TECHNICAL_EVALUATION' ||
    norm === 'COMMERCIAL_DISCUSSION' ||
    norm === 'REJECTED' ||
    norm === 'NOT_INTERESTED' ||
    norm === 'NOT_QUALIFIED' ||
    norm === 'DO_NOT_CALL' ||
    norm === 'CALLBACK_REQUESTED' ||
    norm === 'BUSY'
  ) {
    return 'DO_NOT_SEND';
  }
  return 'MANUAL_REVIEW';
}

/**
 * Strict Zod schema for validating Claude's structured CRM analysis output
 * before any database update is permitted.
 */
export const claudeCrmAnalysisSchema = z.object({
  contactName: z.string().nullable().default(null),
  companyName: z.string().nullable().default(null),
  phoneNumber: z.string().nullable().default(null),
  email: z.string().nullable().default(null),
  jobTitle: z.string().nullable().default(null),
  department: z.string().nullable().default(null),
  decisionMakerStatus: z
    .enum(['confirmed', 'unconfirmed', 'not_decision_maker', 'unknown'])
    .default('unknown'),
  decisionMakerIdentified: z.boolean().default(false),
  materialCategory: z.string().nullable().default(null),
  materialOrProduct: z.string().nullable().default(null),
  polymer: z.string().nullable().default(null),
  estimatedVolume: z.string().nullable().default(null),
  materialGrade: z.string().nullable().default(null),
  packaging: z.string().nullable().default(null),
  tdsAvailable: z.boolean().nullable().default(null),
  photosAvailable: z.boolean().nullable().default(null),
  price: z.string().nullable().default(null),
  priceTerms: z.string().nullable().default(null),
  technicalSpecifications: z.string().nullable().default(null),
  supplyType: z.string().nullable().default(null),
  expectedAvailability: z.string().nullable().default(null),
  frequency: z.string().nullable().default(null),
  location: z.string().nullable().default(null),
  timeline: z.string().nullable().default(null),
  purchasingInterest: z.string().nullable().default(null),
  buyerSellerRole: z.string().nullable().default(null),
  pricingRequest: z.boolean().default(false),
  proposalRequest: z.boolean().default(false),
  interestLevel: z.enum(['high', 'medium', 'low', 'none', 'unknown']).default('unknown'),
  objections: z.array(z.string()).default([]),
  requirements: z.array(z.string()).default([]),
  nextSteps: z.string().nullable().default(null),
  nextAction: z.string().nullable().default(null),
  callbackRequested: z.boolean().default(false),
  callbackDateTime: z.string().nullable().default(null),
  callbackDate: z.string().nullable().default(null),
  callbackTime: z.string().nullable().default(null),
  followupRequired: z.boolean().default(false),
  followUpDate: z.string().nullable().default(null),
  rejectionReason: z.string().nullable().default(null),
  dncRequested: z.boolean().default(false),
  desiredOutcomeAchieved: z.boolean().default(false),
  qualificationStatus: z.enum(BUSINESS_QUALIFICATION_STATUSES),
  technicalStatus: z.enum(TECHNICAL_CALL_STATUSES).default('COMPLETED'),
  qualificationReasoning: z.string().min(1),
  callSummary: z.string().min(1),
  commercialSummary: z.string().nullable().default(null),
  evidenceQuotes: z.array(z.string()).default([]),
  evidence: z.array(z.string()).default([]),
  missingInformation: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1).default(0.85),
  analysisStatus: z
    .enum(['completed', 'pending', 'retryable_failure', 'fallback_completed', 'operational_non_connected'])
    .default('completed'),
  callOutcome: z.string().nullable().default(null),
  recommendedPipelineStage: z
    .enum(['NEW', 'CONTACTED', 'ENGAGED', 'TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION'])
    .default('CONTACTED'),
  recommendedEmailAction: z
    .enum(['SEND_RM_GROUP_FOLLOWUP', 'DO_NOT_SEND', 'MANUAL_REVIEW'])
    .nullable()
    .default(null),
});

/**
 * Structured commercial facts schema matching CRM specification (both snake_case and camelCase accessible)
 */
export interface StructuredCommercialFacts {
  call_outcome: string;
  qualification_status: BusinessQualificationStatus;
  decision_maker: boolean;
  contact_name: string | null;
  extracted_email: string | null;
  extracted_phone: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  job_title: string | null;
  department: string | null;
  material_category: string | null;
  material_type: string | null;
  polymer: string | null;
  material_grade: string | null;
  grade: string | null;
  estimated_monthly_volume: string | null;
  quantity: string | null;
  packaging: string | null;
  tds_available: boolean | null;
  photos_available: boolean | null;
  price: string | null;
  price_terms: string | null;
  technical_specifications: string | null;
  supply_type: string | null;
  expected_availability: string | null;
  location: string | null;
  purchasing_interest: string | null;
  interest_level: string;
  buyer_seller_role: string | null;
  pricing_request: boolean;
  proposal_request: boolean;
  callback_requested: boolean;
  callback_datetime: string | null;
  callback_date: string | null;
  callback_time: string | null;
  followup_required: boolean;
  rejection_reason: string | null;
  next_action: string | null;
  summary: string;
  commercial_summary: string;
  evidence: string[];
  missing_information: string[];
  qualification_confidence: number;
  confidence: number;
  recommended_pipeline_stage: string;
  recommended_email_action: RecommendedEmailAction;
  analysis_status: string;
}

export type ClaudeCrmAnalysisResult = z.infer<typeof claudeCrmAnalysisSchema> & {
  analysisSource: 'claude_live' | 'deterministic_operational' | 'deterministic_fallback';
  modelUsed: string;
  processingStatus: 'completed' | 'fallback_completed' | 'operational_non_connected';
  analysisError?: string | null;
  tokenUsage?: { inputTokens: number; outputTokens: number } | null;
  requestTimestamp?: string;
  responseTimestamp?: string;
  toStructuredCommercialFacts?: () => StructuredCommercialFacts;
};

export function toStructuredCommercialFacts(data: ClaudeCrmAnalysisResult): StructuredCommercialFacts {
  const effectiveOutcome = data.callOutcome || data.qualificationStatus;
  const emailAction = data.recommendedEmailAction || resolveRecommendedEmailAction(effectiveOutcome);
  return {
    call_outcome: effectiveOutcome,
    qualification_status: data.qualificationStatus,
    decision_maker: data.decisionMakerIdentified || data.decisionMakerStatus === 'confirmed',
    contact_name: data.contactName,
    extracted_email: data.email,
    extracted_phone: data.phoneNumber,
    email: data.email,
    phone: data.phoneNumber,
    company_name: data.companyName,
    job_title: data.jobTitle,
    department: data.department ?? null,
    material_category: data.materialCategory ?? null,
    material_type: data.materialOrProduct,
    polymer: data.polymer ?? null,
    material_grade: data.materialGrade,
    grade: data.materialGrade,
    estimated_monthly_volume: data.estimatedVolume,
    quantity: data.estimatedVolume,
    packaging: data.packaging ?? null,
    tds_available: data.tdsAvailable ?? null,
    photos_available: data.photosAvailable ?? null,
    price: data.price ?? null,
    price_terms: data.priceTerms ?? null,
    technical_specifications: data.technicalSpecifications ?? null,
    supply_type: data.supplyType ?? null,
    expected_availability: data.expectedAvailability ?? null,
    location: data.location,
    purchasing_interest: data.purchasingInterest || (data.interestLevel !== 'unknown' ? data.interestLevel : null),
    interest_level: data.interestLevel || 'unknown',
    buyer_seller_role: data.buyerSellerRole ?? null,
    pricing_request: data.pricingRequest ?? false,
    proposal_request: data.proposalRequest ?? false,
    callback_requested: data.callbackRequested ?? false,
    callback_datetime: data.callbackDateTime ?? data.callbackTime ?? null,
    callback_date: data.callbackDate || (data.callbackDateTime ? data.callbackDateTime.split('T')[0] : null),
    callback_time: data.callbackTime || data.callbackDateTime,
    followup_required: data.followupRequired ?? Boolean(data.callbackRequested || data.nextAction || data.nextSteps),
    rejection_reason: data.rejectionReason ?? null,
    next_action: data.nextAction || data.nextSteps,
    summary: data.callSummary,
    commercial_summary: data.commercialSummary || data.callSummary,
    evidence: (data.evidence && data.evidence.length > 0) ? data.evidence : (data.evidenceQuotes || []),
    missing_information: data.missingInformation || [],
    qualification_confidence: data.confidence ?? 0.85,
    confidence: data.confidence ?? 0.85,
    recommended_pipeline_stage: data.recommendedPipelineStage || 'CONTACTED',
    recommended_email_action: emailAction,
    analysis_status: data.analysisStatus || (data.processingStatus === 'completed' ? 'completed' : 'fallback_completed'),
  };
}

export const claudePersonalizedEmailSchema = z.object({
  subject: z.string().min(5).max(160),
  textBody: z.string().min(20).max(3000),
  htmlBody: z.string().optional().default(''),
});

export type ClaudePersonalizedEmailResult = z.infer<typeof claudePersonalizedEmailSchema>;

export interface EmailLeadFact {
  id: string;
  name: string;
  company?: string | null;
  email?: string | null;
  city?: string | null;
  product?: string | null;
}

export interface EmailCallContextFact {
  transcript?: Array<{ speaker: string; text: string }>;
  materialOrProduct?: string | null;
  estimatedVolume?: string | null;
  materialGrade?: string | null;
  requirements?: string[];
  timeline?: string | null;
  location?: string | null;
  nextSteps?: string | null;
  callSummary?: string | null;
  qualificationStatus?: string | null;
}

export interface ModeAUploadedEmailInput {
  originalSubject: string;
  originalBody: string;
  lead: EmailLeadFact;
  callContext?: EmailCallContextFact | null;
  campaignName?: string | null;
  senderName?: string | null;
  companySignature?: string | null;
  attachments?: Array<{ filename: string; path?: string; sizeBytes?: number }>;
}

export interface ModeAPersonalizedEmailResult {
  mode: 'mode_a_uploaded';
  leadId: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  sourceFactsUsed: string[];
  missingInfoWarnings: string[];
  confidence: number;
}

export interface ModeBGeneratedEmailInput {
  objective: string;
  targetAudience: string;
  purpose: string;
  tone: 'professional' | 'executive' | 'concise' | 'friendly' | 'direct';
  productInfo: string;
  cta: string;
  referenceMaterial?: string | null;
  companySignature?: string | null;
  lead: EmailLeadFact;
  callContext?: EmailCallContextFact | null;
  campaignName?: string | null;
  senderName?: string | null;
  attachments?: Array<{ filename: string; path?: string; sizeBytes?: number }>;
}

export interface ModeBGeneratedEmailResult {
  mode: 'mode_b_generated';
  leadId: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  sourceFactsUsed: string[];
  missingInfoWarnings: string[];
  confidence: number;
}

export interface ClaudeCompletionClient {
  completeJson(params: { system: string; user: string; maxTokens?: number }): Promise<
    | string
    | {
        text: string;
        usage?: { inputTokens: number; outputTokens: number };
      }
  >;
}

const UNAUTHORIZED_COMMITMENT_PATTERNS = [
  /\bi (?:hereby )?(?:approve|confirm) your purchase\b/i,
  /\bdeal is closed\b/i,
  /\bcontract is signed\b/i,
  /\bwe guarantee collection on\b/i,
  /\bguaranteed price of \$/i,
  /\bbinding agreement\b/i,
];

export function containsUnauthorizedCommitment(text: string): boolean {
  return UNAUTHORIZED_COMMITMENT_PATTERNS.some((pattern) => pattern.test(text));
}

export interface AnalyzeCallWithClaudeInput {
  callId: string;
  retellCallId?: string | null;
  transcriptText?: string | null;
  transcriptTurns?: Array<{ speaker: string; text: string }>;
  retellSummary?: string | null;
  retellCustomData?: Record<string, unknown> | null;
  retellCallOutcome?: string | null;
  retellLeadStatus?: string | null;
  retellSentiment?: string | null;
  retellInVoicemail?: boolean | null;
  disconnectionReason?: string | null;
  durationSeconds?: number | null;
  callStatus?: string | null;
  leadContext?: {
    id?: string;
    name?: string | null;
    company?: string | null;
    phone?: string | null;
    email?: string | null;
    title?: string | null;
    city?: string | null;
    product?: string | null;
  } | null;
  campaignContext?: {
    id?: string;
    name?: string | null;
    description?: string | null;
    desiredOutcome?: string | null;
    qualificationCriteria?: CampaignQualificationCriteria | null;
    requiredCommercialInfo?: string[] | null;
  } | null;
}

export class ClaudeCrmIntelligenceService {
  private customClient: ClaudeCompletionClient | null;

  constructor(customClient?: ClaudeCompletionClient | null) {
    this.customClient = customClient ?? null;
  }

  private get model(): string {
    try {
      const env = getServerEnv();
      return env.ANTHROPIC_MODEL || 'claude-sonnet-4-6';
    } catch {
      return 'claude-sonnet-4-6';
    }
  }

  private getCompletionClient(): ClaudeCompletionClient | null {
    if (this.customClient) return this.customClient;

    try {
      const env = getServerEnv();
      const key = env.ANTHROPIC_API_KEY;
      if (!key || key.includes('mock_anthropic') || key.includes('sk-ant-xxx')) {
        return null;
      }
      const anthropic = new Anthropic({ apiKey: key, timeout: 25_000 });
      const model = this.model;
      return {
        async completeJson({ system, user, maxTokens = 1200 }) {
          const msg = await anthropic.messages.create({
            model,
            max_tokens: maxTokens,
            temperature: 0,
            system,
            messages: [{ role: 'user', content: user }],
          });
          const block = msg.content.find((b) => b.type === 'text');
          if (!block || block.type !== 'text' || !block.text.trim()) {
            throw new Error('Claude returned an empty response');
          }
          return {
            text: block.text,
            usage: {
              inputTokens: msg.usage?.input_tokens ?? 0,
              outputTokens: msg.usage?.output_tokens ?? 0,
            },
          };
        },
      };
    } catch {
      return null;
    }
  }

  /**
   * Determines the technical call status from disconnection reason and call status.
   */
  public resolveTechnicalStatus(input: AnalyzeCallWithClaudeInput): TechnicalCallStatus {
    const disconn = (input.disconnectionReason || '').toLowerCase();
    const status = (input.callStatus || '').toLowerCase();
    const outcome = (input.retellCallOutcome || '').toUpperCase();

    if (disconn.includes('invalid_number') || disconn.includes('dial_invalid') || disconn.includes('unallocated') || outcome === 'INVALID_NUMBER') {
      return 'INVALID_NUMBER';
    }
    if (input.retellInVoicemail || disconn.includes('voicemail') || disconn.includes('machine') || outcome === 'VOICEMAIL') {
      return 'VOICEMAIL';
    }
    if (disconn.includes('busy') || status === 'busy' || outcome === 'BUSY') {
      return 'BUSY';
    }
    if (disconn.includes('no_answer') || disconn.includes('timeout') || status === 'no_answer' || outcome === 'NO_ANSWER') {
      return 'NO_ANSWER';
    }
    if (disconn.includes('fail') || disconn.includes('error') || status === 'failed' || status === 'error' || outcome === 'FAILED' || outcome === 'FAILED_CALL') {
      return 'FAILED';
    }
    return 'COMPLETED';
  }

  /**
   * Checks whether an actual human conversation took place.
   */
  public hasActualConversation(input: AnalyzeCallWithClaudeInput, technicalStatus: TechnicalCallStatus): boolean {
    if (
      technicalStatus === 'NO_ANSWER' ||
      technicalStatus === 'BUSY' ||
      technicalStatus === 'FAILED' ||
      technicalStatus === 'FAILED_CALL' ||
      technicalStatus === 'INVALID_NUMBER'
    ) {
      return false;
    }

    const turns = input.transcriptTurns || [];
    const leadTurns = turns.filter((t) => {
      const s = t.speaker.toLowerCase();
      return (s === 'lead' || s === 'user' || s === 'prospect') && t.text.trim().length > 2;
    });

    const rawTranscript = (input.transcriptText || '').trim();
    const hasCustomData = Boolean(
      input.retellCustomData && Object.keys(input.retellCustomData).length > 0
    );
    const hasSummary = Boolean(input.retellSummary && input.retellSummary.trim().length > 10);

    if (technicalStatus === 'VOICEMAIL' && leadTurns.length === 0) {
      return false;
    }

    return leadTurns.length > 0 || rawTranscript.length > 15 || hasCustomData || hasSummary;
  }

  /**
   * Main entry point: Analyzes a completed Retell call using Claude as the CRM Intelligence Brain.
   * Converts the result into both ClaudeCrmAnalysisResult and CampaignQualificationEvaluation.
   */
  async analyzeCompletedCall(input: AnalyzeCallWithClaudeInput): Promise<{
    claudeAnalysis: ClaudeCrmAnalysisResult;
    qualificationEval: CampaignQualificationEvaluation;
  }> {
    const technicalStatus = this.resolveTechnicalStatus(input);
    const conversationOccurred = this.hasActualConversation(input, technicalStatus);

    // 1. Run deterministic evaluation as baseline / safety anchor
    const fullTranscript =
      input.transcriptText ||
      (input.transcriptTurns || []).map((t) => `${t.speaker}: ${t.text}`).join('\n') ||
      '';

    const customData = input.retellCustomData || {};
    const deterministicEval = evaluateCampaignPostCallQualification(
      {
        callOutcome: input.retellCallOutcome,
        leadStatus: input.retellLeadStatus,
        summary: input.retellSummary,
        sentiment: input.retellSentiment,
        dncRequested: Boolean(customData.dnc_requested || customData.do_not_call || input.retellCallOutcome === 'DO_NOT_CALL'),
        inVoicemail: Boolean(input.retellInVoicemail),
        disconnectionReason: input.disconnectionReason,
        decisionMakerIdentified:
          typeof customData.decision_maker_identified === 'boolean'
            ? customData.decision_maker_identified
            : typeof customData.decision_maker_confirmed === 'boolean'
              ? customData.decision_maker_confirmed
              : null,
        contactName: (customData.contact_name as string) || (customData.customer_name as string) || null,
        companyName: (customData.company_name as string) || (customData.company as string) || null,
        jobTitle: (customData.job_title as string) || (customData.title as string) || null,
        emailAddress: (customData.email_address as string) || (customData.email as string) || null,
        directPhoneNumber: (customData.direct_phone_number as string) || (customData.direct_phone as string) || null,
        interestLevel: (customData.interest_level as string) || null,
        materialInterest:
          (customData.material_interest as string) ||
          (customData.material_type as string) ||
          (customData.product as string) ||
          null,
        estimatedVolume:
          (customData.estimated_volume as string) ||
          (customData.volume as string) ||
          (customData.monthly_volume as string) ||
          null,
        materialGrade: (customData.material_grade as string) || (customData.grade as string) || null,
        purchaseIntent: (customData.purchase_intent as string) || (customData.timeline as string) || null,
        commercialRequirements:
          typeof customData.commercial_requirements === 'string'
            ? customData.commercial_requirements
            : Array.isArray(customData.commercial_requirements)
              ? customData.commercial_requirements.join('; ')
              : null,
        customerObjections:
          typeof customData.customer_objections === 'string'
            ? customData.customer_objections
            : Array.isArray(customData.customer_objections)
              ? customData.customer_objections.join('; ')
              : null,
        nextSteps: (customData.next_steps as string) || (customData.next_step as string) || null,
        callbackRequested: Boolean(customData.callback_requested || customData.callback_time),
        callbackTime: (customData.callback_time as string) || (customData.scheduled_callback as string) || null,
        followUpRequirements: (customData.follow_up_requirements as string) || null,
        customData,
        transcriptText: fullTranscript,
      },
      input.campaignContext?.qualificationCriteria
    );

    // 2. If no conversation happened, never fabricate transcript details or commercial information
    if (!conversationOccurred) {
      const nonConnectedAnalysis: ClaudeCrmAnalysisResult = {
        contactName: null,
        companyName: null,
        phoneNumber: null,
        email: null,
        jobTitle: null,
        department: null,
        decisionMakerStatus: 'unknown',
        decisionMakerIdentified: false,
        materialCategory: null,
        materialOrProduct: null,
        polymer: null,
        estimatedVolume: null,
        materialGrade: null,
        packaging: null,
        tdsAvailable: null,
        photosAvailable: null,
        price: null,
        priceTerms: null,
        technicalSpecifications: null,
        supplyType: null,
        expectedAvailability: null,
        frequency: null,
        location: null,
        timeline: null,
        purchasingInterest: null,
        buyerSellerRole: null,
        pricingRequest: false,
        proposalRequest: false,
        interestLevel: 'unknown',
        objections: [],
        requirements: [],
        nextSteps:
          technicalStatus === 'NO_ANSWER' || technicalStatus === 'BUSY'
            ? 'Automatic retry according to campaign retry schedule'
            : null,
        nextAction:
          technicalStatus === 'NO_ANSWER' || technicalStatus === 'BUSY'
            ? 'Automatic retry'
            : null,
        callbackRequested: false,
        callbackDateTime: null,
        callbackDate: null,
        callbackTime: null,
        followupRequired: technicalStatus === 'NO_ANSWER',
        followUpDate: null,
        rejectionReason: null,
        dncRequested: false,
        desiredOutcomeAchieved: false,
        qualificationStatus: 'NOT_QUALIFIED',
        technicalStatus,
        qualificationReasoning: `No conversation occurred. Technical call outcome: ${technicalStatus}${
          input.disconnectionReason ? ` (${input.disconnectionReason})` : ''
        }.`,
        callSummary: deterministicEval.summary || `Call ended without conversation (${technicalStatus}).`,
        commercialSummary: deterministicEval.summary || `Call ended without conversation (${technicalStatus}).`,
        evidenceQuotes: [],
        evidence: [],
        missingInformation: ['No conversation took place'],
        confidence: 1.0,
        analysisStatus: 'operational_non_connected',
        callOutcome: technicalStatus,
        recommendedPipelineStage: 'CONTACTED',
        recommendedEmailAction: resolveRecommendedEmailAction(technicalStatus),
        analysisSource: 'deterministic_operational',
        modelUsed: 'operational_rule_engine',
        processingStatus: 'operational_non_connected',
      };
      nonConnectedAnalysis.toStructuredCommercialFacts = () => toStructuredCommercialFacts(nonConnectedAnalysis);

      return {
        claudeAnalysis: nonConnectedAnalysis,
        qualificationEval: deterministicEval,
      };
    }

    // 3. Invoke Claude LLM to analyze the transcript, Retell analysis, and campaign desired outcome
    const client = this.getCompletionClient();
    if (client) {
      let lastError: string | null = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const systemPrompt = this.buildAnalysisSystemPrompt(input);
          const userPrompt = this.buildAnalysisUserPrompt(input, fullTranscript, technicalStatus);
          const reqTime = new Date().toISOString();
          const rawResult = await client.completeJson({
            system: systemPrompt,
            user: userPrompt,
            maxTokens: 1800,
          });
          const respTime = new Date().toISOString();
          const rawJson = typeof rawResult === 'string' ? rawResult : rawResult.text;
          const tokenUsage = typeof rawResult === 'object' && rawResult ? rawResult.usage : null;

          const parsedAnalysis = this.parseAndValidateClaudeAnalysis(
            rawJson,
            input,
            technicalStatus,
            deterministicEval
          );
          parsedAnalysis.tokenUsage = tokenUsage;
          parsedAnalysis.requestTimestamp = reqTime;
          parsedAnalysis.responseTimestamp = respTime;

          const mergedEval = this.mergeClaudeIntoQualificationEval(
            parsedAnalysis,
            deterministicEval,
            input.campaignContext?.qualificationCriteria
          );

          return {
            claudeAnalysis: parsedAnalysis,
            qualificationEval: mergedEval,
          };
        } catch (err: unknown) {
          lastError = err instanceof Error ? err.message : String(err);
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 300 * attempt));
          }
        }
      }

      // Fallback safely if Claude timed out or returned invalid schema after retries
      const fallbackAnalysis = this.buildFallbackAnalysisFromDeterministic(
        deterministicEval,
        technicalStatus,
        input,
        lastError
      );
      return {
        claudeAnalysis: fallbackAnalysis,
        qualificationEval: deterministicEval,
      };
    }

    // 4. Offline / Mock / Unconfigured Anthropic Key -> Deterministic Intelligence Fallback
    const fallbackAnalysis = this.buildFallbackAnalysisFromDeterministic(
      deterministicEval,
      technicalStatus,
      input,
      null
    );
    return {
      claudeAnalysis: fallbackAnalysis,
      qualificationEval: deterministicEval,
    };
  }

  private buildAnalysisSystemPrompt(input: AnalyzeCallWithClaudeInput): string {
    const desiredOutcome =
      input.campaignContext?.desiredOutcome ||
      'Identify decision maker, confirm commercial interest in materials/products, and verify estimated volume and material grade.';

    const requiredInfo =
      input.campaignContext?.requiredCommercialInfo && input.campaignContext.requiredCommercialInfo.length > 0
        ? input.campaignContext.requiredCommercialInfo.join(', ')
        : 'decision maker status, material/product, estimated volume, material grade, timeline';

    return [
      'You are the central CRM Intelligence Brain for RM Group (RM 80/20 AI Dialer).',
      'Your task is to analyze a completed outbound Retell AI call transcript and structured telemetry, evaluate the campaign desired outcome, extract structured commercial facts, and make an authoritative qualification decision.',
      '',
      'STRICT RULES:',
      '1. Return ONLY valid JSON matching the required schema. Do not wrap in prose.',
      '2. Do NOT invent missing information. Use null for any unknown string field and [] for empty arrays.',
      '3. A connected call alone NEVER means QUALIFIED. Evaluate actual conversation evidence against the campaign desired outcome and required commercial criteria.',
      '4. Campaign Desired Outcome: ' + desiredOutcome,
      '5. Required Commercial Information: ' + requiredInfo,
      '6. If the prospect requested Do Not Call / stop calling, set dncRequested=true and qualificationStatus="DO_NOT_CALL".',
      '7. If the prospect requested a callback at a specific time or later, set callbackRequested=true, extract callbackDateTime if stated, and set qualificationStatus="CALLBACK_REQUESTED".',
      '8. If the campaign desired outcome is genuinely achieved with confirmed evidence (including decision-maker authority, material/product interest, and volume/commercial details), set desiredOutcomeAchieved=true, qualificationStatus="QUALIFIED", and callOutcome="QUALIFIED" (or "COMMERCIAL_DISCUSSION" if a formal proposal/quote was requested). Optional enrichment fields (packaging, tdsAvailable, photosAvailable, price, priceTerms, department, expectedAvailability, buyerSellerRole) should be set to null when not mentioned and MUST NEVER cause a qualified prospect to be downgraded to NEEDS_REVIEW or ANSWERED_INCOMPLETE.',
      '9. If contact details were captured or partial interest was shown, but the contact is NOT a decision-maker, or information is contradictory/ambiguous, or CORE required commercial evidence (such as material type or volume, or timeline when explicitly required by campaign criteria) is missing, set qualificationStatus="NEEDS_REVIEW" and desiredOutcomeAchieved=false. Use callOutcome="ANSWERED_INCOMPLETE" only when the conversation ended before core qualification could be completed (e.g., referred to another department or interrupted mid-call).',
      '10. If the prospect explicitly declined or has no commercial need, set qualificationStatus="NOT_INTERESTED" or "NOT_QUALIFIED".',
      '11. Business restrictions: The AI assistant must never negotiate or agree on pricing, approve purchases, close deals, promise collections, or make contractual commitments.',
      '',
      'Required JSON Schema keys:',
      '{',
      '  "contactName": string | null,',
      '  "companyName": string | null,',
      '  "phoneNumber": string | null,',
      '  "email": string | null,',
      '  "jobTitle": string | null,',
      '  "department": string | null,',
      '  "decisionMakerStatus": "confirmed" | "unconfirmed" | "not_decision_maker" | "unknown",',
      '  "decisionMakerIdentified": boolean,',
      '  "materialCategory": string | null,',
      '  "materialOrProduct": string | null,',
      '  "polymer": string | null,',
      '  "estimatedVolume": string | null,',
      '  "materialGrade": string | null,',
      '  "packaging": string | null,',
      '  "tdsAvailable": boolean | null,',
      '  "photosAvailable": boolean | null,',
      '  "price": string | null,',
      '  "priceTerms": "EXW" | "FAS" | "FOB" | string | null,',
      '  "technicalSpecifications": string | null,',
      '  "supplyType": "regular_supply" | "one_off_stock" | "both" | "unknown" | null,',
      '  "expectedAvailability": string | null,',
      '  "frequency": string | null,',
      '  "location": string | null,',
      '  "timeline": string | null,',
      '  "purchasingInterest": string | null,',
      '  "buyerSellerRole": "buyer" | "seller" | "both" | "unknown" | null,',
      '  "pricingRequest": boolean,',
      '  "proposalRequest": boolean,',
      '  "interestLevel": "high" | "medium" | "low" | "none" | "unknown",',
      '  "objections": string[],',
      '  "requirements": string[],',
      '  "nextSteps": string | null,',
      '  "nextAction": string | null,',
      '  "callbackRequested": boolean,',
      '  "callbackDateTime": string | null,',
      '  "callbackDate": string | null,',
      '  "callbackTime": string | null,',
      '  "followupRequired": boolean,',
      '  "followUpDate": string | null,',
      '  "rejectionReason": string | null,',
      '  "dncRequested": boolean,',
      '  "desiredOutcomeAchieved": boolean,',
      '  "qualificationStatus": "QUALIFIED" | "TECHNICAL_EVALUATION" | "COMMERCIAL_DISCUSSION" | "NOT_QUALIFIED" | "NEEDS_REVIEW" | "FOLLOW_UP_REQUIRED" | "CALLBACK_REQUESTED" | "ANSWERED_INCOMPLETE" | "HUNG_UP_EARLY" | "INTERESTED" | "NOT_INTERESTED" | "REJECTED" | "DO_NOT_CALL" | "UNKNOWN",',
      '  "callOutcome": "QUALIFIED" | "TECHNICAL_EVALUATION" | "COMMERCIAL_DISCUSSION" | "CALLBACK_REQUESTED" | "ANSWERED_INCOMPLETE" | "NO_ANSWER" | "BUSY" | "VOICEMAIL" | "HUNG_UP_EARLY" | "REJECTED" | "INVALID_NUMBER" | "FAILED_CALL" | "UNKNOWN",',
      '  "technicalStatus": "COMPLETED" | "NO_ANSWER" | "BUSY" | "VOICEMAIL" | "INVALID_NUMBER" | "FAILED" | "FAILED_CALL",',
      '  "qualificationReasoning": string,',
      '  "callSummary": string,',
      '  "commercialSummary": string | null,',
      '  "evidenceQuotes": string[],',
      '  "missingInformation": string[],',
      '  "confidence": number, // 0.0 to 1.0',
      '  "recommendedPipelineStage": "NEW" | "CONTACTED" | "ENGAGED" | "TECHNICAL_EVALUATION" | "COMMERCIAL_DISCUSSION",',
      '  "recommendedEmailAction": "SEND_RM_GROUP_FOLLOWUP" | "DO_NOT_SEND" | "MANUAL_REVIEW"',
      '}',
    ].join('\n');
  }

  private buildAnalysisUserPrompt(
    input: AnalyzeCallWithClaudeInput,
    fullTranscript: string,
    technicalStatus: TechnicalCallStatus
  ): string {
    const sanitizedTranscript = sanitizeProspectUtterance(fullTranscript.slice(0, 10000)).sanitized;
    return JSON.stringify({
      callId: input.callId,
      retellCallId: input.retellCallId || null,
      technicalStatus,
      disconnectionReason: input.disconnectionReason || null,
      durationSeconds: input.durationSeconds ?? null,
      leadContext: input.leadContext || null,
      campaignContext: input.campaignContext || null,
      retellSummary: input.retellSummary || null,
      retellCallOutcome: input.retellCallOutcome || null,
      retellLeadStatus: input.retellLeadStatus || null,
      retellCustomData: input.retellCustomData || null,
      transcript: sanitizedTranscript,
    });
  }

  public parseAndValidateClaudeAnalysis(
    rawText: string,
    input: AnalyzeCallWithClaudeInput,
    technicalStatus: TechnicalCallStatus,
    deterministicEval: CampaignQualificationEvaluation
  ): ClaudeCrmAnalysisResult {
    const cleaned = rawText
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();

    let rawObj: any;
    try {
      rawObj = JSON.parse(cleaned);
    } catch {
      throw new Error('Claude analysis response was not valid JSON');
    }

    // Normalize snake_case keys from LLM if present
    if (rawObj && typeof rawObj === 'object') {
      if (rawObj.contact_name !== undefined && !rawObj.contactName) rawObj.contactName = rawObj.contact_name;
      if (rawObj.company_name !== undefined && !rawObj.companyName) rawObj.companyName = rawObj.company_name;
      if (rawObj.job_title !== undefined && !rawObj.jobTitle) rawObj.jobTitle = rawObj.job_title;
      if (rawObj.extracted_email !== undefined && !rawObj.email) rawObj.email = rawObj.extracted_email;
      if (rawObj.extracted_phone !== undefined && !rawObj.phoneNumber) rawObj.phoneNumber = rawObj.extracted_phone;
      if (rawObj.phone !== undefined && !rawObj.phoneNumber) rawObj.phoneNumber = rawObj.phone;
      if (rawObj.direct_phone !== undefined && !rawObj.phoneNumber) rawObj.phoneNumber = rawObj.direct_phone;
      if (rawObj.material_category !== undefined && !rawObj.materialCategory) rawObj.materialCategory = rawObj.material_category;
      if (rawObj.material_type !== undefined && !rawObj.materialOrProduct) rawObj.materialOrProduct = rawObj.material_type;
      if (rawObj.product !== undefined && !rawObj.materialOrProduct) rawObj.materialOrProduct = rawObj.product;
      if (rawObj.grade !== undefined && !rawObj.materialGrade) rawObj.materialGrade = rawObj.grade;
      if (rawObj.material_grade !== undefined && !rawObj.materialGrade) rawObj.materialGrade = rawObj.material_grade;
      if (rawObj.quantity !== undefined && !rawObj.estimatedVolume) rawObj.estimatedVolume = rawObj.quantity;
      if (rawObj.estimated_monthly_volume !== undefined && !rawObj.estimatedVolume) rawObj.estimatedVolume = rawObj.estimated_monthly_volume;
      if (rawObj.volume !== undefined && !rawObj.estimatedVolume) rawObj.estimatedVolume = rawObj.volume;
      if (rawObj.tds_available !== undefined && rawObj.tdsAvailable === undefined) rawObj.tdsAvailable = Boolean(rawObj.tds_available);
      if (rawObj.photos_available !== undefined && rawObj.photosAvailable === undefined) rawObj.photosAvailable = Boolean(rawObj.photos_available);
      if (rawObj.price_terms !== undefined && !rawObj.priceTerms) rawObj.priceTerms = rawObj.price_terms;
      if (rawObj.technical_specifications !== undefined && !rawObj.technicalSpecifications) rawObj.technicalSpecifications = rawObj.technical_specifications;
      if (rawObj.supply_type !== undefined && !rawObj.supplyType) rawObj.supplyType = rawObj.supply_type;
      if (rawObj.expected_availability !== undefined && !rawObj.expectedAvailability) rawObj.expectedAvailability = rawObj.expected_availability;
      if (rawObj.buyer_seller_role !== undefined && !rawObj.buyerSellerRole) rawObj.buyerSellerRole = rawObj.buyer_seller_role;
      if (rawObj.purchasing_interest !== undefined && !rawObj.purchasingInterest) rawObj.purchasingInterest = rawObj.purchasing_interest;
      if (rawObj.interest_level !== undefined && !rawObj.interestLevel) rawObj.interestLevel = rawObj.interest_level;
      if (rawObj.pricing_request !== undefined) rawObj.pricingRequest = Boolean(rawObj.pricing_request);
      if (rawObj.proposal_request !== undefined) rawObj.proposalRequest = Boolean(rawObj.proposal_request);
      if (rawObj.callback_requested !== undefined) rawObj.callbackRequested = Boolean(rawObj.callback_requested);
      if (rawObj.callback_datetime !== undefined && !rawObj.callbackDateTime) rawObj.callbackDateTime = rawObj.callback_datetime;
      if (rawObj.callback_date !== undefined && !rawObj.callbackDate) rawObj.callbackDate = rawObj.callback_date;
      if (rawObj.callback_time !== undefined && !rawObj.callbackTime) rawObj.callbackTime = rawObj.callback_time;
      if (rawObj.followup_required !== undefined) rawObj.followupRequired = Boolean(rawObj.followup_required);
      if (rawObj.rejection_reason !== undefined && !rawObj.rejectionReason) rawObj.rejectionReason = rawObj.rejection_reason;
      if (rawObj.next_action !== undefined && !rawObj.nextAction) rawObj.nextAction = rawObj.next_action;
      if (rawObj.summary !== undefined && !rawObj.callSummary) rawObj.callSummary = rawObj.summary;
      if (rawObj.commercial_summary !== undefined && !rawObj.commercialSummary) rawObj.commercialSummary = rawObj.commercial_summary;
      if (rawObj.missing_information !== undefined && !rawObj.missingInformation) rawObj.missingInformation = rawObj.missing_information;
      if (rawObj.call_outcome !== undefined && !rawObj.callOutcome) rawObj.callOutcome = rawObj.call_outcome;
      if (rawObj.qualification_status !== undefined && !rawObj.qualificationStatus) rawObj.qualificationStatus = rawObj.qualification_status;
      if (rawObj.recommended_pipeline_stage !== undefined && !rawObj.recommendedPipelineStage) rawObj.recommendedPipelineStage = rawObj.recommended_pipeline_stage;
      if (rawObj.recommended_email_action !== undefined && !rawObj.recommendedEmailAction) rawObj.recommendedEmailAction = rawObj.recommended_email_action;
      if (rawObj.qualification_confidence !== undefined && rawObj.confidence === undefined) rawObj.confidence = rawObj.qualification_confidence;
      if (rawObj.evidence && !rawObj.evidenceQuotes) rawObj.evidenceQuotes = rawObj.evidence;
      if (typeof rawObj.confidence === 'number') {
        if (rawObj.confidence > 1 && rawObj.confidence <= 100) {
          rawObj.confidence = Math.round(rawObj.confidence) / 100;
        }
        rawObj.confidence = Math.max(0, Math.min(1, rawObj.confidence));
      }
    }

    const parsed = claudeCrmAnalysisSchema.safeParse(rawObj);
    if (!parsed.success) {
      throw new Error(`Claude analysis failed schema validation: ${parsed.error.message}`);
    }

    const data = parsed.data;

    // Normalize pipeline-stage qualification aliases into canonical QUALIFIED status while preserving stage & callOutcome
    if (data.qualificationStatus === 'COMMERCIAL_DISCUSSION') {
      data.recommendedPipelineStage = 'COMMERCIAL_DISCUSSION';
      if (!data.callOutcome) data.callOutcome = 'COMMERCIAL_DISCUSSION';
      data.qualificationStatus = 'QUALIFIED';
    } else if (data.qualificationStatus === 'TECHNICAL_EVALUATION') {
      if (data.recommendedPipelineStage !== 'COMMERCIAL_DISCUSSION') {
        data.recommendedPipelineStage = 'TECHNICAL_EVALUATION';
      }
      if (!data.callOutcome) data.callOutcome = 'TECHNICAL_EVALUATION';
      data.qualificationStatus = 'QUALIFIED';
    }

    // Enforce hard safety invariants:
    // 1. Non-connected calls can never be marked QUALIFIED
    if (technicalStatus !== 'COMPLETED') {
      data.desiredOutcomeAchieved = false;
      if (data.qualificationStatus === 'QUALIFIED') {
        data.qualificationStatus = 'NOT_QUALIFIED';
      }
    }

    // 2. DNC request always takes precedence
    if (data.dncRequested || deterministicEval.outcome === 'DO_NOT_CALL') {
      data.dncRequested = true;
      data.desiredOutcomeAchieved = false;
      data.qualificationStatus = 'DO_NOT_CALL';
    }

    // 3. Callback request precedence over failure/generic status
    if ((data.callbackRequested || deterministicEval.callbackRequested) && data.qualificationStatus !== 'DO_NOT_CALL') {
      data.callbackRequested = true;
      data.callbackDateTime = data.callbackDateTime || deterministicEval.callbackTime || null;
      data.callbackTime = data.callbackTime || data.callbackDateTime;
      if (data.qualificationStatus !== 'QUALIFIED') {
        data.qualificationStatus = 'CALLBACK_REQUESTED';
      }
    }

    // 4. Enforce campaign criteria guardrails (contact details without required volume/material/timeline/authority -> NEEDS_REVIEW)
    const criteria = input.campaignContext?.qualificationCriteria;
    const requireMat = criteria?.requireMaterialType ?? true;
    const requireVol = criteria?.requireVolume ?? true;
    const requireTimeline = Boolean((criteria as any)?.requireTimeline);
    const effectiveMaterial = data.materialOrProduct || deterministicEval.materialInterest;
    const effectiveVolume = data.estimatedVolume || deterministicEval.estimatedVolume;
    const effectiveTimeline =
      data.timeline ||
      (deterministicEval.purchaseIntent && deterministicEval.purchaseIntent !== 'unknown'
        ? deterministicEval.purchaseIntent
        : null);

    if (data.qualificationStatus === 'QUALIFIED') {
      if (data.decisionMakerStatus === 'not_decision_maker') {
        data.qualificationStatus = 'NEEDS_REVIEW';
        data.desiredOutcomeAchieved = false;
        data.recommendedPipelineStage = 'ENGAGED';
        data.qualificationReasoning = `${data.qualificationReasoning} (Adjusted to NEEDS_REVIEW: contact is not a confirmed decision-maker.)`;
      } else if ((requireMat && !effectiveMaterial) || (requireVol && !effectiveVolume)) {
        data.qualificationStatus = 'NEEDS_REVIEW';
        data.desiredOutcomeAchieved = false;
        data.recommendedPipelineStage = 'ENGAGED';
        data.qualificationReasoning = `${data.qualificationReasoning} (Adjusted to NEEDS_REVIEW: required material or volume specification was not confirmed.)`;
      } else if (requireTimeline && !effectiveTimeline) {
        data.qualificationStatus = 'NEEDS_REVIEW';
        data.desiredOutcomeAchieved = false;
        data.recommendedPipelineStage = 'ENGAGED';
        data.qualificationReasoning = `${data.qualificationReasoning} (Adjusted to NEEDS_REVIEW: required purchasing timeline was not confirmed.)`;
      } else {
        data.desiredOutcomeAchieved = true;
        // If proposal requested or commercial negotiation needed, stage is COMMERCIAL_DISCUSSION
        if (data.proposalRequest || input.retellCallOutcome === 'PROPOSAL_REQUESTED') {
          data.recommendedPipelineStage = 'COMMERCIAL_DISCUSSION';
        } else {
          data.recommendedPipelineStage = 'TECHNICAL_EVALUATION';
        }
      }
    }

    // 5. Business restriction check on summary / nextSteps
    if (containsUnauthorizedCommitment(data.callSummary)) {
      data.callSummary = deterministicEval.summary || 'Call completed and analyzed for commercial qualification.';
    }

    const finalResult: ClaudeCrmAnalysisResult = {
      ...data,
      materialOrProduct: effectiveMaterial || null,
      estimatedVolume: effectiveVolume || null,
      materialGrade: data.materialGrade || deterministicEval.materialGrade || null,
      contactName: data.contactName || deterministicEval.contactName || null,
      companyName: data.companyName || deterministicEval.companyName || null,
      jobTitle: data.jobTitle || deterministicEval.jobTitle || null,
      email: data.email || deterministicEval.emailAddress || null,
      phoneNumber: data.phoneNumber || deterministicEval.directPhoneNumber || null,
      commercialSummary: data.commercialSummary || data.callSummary,
      nextAction: data.nextAction || data.nextSteps,
      evidence: (data.evidence && data.evidence.length > 0) ? data.evidence : data.evidenceQuotes,
      missingInformation: data.missingInformation || [],
      confidence: data.confidence ?? 0.85,
      callOutcome: data.callOutcome || (technicalStatus !== 'COMPLETED' ? technicalStatus : data.qualificationStatus),
      recommendedEmailAction: resolveRecommendedEmailAction(
        data.callOutcome || (technicalStatus !== 'COMPLETED' ? technicalStatus : data.qualificationStatus)
      ),
      analysisStatus: 'completed',
      technicalStatus,
      analysisSource: 'claude_live',
      modelUsed: this.model,
      processingStatus: 'completed',
    };

    finalResult.toStructuredCommercialFacts = () => toStructuredCommercialFacts(finalResult);
    return finalResult;
  }

  private mergeClaudeIntoQualificationEval(
    claude: ClaudeCrmAnalysisResult,
    base: CampaignQualificationEvaluation,
    _criteria?: CampaignQualificationCriteria | null
  ): CampaignQualificationEvaluation {
    let outcome: CanonicalQualificationOutcome = claude.qualificationStatus;
    if (claude.technicalStatus !== 'COMPLETED' && claude.qualificationStatus !== 'DO_NOT_CALL') {
      outcome = claude.technicalStatus;
    } else if (
      claude.qualificationStatus !== 'NEEDS_REVIEW' &&
      (claude.callOutcome === 'HUNG_UP_EARLY' ||
        claude.callOutcome === 'ANSWERED_INCOMPLETE' ||
        claude.callOutcome === 'INVALID_NUMBER')
    ) {
      outcome = claude.callOutcome;
    }

    const isQualified =
      outcome === 'QUALIFIED' ||
      outcome === 'TECHNICAL_EVALUATION' ||
      outcome === 'COMMERCIAL_DISCUSSION';
    let recommendedDbStatus: LeadStatusDb = base.recommendedDbStatus;
    let recommendedDomainStatus = base.recommendedDomainStatus;

    if (outcome === 'DO_NOT_CALL') {
      recommendedDbStatus = 'dnc';
      recommendedDomainStatus = 'dnc';
    } else if (isQualified) {
      if (
        outcome === 'COMMERCIAL_DISCUSSION' ||
        claude.recommendedPipelineStage === 'COMMERCIAL_DISCUSSION' ||
        claude.proposalRequest
      ) {
        recommendedDbStatus = 'COMMERCIAL_DISCUSSION';
        recommendedDomainStatus = 'meeting-booked';
      } else {
        recommendedDbStatus = 'TECHNICAL_EVALUATION';
        recommendedDomainStatus = 'qualified';
      }
    } else if (outcome === 'NEEDS_REVIEW' || outcome === 'ANSWERED_INCOMPLETE') {
      recommendedDbStatus = 'ENGAGED';
      recommendedDomainStatus = 'needs-review';
    } else if (outcome === 'CALLBACK_REQUESTED') {
      recommendedDbStatus = 'CONTACTED';
      recommendedDomainStatus = 'callback-scheduled';
    } else {
      recommendedDbStatus = 'CONTACTED';
      recommendedDomainStatus = 'contacted';
    }

    return {
      outcome,
      isQualified,
      decisionMakerInvolved: claude.decisionMakerIdentified || base.decisionMakerInvolved,
      contactName: claude.contactName || base.contactName,
      companyName: claude.companyName || base.companyName,
      jobTitle: claude.jobTitle || base.jobTitle,
      emailAddress: claude.email || base.emailAddress,
      directPhoneNumber: claude.phoneNumber || base.directPhoneNumber,
      materialInterest: claude.materialOrProduct || base.materialInterest,
      estimatedVolume: claude.estimatedVolume || base.estimatedVolume,
      materialGrade: claude.materialGrade || base.materialGrade,
      purchaseIntent: claude.timeline || claude.interestLevel || base.purchaseIntent,
      commercialRequirements:
        claude.requirements.length > 0 ? claude.requirements : base.commercialRequirements,
      customerObjections:
        claude.objections.length > 0 ? claude.objections : base.customerObjections,
      nextSteps: claude.nextSteps || base.nextSteps,
      callbackRequested: claude.callbackRequested || base.callbackRequested,
      callbackTime: claude.callbackDateTime || base.callbackTime,
      followUpRequirements: claude.followUpDate || base.followUpRequirements,
      disqualificationReasons: base.disqualificationReasons,
      evidence: claude.evidenceQuotes.length > 0 ? claude.evidenceQuotes : base.evidence,
      summary: claude.callSummary || base.summary,
      recommendedDbStatus,
      recommendedDomainStatus,
    };
  }

  private buildFallbackAnalysisFromDeterministic(
    evalResult: CampaignQualificationEvaluation,
    technicalStatus: TechnicalCallStatus,
    input: AnalyzeCallWithClaudeInput,
    errorMsg: string | null
  ): ClaudeCrmAnalysisResult {
    const customData = input.retellCustomData || {};
    const statusMap: Record<string, BusinessQualificationStatus> = {
      QUALIFIED: 'QUALIFIED',
      NOT_QUALIFIED: 'NOT_QUALIFIED',
      NEEDS_REVIEW: 'NEEDS_REVIEW',
      FOLLOW_UP_REQUIRED: 'FOLLOW_UP_REQUIRED',
      CALLBACK_REQUESTED: 'CALLBACK_REQUESTED',
      INTERESTED: 'INTERESTED',
      NOT_INTERESTED: 'NOT_INTERESTED',
      DO_NOT_CALL: 'DO_NOT_CALL',
      REJECTED: 'NOT_QUALIFIED',
      NO_ANSWER: 'NOT_QUALIFIED',
      BUSY: 'NOT_QUALIFIED',
      VOICEMAIL: 'NOT_QUALIFIED',
      FAILED: 'NOT_QUALIFIED',
      COMPLETED: 'NEEDS_REVIEW',
    };

    const qualificationStatus: BusinessQualificationStatus =
      statusMap[evalResult.outcome] || 'NEEDS_REVIEW';

    const pipelineStage: 'NEW' | 'CONTACTED' | 'ENGAGED' | 'TECHNICAL_EVALUATION' | 'COMMERCIAL_DISCUSSION' =
      evalResult.recommendedDbStatus === 'TECHNICAL_EVALUATION' ||
      evalResult.recommendedDbStatus === 'COMMERCIAL_DISCUSSION'
        ? evalResult.recommendedDbStatus
        : evalResult.recommendedDbStatus === 'ENGAGED'
          ? 'ENGAGED'
          : 'CONTACTED';

    const fallbackResult: ClaudeCrmAnalysisResult = {
      contactName: evalResult.contactName,
      companyName: evalResult.companyName,
      phoneNumber: evalResult.directPhoneNumber,
      email: evalResult.emailAddress,
      jobTitle: evalResult.jobTitle,
      department: (customData.department as string) || null,
      decisionMakerStatus: evalResult.decisionMakerInvolved ? 'confirmed' : 'unknown',
      decisionMakerIdentified: evalResult.decisionMakerInvolved,
      materialCategory: (customData.material_category as string) || null,
      materialOrProduct: evalResult.materialInterest,
      polymer: (customData.polymer as string) || null,
      estimatedVolume: evalResult.estimatedVolume,
      materialGrade: evalResult.materialGrade,
      packaging: (customData.packaging as string) || null,
      tdsAvailable: typeof customData.tds_available === 'boolean' ? customData.tds_available : null,
      photosAvailable: typeof customData.photos_available === 'boolean' ? customData.photos_available : null,
      price: (customData.price as string) || null,
      priceTerms: (customData.price_terms as string) || null,
      technicalSpecifications: (customData.technical_specifications as string) || null,
      supplyType: (customData.supply_type as string) || null,
      expectedAvailability: (customData.expected_availability as string) || null,
      frequency: (customData.frequency as string) || null,
      location: (customData.location as string) || input.leadContext?.city || null,
      timeline: evalResult.purchaseIntent !== 'unknown' ? evalResult.purchaseIntent : null,
      purchasingInterest: evalResult.purchaseIntent !== 'unknown' ? evalResult.purchaseIntent : null,
      buyerSellerRole: (customData.buyer_seller_role as string) || null,
      pricingRequest: Boolean(customData.pricing_request || customData.pricing_requested),
      proposalRequest: Boolean(customData.proposal_request || customData.proposal_requested || pipelineStage === 'COMMERCIAL_DISCUSSION'),
      interestLevel:
        evalResult.isQualified
          ? 'high'
          : qualificationStatus === 'INTERESTED' || qualificationStatus === 'NEEDS_REVIEW'
            ? 'medium'
            : qualificationStatus === 'NOT_INTERESTED' || qualificationStatus === 'DO_NOT_CALL'
              ? 'none'
              : 'unknown',
      objections: evalResult.customerObjections,
      requirements: evalResult.commercialRequirements,
      nextSteps: evalResult.nextSteps,
      nextAction: evalResult.nextSteps,
      callbackRequested: evalResult.callbackRequested,
      callbackDateTime: evalResult.callbackTime,
      callbackDate: evalResult.callbackTime ? evalResult.callbackTime.split('T')[0] : null,
      callbackTime: evalResult.callbackTime,
      followupRequired: Boolean(evalResult.callbackRequested || evalResult.followUpRequirements || evalResult.nextSteps),
      followUpDate: evalResult.followUpRequirements,
      rejectionReason: (customData.rejection_reason as string) || null,
      dncRequested: qualificationStatus === 'DO_NOT_CALL',
      desiredOutcomeAchieved: evalResult.isQualified,
      qualificationStatus,
      technicalStatus,
      qualificationReasoning:
        evalResult.evidence.join(' ') ||
        evalResult.summary ||
        'Evaluated against campaign qualification criteria.',
      callSummary: evalResult.summary || 'Call analysis completed.',
      commercialSummary: evalResult.summary || 'Call analysis completed.',
      evidenceQuotes: evalResult.evidence,
      evidence: evalResult.evidence,
      missingInformation: evalResult.disqualificationReasons,
      confidence: evalResult.isQualified ? 0.9 : 0.75,
      analysisStatus: 'fallback_completed',
      callOutcome: technicalStatus !== 'COMPLETED' ? technicalStatus : qualificationStatus,
      recommendedPipelineStage: pipelineStage,
      recommendedEmailAction: resolveRecommendedEmailAction(
        technicalStatus !== 'COMPLETED' ? technicalStatus : qualificationStatus
      ),
      analysisSource: 'deterministic_fallback',
      modelUsed: this.model,
      processingStatus: 'fallback_completed',
      analysisError: errorMsg,
    };
    fallbackResult.toStructuredCommercialFacts = () => toStructuredCommercialFacts(fallbackResult);
    return fallbackResult;
  }

  /**
   * Generates a personalized qualification email for a QUALIFIED lead using the campaign's template.
   * Never fabricates facts, pricing, or commitments.
   */
  async generatePersonalizedQualificationEmail(params: {
    templateSubject?: string | null;
    templateBody?: string | null;
    lead: {
      name: string;
      company: string;
      email: string;
      city?: string | null;
    };
    campaignName: string;
    analysis: {
      materialOrProduct?: string | null;
      estimatedVolume?: string | null;
      materialGrade?: string | null;
      frequency?: string | null;
      location?: string | null;
      timeline?: string | null;
      requirements?: string[];
      nextSteps?: string | null;
      callSummary?: string | null;
    };
    senderName: string;
    companyBlurb?: string;
  }): Promise<ClaudePersonalizedEmailResult> {
    const contactName = params.lead.name || 'there';
    const companyName = params.lead.company || 'your team';
    const material =
      params.analysis.materialOrProduct ||
      (params.analysis.requirements && params.analysis.requirements[0]) ||
      'commercial materials';
    const volume = params.analysis.estimatedVolume || 'commercial volume';
    const grade = params.analysis.materialGrade || 'standard specification';
    const location = params.analysis.location || params.lead.city || '';
    const timeline = params.analysis.timeline || 'upcoming schedule';
    const nextSteps = params.analysis.nextSteps || 'our commercial team will review your requirements';

    const interpolate = (template: string) =>
      template
        .replace(/\{\{\s*(?:contact_name|name|first_name)\s*\}\}/gi, contactName)
        .replace(/\{\{\s*(?:company_name|company)\s*\}\}/gi, companyName)
        .replace(/\{\{\s*(?:material_interest|material|product)\s*\}\}/gi, material)
        .replace(/\{\{\s*(?:estimated_volume|volume)\s*\}\}/gi, volume)
        .replace(/\{\{\s*(?:material_grade|grade)\s*\}\}/gi, grade)
        .replace(/\{\{\s*(?:location|city)\s*\}\}/gi, location || companyName)
        .replace(/\{\{\s*(?:timeline|timeframe)\s*\}\}/gi, timeline)
        .replace(/\{\{\s*next_steps\s*\}\}/gi, nextSteps);

    const baseSubject = params.templateSubject?.trim()
      ? interpolate(params.templateSubject.trim())
      : `Next steps for ${companyName} — ${material}`;

    const baseBody = params.templateBody?.trim()
      ? interpolate(params.templateBody.trim())
      : [
          `Hi ${contactName},`,
          '',
          `Thank you for speaking with our representative today regarding ${companyName}'s requirements for ${material}${
            params.analysis.estimatedVolume ? ` (${params.analysis.estimatedVolume})` : ''
          }${params.analysis.materialGrade ? `, ${params.analysis.materialGrade}` : ''}.`,
          '',
          params.analysis.nextSteps
            ? `As discussed, our next step is: ${params.analysis.nextSteps}.`
            : 'Our commercial trading team is reviewing your specifications and will follow up promptly with tailored details.',
          '',
          'Please reply directly to this email if you would like to share any additional specifications.',
        ].join('\n');

    // If a custom campaign template with explicit subject and body is configured,
    // use the interpolated template or ask Claude to polish it while preserving facts
    const client = this.getCompletionClient();
    if (client && !params.templateBody?.trim()) {
      try {
        const raw = await client.completeJson({
          system: [
            'You draft a concise, professional B2B follow-up email for a QUALIFIED lead.',
            'Return ONLY JSON: { "subject": string, "textBody": string }.',
            'Use ONLY the verified lead and call analysis facts provided.',
            'Never invent pricing, discounts, binding commitments, or unverified claims.',
            'Do not include an unsubscribe link or signature block (the system appends those automatically).',
          ].join('\n'),
          user: JSON.stringify({
            recipientName: contactName,
            companyName,
            campaignName: params.campaignName,
            senderName: params.senderName,
            companyDescription: params.companyBlurb || '',
            verifiedFacts: params.analysis,
            referenceSubject: baseSubject,
            referenceBody: baseBody,
          }),
          maxTokens: 700,
        });

        const rawText = typeof raw === 'string' ? raw : raw.text;
        const cleaned = rawText.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/, '').trim();
        const parsed = claudePersonalizedEmailSchema.safeParse(JSON.parse(cleaned));
        if (parsed.success && !containsUnauthorizedCommitment(parsed.data.textBody)) {
          return parsed.data;
        }
      } catch {
        // Fall back to deterministic interpolated template
      }
    }

    return {
      subject: baseSubject.slice(0, 120),
      textBody: baseBody,
      htmlBody: '',
    };
  }

  /**
   * Helper to convert plain text body to clean HTML paragraphs.
   */
  private formatEmailHtml(text: string): string {
    const escaped = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    return escaped
      .split(/\n{2,}/)
      .map((p) => `<p>${p.replace(/\n/g, '<br />')}</p>`)
      .join('');
  }

  /**
   * MODE A: User-Uploaded Email Personalization
   * Takes user-uploaded email content and personalizes it for a specific lead using
   * verified lead profile and call analysis facts. Preserves original meaning, commercial
   * intent, and CTA. Never hallucinates company names or pricing.
   */
  async personalizeUploadedEmail(input: ModeAUploadedEmailInput): Promise<ModeAPersonalizedEmailResult> {
    const contactName = input.lead.name?.trim() || 'there';
    const hasCompany = Boolean(input.lead.company && input.lead.company.trim());
    const companyName = hasCompany ? input.lead.company!.trim() : '';
    const material = input.callContext?.materialOrProduct || input.lead.product || 'commercial materials';
    const volume = input.callContext?.estimatedVolume || '';
    const grade = input.callContext?.materialGrade || '';
    const location = input.callContext?.location || input.lead.city || '';
    const timeline = input.callContext?.timeline || '';
    const nextSteps = input.callContext?.nextSteps || '';

    const sourceFactsUsed: string[] = [];
    const missingInfoWarnings: string[] = [];

    if (input.lead.name) sourceFactsUsed.push(`Contact: ${input.lead.name}`);
    if (hasCompany) {
      sourceFactsUsed.push(`Company: ${companyName}`);
    } else {
      missingInfoWarnings.push('Missing company name — kept greeting and context neutral without fabrication');
    }

    if (!input.lead.email || !input.lead.email.includes('@')) {
      missingInfoWarnings.push('Missing or invalid email address for lead');
    }

    if (input.callContext?.materialOrProduct) sourceFactsUsed.push(`Material: ${input.callContext.materialOrProduct}`);
    if (input.callContext?.estimatedVolume) sourceFactsUsed.push(`Volume: ${input.callContext.estimatedVolume}`);
    if (input.callContext?.materialGrade) sourceFactsUsed.push(`Grade: ${input.callContext.materialGrade}`);
    if (input.callContext?.nextSteps) sourceFactsUsed.push(`Next Steps: ${input.callContext.nextSteps}`);
    if (!input.callContext) missingInfoWarnings.push('No call transcript available — personalized strictly using verified CRM lead fields');

    // Deterministic interpolation fallback base
    const interpolate = (template: string) =>
      template
        .replace(/\{\{\s*(?:contact_name|name|first_name)\s*\}\}/gi, contactName)
        .replace(/\{\{\s*(?:company_name|company)\s*\}\}/gi, hasCompany ? companyName : 'your team')
        .replace(/\{\{\s*(?:material_interest|material|product)\s*\}\}/gi, material)
        .replace(/\{\{\s*(?:estimated_volume|volume)\s*\}\}/gi, volume || 'commercial volume')
        .replace(/\{\{\s*(?:material_grade|grade)\s*\}\}/gi, grade || 'standard specification')
        .replace(/\{\{\s*(?:location|city)\s*\}\}/gi, location || (hasCompany ? companyName : 'your location'))
        .replace(/\{\{\s*(?:timeline|timeframe)\s*\}\}/gi, timeline || 'scheduled delivery')
        .replace(/\{\{\s*next_steps\s*\}\}/gi, nextSteps || 'we will follow up with technical details');

    let finalSubject = interpolate(input.originalSubject.trim());
    let finalBody = interpolate(input.originalBody.trim());

    if (input.companySignature?.trim() && !finalBody.includes(input.companySignature.trim())) {
      finalBody = `${finalBody.trim()}\n\n${input.companySignature.trim()}`;
    }

    const client = this.getCompletionClient();
    if (client) {
      try {
        const raw = await client.completeJson({
          system: [
            'ROLE: Mode A Email Personalization Engine for RM Global Materials.',
            'Personalize the user\'s uploaded email for the specific lead using ONLY the verified lead and call facts provided.',
            'CRITICAL SAFETY RULES:',
            '1. PRESERVE THE ORIGINAL COMMERCIAL INTENT, CORE MESSAGE, AND CTA VERBATIM OR NEAR-VERBATIM.',
            '2. DO NOT REPLACE THE MESSAGE WITH AN UNRELATED SALES PITCH.',
            '3. NEVER INVENT COMPANY NAMES, PRICING, AVAILABILITY DATES, DELIVERY PROMISES, OR CONTRACTS.',
            '4. IF COMPANY NAME IS MISSING, USE NEUTRAL GREETINGS ("Hi <contact_name>," OR "Dear Partner,") AND NEVER FABRICATE A COMPANY.',
            '5. RETURN STRICT JSON ONLY: { "subject": string, "textBody": string }.',
          ].join('\n'),
          user: JSON.stringify({
            originalUploadedSubject: input.originalSubject,
            originalUploadedBody: input.originalBody,
            verifiedLead: {
              name: contactName,
              company: hasCompany ? companyName : null,
              email: input.lead.email || null,
              city: input.lead.city || null,
            },
            verifiedCallContext: input.callContext
              ? {
                  materialOrProduct: input.callContext.materialOrProduct,
                  estimatedVolume: input.callContext.estimatedVolume,
                  materialGrade: input.callContext.materialGrade,
                  timeline: input.callContext.timeline,
                  location: input.callContext.location,
                  nextSteps: input.callContext.nextSteps,
                  callSummary: input.callContext.callSummary,
                }
              : null,
            campaignName: input.campaignName || null,
            senderName: input.senderName || 'RM Commercial Desk',
            signature: input.companySignature || null,
          }),
          maxTokens: 800,
        });

        const rawText = typeof raw === 'string' ? raw : raw.text;
        const cleaned = rawText.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/, '').trim();
        const parsed = claudePersonalizedEmailSchema.safeParse(JSON.parse(cleaned));
        if (parsed.success && !containsUnauthorizedCommitment(parsed.data.textBody)) {
          finalSubject = parsed.data.subject.slice(0, 160);
          finalBody = parsed.data.textBody;
        }
      } catch {
        // Deterministic fallback already prepared
      }
    }

    return {
      mode: 'mode_a_uploaded',
      leadId: input.lead.id,
      subject: finalSubject,
      textBody: finalBody,
      htmlBody: this.formatEmailHtml(finalBody),
      sourceFactsUsed,
      missingInfoWarnings,
      confidence: hasCompany && input.lead.email ? 0.95 : 0.8,
    };
  }

  /**
   * MODE B: Claude-Generated Email Composition
   * Composes a tailored, personalized B2B email from scratch based on campaign objective,
   * target audience, purpose, tone, product info, and CTA using strictly verified lead facts.
   * Zero hallucination: never invents companies, pricing, or commercial commitments.
   */
  async composeAiEmail(input: ModeBGeneratedEmailInput): Promise<ModeBGeneratedEmailResult> {
    const contactName = input.lead.name?.trim() || 'there';
    const hasCompany = Boolean(input.lead.company && input.lead.company.trim());
    const companyName = hasCompany ? input.lead.company!.trim() : '';
    const material = input.callContext?.materialOrProduct || input.lead.product || input.productInfo || 'commercial materials';
    const volume = input.callContext?.estimatedVolume || '';
    const grade = input.callContext?.materialGrade || '';
    const nextSteps = input.callContext?.nextSteps || '';

    const sourceFactsUsed: string[] = [];
    const missingInfoWarnings: string[] = [];

    if (input.lead.name) sourceFactsUsed.push(`Contact: ${input.lead.name}`);
    if (hasCompany) {
      sourceFactsUsed.push(`Company: ${companyName}`);
    } else {
      missingInfoWarnings.push('Missing company name — kept greeting and context neutral without fabrication');
    }

    if (!input.lead.email || !input.lead.email.includes('@')) {
      missingInfoWarnings.push('Missing or invalid email address for lead');
    }

    sourceFactsUsed.push(`Objective: ${input.objective}`);
    sourceFactsUsed.push(`Tone: ${input.tone}`);
    sourceFactsUsed.push(`CTA: ${input.cta}`);
    if (input.callContext?.materialOrProduct) sourceFactsUsed.push(`Call Material: ${input.callContext.materialOrProduct}`);
    if (input.callContext?.estimatedVolume) sourceFactsUsed.push(`Call Volume: ${input.callContext.estimatedVolume}`);
    if (!input.callContext) missingInfoWarnings.push('No call transcript available — generated using CRM profile and campaign parameters');

    // Deterministic generation fallback
    const greeting = hasCompany ? `Dear ${contactName},` : `Hi ${contactName},`;
    const companyRef = hasCompany ? `for ${companyName}` : 'for your operations';
    const baseSubject = `${input.purpose.slice(0, 60)} — ${material}`;
    const baseBody = [
      greeting,
      '',
      `Following up on ${input.objective} ${companyRef}, we wanted to provide key information regarding our ${material} supply.`,
      '',
      `Our desk specializes in ${input.productInfo}${volume ? ` with capacity for ${volume}` : ''}${grade ? ` in ${grade}` : ''}.`,
      '',
      nextSteps ? `As discussed: ${nextSteps}.` : '',
      input.cta,
      '',
      input.companySignature || 'Best regards,\nCommercial Trading Team\nRM Resources Global',
    ].filter(Boolean).join('\n');

    let finalSubject = baseSubject;
    let finalBody = baseBody;

    const client = this.getCompletionClient();
    if (client) {
      try {
        const raw = await client.completeJson({
          system: [
            'ROLE: Mode B Generative B2B Email Engine for RM Global Materials.',
            'Compose a concise, impactful, personalized email strictly aligned with the user\'s objective, audience, purpose, tone, and CTA.',
            'CRITICAL SAFETY RULES:',
            '1. USE ONLY VERIFIED FACTS FROM THE LEAD PROFILE AND CALL ANALYSIS.',
            '2. ZERO FACT FABRICATION: NEVER INVENT COMPANY NAMES, PRICING, AVAILABILITY, DELIVERY PROMISES, OR CONTRACTS.',
            '3. IF COMPANY NAME IS MISSING, USE NEUTRAL GREETINGS ("Hi <contact_name>," OR "Dear Partner,") AND NEVER INVENT A COMPANY.',
            '4. ADHERE TO THE SPECIFIED TONE AND CALL TO ACTION.',
            '5. RETURN STRICT JSON ONLY: { "subject": string, "textBody": string }.',
          ].join('\n'),
          user: JSON.stringify({
            campaignObjective: input.objective,
            targetAudience: input.targetAudience,
            emailPurpose: input.purpose,
            tone: input.tone,
            productInfo: input.productInfo,
            desiredCta: input.cta,
            referenceMaterial: input.referenceMaterial || null,
            signature: input.companySignature || null,
            lead: {
              name: contactName,
              company: hasCompany ? companyName : null,
              email: input.lead.email || null,
              city: input.lead.city || null,
            },
            callContext: input.callContext
              ? {
                  materialOrProduct: input.callContext.materialOrProduct,
                  estimatedVolume: input.callContext.estimatedVolume,
                  materialGrade: input.callContext.materialGrade,
                  timeline: input.callContext.timeline,
                  nextSteps: input.callContext.nextSteps,
                  callSummary: input.callContext.callSummary,
                }
              : null,
            campaignName: input.campaignName || null,
            senderName: input.senderName || 'RM Commercial Desk',
          }),
          maxTokens: 800,
        });

        const rawText = typeof raw === 'string' ? raw : raw.text;
        const cleaned = rawText.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/, '').trim();
        const parsed = claudePersonalizedEmailSchema.safeParse(JSON.parse(cleaned));
        if (parsed.success && !containsUnauthorizedCommitment(parsed.data.textBody)) {
          finalSubject = parsed.data.subject.slice(0, 160);
          finalBody = parsed.data.textBody;
        }
      } catch {
        // Fallback already prepared
      }
    }

    return {
      mode: 'mode_b_generated',
      leadId: input.lead.id,
      subject: finalSubject,
      textBody: finalBody,
      htmlBody: this.formatEmailHtml(finalBody),
      sourceFactsUsed,
      missingInfoWarnings,
      confidence: hasCompany && input.lead.email ? 0.95 : 0.8,
    };
  }
}

export const claudeCrmIntelligenceService = new ClaudeCrmIntelligenceService();
