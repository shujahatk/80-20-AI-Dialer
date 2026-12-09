/**
 * RM GROUP — AUTOMATIC MATERIAL OPPORTUNITY SCORING ENGINE (Section 21)
 *
 * Evidence-based, fully explainable 100-point supplier opportunity scoring model.
 * - Awards points ONLY for actual verified or AI-extracted evidence (calls, emails, stocklists, verified lead data).
 * - Missing information is NEVER treated as positive evidence.
 * - Distinguishes verified user-confirmed information from AI-extracted unverified information.
 * - Preserves historical score snapshots on every recalculation or manual override.
 * - Supports admin-configurable dimension weights (summing to 100) and audited manual overrides.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@/lib/supabase/types';
import { isSafeUuidQueryValue } from '@/lib/validation/uuid';

export type OpportunityCategory =
  | 'HIGH_PRIORITY'
  | 'STRONG_OPPORTUNITY'
  | 'NEEDS_EVALUATION'
  | 'LOW_INFORMATION';

export interface OpportunityScoringWeights {
  material_relevance: number; // default 25
  available_quantity: number; // default 20
  technical_completeness: number; // default 15
  price_competitiveness: number; // default 15
  supplier_readiness: number; // default 10
  contact_reliability: number; // default 10
  supporting_documents: number; // default 5
}

export const DEFAULT_OPPORTUNITY_WEIGHTS: OpportunityScoringWeights = {
  material_relevance: 25,
  available_quantity: 20,
  technical_completeness: 15,
  price_competitiveness: 15,
  supplier_readiness: 10,
  contact_reliability: 10,
  supporting_documents: 5,
};

export type EvidenceSourceKind = 'verified' | 'ai_extracted' | 'imported';

export interface DimensionEvidenceItem {
  label: string;
  value: string;
  source: EvidenceSourceKind;
  origin: 'lead_verified' | 'call_analysis' | 'supplier_reply' | 'lead_imported';
}

export interface DimensionScoreBreakdown {
  key: keyof OpportunityScoringWeights;
  label: string;
  awarded: number;
  maxPoints: number;
  evidence: DimensionEvidenceItem[];
  missing: string[];
  explanation: string;
}

export interface OpportunityEvidenceInput {
  lead: {
    id: string;
    name?: string | null;
    email?: string | null;
    phone?: string | null;
    company?: string | null;
    product?: string | null;
    city?: string | null;
    status?: string | null;
    isDnc?: boolean;
  };
  verifiedFields?: {
    contactVerified?: boolean;
    emailVerified?: boolean;
    phoneVerified?: boolean;
  };
  callAnalyses?: Array<{
    callId?: string;
    outcome?: string | null;
    materialCategory?: string | null;
    materialType?: string | null;
    polymer?: string | null;
    grade?: string | null;
    quantity?: string | null;
    packaging?: string | null;
    tdsAvailable?: boolean | null;
    photosAvailable?: boolean | null;
    price?: string | null;
    priceTerms?: string | null;
    technicalSpecifications?: string | null;
    supplyType?: string | null;
    expectedAvailability?: string | null;
    location?: string | null;
    decisionMaker?: boolean;
    interestLevel?: string | null;
    callbackRequested?: boolean;
  }>;
  supplierReplies?: Array<{
    replyId?: string;
    classification?: string | null;
    availableMaterial?: string | null;
    polymer?: string | null;
    grade?: string | null;
    quantity?: string | null;
    tonnageMetricTons?: number | null;
    packaging?: string | null;
    warehouseLocation?: string | null;
    price?: string | null;
    incoterms?: string | null;
    tdsAvailable?: boolean | null;
    photosAvailable?: boolean | null;
    stocklistAvailable?: boolean | null;
    attachmentsCount?: number;
    referredDepartment?: string | null;
  }>;
  campaignId?: string | null;
}

export interface OpportunityScoreResult {
  totalScore: number;
  category: OpportunityCategory;
  categoryLabel: string;
  weightsUsed: OpportunityScoringWeights;
  dimensions: Record<keyof OpportunityScoringWeights, DimensionScoreBreakdown>;
  evidenceSummary: DimensionEvidenceItem[];
  missingInformation: string[];
  recommendedNextAction: string;
  scoredAt: string;
}

const RM_CORE_POLYMERS = [
  'bopp',
  'cpp',
  'pet',
  'petg',
  'pe',
  'hdpe',
  'ldpe',
  'lldpe',
  'pa',
  'nylon',
  'pp',
  'polypropylene',
  'pom',
  'pvc',
  'metallized',
  'laminated',
  'film',
  'regrind',
  'regranulate',
  'resin',
  'polymer',
  'plastic',
  'scrap',
  'off-grade',
  'offgrade',
  'post-industrial',
];

const NON_ENGAGEMENT_REPLIES = new Set([
  'OUT_OF_OFFICE',
  'AUTOMATED_REPLY',
  'UNSUBSCRIBE',
  'NOT_INTERESTED',
]);

export function classifyOpportunityCategory(score: number): {
  category: OpportunityCategory;
  label: string;
} {
  if (score >= 85) return { category: 'HIGH_PRIORITY', label: 'HIGH PRIORITY' };
  if (score >= 65) return { category: 'STRONG_OPPORTUNITY', label: 'STRONG OPPORTUNITY' };
  if (score >= 40) return { category: 'NEEDS_EVALUATION', label: 'NEEDS EVALUATION' };
  return { category: 'LOW_INFORMATION', label: 'LOW INFORMATION / LOW PRIORITY' };
}

export function normalizeScoringWeights(
  input?: Partial<OpportunityScoringWeights> | null
): OpportunityScoringWeights {
  const merged: OpportunityScoringWeights = {
    material_relevance: Number(input?.material_relevance ?? DEFAULT_OPPORTUNITY_WEIGHTS.material_relevance),
    available_quantity: Number(input?.available_quantity ?? DEFAULT_OPPORTUNITY_WEIGHTS.available_quantity),
    technical_completeness: Number(input?.technical_completeness ?? DEFAULT_OPPORTUNITY_WEIGHTS.technical_completeness),
    price_competitiveness: Number(input?.price_competitiveness ?? DEFAULT_OPPORTUNITY_WEIGHTS.price_competitiveness),
    supplier_readiness: Number(input?.supplier_readiness ?? DEFAULT_OPPORTUNITY_WEIGHTS.supplier_readiness),
    contact_reliability: Number(input?.contact_reliability ?? DEFAULT_OPPORTUNITY_WEIGHTS.contact_reliability),
    supporting_documents: Number(input?.supporting_documents ?? DEFAULT_OPPORTUNITY_WEIGHTS.supporting_documents),
  };

  for (const key of Object.keys(merged) as Array<keyof OpportunityScoringWeights>) {
    if (!Number.isFinite(merged[key]) || merged[key] < 0) {
      merged[key] = DEFAULT_OPPORTUNITY_WEIGHTS[key];
    }
  }

  const sum = Object.values(merged).reduce((a, b) => a + b, 0);
  if (sum !== 100 || sum <= 0) {
    return { ...DEFAULT_OPPORTUNITY_WEIGHTS };
  }
  return merged;
}

/**
 * Extracts estimated metric tons from free-text volume strings (only when explicit numeric quantity is stated).
 */
export function parseMetricTonsFromText(text?: string | null): number | null {
  if (!text) return null;
  const clean = text.toLowerCase().replace(/,/g, '');
  const mtMatch = clean.match(/(\d+(?:\.\d+)?)\s*(?:mt|metric\s*tons?|tonnes?|tons?)/i);
  if (mtMatch) {
    const val = Number(mtMatch[1]);
    return Number.isFinite(val) && val > 0 ? val : null;
  }
  const containerMatch = clean.match(/(\d+(?:\.\d+)?)\s*(?:containers?|fcl|40\s*ft|hq)/i);
  if (containerMatch) {
    const val = Number(containerMatch[1]);
    return Number.isFinite(val) && val > 0 ? val * 20 : null;
  }
  const kgMatch = clean.match(/(\d+(?:\.\d+)?)\s*(?:kg|kilograms?)/i);
  if (kgMatch) {
    const val = Number(kgMatch[1]);
    return Number.isFinite(val) && val > 0 ? Math.round((val / 1000) * 10) / 10 : null;
  }
  return null;
}

/**
 * Pure, deterministic, explainable 100-point Material Opportunity Scoring calculator.
 * Never fabricates missing evidence; missing data receives 0 points and is reported in `missingInformation`.
 */
export function calculateMaterialOpportunityScore(
  input: OpportunityEvidenceInput,
  customWeights?: Partial<OpportunityScoringWeights> | null
): OpportunityScoreResult {
  const weights = normalizeScoringWeights(customWeights);
  const calls = input.callAnalyses ?? [];
  const replies = (input.supplierReplies ?? []).filter(
    (r) => !NON_ENGAGEMENT_REPLIES.has(String(r.classification || '').toUpperCase())
  );
  const allReplies = input.supplierReplies ?? [];
  const verified = input.verifiedFields ?? {};

  const scale = (fraction: number, max: number) =>
    Math.min(max, Math.max(0, Math.round(fraction * max)));

  // Collect best non-null evidence across sources (preserving source provenance)
  const firstNonEmpty = <T,>(items: Array<{ value: T | null | undefined; source: EvidenceSourceKind; origin: DimensionEvidenceItem['origin'] }>) =>
    items.find((i) => i.value !== null && i.value !== undefined && String(i.value).trim() !== '');

  // =========================================================================
  // 1. MATERIAL RELEVANCE TO RM SOURCING (default 25 pts)
  // =========================================================================
  const matEvidence: DimensionEvidenceItem[] = [];
  const matMissing: string[] = [];
  const materialCandidates: Array<{ value: string; source: EvidenceSourceKind; origin: DimensionEvidenceItem['origin'] }> = [];

  for (const r of replies) {
    if (r.polymer) materialCandidates.push({ value: r.polymer, source: 'ai_extracted', origin: 'supplier_reply' });
    if (r.availableMaterial) materialCandidates.push({ value: r.availableMaterial, source: 'ai_extracted', origin: 'supplier_reply' });
  }
  for (const c of calls) {
    if (c.polymer) materialCandidates.push({ value: c.polymer, source: 'ai_extracted', origin: 'call_analysis' });
    if (c.materialType) materialCandidates.push({ value: c.materialType, source: 'ai_extracted', origin: 'call_analysis' });
    if (c.materialCategory) materialCandidates.push({ value: c.materialCategory, source: 'ai_extracted', origin: 'call_analysis' });
  }
  if (input.lead.product && input.lead.product.trim()) {
    materialCandidates.push({
      value: input.lead.product.trim(),
      source: verified.contactVerified ? 'verified' : 'imported',
      origin: verified.contactVerified ? 'lead_verified' : 'lead_imported',
    });
  }

  let matFraction = 0;
  if (materialCandidates.length > 0) {
    const joined = materialCandidates.map((m) => m.value.toLowerCase()).join(' ');
    const matchedPolymers = RM_CORE_POLYMERS.filter((kw) => joined.includes(kw));
    if (matchedPolymers.length >= 2) {
      matFraction = 1.0;
    } else if (matchedPolymers.length === 1) {
      matFraction = 0.8;
    } else {
      matFraction = 0.35;
    }
    const primaryMat = materialCandidates[0];
    matEvidence.push({
      label: 'Identified Material / Polymer',
      value: Array.from(new Set(materialCandidates.map((m) => m.value))).slice(0, 3).join(', '),
      source: primaryMat.source,
      origin: primaryMat.origin,
    });
  } else {
    matMissing.push('Material category, polymer/resin, or film type not yet confirmed.');
  }
  const matAwarded = scale(matFraction, weights.material_relevance);

  // =========================================================================
  // 2. AVAILABLE QUANTITY & TONNAGE (default 20 pts)
  // =========================================================================
  const qtyEvidence: DimensionEvidenceItem[] = [];
  const qtyMissing: string[] = [];
  let bestTonnage: number | null = null;
  let bestQtyLabel: { value: string; source: EvidenceSourceKind; origin: DimensionEvidenceItem['origin'] } | null = null;

  for (const r of replies) {
    const tons = typeof r.tonnageMetricTons === 'number' && r.tonnageMetricTons > 0
      ? r.tonnageMetricTons
      : parseMetricTonsFromText(r.quantity);
    if (tons !== null && (bestTonnage === null || tons > bestTonnage)) {
      bestTonnage = tons;
      bestQtyLabel = {
        value: r.quantity || `${tons} MT`,
        source: 'ai_extracted',
        origin: 'supplier_reply',
      };
    } else if (!bestQtyLabel && r.quantity) {
      bestQtyLabel = { value: r.quantity, source: 'ai_extracted', origin: 'supplier_reply' };
    }
  }
  for (const c of calls) {
    const tons = parseMetricTonsFromText(c.quantity);
    if (tons !== null && (bestTonnage === null || tons > bestTonnage)) {
      bestTonnage = tons;
      bestQtyLabel = { value: c.quantity || `${tons} MT`, source: 'ai_extracted', origin: 'call_analysis' };
    } else if (!bestQtyLabel && c.quantity) {
      bestQtyLabel = { value: c.quantity, source: 'ai_extracted', origin: 'call_analysis' };
    }
  }

  let qtyFraction = 0;
  if (bestTonnage !== null) {
    if (bestTonnage >= 40) qtyFraction = 1.0; // 2+ full container loads
    else if (bestTonnage >= 20) qtyFraction = 0.85; // 1+ container load
    else if (bestTonnage >= 10) qtyFraction = 0.65;
    else qtyFraction = 0.45;
  } else if (bestQtyLabel) {
    qtyFraction = 0.4; // qualitative quantity mentioned without explicit tonnage
  }

  if (bestQtyLabel) {
    qtyEvidence.push({
      label: 'Available Quantity / Tonnage',
      value: bestQtyLabel.value,
      source: bestQtyLabel.source,
      origin: bestQtyLabel.origin,
    });
  } else {
    qtyMissing.push('Available tonnage or container-load quantity not yet provided.');
  }
  const qtyAwarded = scale(qtyFraction, weights.available_quantity);

  // =========================================================================
  // 3. TECHNICAL SPECIFICATION COMPLETENESS (default 15 pts)
  // =========================================================================
  const techEvidence: DimensionEvidenceItem[] = [];
  const techMissing: string[] = [];

  const gradeItem = firstNonEmpty([
    ...replies.map((r) => ({ value: r.grade, source: 'ai_extracted' as const, origin: 'supplier_reply' as const })),
    ...calls.map((c) => ({ value: c.grade, source: 'ai_extracted' as const, origin: 'call_analysis' as const })),
  ]);
  const packagingItem = firstNonEmpty([
    ...replies.map((r) => ({ value: r.packaging, source: 'ai_extracted' as const, origin: 'supplier_reply' as const })),
    ...calls.map((c) => ({ value: c.packaging, source: 'ai_extracted' as const, origin: 'call_analysis' as const })),
  ]);
  const specItem = firstNonEmpty([
    ...calls.map((c) => ({ value: c.technicalSpecifications, source: 'ai_extracted' as const, origin: 'call_analysis' as const })),
  ]);
  const hasTds =
    replies.some((r) => r.tdsAvailable === true) ||
    calls.some((c) => c.tdsAvailable === true);

  let techHits = 0;
  if (gradeItem) {
    techHits += 1;
    techEvidence.push({ label: 'Grade', value: String(gradeItem.value), source: gradeItem.source, origin: gradeItem.origin });
  } else {
    techMissing.push('Material grade not specified.');
  }
  if (packagingItem) {
    techHits += 1;
    techEvidence.push({ label: 'Packaging', value: String(packagingItem.value), source: packagingItem.source, origin: packagingItem.origin });
  } else {
    techMissing.push('Packaging details (bales, pallets, rolls, big bags) missing.');
  }
  if (specItem) {
    techHits += 0.5;
    techEvidence.push({ label: 'Technical Specifications', value: String(specItem.value), source: specItem.source, origin: specItem.origin });
  }
  if (hasTds) {
    techHits += 1;
    techEvidence.push({
      label: 'Technical Data Sheet (TDS)',
      value: 'TDS confirmed available',
      source: 'ai_extracted',
      origin: replies.some((r) => r.tdsAvailable === true) ? 'supplier_reply' : 'call_analysis',
    });
  } else {
    techMissing.push('Technical Data Sheet (TDS) availability not confirmed.');
  }

  const techFraction = Math.min(1, techHits / 3);
  const techAwarded = scale(techFraction, weights.technical_completeness);

  // =========================================================================
  // 4. PRICE COMPETITIVENESS / COMMERCIAL TERMS (default 15 pts)
  // =========================================================================
  const priceEvidence: DimensionEvidenceItem[] = [];
  const priceMissing: string[] = [];

  const priceItem = firstNonEmpty([
    ...replies.map((r) => ({ value: r.price, source: 'ai_extracted' as const, origin: 'supplier_reply' as const })),
    ...calls.map((c) => ({ value: c.price, source: 'ai_extracted' as const, origin: 'call_analysis' as const })),
  ]);
  const incotermItem = firstNonEmpty([
    ...replies.map((r) => ({ value: r.incoterms, source: 'ai_extracted' as const, origin: 'supplier_reply' as const })),
    ...calls.map((c) => ({ value: c.priceTerms, source: 'ai_extracted' as const, origin: 'call_analysis' as const })),
  ]);
  const hasOfferReply = replies.some(
    (r) => r.classification === 'OFFER_RECEIVED' || r.classification === 'PRICE_NEGOTIATION'
  );

  let priceFraction = 0;
  if (priceItem && incotermItem) {
    priceFraction = 1.0;
  } else if (priceItem) {
    priceFraction = 0.7;
  } else if (incotermItem) {
    priceFraction = 0.4;
  } else if (hasOfferReply) {
    priceFraction = 0.5;
  }

  if (priceItem) {
    priceEvidence.push({ label: 'Quoted Price', value: String(priceItem.value), source: priceItem.source, origin: priceItem.origin });
  } else {
    priceMissing.push('Indicative EXW, FAS, or FOB price not yet provided.');
  }
  if (incotermItem) {
    priceEvidence.push({ label: 'Incoterms', value: String(incotermItem.value), source: incotermItem.source, origin: incotermItem.origin });
  } else {
    priceMissing.push('Incoterms (EXW / FAS / FOB) not specified.');
  }
  const priceAwarded = scale(priceFraction, weights.price_competitiveness);

  // =========================================================================
  // 5. SUPPLIER AVAILABILITY & READINESS (default 10 pts)
  // =========================================================================
  const readyEvidence: DimensionEvidenceItem[] = [];
  const readyMissing: string[] = [];

  const supplyItem = firstNonEmpty([
    ...calls.map((c) => ({ value: c.supplyType, source: 'ai_extracted' as const, origin: 'call_analysis' as const })),
  ]);
  const availItem = firstNonEmpty([
    ...calls.map((c) => ({ value: c.expectedAvailability, source: 'ai_extracted' as const, origin: 'call_analysis' as const })),
  ]);
  const locItem = firstNonEmpty([
    ...replies.map((r) => ({ value: r.warehouseLocation, source: 'ai_extracted' as const, origin: 'supplier_reply' as const })),
    ...calls.map((c) => ({ value: c.location, source: 'ai_extracted' as const, origin: 'call_analysis' as const })),
  ]);

  let readyPoints = 0;
  if (supplyItem && String(supplyItem.value).toLowerCase() !== 'unknown') {
    readyPoints += 0.4;
    readyEvidence.push({ label: 'Supply Cadence', value: String(supplyItem.value).replace(/_/g, ' '), source: supplyItem.source, origin: supplyItem.origin });
  }
  if (availItem) {
    readyPoints += 0.35;
    readyEvidence.push({ label: 'Expected Availability', value: String(availItem.value), source: availItem.source, origin: availItem.origin });
  }
  if (locItem) {
    readyPoints += 0.35;
    readyEvidence.push({ label: 'Warehouse / Pickup Location', value: String(locItem.value), source: locItem.source, origin: locItem.origin });
  } else {
    readyMissing.push('Warehouse / loading location not confirmed.');
  }
  if (readyEvidence.length === 0) {
    readyMissing.push('Supply regularity (regular stream vs one-off stock) and availability date missing.');
  }
  const readyAwarded = scale(Math.min(1, readyPoints), weights.supplier_readiness);

  // =========================================================================
  // 6. CONTACT RELIABILITY & RESPONSIVENESS (default 10 pts)
  // =========================================================================
  const contactEvidence: DimensionEvidenceItem[] = [];
  const contactMissing: string[] = [];

  const hasDecisionMaker = calls.some((c) => c.decisionMaker === true);
  const hasMeaningfulReply = replies.length > 0;
  const hasVerifiedContact = Boolean(verified.contactVerified || verified.emailVerified || verified.phoneVerified);
  const hasEmail = Boolean(input.lead.email && input.lead.email.includes('@'));
  const hasPhone = Boolean(input.lead.phone && input.lead.phone.trim().length >= 7);

  let contactFraction = 0;
  if (hasDecisionMaker) {
    contactFraction += 0.4;
    contactEvidence.push({ label: 'Decision Maker', value: 'Confirmed during call', source: 'ai_extracted', origin: 'call_analysis' });
  }
  if (hasMeaningfulReply) {
    contactFraction += 0.4;
    contactEvidence.push({
      label: 'Supplier Email Response',
      value: `${replies.length} substantive supplier reply(s) received`,
      source: 'verified',
      origin: 'supplier_reply',
    });
  }
  if (hasVerifiedContact) {
    contactFraction += 0.3;
    contactEvidence.push({ label: 'Verified Contact', value: 'Contact details confirmed by RM user', source: 'verified', origin: 'lead_verified' });
  } else if (hasEmail && hasPhone) {
    contactFraction += 0.15;
    contactEvidence.push({ label: 'Imported Contact Channels', value: 'Phone and email present (unverified)', source: 'imported', origin: 'lead_imported' });
  }

  if (!hasDecisionMaker && !hasMeaningfulReply) {
    contactMissing.push('Decision-maker responsiveness or direct supplier reply not yet verified.');
  }
  const contactAwarded = scale(Math.min(1, contactFraction), weights.contact_reliability);

  // =========================================================================
  // 7. SUPPORTING DOCUMENTS & PHOTOS (default 5 pts)
  // =========================================================================
  const docEvidence: DimensionEvidenceItem[] = [];
  const docMissing: string[] = [];

  const hasPhotos =
    replies.some((r) => r.photosAvailable === true) ||
    calls.some((c) => c.photosAvailable === true);
  const hasStocklist =
    replies.some((r) => r.stocklistAvailable === true || r.classification === 'STOCKLIST_PROVIDED');
  const totalAttachments = replies.reduce((sum, r) => sum + Number(r.attachmentsCount ?? 0), 0);

  let docFraction = 0;
  if (hasStocklist || totalAttachments > 0) {
    docFraction += 0.6;
    docEvidence.push({
      label: 'Stocklist / Attachments',
      value: totalAttachments > 0 ? `${totalAttachments} attachment(s) received` : 'Stocklist provided',
      source: 'verified',
      origin: 'supplier_reply',
    });
  }
  if (hasPhotos) {
    docFraction += 0.4;
    docEvidence.push({
      label: 'Warehouse Photos',
      value: 'Warehouse/material photos confirmed available',
      source: 'ai_extracted',
      origin: replies.some((r) => r.photosAvailable === true) ? 'supplier_reply' : 'call_analysis',
    });
  }
  if (docEvidence.length === 0) {
    docMissing.push('No stocklist, warehouse photos, or supporting documents received yet.');
  }
  const docAwarded = scale(Math.min(1, docFraction), weights.supporting_documents);

  // =========================================================================
  // TOTAL SCORE, CATEGORY & RECOMMENDED NEXT ACTION
  // =========================================================================
  const totalScore = Math.min(
    100,
    Math.max(0, matAwarded + qtyAwarded + techAwarded + priceAwarded + readyAwarded + contactAwarded + docAwarded)
  );
  const { category, label: categoryLabel } = classifyOpportunityCategory(totalScore);

  const dimensions: Record<keyof OpportunityScoringWeights, DimensionScoreBreakdown> = {
    material_relevance: {
      key: 'material_relevance',
      label: 'Material Relevance to RM Sourcing',
      awarded: matAwarded,
      maxPoints: weights.material_relevance,
      evidence: matEvidence,
      missing: matMissing,
      explanation: matEvidence.length > 0 ? `Awarded ${matAwarded}/${weights.material_relevance} pts from identified material profile.` : 'No material relevance evidence captured yet.',
    },
    available_quantity: {
      key: 'available_quantity',
      label: 'Available Quantity & Tonnage',
      awarded: qtyAwarded,
      maxPoints: weights.available_quantity,
      evidence: qtyEvidence,
      missing: qtyMissing,
      explanation: qtyEvidence.length > 0 ? `Awarded ${qtyAwarded}/${weights.available_quantity} pts based on stated tonnage/volume.` : 'No quantity or tonnage evidence provided yet.',
    },
    technical_completeness: {
      key: 'technical_completeness',
      label: 'Technical Specification Completeness',
      awarded: techAwarded,
      maxPoints: weights.technical_completeness,
      evidence: techEvidence,
      missing: techMissing,
      explanation: techEvidence.length > 0 ? `Awarded ${techAwarded}/${weights.technical_completeness} pts from grade, packaging, and TDS availability.` : 'Grade, packaging, and TDS details are missing.',
    },
    price_competitiveness: {
      key: 'price_competitiveness',
      label: 'Price Competitiveness & Terms',
      awarded: priceAwarded,
      maxPoints: weights.price_competitiveness,
      evidence: priceEvidence,
      missing: priceMissing,
      explanation: priceEvidence.length > 0 ? `Awarded ${priceAwarded}/${weights.price_competitiveness} pts from quoted price/Incoterms.` : 'No price or EXW/FAS/FOB terms quoted yet.',
    },
    supplier_readiness: {
      key: 'supplier_readiness',
      label: 'Supplier Availability & Readiness',
      awarded: readyAwarded,
      maxPoints: weights.supplier_readiness,
      evidence: readyEvidence,
      missing: readyMissing,
      explanation: readyEvidence.length > 0 ? `Awarded ${readyAwarded}/${weights.supplier_readiness} pts from warehouse location and supply readiness.` : 'Location and supply schedule not yet confirmed.',
    },
    contact_reliability: {
      key: 'contact_reliability',
      label: 'Contact Reliability & Responsiveness',
      awarded: contactAwarded,
      maxPoints: weights.contact_reliability,
      evidence: contactEvidence,
      missing: contactMissing,
      explanation: contactEvidence.length > 0 ? `Awarded ${contactAwarded}/${weights.contact_reliability} pts based on contact verification and responsiveness.` : 'Direct decision-maker contact not yet confirmed.',
    },
    supporting_documents: {
      key: 'supporting_documents',
      label: 'Supporting Documents & Photos',
      awarded: docAwarded,
      maxPoints: weights.supporting_documents,
      evidence: docEvidence,
      missing: docMissing,
      explanation: docEvidence.length > 0 ? `Awarded ${docAwarded}/${weights.supporting_documents} pts from stocklist/photos/attachments.` : 'No stocklist or warehouse photos received yet.',
    },
  };

  const evidenceSummary = Object.values(dimensions).flatMap((d) => d.evidence);
  const missingInformation = Object.values(dimensions).flatMap((d) => d.missing);

  // Evidence-based next action
  let recommendedNextAction = 'Await callback or supplier email response to gather material stocklist.';
  const referredReply = allReplies.find((r) => r.classification === 'REFERRED_TO_ANOTHER_CONTACT');
  if (allReplies.some((r) => r.classification === 'UNSUBSCRIBE')) {
    recommendedNextAction = 'Email suppressed per supplier opt-out request. Do not send further emails.';
  } else if (referredReply?.referredDepartment) {
    recommendedNextAction = `Contact referred department (${referredReply.referredDepartment}) to request stocklist and specifications.`;
  } else if (category === 'HIGH_PRIORITY') {
    recommendedNextAction = 'Prioritize immediate commercial review and prepare purchasing bid.';
  } else if (category === 'STRONG_OPPORTUNITY') {
    recommendedNextAction = !hasTds || !priceItem
      ? 'Follow up to request missing TDS / EXW-FAS-FOB pricing to finalize commercial evaluation.'
      : 'Advance to commercial negotiation and confirm container loading schedule.';
  } else if (category === 'NEEDS_EVALUATION') {
    recommendedNextAction = 'Request latest stocklist with tonnage, packaging, TDS, and indicative pricing.';
  }

  return {
    totalScore,
    category,
    categoryLabel,
    weightsUsed: weights,
    dimensions,
    evidenceSummary,
    missingInformation,
    recommendedNextAction,
    scoredAt: new Date().toISOString(),
  };
}

/**
 * Persistence & Orchestration Service for Material Opportunity Scoring.
 * Handles weight config loading, recalculation from live DB evidence, historical snapshot storage,
 * and audited manual admin overrides.
 */
export class MaterialOpportunityScoringService {
  constructor(private readonly supabase: SupabaseClient<Database>) {}

  async getScoringWeights(organizationId: string): Promise<OpportunityScoringWeights> {
    if (!isSafeUuidQueryValue(organizationId, this.supabase)) {
      return { ...DEFAULT_OPPORTUNITY_WEIGHTS };
    }
    try {
      const { data } = await (this.supabase.from('opportunity_scoring_configs' as any) as any)
        .select('weights')
        .eq('organization_id', organizationId)
        .maybeSingle();
      if (data?.weights) {
        return normalizeScoringWeights(data.weights);
      }
    } catch {
      // Fallback safely to defaults
    }
    return { ...DEFAULT_OPPORTUNITY_WEIGHTS };
  }

  async saveScoringWeights(
    organizationId: string,
    weights: OpportunityScoringWeights,
    actorId: string
  ): Promise<OpportunityScoringWeights> {
    const sum = Object.values(weights).reduce((a, b) => a + Number(b || 0), 0);
    if (sum !== 100) {
      throw new Error(`Scoring dimension weights must sum to exactly 100 (received ${sum}).`);
    }
    const clean = normalizeScoringWeights(weights);
    const { error } = await (this.supabase.from('opportunity_scoring_configs' as any) as any).upsert(
      {
        organization_id: organizationId,
        weights: clean as unknown as Json,
        updated_by: actorId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'organization_id' }
    );
    if (error) throw error;

    try {
      await (this.supabase.from('audit_logs') as any).insert({
        organization_id: organizationId,
        actor_id: actorId,
        action: 'opportunity_scoring.weights_updated',
        entity: 'organizations',
        entity_id: organizationId,
        metadata: { weights: clean } as unknown as Json,
      });
    } catch {}

    return clean;
  }

  /**
   * Loads latest lead record, call analyses, contact verifications, and supplier email replies,
   * recalculates the evidence-based score, and appends a new snapshot (marking prior snapshots non-current).
   */
  async recalculateAndPersistForLead(params: {
    organizationId: string;
    leadId: string;
    campaignId?: string | null;
    triggerSource: 'call_analysis' | 'supplier_reply' | 'contact_verified' | 'manual_recalculate';
  }): Promise<OpportunityScoreResult & { snapshotId?: string }> {
    const { organizationId, leadId, campaignId, triggerSource } = params;
    const weights = await this.getScoringWeights(organizationId);

    const [leadRes, callsRes, repliesRes, verifyAuditRes, enrollRes] = await Promise.all([
      this.supabase
        .from('leads')
        .select('id, name, email, phone, company, product, city, status, do_not_call')
        .eq('id', leadId)
        .eq('organization_id', organizationId)
        .maybeSingle(),
      this.supabase
        .from('call_sessions')
        .select('id, campaign_id')
        .eq('lead_id', leadId)
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(20),
      (this.supabase.from('supplier_email_replies' as any) as any)
        .select('id, campaign_id, classification, extracted_material, attachments')
        .eq('lead_id', leadId)
        .eq('organization_id', organizationId)
        .order('received_at', { ascending: false })
        .limit(25),
      this.supabase
        .from('audit_logs')
        .select('id, metadata')
        .eq('organization_id', organizationId)
        .eq('entity', 'leads')
        .eq('entity_id', leadId)
        .eq('action', 'lead.contact_verified')
        .limit(5),
      this.supabase
        .from('campaign_enrollments')
        .select('campaign_id')
        .eq('organization_id', organizationId)
        .eq('lead_id', leadId)
        .order('created_at', { ascending: false })
        .limit(1),
    ]);

    const lead = leadRes.data as any;
    if (!lead) {
      throw new Error(`Lead ${leadId} not found for opportunity scoring.`);
    }

    const callIds = ((callsRes.data as any[]) ?? []).map((c) => c.id);
    let callAnalysisLogs: any[] = [];
    if (callIds.length > 0) {
      const { data: logs } = await this.supabase
        .from('audit_logs')
        .select('entity_id, metadata')
        .eq('organization_id', organizationId)
        .in('entity_id', callIds)
        .in('action', ['call.call_analyzed', 'call.call_analysis_ready'])
        .order('created_at', { ascending: false });
      callAnalysisLogs = (logs as any[]) ?? [];
    }

    const callAnalyses = callAnalysisLogs.map((log) => {
      const meta = (log.metadata || {}) as Record<string, any>;
      const q = meta.qualification || {};
      const facts = meta.structured_commercial_facts || {};
      return {
        callId: log.entity_id,
        outcome: q.outcome || facts.call_outcome || meta.call_outcome || null,
        materialCategory: q.materialCategory || facts.material_category || null,
        materialType: q.materialInterest || facts.material_type || null,
        polymer: q.polymer || facts.polymer || null,
        grade: q.materialGrade || facts.grade || null,
        quantity: q.estimatedVolume || facts.quantity || null,
        packaging: q.packaging || facts.packaging || null,
        tdsAvailable: q.tdsAvailable ?? facts.tds_available ?? null,
        photosAvailable: q.photosAvailable ?? facts.photos_available ?? null,
        price: q.price || facts.price || null,
        priceTerms: q.priceTerms || facts.price_terms || null,
        technicalSpecifications: q.technicalSpecifications || facts.technical_specifications || null,
        supplyType: q.supplyType || facts.supply_type || null,
        expectedAvailability: q.expectedAvailability || facts.expected_availability || null,
        location: q.deliveryOrPickupLocation || facts.location || null,
        decisionMaker: Boolean(q.decisionMakerInvolved || facts.decision_maker),
        interestLevel: q.interestLevel || facts.interest_level || null,
        callbackRequested: Boolean(q.callbackRequested || facts.callback_requested),
      };
    });

    const supplierReplies = ((repliesRes.data as any[]) ?? []).map((r) => {
      const mat = (r.extracted_material || {}) as Record<string, any>;
      return {
        replyId: r.id,
        classification: r.classification,
        availableMaterial: mat.available_material || mat.availableMaterial || null,
        polymer: mat.polymer || null,
        grade: mat.grade || null,
        quantity: mat.quantity || null,
        tonnageMetricTons: typeof mat.tonnage_metric_tons === 'number' ? mat.tonnage_metric_tons : null,
        packaging: mat.packaging || null,
        warehouseLocation: mat.warehouse_location || mat.warehouseLocation || null,
        price: mat.price || null,
        incoterms: mat.incoterms || null,
        tdsAvailable: typeof mat.tds_available === 'boolean' ? mat.tds_available : null,
        photosAvailable: typeof mat.photos_available === 'boolean' ? mat.photos_available : null,
        stocklistAvailable: typeof mat.stocklist_available === 'boolean' ? mat.stocklist_available : null,
        attachmentsCount: Array.isArray(r.attachments) ? r.attachments.length : 0,
        referredDepartment: mat.referred_department || null,
      };
    });

    const resolvedCampaignId =
      campaignId ||
      ((callsRes.data as any[]) ?? [])[0]?.campaign_id ||
      ((repliesRes.data as any[]) ?? [])[0]?.campaign_id ||
      ((enrollRes.data as any[]) ?? [])[0]?.campaign_id ||
      null;

    const scoreResult = calculateMaterialOpportunityScore(
      {
        lead: {
          id: lead.id,
          name: lead.name,
          email: lead.email,
          phone: lead.phone,
          company: lead.company,
          product: lead.product,
          city: lead.city,
          status: lead.status,
          isDnc: Boolean(lead.do_not_call),
        },
        verifiedFields: {
          contactVerified: ((verifyAuditRes.data as any[]) ?? []).length > 0,
        },
        callAnalyses,
        supplierReplies,
        campaignId: resolvedCampaignId,
      },
      weights
    );

    const snapshotId = await this.persistScoreSnapshot({
      organizationId,
      leadId,
      campaignId: resolvedCampaignId,
      scoreResult,
      triggerSource,
      isManualOverride: false,
    });

    // Update lead.score column on leads table for fast table sorting without altering status
    try {
      await this.supabase
        .from('leads')
        .update({ score: scoreResult.totalScore, updated_at: new Date().toISOString() })
        .eq('id', leadId)
        .eq('organization_id', organizationId);
    } catch {}

    return { ...scoreResult, snapshotId };
  }

  async persistScoreSnapshot(params: {
    organizationId: string;
    leadId: string;
    campaignId?: string | null;
    scoreResult: OpportunityScoreResult;
    triggerSource: string;
    isManualOverride: boolean;
    overrideBy?: string | null;
    overrideReason?: string | null;
  }): Promise<string | undefined> {
    // Mark prior current snapshots as historical (preserves complete score history!)
    await (this.supabase.from('material_opportunity_scores' as any) as any)
      .update({ is_current: false })
      .eq('organization_id', params.organizationId)
      .eq('lead_id', params.leadId)
      .eq('is_current', true);

    const { data, error } = await (this.supabase.from('material_opportunity_scores' as any) as any)
      .insert({
        organization_id: params.organizationId,
        lead_id: params.leadId,
        campaign_id: params.campaignId || null,
        total_score: params.scoreResult.totalScore,
        category: params.scoreResult.category,
        dimensions: params.scoreResult.dimensions as unknown as Json,
        weights_used: params.scoreResult.weightsUsed as unknown as Json,
        evidence_summary: params.scoreResult.evidenceSummary as unknown as Json,
        missing_information: params.scoreResult.missingInformation as unknown as Json,
        recommended_next_action: params.scoreResult.recommendedNextAction,
        trigger_source: params.triggerSource,
        is_manual_override: params.isManualOverride,
        override_by: params.overrideBy || null,
        override_reason: params.overrideReason || null,
        is_current: true,
        scored_at: params.scoreResult.scoredAt,
      })
      .select('id')
      .maybeSingle();

    if (error) throw error;
    return data?.id;
  }

  /**
   * Authorized manual score override with mandatory reason and immutable audit trail.
   */
  async applyManualOverride(params: {
    organizationId: string;
    leadId: string;
    newScore: number;
    reason: string;
    actorId: string;
  }): Promise<{ snapshotId?: string; totalScore: number; category: OpportunityCategory; categoryLabel: string }> {
    const score = Math.round(Number(params.newScore));
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw new Error('Override score must be an integer between 0 and 100.');
    }
    const reason = (params.reason || '').trim();
    if (reason.length < 5) {
      throw new Error('A documented override reason (at least 5 characters) is required.');
    }

    const { data: prior } = await (this.supabase.from('material_opportunity_scores' as any) as any)
      .select('*')
      .eq('organization_id', params.organizationId)
      .eq('lead_id', params.leadId)
      .eq('is_current', true)
      .maybeSingle();

    const { category, label: categoryLabel } = classifyOpportunityCategory(score);
    const weights = await this.getScoringWeights(params.organizationId);
    const nowIso = new Date().toISOString();

    const scoreResult: OpportunityScoreResult = {
      totalScore: score,
      category,
      categoryLabel,
      weightsUsed: prior?.weights_used || weights,
      dimensions: prior?.dimensions || ({} as any),
      evidenceSummary: [
        ...(Array.isArray(prior?.evidence_summary) ? prior.evidence_summary : []),
        {
          label: 'Authorized Manual Override',
          value: `${score}/100 — ${reason}`,
          source: 'verified',
          origin: 'lead_verified',
        },
      ],
      missingInformation: Array.isArray(prior?.missing_information) ? prior.missing_information : [],
      recommendedNextAction: prior?.recommended_next_action || 'Follow up according to overridden priority.',
      scoredAt: nowIso,
    };

    const snapshotId = await this.persistScoreSnapshot({
      organizationId: params.organizationId,
      leadId: params.leadId,
      campaignId: prior?.campaign_id || null,
      scoreResult,
      triggerSource: 'manual_override',
      isManualOverride: true,
      overrideBy: params.actorId,
      overrideReason: reason,
    });

    try {
      await this.supabase
        .from('leads')
        .update({ score, updated_at: nowIso })
        .eq('id', params.leadId)
        .eq('organization_id', params.organizationId);
    } catch {}

    try {
      await (this.supabase.from('audit_logs') as any).insert({
        organization_id: params.organizationId,
        actor_id: params.actorId,
        action: 'lead.opportunity_score_overridden',
        entity: 'leads',
        entity_id: params.leadId,
        metadata: {
          previous_score: prior?.total_score ?? null,
          previous_category: prior?.category ?? null,
          new_score: score,
          new_category: category,
          reason,
          snapshot_id: snapshotId || null,
        } as unknown as Json,
      });
    } catch {}

    return { snapshotId, totalScore: score, category, categoryLabel };
  }

  async getLeadScoreAndHistory(organizationId: string, leadId: string) {
    if (!isSafeUuidQueryValue(leadId, this.supabase)) {
      return { current: null, history: [] };
    }
    const { data, error } = await (this.supabase.from('material_opportunity_scores' as any) as any)
      .select('*')
      .eq('organization_id', organizationId)
      .eq('lead_id', leadId)
      .order('scored_at', { ascending: false })
      .limit(20);
    if (error) throw error;
    const rows = (data as any[]) ?? [];
    const current = rows.find((r) => r.is_current) || rows[0] || null;
    return { current, history: rows };
  }
}
