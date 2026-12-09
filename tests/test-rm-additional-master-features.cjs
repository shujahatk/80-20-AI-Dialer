/**
 * RM GROUP — ADDITIONAL MASTER FEATURES ACCEPTANCE SUITE (17 CASES — SECTION 24)
 * Covers:
 * - Section 20: Supplier Email Response Tracking & Claude Reply Intelligence
 * - Section 21: Automatic Material Opportunity Scoring (100-point configurable model)
 * - Section 22: Campaign Intelligence Dashboard, Material Intelligence & Recommendations
 *
 * ZERO REAL OUTBOUND CALLS. ZERO REAL SUPPLIER EMAILS SENT.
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

const {
  SupplierReplyService,
  sanitizeAttachmentMetadata,
  deterministicAnalyzeSupplierReply,
} = require('@/services/email/inbound-reply.service');
const {
  calculateMaterialOpportunityScore,
  MaterialOpportunityScoringService,
  DEFAULT_OPPORTUNITY_WEIGHTS,
} = require('@/services/intelligence/opportunity-scoring.service');
const {
  buildCampaignIntelligenceReport,
  computeComparableAveragePrices,
  safePercentRate,
} = require('@/services/intelligence/campaign-intelligence.service');

let passed = 0;
async function testCase(num, title, fn) {
  await fn();
  passed++;
  console.log(`  [PASS ${String(num).padStart(2, '0')}/17] ${title}`);
}

class InMemoryCrmDb {
  constructor() {
    this.tables = {
      organizations: [{ id: '11111111-1111-4111-8111-111111111111', name: 'RM Group' }],
      leads: [],
      campaigns: [],
      campaign_enrollments: [],
      call_sessions: [],
      email_messages: [],
      email_suppressions: [],
      supplier_email_replies: [],
      material_opportunity_scores: [],
      opportunity_scoring_configs: [],
      audit_logs: [],
    };
    this._seq = 1;
  }

  _nextUuid() {
    const hex = String(this._seq++).padStart(12, '0');
    return `aaaaaaaa-aaaa-4aaa-8aaa-${hex}`;
  }

  from(table) {
    const db = this;
    const filters = [];
    let op = 'select';
    let payload = null;
    let orderCol = null;
    let orderAsc = true;
    let limitCount = null;

    const matchRows = () => {
      let rows = [...(db.tables[table] || [])];
      for (const f of filters) {
        if (f.kind === 'eq') rows = rows.filter((r) => r[f.col] === f.val);
        else if (f.kind === 'ilike') rows = rows.filter((r) => String(r[f.col] || '').toLowerCase() === String(f.val || '').toLowerCase());
        else if (f.kind === 'is') rows = rows.filter((r) => (f.val === null ? r[f.col] == null : r[f.col] === f.val));
        else if (f.kind === 'in') rows = rows.filter((r) => f.val.includes(r[f.col]));
        else if (f.kind === 'or') {
          const parts = f.expr.split(',').map((p) => p.trim());
          rows = rows.filter((r) =>
            parts.some((p) => {
              const m = p.match(/^([a-z_]+)\.eq\.(.+)$/);
              return m ? String(r[m[1]] || '') === m[2] : false;
            })
          );
        }
      }
      if (orderCol) {
        rows.sort((a, b) => {
          const av = String(a[orderCol] || '');
          const bv = String(b[orderCol] || '');
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (limitCount !== null) rows = rows.slice(0, limitCount);
      return rows;
    };

    const exec = async (singleMode) => {
      if (!db.tables[table]) db.tables[table] = [];
      if (op === 'insert') {
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted = [];
        for (const item of items) {
          if (table === 'supplier_email_replies') {
            const dup = db.tables[table].find(
              (r) => r.organization_id === item.organization_id && r.provider_message_id === item.provider_message_id
            );
            if (dup) {
              return { data: null, error: { code: '23505', message: 'duplicate key value' } };
            }
          }
          const row = { id: item.id || db._nextUuid(), created_at: new Date().toISOString(), ...item };
          db.tables[table].push(row);
          inserted.push(row);
        }
        return { data: singleMode ? inserted[0] || null : inserted, error: null };
      }
      if (op === 'upsert') {
        const item = Array.isArray(payload) ? payload[0] : payload;
        if (table === 'email_suppressions') {
          const existing = db.tables[table].find(
            (r) => r.organization_id === item.organization_id && r.email === item.email
          );
          if (existing) {
            Object.assign(existing, item);
            return { data: singleMode ? existing : [existing], error: null };
          }
        }
        const row = { id: item.id || db._nextUuid(), created_at: new Date().toISOString(), ...item };
        db.tables[table].push(row);
        return { data: singleMode ? row : [row], error: null };
      }
      if (op === 'update') {
        const matched = matchRows();
        for (const r of matched) Object.assign(r, payload);
        return { data: singleMode ? matched[0] || null : matched, error: null };
      }
      const matched = matchRows();
      return { data: singleMode ? matched[0] || null : matched, error: null };
    };

    const chain = {
      select: () => chain,
      insert: (p) => { op = 'insert'; payload = p; return chain; },
      upsert: (p) => { op = 'upsert'; payload = p; return chain; },
      update: (p) => { op = 'update'; payload = p; return chain; },
      eq: (col, val) => { filters.push({ kind: 'eq', col, val }); return chain; },
      ilike: (col, val) => { filters.push({ kind: 'ilike', col, val }); return chain; },
      is: (col, val) => { filters.push({ kind: 'is', col, val }); return chain; },
      in: (col, val) => { filters.push({ kind: 'in', col, val }); return chain; },
      or: (expr) => { filters.push({ kind: 'or', expr }); return chain; },
      order: (col, opts) => { orderCol = col; orderAsc = opts?.ascending !== false; return chain; },
      limit: (n) => { limitCount = n; return chain; },
      maybeSingle: () => exec(true),
      single: () => exec(true),
      then: (res, rej) => exec(false).then(res, rej),
    };
    return chain;
  }
}

async function main() {
  console.log('========================================================================');
  console.log('RM GROUP — ADDITIONAL MASTER FEATURES ACCEPTANCE SUITE (17 CASES)');
  console.log('========================================================================\n');

  const ORG = '11111111-1111-4111-8111-111111111111';
  const LEAD_A = '22222222-2222-4222-8222-222222222221';
  const LEAD_B = '22222222-2222-4222-8222-222222222222';
  const CAMP_1 = '33333333-3333-4333-8333-333333333331';
  const CAMP_2 = '33333333-3333-4333-8333-333333333332';
  const OUT_MSG_1 = '44444444-4444-4444-8444-444444444441';

  // Case 1 & 2: Incoming supplier reply matched to correct lead & originating campaign
  const db1 = new InMemoryCrmDb();
  db1.tables.leads.push({
    id: LEAD_A,
    organization_id: ORG,
    name: 'Pieter Janssens',
    company: 'Antwerp Film Recycling NV',
    email: 'pieter@antwerpfilm.be',
    phone: '+3234556677',
    status: 'CONTACTED',
    deleted_at: null,
  });
  db1.tables.email_messages.push({
    id: OUT_MSG_1,
    organization_id: ORG,
    lead_id: LEAD_A,
    campaign_id: CAMP_1,
    resend_id: 're_outbound_999',
    status: 'delivered',
  });

  const replySvc1 = new SupplierReplyService(db1, null);

  await testCase(1, 'Incoming supplier reply matched to the correct lead', async () => {
    const res = await replySvc1.ingestInboundReply({
      provider: 'resend',
      providerMessageId: 'inb_msg_001',
      fromEmail: 'Pieter Janssens <pieter@antwerpfilm.be>',
      toEmail: 'sourcing@rmgroup.be',
      subject: 'Re: Material Sourcing Inquiry — RM Group',
      textBody: 'Hello RM Group, we have 45 MT of BOPP film rolls ready EXW Antwerp at 490 EUR/MT. Stocklist attached with TDS and warehouse photos.',
      inReplyTo: '<re_outbound_999@resend.dev>',
      attachments: [{ filename: 'Antwerp_BOPP_Stocklist.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 24500 }],
    });
    assert.strictEqual(res.duplicate, false);
    assert.strictEqual(res.matchStatus, 'matched');
    assert.strictEqual(res.leadId, LEAD_A);
    assert.strictEqual(db1.tables.leads.length, 1, 'Must never create a duplicate lead');
  });

  await testCase(2, 'Incoming reply matched to the correct originating campaign & outbound message', async () => {
    const saved = db1.tables.supplier_email_replies.find((r) => r.provider_message_id === 'inb_msg_001');
    assert.ok(saved);
    assert.strictEqual(saved.campaign_id, CAMP_1);
    assert.strictEqual(saved.outbound_message_id, OUT_MSG_1);
    assert.strictEqual(saved.reply_status, 'new');
  });

  // Case 3: Unmatched replies (unknown sender & ambiguous sender) routed to manual review queue
  await testCase(3, 'Unmatched and ambiguous replies routed strictly to Unmatched Replies queue', async () => {
    const unknownRes = await replySvc1.ingestInboundReply({
      provider: 'resend',
      providerMessageId: 'inb_unmatched_001',
      fromEmail: 'mystery.vendor@unknownplastics.de',
      toEmail: 'sourcing@rmgroup.be',
      subject: 'Surplus PE regrind',
      textBody: 'We have 20 MT HDPE regrind.',
    });
    assert.strictEqual(unknownRes.matchStatus, 'unmatched');
    assert.strictEqual(unknownRes.leadId, null);

    // Ambiguous sender: 2 leads share the same email
    db1.tables.leads.push(
      { id: '22222222-2222-4222-8222-222222222291', organization_id: ORG, name: 'Dup 1', email: 'shared@dup.eu', deleted_at: null },
      { id: '22222222-2222-4222-8222-222222222292', organization_id: ORG, name: 'Dup 2', email: 'shared@dup.eu', deleted_at: null }
    );
    const ambigRes = await replySvc1.ingestInboundReply({
      provider: 'resend',
      providerMessageId: 'inb_ambig_001',
      fromEmail: 'shared@dup.eu',
      toEmail: 'sourcing@rmgroup.be',
      subject: 'Hello',
      textBody: 'Interested in discussing.',
    });
    assert.strictEqual(ambigRes.matchStatus, 'unmatched');
    assert.strictEqual(ambigRes.leadId, null, 'Must never attach ambiguous reply to arbitrary lead');
  });

  // Case 4: Duplicate inbound webhook does not create duplicate messages
  await testCase(4, 'Duplicate inbound webhook does not create duplicate reply records', async () => {
    const beforeCount = db1.tables.supplier_email_replies.length;
    const dupRes = await replySvc1.ingestInboundReply({
      provider: 'resend',
      providerMessageId: 'inb_msg_001',
      fromEmail: 'pieter@antwerpfilm.be',
      toEmail: 'sourcing@rmgroup.be',
      subject: 'Re: Material Sourcing Inquiry — RM Group',
      textBody: 'Duplicate delivery',
    });
    assert.strictEqual(dupRes.duplicate, true);
    assert.strictEqual(db1.tables.supplier_email_replies.length, beforeCount);
  });

  // Case 5: Supplier unsubscribe updates email_suppressions immediately
  await testCase(5, 'Supplier unsubscribe reply updates email_suppressions immediately', async () => {
    const unsubRes = await replySvc1.ingestInboundReply({
      provider: 'resend',
      providerMessageId: 'inb_unsub_001',
      fromEmail: 'pieter@antwerpfilm.be',
      toEmail: 'sourcing@rmgroup.be',
      subject: 'Re: Material Sourcing Inquiry — RM Group',
      textBody: 'Please unsubscribe us and remove me from your mailing list immediately.',
    });
    assert.strictEqual(unsubRes.classification, 'UNSUBSCRIBE');
    assert.strictEqual(unsubRes.suppressedUnsubscribe, true);
    const sup = db1.tables.email_suppressions.find((s) => s.email === 'pieter@antwerpfilm.be');
    assert.ok(sup);
    assert.strictEqual(sup.reason, 'unsubscribe');
  });

  // Case 6: Claude extracts stocklist details accurately (with mocked Claude client + unsafe attachment stripping)
  await testCase(6, 'Claude extracts stocklist details accurately and blocks unsafe attachment types', async () => {
    const mockClaude = {
      async completeJson() {
        return JSON.stringify({
          classification: 'STOCKLIST_PROVIDED',
          supplierInterest: 'high',
          availableMaterial: 'BOPP metallized film rolls',
          materialCategory: 'Plastic Film Rolls',
          polymer: 'BOPP',
          grade: '20 micron corona-treated off-grade',
          quantity: '60 MT available now',
          tonnageMetricTons: 60,
          packaging: 'Pallets with stretch wrap',
          warehouseLocation: 'Rotterdam, Netherlands',
          price: '510 EUR/MT',
          priceNumeric: 510,
          currency: 'EUR',
          unit: 'MT',
          incoterms: 'EXW',
          tdsAvailable: true,
          photosAvailable: true,
          stocklistAvailable: true,
          requestedFollowUp: 'Confirm bid by Friday',
          referredDepartment: null,
          referredContactName: null,
          referredContactEmail: null,
          referredContactPhone: null,
          isOutOfOffice: false,
          isAutomatedReply: false,
          isUnsubscribeRequest: false,
          summary: 'Supplier provided a 60 MT BOPP film roll stocklist EXW Rotterdam at 510 EUR/MT with TDS and photos.',
          suggestedNextAction: 'Evaluate stocklist and submit purchasing bid before Friday.',
          evidenceQuotes: ['60 MT BOPP film rolls at 510 EUR/MT EXW Rotterdam'],
          confidence: 0.95,
        });
      },
    };
    const svc = new SupplierReplyService(db1, mockClaude);
    const atts = sanitizeAttachmentMetadata([
      { filename: '../stocklist_q4.xlsx', contentType: 'application/vnd.ms-excel', size: 15000, url: 'https://files.example/s.xlsx' },
      { filename: 'invoice.exe', contentType: 'application/x-msdownload', size: 999, url: 'https://bad.example/a.exe' },
    ]);
    assert.strictEqual(atts[0].filename, '_stocklist_q4.xlsx');
    assert.strictEqual(atts[0].isDocument, true);
    assert.strictEqual(atts[1].blockedUnsafeType, true);
    assert.strictEqual(atts[1].storageRef, null, 'Unsafe executable attachment must have null storageRef');

    const analysis = await svc.analyzeSupplierReply(
      {
        provider: 'resend',
        providerMessageId: 'inb_claude_1',
        fromEmail: 'supplier@rotterdamfilms.nl',
        toEmail: 'sourcing@rmgroup.be',
        subject: 'Stocklist BOPP 60 MT',
        textBody: 'Attached is our 60 MT BOPP film rolls stocklist at 510 EUR/MT EXW Rotterdam with TDS and warehouse photos.',
      },
      atts
    );
    assert.strictEqual(analysis.analysisSource, 'claude_live');
    assert.strictEqual(analysis.classification, 'STOCKLIST_PROVIDED');
    assert.strictEqual(analysis.polymer, 'BOPP');
    assert.strictEqual(analysis.tonnageMetricTons, 60);
    assert.strictEqual(analysis.priceNumeric, 510);
    assert.strictEqual(analysis.incoterms, 'EXW');
    assert.strictEqual(analysis.tdsAvailable, true);
  });

  // Case 7: Automated replies and Out-of-Office messages are identified
  await testCase(7, 'Out-of-Office and Automated Replies are accurately classified without false interest', async () => {
    const ooo = deterministicAnalyzeSupplierReply(
      {
        provider: 'resend',
        providerMessageId: 'ooo_1',
        fromEmail: 'jan@poly.be',
        toEmail: 'sourcing@rmgroup.be',
        subject: 'Automatic reply: Material Sourcing Inquiry — RM Group',
        textBody: 'I am currently out of the office on annual leave until Monday.',
        headers: { 'Auto-Submitted': 'auto-replied' },
      },
      []
    );
    assert.strictEqual(ooo.classification, 'OUT_OF_OFFICE');
    assert.strictEqual(ooo.isOutOfOffice, true);

    const auto = deterministicAnalyzeSupplierReply(
      {
        provider: 'resend',
        providerMessageId: 'auto_1',
        fromEmail: 'no-reply@ticketing.de',
        toEmail: 'sourcing@rmgroup.be',
        subject: 'Ticket #4412 received',
        textBody: 'This is an automated message. Do not reply to this email.',
      },
      []
    );
    assert.strictEqual(auto.classification, 'AUTOMATED_REPLY');
    assert.strictEqual(auto.isAutomatedReply, true);
  });

  // Case 8: Opportunity score uses verified & AI evidence accurately (reaches HIGH_PRIORITY)
  await testCase(8, 'Opportunity score awards 100-point evidence score cleanly without fabrication', async () => {
    const strong = calculateMaterialOpportunityScore(
      {
        lead: { id: LEAD_A, name: 'Pieter', email: 'pieter@antwerpfilm.be', phone: '+3234556677', product: 'BOPP metallized film rolls' },
        verifiedFields: { contactVerified: true },
        callAnalyses: [
          {
            materialCategory: 'Plastic Film Rolls',
            materialType: 'BOPP film rolls',
            polymer: 'BOPP',
            grade: '20 micron',
            quantity: '50 MT / month',
            packaging: 'Pallets',
            tdsAvailable: true,
            photosAvailable: true,
            price: '480 EUR/MT',
            priceTerms: 'EXW',
            supplyType: 'regular_supply',
            expectedAvailability: 'Immediate',
            location: 'Antwerp, Belgium',
            decisionMaker: true,
          },
        ],
        supplierReplies: [
          {
            classification: 'STOCKLIST_PROVIDED',
            polymer: 'BOPP',
            tonnageMetricTons: 50,
            price: '480 EUR/MT',
            incoterms: 'EXW',
            tdsAvailable: true,
            photosAvailable: true,
            stocklistAvailable: true,
            attachmentsCount: 2,
          },
        ],
      },
      DEFAULT_OPPORTUNITY_WEIGHTS
    );
    assert.ok(strong.totalScore >= 85, `Expected HIGH_PRIORITY >=85, got ${strong.totalScore}`);
    assert.strictEqual(strong.category, 'HIGH_PRIORITY');
    assert.strictEqual(strong.evidenceSummary.length > 0, true);
  });

  // Case 9: Missing information does not inflate the score
  await testCase(9, 'Missing information awards zero points and never inflates opportunity score', async () => {
    const empty = calculateMaterialOpportunityScore({
      lead: { id: LEAD_B, name: 'Unknown Contact', email: null, phone: null, product: null },
      callAnalyses: [],
      supplierReplies: [
        { classification: 'OUT_OF_OFFICE', availableMaterial: null },
      ],
    });
    assert.strictEqual(empty.totalScore, 0);
    assert.strictEqual(empty.category, 'LOW_INFORMATION');
    assert.ok(empty.missingInformation.length >= 5);
  });

  // Case 10: Score changes are historically recorded (snapshots preserved)
  const scorer = new MaterialOpportunityScoringService(db1);
  await testCase(10, 'Opportunity score recalculations preserve historical snapshots', async () => {
    const first = await scorer.recalculateAndPersistForLead({
      organizationId: ORG,
      leadId: LEAD_A,
      campaignId: CAMP_1,
      triggerSource: 'call_analysis',
    });
    const second = await scorer.recalculateAndPersistForLead({
      organizationId: ORG,
      leadId: LEAD_A,
      campaignId: CAMP_1,
      triggerSource: 'manual_recalculate',
    });
    assert.ok(first.snapshotId && second.snapshotId);
    const { current, history } = await scorer.getLeadScoreAndHistory(ORG, LEAD_A);
    assert.ok(history.length >= 2, 'Historical snapshots must be preserved');
    assert.strictEqual(current.id, second.snapshotId);
    const currentSnapshots = history.filter((h) => h.is_current);
    assert.strictEqual(currentSnapshots.length, 1, 'Exactly one snapshot must be current');
  });

  // Case 11: Manual score override is audited with mandatory reason
  await testCase(11, 'Manual score override requires documented reason and logs audit trail', async () => {
    await assert.rejects(
      () => scorer.applyManualOverride({ organizationId: ORG, leadId: LEAD_A, newScore: 92, reason: 'ok', actorId: ORG }),
      /at least 5 characters/
    );
    const overridden = await scorer.applyManualOverride({
      organizationId: ORG,
      leadId: LEAD_A,
      newScore: 92,
      reason: 'Confirmed 80 MT container availability directly with Antwerp plant director',
      actorId: ORG,
    });
    assert.strictEqual(overridden.totalScore, 92);
    assert.strictEqual(overridden.category, 'HIGH_PRIORITY');
    const audit = db1.tables.audit_logs.find((a) => a.action === 'lead.opportunity_score_overridden');
    assert.ok(audit, 'Override must be written to audit_logs');
    assert.strictEqual(audit.metadata.new_score, 92);
  });

  // Case 12: Campaign metrics use persisted records & zero-denominator safe percentages
  await testCase(12, 'Campaign metrics handle zero denominators safely without fabricated percentages', async () => {
    assert.strictEqual(safePercentRate(5, 0), null);
    assert.strictEqual(safePercentRate(0, 0), null);
    assert.strictEqual(safePercentRate(3, 10), 30);

    const emptyReport = buildCampaignIntelligenceReport({
      campaigns: [{ id: CAMP_1, name: 'Empty Campaign', status: 'draft' }],
      enrollments: [],
      leads: [],
      calls: [],
      outcomes: [],
      emails: [],
      replies: [],
      scores: [],
    });
    assert.strictEqual(emptyReport.campaigns[0].answerRate, null);
    assert.strictEqual(emptyReport.campaigns[0].qualificationRate, null);
    assert.strictEqual(emptyReport.campaigns[0].supplierResponseRate, null);
    assert.strictEqual(emptyReport.campaigns[0].emailDeliveryRate, null);
  });

  // Case 13 & 14: Repeated calls and repeated webhooks do NOT inflate unique-lead or unique-reply counts
  const richDataset = {
    campaigns: [
      { id: CAMP_1, name: 'Benelux BOPP Sourcing', status: 'running', created_at: '2026-12-01T10:00:00Z' },
      { id: CAMP_2, name: 'Germany PE Outreach', status: 'completed', created_at: '2026-11-10T10:00:00Z' },
    ],
    enrollments: [
      { campaign_id: CAMP_1, lead_id: LEAD_A },
      { campaign_id: CAMP_1, lead_id: LEAD_B },
    ],
    leads: [
      { id: LEAD_A, name: 'Pieter', company: 'Antwerp Film', product: 'BOPP', status: 'COMMERCIAL_DISCUSSION', city: 'Antwerp, Belgium' },
      { id: LEAD_B, name: 'Klaus', company: 'Rhein Plastics', product: 'HDPE', status: 'CONTACTED', city: 'Cologne, Germany' },
    ],
    calls: [
      // 3 repeated calls to the SAME lead (LEAD_A)
      { id: 'c1', campaign_id: CAMP_1, lead_id: LEAD_A, status: 'no_answer', duration_seconds: 0, created_at: '2026-12-02T10:00:00Z' },
      { id: 'c2', campaign_id: CAMP_1, lead_id: LEAD_A, status: 'completed', duration_seconds: 90, created_at: '2026-12-03T10:00:00Z' },
      { id: 'c3', campaign_id: CAMP_1, lead_id: LEAD_A, status: 'completed', duration_seconds: 120, created_at: '2026-12-04T10:00:00Z' },
      // 1 call to LEAD_B
      { id: 'c4', campaign_id: CAMP_1, lead_id: LEAD_B, status: 'no_answer', duration_seconds: 0, created_at: '2026-12-05T10:00:00Z' },
    ],
    outcomes: [
      { call_session_id: 'c1', disposition: 'NO_ANSWER' },
      { call_session_id: 'c2', disposition: 'QUALIFIED' },
      { call_session_id: 'c3', disposition: 'QUALIFIED' },
      { call_session_id: 'c4', disposition: 'NO_ANSWER' },
    ],
    emails: [
      { id: 'em1', campaign_id: CAMP_1, lead_id: LEAD_A, status: 'delivered', created_at: '2026-12-02T11:00:00Z' },
      { id: 'em2', campaign_id: CAMP_1, lead_id: LEAD_B, status: 'delivered', created_at: '2026-12-05T11:00:00Z' },
    ],
    replies: [
      // Duplicate webhook delivery for SAME provider_message_id!
      {
        id: 'rep1',
        provider_message_id: 'pm_dup_100',
        campaign_id: CAMP_1,
        lead_id: LEAD_A,
        classification: 'STOCKLIST_PROVIDED',
        extracted_material: { polymer: 'BOPP', tonnage_metric_tons: 45, price_numeric: 500, currency: 'EUR', unit: 'MT', incoterms: 'EXW', tds_available: true },
        received_at: '2026-12-03T12:00:00Z',
      },
      {
        id: 'rep1_dup',
        provider_message_id: 'pm_dup_100',
        campaign_id: CAMP_1,
        lead_id: LEAD_A,
        classification: 'STOCKLIST_PROVIDED',
        extracted_material: { polymer: 'BOPP', tonnage_metric_tons: 45, price_numeric: 500, currency: 'EUR', unit: 'MT', incoterms: 'EXW', tds_available: true },
        received_at: '2026-12-03T12:00:00Z',
      },
      // Automated OOO should NOT inflate substantive supplier replies
      {
        id: 'rep2_ooo',
        provider_message_id: 'pm_ooo_200',
        campaign_id: CAMP_1,
        lead_id: LEAD_B,
        classification: 'OUT_OF_OFFICE',
        extracted_material: {},
        received_at: '2026-12-05T12:00:00Z',
      },
    ],
    scores: [
      { lead_id: LEAD_A, campaign_id: CAMP_1, total_score: 91, category: 'HIGH_PRIORITY', is_current: true, missing_information: ['Technical Data Sheet (TDS) availability not confirmed.'] },
    ],
  };

  await testCase(13, 'Repeated calls to same lead do NOT inflate unique-lead or qualified counts', async () => {
    const report = buildCampaignIntelligenceReport(richDataset);
    const c1 = report.campaigns.find((c) => c.campaignId === CAMP_1);
    assert.strictEqual(c1.callsAttempted, 4);
    assert.strictEqual(c1.uniqueLeadsContacted, 2, '3 calls to Lead A + 1 to Lead B = 2 unique leads contacted');
    assert.strictEqual(c1.qualifiedSuppliers, 1, '2 qualified calls on Lead A = 1 unique qualified supplier');
  });

  await testCase(14, 'Repeated webhooks and OOO replies do NOT inflate email-response counts', async () => {
    const report = buildCampaignIntelligenceReport(richDataset);
    const c1 = report.campaigns.find((c) => c.campaignId === CAMP_1);
    assert.strictEqual(c1.uniqueSupplierReplies, 1, 'Duplicate provider_message_id + OOO must result in 1 substantive reply');
    assert.strictEqual(c1.stocklistsReceived, 1);
    assert.strictEqual(c1.supplierResponseRate, 50, '1 unique reply / 2 delivered emails = 50%');
  });

  // Case 15: Currency, unit, and Incoterms differences are NEVER mixed in average prices
  await testCase(15, 'Price comparability guard strictly separates EUR/MT EXW vs USD/MT FOB vs EUR/kg EXW', async () => {
    const { comparablePrices, nonComparableQuoteCount } = computeComparableAveragePrices([
      { priceNumeric: 500, currency: 'EUR', unit: 'MT', incoterms: 'EXW' },
      { priceNumeric: 540, currency: 'EUR', unit: 'MT', incoterms: 'EXW' },
      { priceNumeric: 620, currency: 'USD', unit: 'MT', incoterms: 'FOB' },
      { priceNumeric: 0.52, currency: 'EUR', unit: 'kg', incoterms: 'EXW' },
      { priceNumeric: 480, currency: 'EUR', unit: null, incoterms: null }, // incomplete -> nonComparable
    ]);
    assert.strictEqual(comparablePrices.length, 3, 'Must form 3 separate comparable groups');
    const eurExw = comparablePrices.find((p) => p.currency === 'EUR' && p.unit === 'MT' && p.incoterms === 'EXW');
    assert.strictEqual(eurExw.averagePrice, 520);
    assert.strictEqual(eurExw.sampleCount, 2);
    assert.strictEqual(nonComparableQuoteCount, 1);
  });

  // Case 16: Campaign comparisons apply consistent date ranges and denominators
  await testCase(16, 'Campaign comparisons filter consistently by date range across calls, emails, and replies', async () => {
    const narrowed = buildCampaignIntelligenceReport(richDataset, {
      startDate: '2026-12-04T00:00:00Z',
      endDate: '2026-12-06T00:00:00Z',
    });
    const c1 = narrowed.campaigns.find((c) => c.campaignId === CAMP_1);
    assert.strictEqual(c1.callsAttempted, 2, 'Only c3 (Dec 4) and c4 (Dec 5) fall in range');
    assert.strictEqual(c1.emailsDelivered, 1, 'Only em2 (Dec 5) falls in range');
    assert.strictEqual(c1.uniqueSupplierReplies, 0, 'rep1 (Dec 3) excluded by date range; rep2 is OOO');
  });

  // Case 17: Recommendations include concrete CRM evidence and NEVER bypass authorization/restrictions
  await testCase(17, 'Recommendations cite persisted evidence and enforce requiresAuthorization + autoExecute=false', async () => {
    const report = buildCampaignIntelligenceReport(richDataset);
    assert.ok(report.recommendations.length >= 2, 'Must generate evidence-backed recommendations');
    for (const rec of report.recommendations) {
      assert.strictEqual(rec.requiresAuthorization, true);
      assert.strictEqual(rec.autoExecute, false);
      assert.ok(Array.isArray(rec.evidence) && rec.evidence.length > 0, 'Every recommendation must cite CRM evidence');
    }
  });

  console.log('\n========================================================================');
  console.log(`RM ADDITIONAL MASTER FEATURES SUITE PASSED (${passed}/17 ACCEPTANCE CASES)`);
  console.log('========================================================================\n');
}

main().catch((err) => {
  console.error('\n[FAIL] RM Additional Master Features Suite failed:', err);
  process.exit(1);
});
