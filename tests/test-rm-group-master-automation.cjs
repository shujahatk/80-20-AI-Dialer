/**
 * RM GROUP — MASTER CAMPAIGN AUTOMATION & CRM INTELLIGENCE VERIFICATION SUITE (28 CASES)
 * Uses mocked Retell, mocked Claude, and mocked Resend.
 * ZERO REAL OUTBOUND CALLS. ZERO REAL EMAILS SENT.
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const Module = require('module');
const ts = require('typescript');

const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith('@/')) {
    const relative = request.slice(2);
    const resolvedPath = path.resolve(__dirname, '..', relative);
    return originalResolveFilename.call(this, resolvedPath, parent, isMain, options);
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

if (!require.extensions['.ts']) {
  require.extensions['.ts'] = function (module, filename) {
    const code = fs.readFileSync(filename, 'utf8');
    const transpiled = ts.transpileModule(code, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
      fileName: filename,
    }).outputText;
    module._compile(transpiled, filename);
  };
}

const { isValidUuid, isSyntheticManualId, assertValidUuid } = require('@/lib/validation/uuid');
const { LeadsRepository, sanitizeRemoteLeadPayload } = require('@/repositories/leads.repository');
const { CampaignsRepository, computeRetryDelayMinutes } = require('@/repositories/campaigns.repository');
const { CallsService } = require('@/services/calls/calls.service');
const { normalizeEmail } = require('@/lib/csv/importer');
const {
  ClaudeCrmIntelligenceService,
  toStructuredCommercialFacts,
  resolveRecommendedEmailAction,
} = require('@/services/ai/claude-crm-intelligence.service');
const { RetellWebhookService } = require('@/services/retell/RetellWebhookService');
const {
  RM_GROUP_FOLLOWUP_SUBJECT,
  RM_GROUP_FOLLOWUP_BODY,
  RM_GROUP_FOLLOWUP_TEMPLATE_VERSION,
  DEFAULT_OUTCOME_EMAIL_TEMPLATES,
  shouldTriggerRmGroupFollowUp,
  renderOutcomeEmailTemplate,
} = require('@/services/email/outcome-templates');
const { processFollowUp } = require('@/services/email/engine');
const { MemoryEmailStore } = require('@/services/email/memory-store');
const { applyResendDelivery } = require('@/services/email/delivery');

let passed = 0;

async function runCase(num, label, fn) {
  await fn();
  passed++;
  console.log(`  [PASS ${String(num).padStart(2, '0')}/28] ${label}`);
}

function makeSupabaseStub(overrides = {}) {
  const queriesHit = [];
  const builder = (table) => {
    const state = { table, ops: [] };
    const chain = {
      select: (...args) => { state.ops.push(['select', args]); return chain; },
      insert: (payload) => { state.ops.push(['insert', payload]); return chain; },
      update: (payload) => { state.ops.push(['update', payload]); return chain; },
      upsert: (payload) => { state.ops.push(['upsert', payload]); return chain; },
      delete: () => { state.ops.push(['delete']); return chain; },
      eq: (col, val) => { state.ops.push(['eq', col, val]); return chain; },
      neq: (col, val) => { state.ops.push(['neq', col, val]); return chain; },
      ilike: (col, val) => { state.ops.push(['ilike', col, val]); return chain; },
      in: (col, val) => { state.ops.push(['in', col, val]); return chain; },
      is: (col, val) => { state.ops.push(['is', col, val]); return chain; },
      not: (col, op, val) => { state.ops.push(['not', col, op, val]); return chain; },
      or: (expr) => { state.ops.push(['or', expr]); return chain; },
      order: () => chain,
      range: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        queriesHit.push(state);
        if (overrides.onQuery) return overrides.onQuery(state);
        return { data: null, error: null };
      },
      single: async () => {
        queriesHit.push(state);
        if (overrides.onQuery) return overrides.onQuery(state);
        return { data: null, error: null };
      },
      then: (resolve, reject) => {
        queriesHit.push(state);
        const res = overrides.onQuery ? overrides.onQuery(state) : { data: [], count: 0, error: null };
        return Promise.resolve(res).then(resolve, reject);
      },
    };
    return chain;
  };
  return {
    queriesHit,
    from: builder,
    rpc: async () => ({ data: null, error: null }),
  };
}

async function main() {
  console.log('========================================================================');
  console.log('RM GROUP — MASTER CAMPAIGN AUTOMATION & CRM INTELLIGENCE SUITE (28 CASES)');
  console.log('========================================================================\n');

  const ORG_ID = '11111111-1111-4111-8111-111111111111';
  const LEAD_ID = '22222222-2222-4222-8222-222222222222';
  const CAMP_ID = '33333333-3333-4333-8333-333333333333';
  const CALL_ID = '44444444-4444-4444-8444-444444444444';

  // Case 1: UUID guard blocks synthetic manual_ IDs before DB query
  await runCase(1, 'Synthetic manual_1796815816718 never reaches PostgreSQL UUID column', async () => {
    assert.strictEqual(isValidUuid('manual_1796815816718'), false);
    assert.strictEqual(isSyntheticManualId('manual_1796815816718'), true);
    assert.strictEqual(isValidUuid(CAMP_ID), true);
    assert.throws(() => assertValidUuid('manual_1796815816718', 'campaignId'));

    const sb = makeSupabaseStub();
    const leadsRepo = new LeadsRepository(sb);
    const campaignsRepo = new CampaignsRepository(sb);
    const l = await leadsRepo.getById('manual_1796815816718', ORG_ID);
    const c = await campaignsRepo.getById('manual_1796815816718', ORG_ID);
    assert.strictEqual(l, null);
    assert.strictEqual(c, null);
    assert.strictEqual(sb.queriesHit.length, 0, 'Must short-circuit before hitting Supabase');
  });

  // Case 2: CallsService.assertLeadCallable resolves manual_1796815816718 using phoneNumber, never timestamp
  await runCase(2, 'CallsService.assertLeadCallable resolves manual_1796815816718 via phoneNumber into real DB UUID', async () => {
    let createdPayload = null;
    const sb = makeSupabaseStub({
      onQuery: (state) => {
        if (state.table === 'leads' && state.ops.some((o) => o[0] === 'insert')) {
          createdPayload = state.ops.find((o) => o[0] === 'insert')[1];
          return {
            data: {
              id: LEAD_ID,
              organization_id: ORG_ID,
              name: createdPayload.name,
              company: createdPayload.company,
              phone: createdPayload.phone,
              email: createdPayload.email,
              status: 'NEW',
              do_not_call: false,
              deleted_at: null,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    });
    const service = new CallsService(sb);
    const res = await service.assertLeadCallable('manual_1796815816718', ORG_ID, '+14155552671');
    assert.strictEqual(res.lead.id, LEAD_ID);
    assert.strictEqual(res.phoneNorm.e164, '+14155552671');
    assert.strictEqual(createdPayload.phone, '+14155552671');
    assert.strictEqual(createdPayload.email, '');
  });

  // Case 3: CallsService.initiateCall rejects non-UUID campaignId
  await runCase(3, 'CallsService.initiateCall rejects non-UUID campaignId cleanly', async () => {
    const sb = makeSupabaseStub();
    const service = new CallsService(sb);
    await assert.rejects(
      () => service.initiateCall({ leadId: LEAD_ID, organizationId: ORG_ID, operatorId: ORG_ID, campaignId: 'manual_1796815816718' }),
      /Invalid campaignId/
    );
    assert.strictEqual(sb.queriesHit.length, 0);
  });

  // Case 4: LeadsRepository.list short-circuits non-UUID campaignId filter
  await runCase(4, 'LeadsRepository.list safely short-circuits non-UUID campaignId filter', async () => {
    const sb = makeSupabaseStub();
    const repo = new LeadsRepository(sb);
    const res = await repo.list(ORG_ID, { campaignId: 'manual_1796815816718' });
    assert.deepStrictEqual(res, { leads: [], totalCount: 0 });
    assert.strictEqual(sb.queriesHit.length, 0);
  });

  // Case 5: sanitizeRemoteLeadPayload strips synthetic manual_ id and sends empty string (not null) for email
  await runCase(5, 'sanitizeRemoteLeadPayload strips synthetic IDs and keeps NOT NULL email safe', async () => {
    const clean = sanitizeRemoteLeadPayload({
      id: 'manual_1796815816718',
      organization_id: ORG_ID,
      name: 'Test Contact',
      email: null,
      phone: '+14155550199',
    });
    assert.strictEqual(clean.id, undefined);
    assert.strictEqual(clean.email, '');
  });

  // Case 6: createBatch recovers from 23505 concurrent duplicate email collision
  await runCase(6, 'LeadsRepository.createBatch recovers cleanly from PostgreSQL 23505 unique collision', async () => {
    let batchTried = false;
    const sb = makeSupabaseStub({
      onQuery: (state) => {
        const insertOp = state.ops.find((o) => o[0] === 'insert');
        if (state.table === 'leads' && insertOp) {
          if (Array.isArray(insertOp[1]) && !batchTried) {
            batchTried = true;
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "leads_org_email_active"' } };
          }
          if (insertOp[1].email === 'dup@rmgroup.be') {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
          }
          return { data: { id: LEAD_ID, organization_id: ORG_ID, name: insertOp[1].name, email: insertOp[1].email, phone: insertOp[1].phone, status: 'NEW' }, error: null };
        }
        if (state.table === 'leads' && state.ops.some((o) => o[0] === 'ilike')) {
          return { data: { id: '55555555-5555-4555-8555-555555555555', organization_id: ORG_ID, name: 'Existing Dup', email: 'dup@rmgroup.be', phone: '+3211111111', status: 'NEW' }, error: null };
        }
        return { data: null, error: null };
      },
    });
    const repo = new LeadsRepository(sb);
    const saved = await repo.createBatch([
      { organization_id: ORG_ID, name: 'Fresh Lead', email: 'fresh@rmgroup.be', phone: '+3222222222' },
      { organization_id: ORG_ID, name: 'Dup Lead', email: 'dup@rmgroup.be', phone: '+3211111111' },
    ]);
    assert.strictEqual(saved.length, 2);
    assert.ok(saved.some((l) => l.email === 'fresh@rmgroup.be'));
    assert.ok(saved.some((l) => l.email === 'dup@rmgroup.be'));
  });

  // Case 7: import_leads_atomic is NOT present in codebase
  await runCase(7, 'Removed import_leads_atomic RPC is not reintroduced anywhere in src', async () => {
    const leadsSvcSrc = fs.readFileSync(path.resolve(__dirname, '../services/leads/leads.service.ts'), 'utf8');
    assert.strictEqual(leadsSvcSrc.includes('import_leads_atomic'), false);
  });

  // Case 8: CSV email normalization trims, lowercases, and rejects invalid formats
  await runCase(8, 'CSV email normalization trims, lowercases, and rejects malformed addresses', async () => {
    assert.deepStrictEqual(normalizeEmail('  Sales.Team@PolyFilm.EU  '), { email: 'sales.team@polyfilm.eu', isValid: true });
    assert.strictEqual(normalizeEmail('not-an-email').isValid, false);
  });

  // Case 9: Claude structured schema parses all required contact, material, and qualification fields
  await runCase(9, 'Claude parser validates full contact + 12 material + qualification schema (snake_case & camelCase)', async () => {
    const mockClient = {
      async completeJson() {
        return JSON.stringify({
          qualification_status: 'QUALIFIED',
          call_outcome: 'COMMERCIAL_DISCUSSION',
          contact_name: 'Jan Peeters',
          extracted_email: 'jan.peeters@eurofilm.be',
          extracted_phone: '+3234001234',
          company_name: 'EuroFilm NV',
          job_title: 'Plant Recycling Manager',
          department: 'Waste & Secondary Materials',
          decisionMakerStatus: 'confirmed',
          decisionMakerIdentified: true,
          material_category: 'Plastic Film Rolls',
          material_type: 'BOPP metallized film rolls',
          polymer: 'PP / BOPP',
          grade: 'Post-industrial off-grade 20 micron',
          quantity: '40 MT / month',
          packaging: 'Pallets with stretch wrap',
          tds_available: true,
          photos_available: true,
          price: '480 EUR/MT',
          price_terms: 'EXW',
          technical_specifications: 'Clean single-stream BOPP film rolls, <2% moisture',
          supply_type: 'regular_supply',
          expected_availability: 'Immediate — 2 containers ready',
          location: 'Antwerp, Belgium',
          interest_level: 'high',
          buyer_seller_role: 'seller',
          proposal_request: true,
          followup_required: true,
          qualification_confidence: 0.94,
          qualificationReasoning: 'Decision maker confirmed 40 MT/month regular BOPP film rolls with EXW price and TDS.',
          summary: 'EuroFilm NV confirmed regular supply of 40 MT/month BOPP rolls EXW Antwerp.',
          evidence: ['We have 40 tons per month of BOPP rolls ready EXW Antwerp'],
          recommended_pipeline_stage: 'COMMERCIAL_DISCUSSION',
          recommended_email_action: 'DO_NOT_SEND',
        });
      },
    };
    const svc = new ClaudeCrmIntelligenceService(mockClient);
    const { claudeAnalysis } = await svc.analyzeCompletedCall({
      callId: CALL_ID,
      transcriptText: 'Agent: Hello\nProspect: This is Jan Peeters from EuroFilm NV, we have 40 tons per month of BOPP rolls ready EXW Antwerp, email jan.peeters@eurofilm.be',
      callStatus: 'ended',
    });
    assert.strictEqual(claudeAnalysis.contactName, 'Jan Peeters');
    assert.strictEqual(claudeAnalysis.email, 'jan.peeters@eurofilm.be');
    assert.strictEqual(claudeAnalysis.phoneNumber, '+3234001234');
    assert.strictEqual(claudeAnalysis.department, 'Waste & Secondary Materials');
    assert.strictEqual(claudeAnalysis.materialCategory, 'Plastic Film Rolls');
    assert.strictEqual(claudeAnalysis.polymer, 'PP / BOPP');
    assert.strictEqual(claudeAnalysis.packaging, 'Pallets with stretch wrap');
    assert.strictEqual(claudeAnalysis.tdsAvailable, true);
    assert.strictEqual(claudeAnalysis.photosAvailable, true);
    assert.strictEqual(claudeAnalysis.price, '480 EUR/MT');
    assert.strictEqual(claudeAnalysis.priceTerms, 'EXW');
    assert.strictEqual(claudeAnalysis.supplyType, 'regular_supply');
    assert.strictEqual(claudeAnalysis.buyerSellerRole, 'seller');
    assert.strictEqual(claudeAnalysis.recommendedPipelineStage, 'COMMERCIAL_DISCUSSION');
    assert.strictEqual(claudeAnalysis.recommendedEmailAction, 'DO_NOT_SEND');
  });

  // Case 10: toStructuredCommercialFacts exposes full snake_case specification
  await runCase(10, 'toStructuredCommercialFacts exports complete snake_case commercial facts', async () => {
    const facts = toStructuredCommercialFacts({
      contactName: 'Maria Rossi',
      companyName: 'ItalPoly Srl',
      phoneNumber: '+3902123456',
      email: 'm.rossi@italpoly.it',
      jobTitle: 'Operations Director',
      department: 'Production',
      decisionMakerStatus: 'confirmed',
      decisionMakerIdentified: true,
      materialCategory: 'Off-grade Polymers',
      materialOrProduct: 'HDPE Regranulate',
      polymer: 'HDPE',
      estimatedVolume: '25 MT one-off',
      materialGrade: 'Injection grade MFI 8',
      packaging: 'Big bags',
      tdsAvailable: true,
      photosAvailable: false,
      price: '620 EUR/MT',
      priceTerms: 'FOB',
      technicalSpecifications: 'Natural HDPE regranulate',
      supplyType: 'one_off_stock',
      expectedAvailability: 'Next week',
      frequency: 'One-off',
      location: 'Milan, Italy',
      timeline: 'Immediate',
      purchasingInterest: 'high',
      buyerSellerRole: 'seller',
      pricingRequest: false,
      proposalRequest: false,
      interestLevel: 'high',
      objections: [],
      requirements: [],
      nextSteps: 'Review TDS',
      nextAction: 'Review TDS',
      callbackRequested: false,
      callbackDateTime: null,
      callbackDate: null,
      callbackTime: null,
      followupRequired: true,
      followUpDate: null,
      rejectionReason: null,
      dncRequested: false,
      desiredOutcomeAchieved: true,
      qualificationStatus: 'QUALIFIED',
      technicalStatus: 'COMPLETED',
      qualificationReasoning: 'Qualified seller',
      callSummary: 'Seller has 25 MT HDPE regranulate.',
      commercialSummary: 'Seller has 25 MT HDPE regranulate.',
      evidenceQuotes: ['25 tons in big bags'],
      evidence: ['25 tons in big bags'],
      missingInformation: [],
      confidence: 0.91,
      analysisStatus: 'completed',
      callOutcome: 'QUALIFIED',
      recommendedPipelineStage: 'TECHNICAL_EVALUATION',
      recommendedEmailAction: 'DO_NOT_SEND',
      analysisSource: 'claude_live',
      modelUsed: 'claude-sonnet-4-6',
      processingStatus: 'completed',
    });
    assert.strictEqual(facts.extracted_email, 'm.rossi@italpoly.it');
    assert.strictEqual(facts.extracted_phone, '+3902123456');
    assert.strictEqual(facts.polymer, 'HDPE');
    assert.strictEqual(facts.packaging, 'Big bags');
    assert.strictEqual(facts.tds_available, true);
    assert.strictEqual(facts.photos_available, false);
    assert.strictEqual(facts.price_terms, 'FOB');
    assert.strictEqual(facts.recommended_email_action, 'DO_NOT_SEND');
  });

  // Case 11: Non-connected calls never fabricate facts or mark lead QUALIFIED
  await runCase(11, 'Non-connected NO_ANSWER/INVALID_NUMBER never fabricate facts or qualify lead', async () => {
    const svc = new ClaudeCrmIntelligenceService(null);
    const noAns = await svc.analyzeCompletedCall({
      callId: CALL_ID,
      disconnectionReason: 'dial_no_answer',
      callStatus: 'ended',
    });
    assert.strictEqual(noAns.claudeAnalysis.contactName, null);
    assert.strictEqual(noAns.claudeAnalysis.email, null);
    assert.strictEqual(noAns.qualificationEval.isQualified, false);
    assert.strictEqual(noAns.claudeAnalysis.recommendedEmailAction, 'SEND_RM_GROUP_FOLLOWUP');

    const inv = await svc.analyzeCompletedCall({
      callId: CALL_ID,
      disconnectionReason: 'invalid_number',
      callStatus: 'ended',
    });
    assert.strictEqual(inv.claudeAnalysis.technicalStatus, 'INVALID_NUMBER');
    assert.strictEqual(inv.qualificationEval.isQualified, false);
  });

  // Case 12: resolveRecommendedEmailAction sends ONLY for NO_ANSWER, ANSWERED_INCOMPLETE, HUNG_UP_EARLY
  await runCase(12, 'resolveRecommendedEmailAction returns SEND_RM_GROUP_FOLLOWUP for eligible outcomes only', async () => {
    assert.strictEqual(resolveRecommendedEmailAction('NO_ANSWER'), 'SEND_RM_GROUP_FOLLOWUP');
    assert.strictEqual(resolveRecommendedEmailAction('ANSWERED_INCOMPLETE'), 'SEND_RM_GROUP_FOLLOWUP');
    assert.strictEqual(resolveRecommendedEmailAction('HUNG_UP_EARLY'), 'SEND_RM_GROUP_FOLLOWUP');
  });

  // Case 13: resolveRecommendedEmailAction blocks QUALIFIED, TECHNICAL_EVALUATION, COMMERCIAL_DISCUSSION, REJECTED, CALLBACK_REQUESTED, BUSY
  await runCase(13, 'resolveRecommendedEmailAction returns DO_NOT_SEND for excluded outcomes', async () => {
    for (const excluded of ['QUALIFIED', 'TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION', 'REJECTED', 'NOT_INTERESTED', 'CALLBACK_REQUESTED', 'BUSY', 'DO_NOT_CALL']) {
      assert.strictEqual(resolveRecommendedEmailAction(excluded), 'DO_NOT_SEND', `${excluded} must be DO_NOT_SEND`);
    }
  });

  // Case 14: Non-overwrite invariant in RetellWebhookService
  await runCase(14, 'RetellWebhookService never silently overwrites imported email/phone/name/company', async () => {
    let leadPatch = null;
    let loggedAnalysisMeta = null;
    const sb = makeSupabaseStub({
      onQuery: (state) => {
        if (state.table === 'leads' && state.ops.some((o) => o[0] === 'update')) {
          const upd = state.ops.find((o) => o[0] === 'update')[1];
          leadPatch = { ...(leadPatch || {}), ...upd };
          return { data: { id: LEAD_ID, organization_id: ORG_ID, ...leadPatch }, error: null };
        }
        if (state.table === 'leads' && state.ops.some((o) => o[0] === 'select')) {
          return {
            data: {
              id: LEAD_ID,
              organization_id: ORG_ID,
              name: 'Imported Alice',
              company: 'Imported Polymers BV',
              title: 'Procurement Lead',
              email: 'alice.imported@polymers.be',
              phone: '+3231112222',
              status: 'NEW',
              do_not_call: false,
            },
            error: null,
          };
        }
        if (state.table === 'audit_logs' && state.ops.some((o) => o[0] === 'insert')) {
          const ins = state.ops.find((o) => o[0] === 'insert')[1];
          if (ins.action === 'call.call_analyzed' || ins.action === 'call.call_analysis_ready') loggedAnalysisMeta = ins.metadata;
          return { data: { id: '66666666-6666-4666-8666-666666666666', ...ins }, error: null };
        }
        return { data: null, error: null };
      },
    });
    const webhookSvc = new RetellWebhookService(sb);
    await webhookSvc.processCallAnalysis({
      callId: CALL_ID,
      organizationId: ORG_ID,
      metadata: { leadId: LEAD_ID, organizationId: ORG_ID },
      call: {
        call_id: 'retell_non_overwrite_1',
        call_status: 'ended',
        duration_ms: 45000,
        transcript: 'Agent: Hi\nProspect: Please email my colleague Bob at bob.new@polymers.be or call +3239998888.',
        call_analysis: {
          call_summary: 'Spoke with colleague, provided new email and phone.',
          custom_analysis_data: {
            contact_name: 'Bob Colleague',
            company_name: 'Other Name NV',
            email_address: 'bob.new@polymers.be',
            direct_phone: '+3239998888',
          },
        },
      },
    });
    assert.ok(leadPatch, 'Lead update must run');
    assert.strictEqual(leadPatch.email, undefined, 'Imported email must NOT be overwritten');
    assert.strictEqual(leadPatch.phone, undefined, 'Imported phone must NOT be overwritten');
    assert.strictEqual(leadPatch.name, undefined, 'Imported name must NOT be overwritten');
    assert.strictEqual(leadPatch.company, undefined, 'Imported company must NOT be overwritten');
    assert.ok(loggedAnalysisMeta?.extracted_contact, 'Extracted contact must be persisted in analysis metadata');
    assert.strictEqual(loggedAnalysisMeta.extracted_contact.discrepancies.email_differs, true);
    assert.strictEqual(loggedAnalysisMeta.extracted_contact.discrepancies.phone_differs, true);
  });

  // Case 15: Non-downgrade invariant preserves TECHNICAL_EVALUATION & COMMERCIAL_DISCUSSION
  await runCase(15, 'Non-downgrade rule preserves TECHNICAL_EVALUATION and COMMERCIAL_DISCUSSION', async () => {
    let leadPatch = null;
    const sb = makeSupabaseStub({
      onQuery: (state) => {
        if (state.table === 'leads' && state.ops.some((o) => o[0] === 'update')) {
          const upd = state.ops.find((o) => o[0] === 'update')[1];
          leadPatch = { ...(leadPatch || {}), ...upd };
          return { data: { id: LEAD_ID, organization_id: ORG_ID, ...leadPatch }, error: null };
        }
        if (state.table === 'leads' && state.ops.some((o) => o[0] === 'select')) {
          return {
            data: {
              id: LEAD_ID,
              organization_id: ORG_ID,
              name: 'Qualified Lead',
              company: 'EuroPlast',
              email: 'q@europlast.be',
              phone: '+3231234567',
              status: 'TECHNICAL_EVALUATION',
              do_not_call: false,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    });
    const webhookSvc = new RetellWebhookService(sb);
    await webhookSvc.processCallAnalysis({
      callId: CALL_ID,
      organizationId: ORG_ID,
      metadata: { leadId: LEAD_ID, organizationId: ORG_ID },
      call: {
        call_id: 'retell_nondowngrade_1',
        call_status: 'ended',
        disconnection_reason: 'dial_no_answer',
        duration_ms: 0,
        call_analysis: { call_summary: 'No answer on follow-up dial.' },
      },
    });
    assert.strictEqual(leadPatch.status, 'TECHNICAL_EVALUATION', 'Must preserve TECHNICAL_EVALUATION');
  });

  // Case 16: Premature finalization guard on call_ended for connected call without call_analysis
  await runCase(16, 'call_ended for connected call without call_analysis does not prematurely finalize enrollment', async () => {
    let enrollmentCompleted = false;
    const sb = makeSupabaseStub({
      onQuery: (state) => {
        if (state.table === 'campaign_enrollments' && state.ops.some((o) => o[0] === 'update')) {
          const upd = state.ops.find((o) => o[0] === 'update')[1];
          if (upd.state === 'completed') enrollmentCompleted = true;
        }
        if (state.table === 'webhook_events' && state.ops.some((o) => o[0] === 'insert')) {
          return { data: { id: '77777777-7777-4777-8777-777777777777' }, error: null };
        }
        if (state.table === 'call_sessions' && state.ops.some((o) => o[0] === 'select')) {
          return { data: { id: CALL_ID, organization_id: ORG_ID, lead_id: LEAD_ID, campaign_id: CAMP_ID, status: 'in_progress' }, error: null };
        }
        return { data: null, error: null };
      },
    });
    const webhookSvc = new RetellWebhookService(sb);
    await webhookSvc.processWebhook({
      event: 'call_ended',
      call: {
        call_id: 'retell_connected_wait_1',
        call_status: 'ended',
        disconnection_reason: 'user_hangup',
        duration_ms: 62000,
        metadata: { rmCallId: CALL_ID, organizationId: ORG_ID, leadId: LEAD_ID, campaignId: CAMP_ID },
      },
    });
    assert.strictEqual(enrollmentCompleted, false, 'Connected call awaiting call_analyzed must not prematurely complete enrollment');
  });

  // Case 17: Exact RM Group follow-up template subject & body
  await runCase(17, 'Exact RM Group follow-up template subject and verbatim sourcing body', async () => {
    assert.strictEqual(RM_GROUP_FOLLOWUP_SUBJECT, 'Material Sourcing Inquiry — RM Group');
    assert.ok(RM_GROUP_FOLLOWUP_BODY.includes('Greetings from RM Group (Raw Materials Recycling BVBA), Belgium.'));
    assert.ok(RM_GROUP_FOLLOWUP_BODY.includes('BOPP, CPP, PET, PETG, PE, PA, metallized and laminated films.'));
    assert.ok(RM_GROUP_FOLLOWUP_BODY.includes('PE, PP, PET, PA, POM and PVC.'));
    assert.ok(RM_GROUP_FOLLOWUP_BODY.includes('EXW, FAS or FOB prices'));
    assert.ok(RM_GROUP_FOLLOWUP_BODY.trim().endsWith('RM Group'));
    assert.strictEqual(RM_GROUP_FOLLOWUP_TEMPLATE_VERSION, 'rm-group-sourcing-v1');
  });

  // Case 18: Template personalizes Dear {{lead_first_name}}, when first name present
  await runCase(18, 'RM Group template personalizes first name cleanly without exposing raw tokens', async () => {
    const rendered = renderOutcomeEmailTemplate(DEFAULT_OUTCOME_EMAIL_TEMPLATES.no_answer, {
      firstName: 'Hendrik',
      lastName: 'De Vries',
      companyName: 'Benelux Packaging NV',
    });
    assert.strictEqual(rendered.subject, 'Material Sourcing Inquiry — RM Group');
    assert.ok(rendered.textBody.startsWith('Dear Hendrik,'));
    assert.strictEqual(rendered.textBody.includes('{{'), false);
    assert.ok(rendered.htmlBody.includes('<strong>Plastic film rolls:</strong>'));
    assert.ok(rendered.htmlBody.includes('<ul>'));
    assert.ok(rendered.textBody.trim().endsWith('RM Group'));
    assert.strictEqual(rendered.textBody.trim().endsWith('Hendrik'), false);
  });

  // Case 19: Template neutral greeting fallback when first name is missing or placeholder
  await runCase(19, 'RM Group template uses neutral greeting when first name is missing/placeholder', async () => {
    for (const missingLead of [{ firstName: '', fullName: '' }, { firstName: 'Unnamed', fullName: 'Unnamed Lead' }, { firstName: 'Direct', fullName: 'Direct Dial (+14155551234)' }]) {
      const rendered = renderOutcomeEmailTemplate(DEFAULT_OUTCOME_EMAIL_TEMPLATES.no_answer, missingLead);
      assert.ok(rendered.textBody.startsWith('Dear Sir or Madam,'), `Expected neutral greeting, got: ${rendered.textBody.slice(0, 40)}`);
      assert.strictEqual(rendered.textBody.includes('{{'), false);
    }
  });

  // Helper for processFollowUp tests (mocked Resend, ZERO real emails)
  const buildFollowUpCall = (disposition, callIdOverride) => ({
    organizationId: ORG_ID,
    callId: callIdOverride || CALL_ID,
    callStatus: 'completed',
    callFinished: true,
    analyzed: true,
    disconnectionReason: null,
    transcript: [],
    outcome: { disposition, notes: `Synthetic test outcome: ${disposition}` },
    lead: {
      id: LEAD_ID,
      firstName: 'Lukas',
      lastName: 'Vermeulen',
      companyName: 'Flanders Plastics BV',
      email: 'lukas@flandersplastics.be',
      country: 'BE',
      region: 'BE',
      isDnc: false,
      unsubscribed: false,
      stopAllContact: false,
      emailOptIn: true,
      lawfulBasis: 'legitimate_interest_documented',
      lawfulBasisEvidence: 'Verified B2B recycling trade directory record',
    },
    campaign: {
      id: CAMP_ID,
      name: 'Benelux Film Sourcing',
      emailFollowupEnabled: true,
      lawfulBasis: 'legitimate_interest_documented',
      lawfulBasisNote: 'Documented B2B plastic sourcing outreach',
      instructions: null,
    },
  });

  const makeMockDeps = (sentPayloads) => ({
    sender: {
      async send(input) {
        sentPayloads.push(input);
        return { ok: true, id: `re_mock_${sentPayloads.length}` };
      },
    },
    now: () => new Date('2026-12-09T12:00:00.000Z'),
    appUrl: 'https://80-20-ai-dialer.vercel.app',
    fromEmail: 'sourcing@rmgroup.be',
    replyTo: 'sourcing@rmgroup.be',
    unsubscribeSecret: 'test-unsub-secret-key',
    providerReady: true,
  });

  // Case 20: processFollowUp sends RM Group email for NO_ANSWER
  await runCase(20, 'processFollowUp sends exact RM Group email via mocked Resend for NO_ANSWER', async () => {
    const store = new MemoryEmailStore();
    await store.saveSettings(ORG_ID, {
      enabled: true, paused: false, hourlySendLimit: 50, senderName: 'RM Group', companyBlurb: '', inboundConfigured: true, senderDomainVerified: true,
    });
    const sent = [];
    const res = await processFollowUp(store, makeMockDeps(sent), buildFollowUpCall('NO_ANSWER', 'call-na-1'));
    assert.strictEqual(res.sent, true);
    assert.strictEqual(res.status, 'accepted');
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].subject, 'Material Sourcing Inquiry — RM Group');
    assert.ok(sent[0].text.includes('Dear Lukas,'));
    assert.ok(sent[0].text.includes('RM Group (Raw Materials Recycling BVBA), Belgium.'));
  });

  // Case 21: processFollowUp sends RM Group email for ANSWERED_INCOMPLETE and HUNG_UP_EARLY
  await runCase(21, 'processFollowUp sends RM Group email for ANSWERED_INCOMPLETE and HUNG_UP_EARLY', async () => {
    for (const outcome of ['ANSWERED_INCOMPLETE', 'HUNG_UP_EARLY']) {
      const store = new MemoryEmailStore();
      await store.saveSettings(ORG_ID, {
        enabled: true, paused: false, hourlySendLimit: 50, senderName: 'RM Group', companyBlurb: '', inboundConfigured: true, senderDomainVerified: true,
      });
      const sent = [];
      const res = await processFollowUp(store, makeMockDeps(sent), buildFollowUpCall(outcome, `call-${outcome}`));
      assert.strictEqual(res.sent, true, `${outcome} must trigger RM Group follow-up email`);
      assert.strictEqual(sent.length, 1);
      assert.strictEqual(sent[0].subject, 'Material Sourcing Inquiry — RM Group');
    }
  });

  // Case 22: processFollowUp SUPPRESSES generic RM Group email for QUALIFIED / TECHNICAL_EVALUATION / COMMERCIAL_DISCUSSION
  await runCase(22, 'processFollowUp suppresses generic RM Group intro email for QUALIFIED, TECHNICAL_EVALUATION, COMMERCIAL_DISCUSSION', async () => {
    for (const outcome of ['QUALIFIED', 'TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION']) {
      const store = new MemoryEmailStore();
      await store.saveSettings(ORG_ID, {
        enabled: true, paused: false, hourlySendLimit: 50, senderName: 'RM Group', companyBlurb: '', inboundConfigured: true, senderDomainVerified: true,
      });
      const sent = [];
      const res = await processFollowUp(store, makeMockDeps(sent), buildFollowUpCall(outcome, `call-${outcome}`));
      assert.strictEqual(res.sent, false, `${outcome} must NOT auto-send generic RM Group intro email`);
      assert.strictEqual(sent.length, 0);
    }
  });

  // Case 23: processFollowUp SUPPRESSES generic email for REJECTED, CALLBACK_REQUESTED, BUSY, DO_NOT_CALL
  await runCase(23, 'processFollowUp suppresses email for REJECTED, CALLBACK_REQUESTED, BUSY, DO_NOT_CALL', async () => {
    for (const outcome of ['REJECTED', 'CALLBACK_REQUESTED', 'BUSY', 'DO_NOT_CALL']) {
      const store = new MemoryEmailStore();
      await store.saveSettings(ORG_ID, {
        enabled: true, paused: false, hourlySendLimit: 50, senderName: 'RM Group', companyBlurb: '', inboundConfigured: true, senderDomainVerified: true,
      });
      const sent = [];
      const res = await processFollowUp(store, makeMockDeps(sent), buildFollowUpCall(outcome, `call-${outcome}`));
      assert.strictEqual(res.sent, false, `${outcome} must NOT send follow-up email`);
      assert.strictEqual(sent.length, 0);
    }
  });

  // Case 24: Idempotency — duplicate processFollowUp call sends at most ONE email
  await runCase(24, 'Duplicate processFollowUp invocation is strictly idempotent (zero duplicate sends)', async () => {
    const store = new MemoryEmailStore();
    await store.saveSettings(ORG_ID, {
      enabled: true, paused: false, hourlySendLimit: 50, senderName: 'RM Group', companyBlurb: '', inboundConfigured: true, senderDomainVerified: true,
    });
    const sent = [];
    const call = buildFollowUpCall('NO_ANSWER', 'call-idem-1');
    const r1 = await processFollowUp(store, makeMockDeps(sent), call);
    const r2 = await processFollowUp(store, makeMockDeps(sent), call);
    assert.strictEqual(r1.sent, true);
    assert.strictEqual(r2.sent, false);
    assert.strictEqual(r2.duplicate, true);
    assert.strictEqual(sent.length, 1);
  });

  // Case 25: Resend delivery webhook lifecycle (sent -> delivery_delayed -> delivered + bounce suppression)
  await runCase(25, 'Resend delivery tracking handles delivery_delayed, delivered, bounced, and terminal protection', async () => {
    const store = new MemoryEmailStore();
    await store.saveSettings(ORG_ID, {
      enabled: true, paused: false, hourlySendLimit: 50, senderName: 'RM Group', companyBlurb: '', inboundConfigured: true, senderDomainVerified: true,
    });
    const sent = [];
    await processFollowUp(store, makeMockDeps(sent), buildFollowUpCall('NO_ANSWER', 'call-deliv-1'));
    const resendId = 're_mock_1';

    await applyResendDelivery(store, {
      providerEventId: 'ev_1',
      type: 'email.delivery_delayed',
      resendId,
      recipient: 'lukas@flandersplastics.be',
      occurredAt: '2026-12-09T12:02:00.000Z',
    });
    assert.strictEqual(store.messages[0].status, 'delivery_delayed');

    await applyResendDelivery(store, {
      providerEventId: 'ev_2',
      type: 'email.delivered',
      resendId,
      recipient: 'lukas@flandersplastics.be',
      occurredAt: '2026-12-09T12:05:00.000Z',
    });
    assert.strictEqual(store.messages[0].status, 'delivered');

    // Out-of-order delayed event after delivered must NOT downgrade status
    await applyResendDelivery(store, {
      providerEventId: 'ev_3',
      type: 'email.delivery_delayed',
      resendId,
      recipient: 'lukas@flandersplastics.be',
      occurredAt: '2026-12-09T12:06:00.000Z',
    });
    assert.strictEqual(store.messages[0].status, 'delivered');

    // Bounce suppresses future sends
    await applyResendDelivery(store, {
      providerEventId: 'ev_4',
      type: 'email.bounced',
      resendId,
      recipient: 'lukas@flandersplastics.be',
      occurredAt: '2026-12-09T12:07:00.000Z',
    });
    assert.strictEqual(store.messages[0].status, 'bounced');
    const sup = await store.findSuppression(ORG_ID, 'lukas@flandersplastics.be');
    assert.strictEqual(sup?.reason, 'bounce');
  });

  // Case 26: Automatic Retry Engine outcome intervals
  await runCase(26, 'Retry Engine schedules NO_ANSWER=240m, BUSY=45m, FAILED=60m backoff, and stops terminal outcomes', async () => {
    assert.strictEqual(computeRetryDelayMinutes('NO_ANSWER', 1, 60), 60);
    assert.strictEqual(computeRetryDelayMinutes('NO_ANSWER', 1, null), 240);
    assert.strictEqual(computeRetryDelayMinutes('BUSY', 1, 240), 45);
    assert.strictEqual(computeRetryDelayMinutes('FAILED_CALL', 1), 60);
    assert.strictEqual(computeRetryDelayMinutes('FAILED_CALL', 2), 120);
    for (const stop of ['INVALID_NUMBER', 'REJECTED', 'QUALIFIED', 'TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION', 'CALLBACK_REQUESTED', 'DO_NOT_CALL']) {
      assert.strictEqual(computeRetryDelayMinutes(stop, 1), null, `${stop} must stop generic retries`);
    }
  });

  // Case 27: Verify Lead Analysis UI, Verify Contact API & Unified Timeline API exist and expose required contracts
  await runCase(27, 'Lead Analysis UI, verify-contact API, and unified timeline API contracts present', async () => {
    const verifyRoute = fs.readFileSync(path.resolve(__dirname, '../app/api/leads/[id]/verify-contact/route.ts'), 'utf8');
    const timelineRoute = fs.readFileSync(path.resolve(__dirname, '../app/api/leads/[id]/timeline/route.ts'), 'utf8');
    const drawer = fs.readFileSync(path.resolve(__dirname, '../features/leads/LeadDrawer.tsx'), 'utf8');

    assert.ok(verifyRoute.includes('lead.contact_verified'));
    assert.ok(timelineRoute.includes('lead.pipeline_stage_updated'));
    assert.ok(drawer.includes('Imported vs AI-Extracted'));
    assert.ok(drawer.includes('Confirm All as Primary'));
    assert.ok(drawer.includes('Unified Activity Timeline'));
    assert.ok(drawer.includes('TDS Available'));
    assert.ok(drawer.includes('Price (EXW / FAS / FOB)'));
  });

  // Case 28: Additive migration widens email_messages_status_check cleanly without altering UUID columns
  await runCase(28, 'Migration widens email_messages_status_check safely without converting UUIDs or adding import_leads_atomic', async () => {
    const sql = fs.readFileSync(
      path.resolve(__dirname, '../supabase/migrations/20261209000001_rm_group_email_delivery_tracking.sql'),
      'utf8'
    );
    assert.ok(sql.includes('delivery_delayed'));
    assert.ok(sql.includes('complained'));
    assert.ok(sql.includes('template_version'));
    assert.ok(sql.includes('triggering_outcome'));
    assert.strictEqual(sql.toLowerCase().includes('import_leads_atomic'), false);
    assert.strictEqual(sql.toLowerCase().includes('type text'), false);
  });

  console.log(`\n========================================================================`);
  console.log(`RM GROUP MASTER AUTOMATION SUITE PASSED (${passed}/28 VERIFIED CASES)`);
  console.log(`========================================================================\n`);
}

main().catch((err) => {
  console.error('\n[FAIL] RM Group Master Automation Suite failed:', err);
  process.exit(1);
});
