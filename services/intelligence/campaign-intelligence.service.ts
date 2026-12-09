/**
 * RM GROUP — CAMPAIGN INTELLIGENCE DASHBOARD & MATERIAL INTELLIGENCE ENGINE (Section 22)
 *
 * Computes real, persisted CRM performance, conversion rates, campaign comparisons,
 * 11-polymer Material Intelligence with strict currency/unit/Incoterm comparability,
 * and evidence-backed campaign recommendations that never bypass calling/email restrictions.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/types';
import { parseMetricTonsFromText } from './opportunity-scoring.service';

export const MATERIAL_BUCKETS = [
  'BOPP',
  'CPP',
  'PET',
  'PETG',
  'PE',
  'PA',
  'PP',
  'POM',
  'PVC',
  'Metallized & Laminated Films',
  'Other Recyclable Materials',
] as const;

export type MaterialBucket = (typeof MATERIAL_BUCKETS)[number];

export interface ComparablePriceGroup {
  currency: string;
  unit: string;
  incoterms: string;
  averagePrice: number;
  minPrice: number;
  maxPrice: number;
  sampleCount: number;
}

export interface MaterialIntelligenceRow {
  material: MaterialBucket;
  suppliersIdentified: number;
  availableTonnageMT: number;
  offersReceived: number;
  comparablePrices: ComparablePriceGroup[];
  nonComparableQuoteCount: number;
  tdsAvailableCount: number;
  highPriorityOpportunities: number;
}

export interface CampaignIntelligenceRow {
  campaignId: string;
  campaignName: string;
  status: string;
  leadsUploaded: number;
  callsAttempted: number;
  uniqueLeadsContacted: number;
  answeredCalls: number;
  noAnswerCalls: number;
  qualifiedSuppliers: number;
  technicalEvaluations: number;
  commercialDiscussions: number;
  callbackRequests: number;
  rejectedLeads: number;
  followUpEmailsSent: number;
  emailsDelivered: number;
  emailDeliveryRate: number | null;
  supplierReplies: number;
  uniqueSupplierReplies: number;
  stocklistsReceived: number;
  offersReceived: number;
  highPriorityOpportunities: number;
  answerRate: number | null;
  qualificationRate: number | null;
  supplierResponseRate: number | null;
  stocklistConversionRate: number | null;
  offerConversionRate: number | null;
  highPriorityOpportunityRate: number | null;
}

export interface CampaignRecommendation {
  id: string;
  priority: 'high' | 'medium' | 'low';
  category:
    | 'stocklist_followup'
    | 'high_volume_priority'
    | 'missing_tds'
    | 'department_referral'
    | 'low_qualification_review'
    | 'email_no_response_review';
  title: string;
  description: string;
  evidence: string[];
  campaignId?: string | null;
  leadIds?: string[];
  requiresAuthorization: true;
  autoExecute: false;
}

export interface CampaignIntelligenceFilters {
  startDate?: string | null;
  endDate?: string | null;
  material?: string | null;
  polymer?: string | null;
  country?: string | null;
  outcome?: string | null;
  opportunityCategory?: string | null;
  templateVersion?: string | null;
  campaignId?: string | null;
}

export interface RawCampaignIntelligenceDataset {
  campaigns: Array<{ id: string; name: string; status: string; created_at?: string }>;
  enrollments: Array<{ campaign_id: string; lead_id: string; created_at?: string }>;
  leads: Array<{
    id: string;
    name?: string | null;
    company?: string | null;
    email?: string | null;
    city?: string | null;
    state?: string | null;
    product?: string | null;
    status?: string | null;
    do_not_call?: boolean;
  }>;
  calls: Array<{
    id: string;
    campaign_id?: string | null;
    lead_id?: string | null;
    status?: string | null;
    duration_seconds?: number | null;
    created_at?: string;
  }>;
  outcomes: Array<{ call_session_id: string; disposition: string }>;
  emails: Array<{
    id: string;
    campaign_id?: string | null;
    lead_id?: string | null;
    status?: string | null;
    template_version?: string | null;
    created_at?: string;
  }>;
  replies: Array<{
    id: string;
    provider_message_id?: string | null;
    campaign_id?: string | null;
    lead_id?: string | null;
    classification?: string | null;
    extracted_material?: Record<string, any> | null;
    received_at?: string;
  }>;
  scores: Array<{
    lead_id: string;
    campaign_id?: string | null;
    total_score: number;
    category: string;
    is_current?: boolean;
    missing_information?: string[] | null;
  }>;
  callAnalyses?: Array<{
    call_id?: string;
    lead_id?: string | null;
    campaign_id?: string | null;
    metadata?: Record<string, any> | null;
  }>;
}

/**
 * Zero-denominator-safe percentage helper (0..100 rounded to 1 decimal, or null when denominator <= 0).
 */
export function safePercentRate(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  if (!Number.isFinite(numerator) || numerator <= 0) return 0;
  return Math.min(100, Math.round((numerator / denominator) * 1000) / 10);
}

/**
 * Maps free-text polymer / material strings into the 11 canonical RM Group material buckets.
 */
export function classifyMaterialBucket(text?: string | null): MaterialBucket {
  const s = (text || '').toLowerCase();
  if (!s.trim()) return 'Other Recyclable Materials';
  if (/\b(metallized|metalized|laminated|multi-?layer)\b/.test(s)) return 'Metallized & Laminated Films';
  if (/\bbopp\b/.test(s)) return 'BOPP';
  if (/\bcpp\b/.test(s)) return 'CPP';
  if (/\bpetg\b/.test(s)) return 'PETG';
  if (/\bpet\b/.test(s)) return 'PET';
  if (/\b(hdpe|ldpe|lldpe|mdpe|polyethylene)\b/.test(s) || /\bpe\b/.test(s)) return 'PE';
  if (/\b(polyamide|nylon)\b/.test(s) || /\bpa\b/.test(s)) return 'PA';
  if (/\b(polypropylene)\b/.test(s) || /\bpp\b/.test(s)) return 'PP';
  if (/\b(pom|acetal|polyoxymethylene)\b/.test(s)) return 'POM';
  if (/\b(pvc|polyvinyl)\b/.test(s)) return 'PVC';
  return 'Other Recyclable Materials';
}

/**
 * Strictly groups quoted prices ONLY when currency, unit, and Incoterms all match.
 * Never averages incompatible currencies (EUR vs USD), units (MT vs kg), or Incoterms (EXW vs FOB).
 */
export function computeComparableAveragePrices(
  quotes: Array<{
    priceNumeric?: number | null;
    currency?: string | null;
    unit?: string | null;
    incoterms?: string | null;
  }>
): { comparablePrices: ComparablePriceGroup[]; nonComparableQuoteCount: number } {
  const buckets = new Map<string, { currency: string; unit: string; incoterms: string; prices: number[] }>();
  let nonComparableQuoteCount = 0;

  for (const q of quotes) {
    const num = typeof q.priceNumeric === 'number' && Number.isFinite(q.priceNumeric) && q.priceNumeric > 0 ? q.priceNumeric : null;
    const cur = (q.currency || '').trim().toUpperCase();
    const unit = (q.unit || '').trim().toUpperCase();
    const inco = (q.incoterms || '').trim().toUpperCase();

    if (!num || !cur || !unit || !inco) {
      if (num || cur || inco) nonComparableQuoteCount++;
      continue;
    }

    const key = `${cur}|${unit}|${inco}`;
    const existing = buckets.get(key) || { currency: cur, unit, incoterms: inco, prices: [] };
    existing.prices.push(num);
    buckets.set(key, existing);
  }

  const comparablePrices: ComparablePriceGroup[] = Array.from(buckets.values()).map((b) => {
    const sum = b.prices.reduce((a, c) => a + c, 0);
    return {
      currency: b.currency,
      unit: b.unit,
      incoterms: b.incoterms,
      averagePrice: Math.round((sum / b.prices.length) * 100) / 100,
      minPrice: Math.min(...b.prices),
      maxPrice: Math.max(...b.prices),
      sampleCount: b.prices.length,
    };
  });

  return { comparablePrices, nonComparableQuoteCount };
}

function inDateRange(ts: string | undefined | null, startMs: number | null, endMs: number | null): boolean {
  if (!startMs && !endMs) return true;
  if (!ts) return false;
  const val = Date.parse(ts);
  if (Number.isNaN(val)) return false;
  if (startMs && val < startMs) return false;
  if (endMs && val > endMs) return false;
  return true;
}

const NON_SUBSTANTIVE_REPLY_CLASSES = new Set(['OUT_OF_OFFICE', 'AUTOMATED_REPLY']);

/**
 * Pure aggregation engine computing Campaign Intelligence, Material Intelligence, and Evidence-Backed Recommendations.
 * Guarantees unique-lead and unique-reply deduplication so repeated calls or webhook retries never inflate counts.
 */
export function buildCampaignIntelligenceReport(
  dataset: RawCampaignIntelligenceDataset,
  filters: CampaignIntelligenceFilters = {}
): {
  summary: {
    totalCampaigns: number;
    totalLeadsUploaded: number;
    totalCallsAttempted: number;
    uniqueLeadsContacted: number;
    totalAnsweredCalls: number;
    totalQualifiedSuppliers: number;
    totalEmailsDelivered: number;
    uniqueSupplierReplies: number;
    totalStocklistsReceived: number;
    totalOffersReceived: number;
    totalHighPriorityOpportunities: number;
    answerRate: number | null;
    qualificationRate: number | null;
    supplierResponseRate: number | null;
    stocklistConversionRate: number | null;
    offerConversionRate: number | null;
    highPriorityOpportunityRate: number | null;
  };
  campaigns: CampaignIntelligenceRow[];
  materialIntelligence: MaterialIntelligenceRow[];
  recommendations: CampaignRecommendation[];
  appliedFilters: CampaignIntelligenceFilters;
} {
  const startMs = filters.startDate ? Date.parse(filters.startDate) : null;
  const endMs = filters.endDate ? Date.parse(filters.endDate) : null;

  const leadMap = new Map(dataset.leads.map((l) => [l.id, l]));
  const outcomeByCall = new Map<string, string>();
  for (const o of dataset.outcomes) {
    outcomeByCall.set(o.call_session_id, String(o.disposition || '').toUpperCase());
  }

  // Filter leads by optional country / opportunityCategory
  const currentScoreByLead = new Map<string, { total_score: number; category: string; campaign_id?: string | null; missing_information?: string[] | null }>();
  for (const s of dataset.scores) {
    if (s.is_current !== false && !currentScoreByLead.has(s.lead_id)) {
      currentScoreByLead.set(s.lead_id, s);
    }
  }

  const allowedLeadIds = new Set<string>();
  for (const l of dataset.leads) {
    if (filters.country && filters.country !== 'all') {
      const loc = `${l.city || ''} ${l.state || ''}`.toLowerCase();
      if (!loc.includes(filters.country.toLowerCase())) continue;
    }
    if (filters.opportunityCategory && filters.opportunityCategory !== 'all') {
      const sc = currentScoreByLead.get(l.id);
      if (!sc || sc.category !== filters.opportunityCategory) continue;
    }
    if (filters.polymer && filters.polymer !== 'all') {
      const prod = (l.product || '').toLowerCase();
      if (prod && !prod.includes(filters.polymer.toLowerCase())) {
        // Still allow if reply/analysis mentions the polymer
      }
    }
    allowedLeadIds.add(l.id);
  }

  // Deduplicate replies by provider_message_id (if present) or id so repeated webhooks NEVER inflate counts!
  const seenReplyKeys = new Set<string>();
  const dedupedReplies = dataset.replies.filter((r) => {
    if (!inDateRange(r.received_at, startMs, endMs)) return false;
    const key = r.provider_message_id ? `${r.provider_message_id}` : r.id;
    if (seenReplyKeys.has(key)) return false;
    seenReplyKeys.add(key);
    return true;
  });

  const filteredCalls = dataset.calls.filter((c) => {
    if (!inDateRange(c.created_at, startMs, endMs)) return false;
    if (c.lead_id && !allowedLeadIds.has(c.lead_id)) return false;
    if (filters.outcome && filters.outcome !== 'all') {
      const disp = outcomeByCall.get(c.id) || String(c.status || '').toUpperCase();
      if (disp !== filters.outcome.toUpperCase()) return false;
    }
    return true;
  });

  const filteredEmails = dataset.emails.filter((e) => {
    if (!inDateRange(e.created_at, startMs, endMs)) return false;
    if (e.lead_id && !allowedLeadIds.has(e.lead_id)) return false;
    if (filters.templateVersion && filters.templateVersion !== 'all') {
      if ((e.template_version || '') !== filters.templateVersion) return false;
    }
    return true;
  });

  const filteredCampaigns = dataset.campaigns.filter((c) =>
    filters.campaignId && filters.campaignId !== 'all' ? c.id === filters.campaignId : true
  );

  const globalContactedLeads = new Set<string>();
  const globalQualifiedLeads = new Set<string>();
  const globalRespondingLeads = new Set<string>();
  const globalStocklistLeads = new Set<string>();
  const globalOfferLeads = new Set<string>();
  const globalHighPriorityLeads = new Set<string>();

  const campaignRows: CampaignIntelligenceRow[] = filteredCampaigns.map((camp) => {
    const campEnrollLeadIds = new Set(
      dataset.enrollments
        .filter((e) => e.campaign_id === camp.id && allowedLeadIds.has(e.lead_id))
        .map((e) => e.lead_id)
    );
    const campCalls = filteredCalls.filter((c) => c.campaign_id === camp.id);
    const campEmails = filteredEmails.filter((e) => e.campaign_id === camp.id);
    const campReplies = dedupedReplies.filter(
      (r) =>
        (r.campaign_id === camp.id || (r.lead_id && campEnrollLeadIds.has(r.lead_id))) &&
        (!r.lead_id || allowedLeadIds.has(r.lead_id))
    );

    const uniqueContacted = new Set<string>();
    const uniqueQualified = new Set<string>();
    const uniqueTechEval = new Set<string>();
    const uniqueCommDisc = new Set<string>();
    const uniqueCallbacks = new Set<string>();
    const uniqueRejected = new Set<string>();
    let answeredCalls = 0;
    let noAnswerCalls = 0;

    for (const c of campCalls) {
      if (c.lead_id) {
        uniqueContacted.add(c.lead_id);
        globalContactedLeads.add(c.lead_id);
      }
      const st = String(c.status || '').toLowerCase();
      const disp = outcomeByCall.get(c.id) || '';

      const isAnswered =
        st === 'completed' ||
        (Number(c.duration_seconds ?? 0) > 0 && st !== 'no_answer' && st !== 'busy' && st !== 'failed');
      if (isAnswered) answeredCalls++;
      if (st === 'no_answer' || disp === 'NO_ANSWER') noAnswerCalls++;

      if (c.lead_id) {
        if (disp === 'QUALIFIED' || disp === 'TECHNICAL_EVALUATION' || disp === 'COMMERCIAL_DISCUSSION') {
          uniqueQualified.add(c.lead_id);
          globalQualifiedLeads.add(c.lead_id);
        }
        if (disp === 'CALLBACK_REQUESTED') uniqueCallbacks.add(c.lead_id);
        if (disp === 'REJECTED' || disp === 'NOT_INTERESTED' || disp === 'NOT_QUALIFIED') uniqueRejected.add(c.lead_id);
      }
    }

    // Also inspect lead statuses for enrolled leads to count Technical Evaluation & Commercial Discussion accurately
    for (const lid of campEnrollLeadIds) {
      const l = leadMap.get(lid);
      const lStatus = String(l?.status || '').toUpperCase();
      if (lStatus === 'TECHNICAL_EVALUATION') {
        uniqueTechEval.add(lid);
        uniqueQualified.add(lid);
        globalQualifiedLeads.add(lid);
      } else if (lStatus === 'COMMERCIAL_DISCUSSION') {
        uniqueCommDisc.add(lid);
        uniqueQualified.add(lid);
        globalQualifiedLeads.add(lid);
      }
    }

    const followUpEmailsSent = campEmails.filter((e) =>
      ['accepted', 'delivered', 'delivery_delayed', 'bounced', 'complained', 'sending'].includes(String(e.status || ''))
    ).length;
    const emailsDelivered = campEmails.filter((e) =>
      ['delivered', 'accepted'].includes(String(e.status || ''))
    ).length;

    const substantiveReplies = campReplies.filter(
      (r) => !NON_SUBSTANTIVE_REPLY_CLASSES.has(String(r.classification || '').toUpperCase())
    );
    const uniqueReplyLeads = new Set<string>();
    let stocklistsReceived = 0;
    let offersReceived = 0;

    for (const r of substantiveReplies) {
      const leadKey = r.lead_id || r.id;
      uniqueReplyLeads.add(leadKey);
      if (r.lead_id) {
        uniqueContacted.add(r.lead_id);
        globalContactedLeads.add(r.lead_id);
        globalRespondingLeads.add(r.lead_id);
      } else {
        globalRespondingLeads.add(leadKey);
      }
      const cls = String(r.classification || '').toUpperCase();
      if (cls === 'STOCKLIST_PROVIDED') {
        stocklistsReceived++;
        globalStocklistLeads.add(leadKey);
      }
      if (cls === 'OFFER_RECEIVED' || cls === 'PRICE_NEGOTIATION') {
        offersReceived++;
        globalOfferLeads.add(leadKey);
      }
    }

    const highPriorityLeads = new Set<string>();
    for (const lid of campEnrollLeadIds) {
      const sc = currentScoreByLead.get(lid);
      if (sc && sc.category === 'HIGH_PRIORITY') {
        highPriorityLeads.add(lid);
        globalHighPriorityLeads.add(lid);
      }
    }

    const callsAttempted = campCalls.length;
    const uniqueLeadsContacted = uniqueContacted.size;

    return {
      campaignId: camp.id,
      campaignName: camp.name,
      status: camp.status,
      leadsUploaded: campEnrollLeadIds.size,
      callsAttempted,
      uniqueLeadsContacted,
      answeredCalls,
      noAnswerCalls,
      qualifiedSuppliers: uniqueQualified.size,
      technicalEvaluations: uniqueTechEval.size,
      commercialDiscussions: uniqueCommDisc.size,
      callbackRequests: uniqueCallbacks.size,
      rejectedLeads: uniqueRejected.size,
      followUpEmailsSent,
      emailsDelivered,
      emailDeliveryRate: safePercentRate(emailsDelivered, followUpEmailsSent),
      supplierReplies: substantiveReplies.length,
      uniqueSupplierReplies: uniqueReplyLeads.size,
      stocklistsReceived,
      offersReceived,
      highPriorityOpportunities: highPriorityLeads.size,
      answerRate: safePercentRate(answeredCalls, callsAttempted),
      qualificationRate: safePercentRate(uniqueQualified.size, answeredCalls),
      supplierResponseRate: safePercentRate(uniqueReplyLeads.size, emailsDelivered),
      stocklistConversionRate: safePercentRate(stocklistsReceived, uniqueLeadsContacted),
      offerConversionRate: safePercentRate(offersReceived, uniqueLeadsContacted),
      highPriorityOpportunityRate: safePercentRate(highPriorityLeads.size, uniqueLeadsContacted),
    };
  });

  // Sort campaigns by strongest actual material opportunities first (not merely answered calls!)
  campaignRows.sort((a, b) => {
    const scoreA = a.highPriorityOpportunities * 10 + a.offersReceived * 6 + a.stocklistsReceived * 4 + a.qualifiedSuppliers * 3;
    const scoreB = b.highPriorityOpportunities * 10 + b.offersReceived * 6 + b.stocklistsReceived * 4 + b.qualifiedSuppliers * 3;
    return scoreB - scoreA;
  });

  // =========================================================================
  // 11-POLYMER MATERIAL INTELLIGENCE BREAKDOWN
  // =========================================================================
  const materialAgg = new Map<
    MaterialBucket,
    {
      supplierIds: Set<string>;
      tonnageByLead: Map<string, number>;
      offersReceived: number;
      quotes: Array<{ priceNumeric?: number | null; currency?: string | null; unit?: string | null; incoterms?: string | null }>;
      tdsLeads: Set<string>;
      highPriorityLeads: Set<string>;
    }
  >();

  for (const bucket of MATERIAL_BUCKETS) {
    materialAgg.set(bucket, {
      supplierIds: new Set(),
      tonnageByLead: new Map(),
      offersReceived: 0,
      quotes: [],
      tdsLeads: new Set(),
      highPriorityLeads: new Set(),
    });
  }

  const recordMaterialEvidence = (params: {
    materialText?: string | null;
    leadId: string;
    tonnage?: number | null;
    isOffer?: boolean;
    quote?: { priceNumeric?: number | null; currency?: string | null; unit?: string | null; incoterms?: string | null } | null;
    hasTds?: boolean;
  }) => {
    if (!params.materialText || !params.materialText.trim()) return;
    const bucket = classifyMaterialBucket(params.materialText);
    if (filters.polymer && filters.polymer !== 'all' && bucket.toLowerCase() !== filters.polymer.toLowerCase()) {
      return;
    }
    const agg = materialAgg.get(bucket)!;
    agg.supplierIds.add(params.leadId);
    if (typeof params.tonnage === 'number' && params.tonnage > 0) {
      const prev = agg.tonnageByLead.get(params.leadId) ?? 0;
      agg.tonnageByLead.set(params.leadId, Math.max(prev, params.tonnage));
    }
    if (params.isOffer) agg.offersReceived++;
    if (params.quote) agg.quotes.push(params.quote);
    if (params.hasTds) agg.tdsLeads.add(params.leadId);
    const sc = currentScoreByLead.get(params.leadId);
    if (sc && sc.category === 'HIGH_PRIORITY') {
      agg.highPriorityLeads.add(params.leadId);
    }
  };

  for (const r of dedupedReplies) {
    if (!r.lead_id || !allowedLeadIds.has(r.lead_id)) continue;
    const mat = (r.extracted_material || {}) as Record<string, any>;
    const matText = [mat.polymer, mat.available_material, mat.material_category].filter(Boolean).join(' ');
    const tons =
      typeof mat.tonnage_metric_tons === 'number'
        ? mat.tonnage_metric_tons
        : parseMetricTonsFromText(mat.quantity);
    recordMaterialEvidence({
      materialText: matText,
      leadId: r.lead_id,
      tonnage: tons,
      isOffer: ['OFFER_RECEIVED', 'PRICE_NEGOTIATION'].includes(String(r.classification || '').toUpperCase()),
      quote:
        mat.price_numeric || mat.price
          ? {
              priceNumeric: typeof mat.price_numeric === 'number' ? mat.price_numeric : null,
              currency: mat.currency || null,
              unit: mat.unit || null,
              incoterms: mat.incoterms || null,
            }
          : null,
      hasTds: mat.tds_available === true,
    });
  }

  for (const ca of dataset.callAnalyses ?? []) {
    if (!ca.lead_id || !allowedLeadIds.has(ca.lead_id)) continue;
    const meta = (ca.metadata || {}) as Record<string, any>;
    const q = meta.qualification || {};
    const facts = meta.structured_commercial_facts || {};
    const matText = [q.polymer, facts.polymer, q.materialInterest, facts.material_type, q.materialCategory].filter(Boolean).join(' ');
    const tons = parseMetricTonsFromText(q.estimatedVolume || facts.quantity);
    recordMaterialEvidence({
      materialText: matText,
      leadId: ca.lead_id,
      tonnage: tons,
      isOffer: Boolean(q.price || facts.price),
      hasTds: q.tdsAvailable === true || facts.tds_available === true,
    });
  }

  for (const l of dataset.leads) {
    if (!allowedLeadIds.has(l.id) || !l.product) continue;
    recordMaterialEvidence({ materialText: l.product, leadId: l.id });
  }

  const materialIntelligence: MaterialIntelligenceRow[] = MATERIAL_BUCKETS.map((bucket) => {
    const agg = materialAgg.get(bucket)!;
    const totalTons = Array.from(agg.tonnageByLead.values()).reduce((a, b) => a + b, 0);
    const { comparablePrices, nonComparableQuoteCount } = computeComparableAveragePrices(agg.quotes);
    return {
      material: bucket,
      suppliersIdentified: agg.supplierIds.size,
      availableTonnageMT: Math.round(totalTons * 10) / 10,
      offersReceived: agg.offersReceived,
      comparablePrices,
      nonComparableQuoteCount,
      tdsAvailableCount: agg.tdsLeads.size,
      highPriorityOpportunities: agg.highPriorityLeads.size,
    };
  });

  // =========================================================================
  // EVIDENCE-BACKED RECOMMENDATIONS (NEVER auto-executes calls or emails!)
  // =========================================================================
  const recommendations: CampaignRecommendation[] = [];

  const stocklistReplies = dedupedReplies.filter((r) => r.classification === 'STOCKLIST_PROVIDED' && r.lead_id);
  if (stocklistReplies.length > 0) {
    recommendations.push({
      id: 'rec-stocklist-followup',
      priority: 'high',
      category: 'stocklist_followup',
      title: `Follow up with ${stocklistReplies.length} supplier(s) who provided stocklists`,
      description: 'Suppliers submitted material stocklists via email. Review grades, packaging, and pricing to issue commercial bids.',
      evidence: [`${stocklistReplies.length} STOCKLIST_PROVIDED email replies persisted in CRM.`],
      leadIds: Array.from(new Set(stocklistReplies.map((r) => r.lead_id!))),
      requiresAuthorization: true,
      autoExecute: false,
    });
  }

  const referralReplies = dedupedReplies.filter((r) => r.classification === 'REFERRED_TO_ANOTHER_CONTACT');
  if (referralReplies.length > 0) {
    recommendations.push({
      id: 'rec-department-referrals',
      priority: 'medium',
      category: 'department_referral',
      title: `Contact ${referralReplies.length} alternative department referral(s)`,
      description: 'Suppliers directed RM Group to another sales or recycling department. Verify contact details and initiate authorized outreach.',
      evidence: [`${referralReplies.length} REFERRED_TO_ANOTHER_CONTACT replies captured.`],
      leadIds: referralReplies.map((r) => r.lead_id).filter(Boolean) as string[],
      requiresAuthorization: true,
      autoExecute: false,
    });
  }

  const missingTdsStrong = dataset.scores.filter(
    (s) =>
      s.is_current !== false &&
      (s.category === 'HIGH_PRIORITY' || s.category === 'STRONG_OPPORTUNITY') &&
      Array.isArray(s.missing_information) &&
      s.missing_information.some((m) => m.toLowerCase().includes('tds'))
  );
  if (missingTdsStrong.length > 0) {
    recommendations.push({
      id: 'rec-missing-tds',
      priority: 'high',
      category: 'missing_tds',
      title: `Request missing TDS documents from ${missingTdsStrong.length} strong/high-priority supplier(s)`,
      description: 'These suppliers show strong commercial potential but lack Technical Data Sheets required for technical evaluation.',
      evidence: [`${missingTdsStrong.length} leads scored >=65 with missing TDS flagged in opportunity scoring.`],
      leadIds: missingTdsStrong.map((s) => s.lead_id),
      requiresAuthorization: true,
      autoExecute: false,
    });
  }

  for (const camp of campaignRows) {
    if ((camp.answerRate ?? 0) >= 30 && camp.answeredCalls >= 5 && (camp.qualificationRate ?? 0) < 10) {
      recommendations.push({
        id: `rec-low-qual-${camp.campaignId}`,
        priority: 'medium',
        category: 'low_qualification_review',
        title: `Review "${camp.campaignName}": high answer rate (${camp.answerRate}%) but low qualification (${camp.qualificationRate ?? 0}%)`,
        description: 'Prospects are answering calls, but very few qualify. Review calling script, targeting criteria, or lead list quality.',
        evidence: [`${camp.answeredCalls} answered calls out of ${camp.callsAttempted} attempts, ${camp.qualifiedSuppliers} qualified.`],
        campaignId: camp.campaignId,
        requiresAuthorization: true,
        autoExecute: false,
      });
    }
    if (camp.emailsDelivered >= 5 && camp.uniqueSupplierReplies === 0) {
      recommendations.push({
        id: `rec-email-no-reply-${camp.campaignId}`,
        priority: 'low',
        category: 'email_no_response_review',
        title: `Review follow-up email performance for "${camp.campaignName}" (${camp.emailsDelivered} delivered, 0 replies)`,
        description: 'Delivered follow-up emails have not yet generated supplier replies. Verify Reply-To routing, inbox placement, and lead targeting.',
        evidence: [`${camp.emailsDelivered} emails delivered with 0 unique supplier replies recorded.`],
        campaignId: camp.campaignId,
        requiresAuthorization: true,
        autoExecute: false,
      });
    }
  }

  const totalLeadsUploaded = campaignRows.reduce((s, c) => s + c.leadsUploaded, 0);
  const totalCallsAttempted = filteredCalls.length;
  const totalAnsweredCalls = campaignRows.reduce((s, c) => s + c.answeredCalls, 0);
  const totalEmailsDelivered = campaignRows.reduce((s, c) => s + c.emailsDelivered, 0);
  const totalStocklistsReceived = campaignRows.reduce((s, c) => s + c.stocklistsReceived, 0);
  const totalOffersReceived = campaignRows.reduce((s, c) => s + c.offersReceived, 0);

  return {
    summary: {
      totalCampaigns: campaignRows.length,
      totalLeadsUploaded,
      totalCallsAttempted,
      uniqueLeadsContacted: globalContactedLeads.size,
      totalAnsweredCalls,
      totalQualifiedSuppliers: globalQualifiedLeads.size,
      totalEmailsDelivered,
      uniqueSupplierReplies: globalRespondingLeads.size,
      totalStocklistsReceived,
      totalOffersReceived,
      totalHighPriorityOpportunities: globalHighPriorityLeads.size,
      answerRate: safePercentRate(totalAnsweredCalls, totalCallsAttempted),
      qualificationRate: safePercentRate(globalQualifiedLeads.size, totalAnsweredCalls),
      supplierResponseRate: safePercentRate(globalRespondingLeads.size, totalEmailsDelivered),
      stocklistConversionRate: safePercentRate(globalStocklistLeads.size, globalContactedLeads.size),
      offerConversionRate: safePercentRate(globalOfferLeads.size, globalContactedLeads.size),
      highPriorityOpportunityRate: safePercentRate(globalHighPriorityLeads.size, globalContactedLeads.size),
    },
    campaigns: campaignRows,
    materialIntelligence,
    recommendations,
    appliedFilters: filters,
  };
}

export class CampaignIntelligenceService {
  constructor(private readonly supabase: SupabaseClient<Database>) {}

  async getReport(organizationId: string, filters: CampaignIntelligenceFilters = {}) {
    const [campRes, enrollRes, leadsRes, callsRes, outcomesRes, emailsRes, repliesRes, scoresRes, auditsRes] =
      await Promise.all([
        this.supabase
          .from('campaigns')
          .select('id, name, status, created_at')
          .eq('organization_id', organizationId)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .limit(100),
        this.supabase
          .from('campaign_enrollments')
          .select('campaign_id, lead_id, created_at')
          .eq('organization_id', organizationId)
          .limit(5000),
        this.supabase
          .from('leads')
          .select('id, name, company, email, city, state, product, status, do_not_call')
          .eq('organization_id', organizationId)
          .is('deleted_at', null)
          .limit(5000),
        this.supabase
          .from('call_sessions')
          .select('id, campaign_id, lead_id, status, duration_seconds, created_at')
          .eq('organization_id', organizationId)
          .limit(5000),
        this.supabase
          .from('call_outcomes')
          .select('call_session_id, disposition')
          .eq('organization_id', organizationId)
          .limit(5000),
        this.supabase
          .from('email_messages')
          .select('id, campaign_id, lead_id, status, template_version, created_at')
          .eq('organization_id', organizationId)
          .limit(5000),
        (this.supabase.from('supplier_email_replies' as any) as any)
          .select('id, provider_message_id, campaign_id, lead_id, classification, extracted_material, received_at')
          .eq('organization_id', organizationId)
          .limit(2000),
        (this.supabase.from('material_opportunity_scores' as any) as any)
          .select('lead_id, campaign_id, total_score, category, is_current, missing_information')
          .eq('organization_id', organizationId)
          .eq('is_current', true)
          .limit(5000),
        this.supabase
          .from('audit_logs')
          .select('entity_id, metadata')
          .eq('organization_id', organizationId)
          .in('action', ['call.call_analyzed', 'call.call_analysis_ready'])
          .limit(1000),
      ]);

    const callsById = new Map(((callsRes.data as any[]) ?? []).map((c) => [c.id, c]));
    const callAnalyses = ((auditsRes.data as any[]) ?? []).map((a) => {
      const call = callsById.get(a.entity_id);
      return {
        call_id: a.entity_id,
        lead_id: call?.lead_id || null,
        campaign_id: call?.campaign_id || null,
        metadata: a.metadata || {},
      };
    });

    return buildCampaignIntelligenceReport(
      {
        campaigns: (campRes.data as any[]) ?? [],
        enrollments: (enrollRes.data as any[]) ?? [],
        leads: (leadsRes.data as any[]) ?? [],
        calls: (callsRes.data as any[]) ?? [],
        outcomes: (outcomesRes.data as any[]) ?? [],
        emails: (emailsRes.data as any[]) ?? [],
        replies: (repliesRes.data as any[]) ?? [],
        scores: (scoresRes.data as any[]) ?? [],
        callAnalyses,
      },
      filters
    );
  }
}
