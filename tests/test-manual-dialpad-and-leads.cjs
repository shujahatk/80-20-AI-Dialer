/**
 * RM CRM — Manual Dialpad, Permanent Manual Call History, Call Outputs & Individual Lead Creation Test Suite
 * Covers ALL Section 13 mandatory test scenarios using mocked providers & isolated in-memory DB state.
 * ZERO real outbound calls and ZERO real emails are placed.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Register TS transpilation via typescript (same pattern used across existing RM test suites)
const ts = require('typescript');
const Module = require('module');
const projectRoot = path.resolve(__dirname, '..');

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith('@/')) {
    const resolved = path.join(projectRoot, request.slice(2));
    for (const ext of ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx']) {
      if (fs.existsSync(resolved + ext) && fs.statSync(resolved + ext).isFile()) {
        return resolved + ext;
      }
    }
  }
  if (request.startsWith('.') && parent && parent.filename) {
    const base = path.resolve(path.dirname(parent.filename), request);
    for (const ext of ['.ts', '.tsx', '/index.ts', '/index.tsx']) {
      if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) {
        return base + ext;
      }
    }
  }
  return origResolve.call(this, request, parent, isMain, options);
};

for (const ext of ['.ts', '.tsx']) {
  require.extensions[ext] = function (mod, filename) {
    const src = fs.readFileSync(filename, 'utf8');
    const out = ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
        esModuleInterop: true,
      },
      fileName: filename,
    });
    mod._compile(out.outputText, filename);
  };
}

// Configure isolated test environment (exercises REAL Supabase code paths with mocked Retell/Claude — ZERO real calls/emails)
process.env.RM_PROVIDER_MODE = 'live';
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://isolated-test.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test_anon.sig';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test_service_role_isolated.sig';
process.env.RETELL_CAMPAIGN_MODE = 'live';
process.env.RETELL_AGENT_ID = 'agent_test_manual_dialpad';
process.env.RETELL_PHONE_NUMBER = '+13027860788';
process.env.TWILIO_PHONE_NUMBER = '+14158901234';
process.env.NEXT_PUBLIC_DEFAULT_ORG_ID = '11111111-1111-4111-8111-111111111111';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const USER_1 = '33333333-3333-4333-8333-333333333333';
const USER_2 = '44444444-4444-4444-8444-444444444444';

function uuid() {
  return crypto.randomUUID();
}

/**
 * In-memory relational Supabase stub supporting leads, call_sessions, call_outcomes,
 * call_transcripts, call_recordings, webhook_events, audit_logs, lead_notes, profiles, campaigns.
 */
function createMemorySupabase() {
  const tables = {
    leads: [],
    call_sessions: [],
    call_outcomes: [],
    call_transcripts: [],
    call_recordings: [],
    webhook_events: [],
    audit_logs: [],
    lead_notes: [],
    lead_tags: [],
    tags: [],
    profiles: [
      { id: USER_1, display_name: 'Alice Operator', email: 'alice@rmgroup.test' },
      { id: USER_2, display_name: 'Bob Manager', email: 'bob@rmgroup.test' },
    ],
    campaigns: [
      { id: '55555555-5555-4555-8555-555555555555', organization_id: ORG_A, name: 'Q4 Polymer Outreach', status: 'running' },
    ],
    campaign_enrollments: [],
    callbacks: [],
    organization_settings: [],
    ai_agents: [],
  };

  function matchFilters(row, filters) {
    for (const f of filters) {
      const val = row[f.col];
      if (f.op === 'eq' && val !== f.val) return false;
      if (f.op === 'neq' && val === f.val) return false;
      if (f.op === 'ilike') {
        const pattern = String(f.val).replace(/%/g, '').toLowerCase();
        if (!String(val || '').toLowerCase().includes(pattern)) return false;
      }
      if (f.op === 'is') {
        if (f.val === null && val !== null && val !== undefined) return false;
        if (f.val !== null && val !== f.val) return false;
      }
      if (f.op === 'not_is') {
        if (f.val === null && (val === null || val === undefined)) return false;
      }
      if (f.op === 'in') {
        if (!Array.isArray(f.val) || !f.val.includes(val)) return false;
      }
      if (f.op === 'gte' && String(val || '') < String(f.val)) return false;
      if (f.op === 'lte' && String(val || '') > String(f.val)) return false;
      if (f.op === 'or') {
        const parts = String(f.val).split(',');
        const ok = parts.some((part) => {
          const [c, op2, ...rest] = part.split('.');
          const v2 = rest.join('.');
          if (op2 === 'ilike') {
            return String(row[c] || '').toLowerCase().includes(v2.replace(/%/g, '').toLowerCase());
          }
          if (op2 === 'eq') return String(row[c]) === v2;
          if (op2 === 'is' && v2 === 'null') return row[c] === null || row[c] === undefined;
          return false;
        });
        if (!ok) return false;
      }
    }
    return true;
  }

  function makeBuilder(tableName) {
    const state = {
      table: tableName,
      action: 'select',
      payload: null,
      filters: [],
      orderBy: null,
      limitNum: null,
      rangeSpec: null,
      singleMode: null,
    };

    const builder = {
      select() {
        return builder;
      },
      insert(payload) {
        state.action = 'insert';
        state.payload = payload;
        return builder;
      },
      update(payload) {
        state.action = 'update';
        state.payload = payload;
        return builder;
      },
      delete() {
        state.action = 'delete';
        return builder;
      },
      eq(col, val) {
        state.filters.push({ op: 'eq', col, val });
        return builder;
      },
      neq(col, val) {
        state.filters.push({ op: 'neq', col, val });
        return builder;
      },
      ilike(col, val) {
        state.filters.push({ op: 'ilike', col, val });
        return builder;
      },
      is(col, val) {
        state.filters.push({ op: 'is', col, val });
        return builder;
      },
      not(col, op, val) {
        if (op === 'is') state.filters.push({ op: 'not_is', col, val });
        return builder;
      },
      in(col, val) {
        state.filters.push({ op: 'in', col, val });
        return builder;
      },
      gte(col, val) {
        state.filters.push({ op: 'gte', col, val });
        return builder;
      },
      lte(col, val) {
        state.filters.push({ op: 'lte', col, val });
        return builder;
      },
      or(expr) {
        state.filters.push({ op: 'or', col: '', val: expr });
        return builder;
      },
      order(col, opts = {}) {
        state.orderBy = { col, ascending: opts.ascending !== false };
        return builder;
      },
      limit(n) {
        state.limitNum = n;
        return builder;
      },
      range(from, to) {
        state.rangeSpec = [from, to];
        return builder;
      },
      single() {
        state.singleMode = 'single';
        return builder;
      },
      maybeSingle() {
        state.singleMode = 'maybeSingle';
        return builder;
      },
      then(resolve, reject) {
        try {
          const rows = tables[state.table] || (tables[state.table] = []);
          const now = new Date().toISOString();

          if (state.action === 'insert') {
            const items = Array.isArray(state.payload) ? state.payload : [state.payload];
            const inserted = items.map((item) => {
              const rec = {
                id: item.id || uuid(),
                created_at: item.created_at || now,
                updated_at: item.updated_at || now,
                ...item,
              };
              if (state.table === 'leads') {
                rec.deleted_at = rec.deleted_at ?? null;
                rec.do_not_call = Boolean(rec.do_not_call);
                rec.email = rec.email ?? '';
                if (rec.email) {
                  const dup = rows.find(
                    (r) => !r.deleted_at && r.organization_id === rec.organization_id && String(r.email || '').toLowerCase() === String(rec.email).toLowerCase()
                  );
                  if (dup) {
                    const err = new Error('duplicate key value violates unique constraint "leads_org_email_active"');
                    err.code = '23505';
                    throw err;
                  }
                }
              }
              if (state.table === 'call_transcripts') {
                const dupT = rows.find((r) => r.call_session_id === rec.call_session_id);
                if (dupT) {
                  const err = new Error('duplicate key value violates unique constraint "call_transcripts_call_session_id_key"');
                  err.code = '23505';
                  throw err;
                }
              }
              rows.push(rec);
              return rec;
            });
            const out = state.singleMode ? inserted[0] : inserted;
            return resolve({ data: out, error: null });
          }

          if (state.action === 'update') {
            const matched = rows.filter((r) => matchFilters(r, state.filters));
            for (const m of matched) {
              Object.assign(m, state.payload, { updated_at: now });
            }
            const out = state.singleMode ? matched[0] || null : matched;
            return resolve({ data: out, error: null });
          }

          let result = rows.filter((r) => matchFilters(r, state.filters));
          const total = result.length;

          if (state.orderBy) {
            const { col, ascending } = state.orderBy;
            result = [...result].sort((a, b) => {
              const av = String(a[col] || '');
              const bv = String(b[col] || '');
              return ascending ? av.localeCompare(bv) : bv.localeCompare(av);
            });
          }

          if (state.rangeSpec) {
            result = result.slice(state.rangeSpec[0], state.rangeSpec[1] + 1);
          } else if (state.limitNum !== null) {
            result = result.slice(0, state.limitNum);
          }

          if (state.singleMode === 'single' || state.singleMode === 'maybeSingle') {
            return resolve({ data: result[0] || null, error: null });
          }
          return resolve({ data: result, count: total, error: null });
        } catch (err) {
          return resolve({ data: null, error: err });
        }
      },
    };
    return builder;
  }

  return {
    tables,
    from: (t) => makeBuilder(t),
    rpc: async () => ({ data: null, error: { message: 'stubbed_rpc' } }),
  };
}

async function runTests() {
  const { normalizePhone } = require('@/lib/telephony/phone');
  const { resolveAuthorizedCallerId, getAuthorizedCallerIds } = require('@/lib/telephony/caller-ids');
  const { LeadsService, DuplicateLeadError } = require('@/services/leads/leads.service');
  const { CallsService } = require('@/services/calls/calls.service');
  const { CallsRepository } = require('@/repositories/calls.repository');
  const { retellCallService } = require('@/services/retell/RetellCallService');
  const { RetellWebhookService } = require('@/services/retell/RetellWebhookService');
  const { claudeCrmIntelligenceService } = require('@/services/ai/claude-crm-intelligence.service');
  const { retellEventToNormalizedType } = require('@/services/retell/retell-events');
  const { isValidUuid } = require('@/lib/validation/uuid');

  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`  [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`  [FAIL] ${name}`);
      console.error(`         ${err.stack || err.message}`);
      failed++;
    }
  }

  console.log('=== RM CRM: Manual Dialpad, Permanent Call History, Call Outputs & Individual Leads Suite ===\n');

  // Mock Retell outbound call dispatch (ZERO real calls!)
  let mockDispatchMode = 'success';
  let dispatchCounter = 0;
  const dispatchCalls = [];
  retellCallService.startOutboundCall = async (req) => {
    dispatchCounter++;
    dispatchCalls.push(req);
    if (mockDispatchMode === 'fail') {
      return { success: false, error: 'Simulated Retell carrier failure (503)' };
    }
    return {
      success: true,
      providerCallId: `retell_mock_${dispatchCounter}_${Date.now()}`,
      status: 'registered',
    };
  };

  // Mock Claude intelligence service for deterministic test assertions (ZERO external API/email calls)
  let mockClaudeShouldFail = false;
  claudeCrmIntelligenceService.analyzeCompletedCall = async (ctx) => {
    if (mockClaudeShouldFail) {
      throw new Error('Simulated Anthropic API timeout');
    }
    return {
      claudeAnalysis: {
        qualificationStatus: 'QUALIFIED',
        recommendedPipelineStage: 'TECHNICAL_EVALUATION',
        callSummary: 'Supplier confirmed 40 MT/month PP regrind EXW Rotterdam with TDS available.',
        commercialSummary: '40 MT/month natural PP regrind available EXW Rotterdam.',
        qualificationReasoning: 'Decision maker confirmed tonnage, polymer, location, and TDS.',
        contactName: 'Henrik Lindqvist',
        companyName: 'Nordic Regrind AB',
        jobTitle: 'Operations Director',
        department: 'Recycling Operations',
        email: 'henrik.alt@nordicregrind.se',
        phoneNumber: '+46701234567',
        materialCategory: 'PP',
        materialOrProduct: 'PP Regrind',
        polymer: 'PP',
        materialGrade: 'Natural Homopolymer',
        estimatedVolume: '40 MT/month',
        packaging: 'Big Bags',
        location: 'Rotterdam, NL',
        price: 'EUR 720/MT',
        priceTerms: 'EXW',
        tdsAvailable: true,
        photosAvailable: true,
        callbackRequested: false,
        callbackDateTime: null,
        interestLevel: 'high',
        nextSteps: 'Send technical specification checklist and request sample.',
        nextAction: 'Send technical specification checklist',
        requirements: ['TDS', '25kg sample'],
        objections: [],
        dncRequested: false,
        technicalStatus: 'CONNECTED',
        decisionMakerIdentified: true,
        confidence: 0.94,
        desiredOutcomeAchieved: true,
        evidenceQuotes: ['We have 40 tons per month of natural PP regrind in big bags.'],
        modelUsed: 'claude-sonnet-4-6',
        analysisSource: 'claude_live',
        toStructuredCommercialFacts: () => ({ polymer: 'PP', volume: '40 MT/month', confidence: 0.94 }),
      },
      qualificationEval: {
        outcome: 'QUALIFIED',
        isQualified: true,
        recommendedDbStatus: 'TECHNICAL_EVALUATION',
        summary: 'Supplier confirmed 40 MT/month PP regrind EXW Rotterdam with TDS available.',
        decisionMakerInvolved: true,
        materialInterest: 'PP Regrind',
        estimatedVolume: '40 MT/month',
        materialGrade: 'Natural Homopolymer',
        purchaseIntent: 'Immediate',
        commercialRequirements: 'TDS; 25kg sample',
        customerObjections: '',
        nextSteps: 'Send technical specification checklist and request sample.',
        callbackRequested: false,
        callbackTime: null,
        disqualificationReasons: [],
        evidence: ['40 MT/month natural PP regrind'],
      },
    };
  };

  const sb = createMemorySupabase();
  const leadsService = new LeadsService(sb);
  const callsService = new CallsService(sb);
  const callsRepo = new CallsRepository(sb);
  const webhookService = new RetellWebhookService(sb);

  // =========================================================================
  // PART A: INDIVIDUAL LEAD CREATION & MANAGEMENT
  // =========================================================================
  let createdLeadFull = null;
  let createdPhoneOnlyLead = null;

  await test('1. Individual lead creation with ALL fields persists genuine UUID, E.164 phone, normalized email, materials & polymers', async () => {
    createdLeadFull = await leadsService.createLead(
      {
        firstName: 'Henrik',
        lastName: 'Lindqvist',
        companyName: 'Nordic Regrind AB',
        jobTitle: 'Operations Director',
        phone: '+46 70 123 4567',
        email: '  Henrik@NordicRegrind.SE  ',
        website: 'https://nordicregrind.se',
        city: 'Gothenburg',
        state: 'VG',
        country: 'Sweden',
        materialCategories: ['PP', 'PE'],
        polymerTypes: ['PP', 'HDPE'],
        source: 'trade_show',
        note: 'Met at K-Show plastics expo.',
      },
      ORG_A,
      USER_1
    );

    assert.ok(isValidUuid(createdLeadFull.id), 'Lead ID must be a genuine UUID');
    assert.strictEqual(createdLeadFull.email, 'henrik@nordicregrind.se');
    assert.deepStrictEqual(createdLeadFull.materialCategories, ['PP', 'PE']);
    assert.deepStrictEqual(createdLeadFull.polymerTypes, ['PP', 'HDPE']);
    assert.strictEqual(createdLeadFull.country, 'Sweden');
    assert.strictEqual(createdLeadFull.source, 'trade_show');
    assert.strictEqual(sb.tables.leads[0].phone, '+46701234567');
    assert.ok(sb.tables.audit_logs.some((a) => a.action === 'lead.created' && a.entity_id === createdLeadFull.id));
  });

  await test('2. Phone-only individual lead creation (blank email) succeeds cleanly without violating unique index', async () => {
    createdPhoneOnlyLead = await leadsService.createLead(
      {
        firstName: 'Marcus',
        lastName: 'Weber',
        companyName: 'Rhein Plastics GmbH',
        phone: '+49 8252 998877',
        email: '',
        country: 'Germany',
      },
      ORG_A,
      USER_1
    );
    assert.ok(isValidUuid(createdPhoneOnlyLead.id));
    assert.strictEqual(sb.tables.leads[1].email, '');
    assert.strictEqual(sb.tables.leads[1].phone, '+498252998877');
  });

  await test('3. Duplicate normalized email detection within org returns DuplicateLeadError (409) with existing lead', async () => {
    let caught = null;
    try {
      await leadsService.createLead(
        {
          firstName: 'Duplicate',
          lastName: 'Henrik',
          companyName: 'Other Corp',
          phone: '+14155550100',
          email: 'HENRIK@nordicregrind.se',
        },
        ORG_A,
        USER_1
      );
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof DuplicateLeadError, 'Must throw DuplicateLeadError');
    assert.strictEqual(caught.statusCode, 409);
    assert.strictEqual(caught.existingLead.id, createdLeadFull.id);
    assert.strictEqual(sb.tables.leads.length, 2, 'Must NOT silently insert duplicate lead');
  });

  await test('4. Invalid email and invalid phone are cleanly rejected', async () => {
    await assert.rejects(
      () =>
        leadsService.createLead(
          { firstName: 'Bad', lastName: 'Email', companyName: 'Test', phone: '+14155552671', email: 'not-an-email' },
          ORG_A,
          USER_1
        ),
      /Invalid email/i
    );
    await assert.rejects(
      () =>
        leadsService.createLead(
          { firstName: 'Bad', lastName: 'Phone', companyName: 'Test', phone: '12345', email: 'ok@test.com' },
          ORG_A,
          USER_1
        ),
      /Invalid phone|Ambiguous/i
    );
  });

  await test('5. Edit existing lead updates fields, logs lead.updated audit, and search finds newly created lead', async () => {
    const updated = await leadsService.updateLead(
      createdPhoneOnlyLead.id,
      { jobTitle: 'Plant Manager', city: 'Munich' },
      ORG_A,
      USER_2
    );
    assert.strictEqual(updated.title, 'Plant Manager');
    assert.strictEqual(updated.city, 'Munich');
    assert.ok(sb.tables.audit_logs.some((a) => a.action === 'lead.updated' && a.entity_id === createdPhoneOnlyLead.id));

    const found = await leadsService.getLeads(ORG_A, { search: 'Rhein Plastics' });
    assert.strictEqual(found.leads.length, 1);
    assert.strictEqual(found.leads[0].id, createdPhoneOnlyLead.id);
  });

  await test('6. Organization boundary isolation: Org B cannot read or call Org A leads', async () => {
    const crossLead = await leadsService.getLeadById(createdLeadFull.id, ORG_B);
    assert.strictEqual(crossLead, null);

    await assert.rejects(
      () =>
        callsService.initiateManualCall({
          leadId: createdLeadFull.id,
          phoneNumber: '+46701234567',
          operatorId: USER_1,
          organizationId: ORG_B,
        }),
      /not found in this organization|organization mismatch/i
    );
  });

  // =========================================================================
  // PART B: MANUAL CALLING VALIDATION, COMPLIANCE & DUPLICATE PROTECTION
  // =========================================================================
  await test('7. Phone validation: empty, invalid, formatted, and international numbers handled accurately', async () => {
    assert.strictEqual(normalizePhone('').isValid, false);
    assert.strictEqual(normalizePhone('abc-def').isValid, false);
    assert.strictEqual(normalizePhone('+1 (415) 555-2671').e164, '+14155552671');
    assert.strictEqual(normalizePhone('0044 7700 900123').e164, '+447700900123');
    assert.strictEqual(normalizePhone('+49 8252 998877').e164, '+498252998877');

    await assert.rejects(
      () => callsService.initiateManualCall({ phoneNumber: '', operatorId: USER_1, organizationId: ORG_A }),
      /required/i
    );
    await assert.rejects(
      () => callsService.initiateManualCall({ phoneNumber: 'not-a-number', operatorId: USER_1, organizationId: ORG_A }),
      /Invalid phone/i
    );
  });

  await test('8. Authorized Caller ID validation rejects spoofed/unauthorized caller IDs', async () => {
    const allowed = getAuthorizedCallerIds();
    assert.ok(allowed.some((c) => c.e164 === '+13027860788'));
    assert.strictEqual(resolveAuthorizedCallerId('+13027860788').authorized, true);
    assert.strictEqual(resolveAuthorizedCallerId('+19995550000').authorized, false);

    await assert.rejects(
      () =>
        callsService.initiateManualCall({
          phoneNumber: '+14155552671',
          callerId: '+19995550000',
          operatorId: USER_1,
          organizationId: ORG_A,
        }),
      /not an authorized outbound caller ID/i
    );
  });

  await test('9. Calling-hours restriction blocks manual calls outside permitted calling window', async () => {
    // 03:00 UTC on Sunday (day 7) is outside Mon-Fri 09:00-17:00 America/New_York
    const sundayNight = new Date('2026-12-06T03:00:00Z');
    await assert.rejects(
      () =>
        callsService.initiateManualCall({
          phoneNumber: '+14155552671',
          operatorId: USER_1,
          organizationId: ORG_A,
          enforceCallingHours: true,
          callingWindowStart: '09:00',
          callingWindowEnd: '17:00',
          callingDays: [1, 2, 3, 4, 5],
          timezone: 'America/New_York',
          referenceTime: sundayNight,
        }),
      /Calling-hours restriction/i
    );
  });

  await test('10. Org-wide DNC protection blocks manual calls even when dialing an unlinked number directly', async () => {
    const dncLead = await leadsService.createLead(
      { firstName: 'Dnc', lastName: 'Person', companyName: 'NoCall LLC', phone: '+13125559999', isDnc: true },
      ORG_A,
      USER_1
    );
    await leadsService.markDnc(dncLead.id, 'Requested opt-out', ORG_A, USER_1);

    await assert.rejects(
      () =>
        callsService.initiateManualCall({
          phoneNumber: '+1 (312) 555-9999',
          operatorId: USER_1,
          organizationId: ORG_A,
        }),
      /Do Not Call/i
    );
  });

  // =========================================================================
  // PART C: MANUAL CALL LIFECYCLE, WEBHOOKS, CLAUDE ANALYSIS & HISTORY
  // =========================================================================
  let linkedManualCall = null;
  let unlinkedManualCall = null;

  await test('11. Manual call to existing lead: valid dispatch, duplicate click idempotency, active-call guard', async () => {
    const countBefore = dispatchCounter;
    const res1 = await callsService.initiateManualCall({
      leadId: createdLeadFull.id,
      phoneNumber: '+46 (70) 123-4567',
      callerId: '+13027860788',
      idempotencyKey: 'idem_manual_lead_1',
      operatorId: USER_1,
      organizationId: ORG_A,
    });
    assert.strictEqual(dispatchCounter, countBefore + 1);
    assert.strictEqual(res1.call.call_type, 'manual_outbound');
    assert.strictEqual(res1.call.campaign_id, null);
    assert.strictEqual(res1.call.lead_id, createdLeadFull.id);
    assert.strictEqual(res1.call.to_number, '+46701234567');
    assert.strictEqual(res1.call.from_number, '+13027860788');
    assert.strictEqual(res1.call.status, 'queued');
    assert.ok(res1.retellCallId);
    linkedManualCall = res1.call;

    // Duplicate click with same idempotencyKey returns existing call without calling Retell again!
    const resDup = await callsService.initiateManualCall({
      leadId: createdLeadFull.id,
      phoneNumber: '+46701234567',
      idempotencyKey: 'idem_manual_lead_1',
      operatorId: USER_1,
      organizationId: ORG_A,
    });
    assert.strictEqual(dispatchCounter, countBefore + 1, 'Idempotency key MUST prevent duplicate Retell call');
    assert.strictEqual(resDup.deduplicated, true);
    assert.strictEqual(resDup.call.id, linkedManualCall.id);

    // Concurrent new call to same lead without idempotency key blocked with 409!
    await assert.rejects(
      () =>
        callsService.initiateManualCall({
          leadId: createdLeadFull.id,
          phoneNumber: '+46701234567',
          idempotencyKey: 'idem_manual_lead_second',
          operatorId: USER_1,
          organizationId: ORG_A,
        }),
      /active call is already in progress/i
    );
  });

  await test('12. Call lifecycle: RINGING -> CONNECTED (timer starts on answer) -> COMPLETED, webhook retry & out-of-order protection', async () => {
    assert.strictEqual(retellEventToNormalizedType('call_started'), 'call_ringing');
    assert.strictEqual(retellEventToNormalizedType('call_connected'), 'call_connected');

    const ringTs = Date.now() - 120000;
    const endTs = ringTs + 95000;

    // 1. call_started -> RINGING (connected_at MUST stay null!)
    await webhookService.processWebhook({
      event: 'call_started',
      call: {
        call_id: linkedManualCall.retell_call_id,
        call_status: 'registered',
        start_timestamp: ringTs,
        metadata: { rmCallId: linkedManualCall.id, organizationId: ORG_A, leadId: createdLeadFull.id },
      },
    });
    let row = await callsRepo.getById(linkedManualCall.id, ORG_A);
    assert.strictEqual(row.status, 'ringing');
    assert.ok(row.ringing_started_at);
    assert.strictEqual(row.connected_at, null, 'Timer MUST NOT start while ringing');

    // 2. call_connected -> CONNECTED (connected_at set + ringing_duration_seconds computed)
    await webhookService.processWebhook({
      event: 'call_connected',
      call: {
        call_id: linkedManualCall.retell_call_id,
        call_status: 'ongoing',
        start_timestamp: ringTs,
        metadata: { rmCallId: linkedManualCall.id, organizationId: ORG_A, leadId: createdLeadFull.id },
      },
    });
    row = await callsRepo.getById(linkedManualCall.id, ORG_A);
    assert.strictEqual(row.status, 'in_progress');
    assert.ok(row.connected_at, 'connected_at MUST be set on call_connected');
    assert.ok(typeof row.ringing_duration_seconds === 'number' && row.ringing_duration_seconds >= 0);

    // 3. Delayed / out-of-order call_started must NOT regress connected status back to ringing!
    await webhookService.processWebhook({
      event: 'call_started',
      call: {
        call_id: linkedManualCall.retell_call_id,
        call_status: 'registered',
        start_timestamp: ringTs + 1000,
        metadata: { rmCallId: linkedManualCall.id, organizationId: ORG_A, leadId: createdLeadFull.id },
      },
    });
    row = await callsRepo.getById(linkedManualCall.id, ORG_A);
    assert.strictEqual(row.status, 'in_progress', 'Out-of-order call_started must NOT regress status');

    // 4. call_ended + call_analyzed (deferred mode verifies fast ack + async execution)
    const analyzedPayload = {
      event: 'call_analyzed',
      call: {
        call_id: linkedManualCall.retell_call_id,
        call_status: 'ended',
        disconnection_reason: 'user_hangup',
        start_timestamp: ringTs,
        end_timestamp: endTs,
        duration_ms: 82000,
        recording_url: 'https://recordings.retell.test/manual_1.mp3',
        transcript: 'Agent: Hello Henrik.\nProspect: We have 40 tons per month of natural PP regrind EXW Rotterdam.',
        call_analysis: { call_summary: 'Qualified PP regrind supplier' },
        metadata: { rmCallId: linkedManualCall.id, organizationId: ORG_A, leadId: createdLeadFull.id },
      },
    };

    const resDefer = await webhookService.processWebhook(analyzedPayload, undefined, undefined, { deferAnalysis: true });
    assert.strictEqual(resDefer.success, true);
    assert.strictEqual(typeof resDefer.deferredAnalysis, 'function', 'Deferred analysis task must be returned');

    // Duplicate webhook retry MUST be deduplicated cleanly!
    const resRetry = await webhookService.processWebhook(analyzedPayload, undefined, undefined, { deferAnalysis: true });
    assert.strictEqual(resRetry.isDuplicate, true);

    // Execute deferred Claude analysis task
    await resDefer.deferredAnalysis();

    const details = await callsRepo.getCallDetails(linkedManualCall.id, ORG_A);
    assert.strictEqual(details.status, 'completed');
    assert.strictEqual(details.duration_seconds, 82);
    assert.strictEqual(details.recording_url, 'https://recordings.retell.test/manual_1.mp3');
    assert.ok(details.transcript.includes('40 tons per month'));
    assert.strictEqual(details.ai_analysis_status, 'completed');
    assert.strictEqual(details.outcome, 'QUALIFIED');
    assert.strictEqual(details.extracted_data.polymer, 'PP');

    // Verify NON-OVERWRITE INVARIANT: original imported email 'henrik@nordicregrind.se' MUST be preserved (NOT overwritten by henrik.alt@nordicregrind.se)!
    const refreshedLead = await leadsService.getLeadById(createdLeadFull.id, ORG_A);
    assert.strictEqual(refreshedLead.email, 'henrik@nordicregrind.se', 'Existing imported email must NOT be overwritten');
    assert.strictEqual(refreshedLead.status, 'qualified', 'Lead pipeline must advance automatically to qualified');
  });

  await test('13. Unlinked direct dial (unsaved number): saves nullable lead_id (NO fabricated lead!), records NO_ANSWER, BUSY, FAILED permanently', async () => {
    const leadsBefore = sb.tables.leads.length;

    // 13a. Unlinked call -> NO_ANSWER
    const resNoAns = await callsService.initiateManualCall({
      phoneNumber: '+44 7700 900123',
      operatorId: USER_2,
      organizationId: ORG_A,
    });
    assert.strictEqual(resNoAns.call.lead_id, null, 'Unlinked dial MUST keep lead_id = null');
    assert.strictEqual(sb.tables.leads.length, leadsBefore, 'MUST NOT auto-fabricate a Direct Dial lead');
    unlinkedManualCall = resNoAns.call;

    await webhookService.processWebhook({
      event: 'call_ended',
      call: {
        call_id: resNoAns.retellCallId,
        call_status: 'not_connected',
        disconnection_reason: 'dial_no_answer',
        duration_ms: 0,
        metadata: { rmCallId: resNoAns.call.id, organizationId: ORG_A },
      },
    });
    const noAnsDetails = await callsRepo.getCallDetails(resNoAns.call.id, ORG_A);
    assert.strictEqual(noAnsDetails.status, 'no_answer');
    assert.strictEqual(noAnsDetails.duration_seconds, 0);
    assert.strictEqual(noAnsDetails.outcome, 'NO_ANSWER');

    // 13b. Unlinked call -> BUSY
    const resBusy = await callsService.initiateManualCall({
      phoneNumber: '+447700900456',
      operatorId: USER_1,
      organizationId: ORG_A,
    });
    await webhookService.processWebhook({
      event: 'call_ended',
      call: {
        call_id: resBusy.retellCallId,
        call_status: 'not_connected',
        disconnection_reason: 'dial_busy',
        duration_ms: 0,
        metadata: { rmCallId: resBusy.call.id, organizationId: ORG_A },
      },
    });
    const busyDetails = await callsRepo.getCallDetails(resBusy.call.id, ORG_A);
    assert.strictEqual(busyDetails.status, 'busy');
    assert.strictEqual(busyDetails.outcome, 'BUSY');

    // 13c. Provider failure -> permanently saved as FAILED / FAILED_CALL
    mockDispatchMode = 'fail';
    await assert.rejects(
      () =>
        callsService.initiateManualCall({
          phoneNumber: '+447700900789',
          operatorId: USER_1,
          organizationId: ORG_A,
        }),
      /Simulated Retell carrier failure/
    );
    mockDispatchMode = 'success';

    const failedRow = sb.tables.call_sessions.find((c) => c.to_number === '+447700900789');
    assert.ok(failedRow, 'Failed manual call MUST be saved permanently in Supabase');
    assert.strictEqual(failedRow.status, 'failed');
    assert.strictEqual(failedRow.qualification_status, 'FAILED_CALL');
    assert.ok(failedRow.failure_reason.includes('Simulated Retell carrier failure'));
  });

  await test('14. Resilient Claude failure: transcript & recording are NEVER lost when Claude fails', async () => {
    const resFailAi = await callsService.initiateManualCall({
      phoneNumber: '+498252998877',
      leadId: createdPhoneOnlyLead.id,
      operatorId: USER_1,
      organizationId: ORG_A,
    });
    mockClaudeShouldFail = true;
    const whRes = await webhookService.processWebhook({
      event: 'call_analyzed',
      call: {
        call_id: resFailAi.retellCallId,
        call_status: 'ended',
        disconnection_reason: 'agent_hangup',
        duration_ms: 30000,
        recording_url: 'https://recordings.retell.test/resilient.mp3',
        transcript: 'Prospect: Call me back tomorrow regarding LDPE film.',
        metadata: { rmCallId: resFailAi.call.id, organizationId: ORG_A, leadId: createdPhoneOnlyLead.id },
      },
    });
    mockClaudeShouldFail = false;
    assert.strictEqual(whRes.success, false);

    const preserved = await callsRepo.getCallDetails(resFailAi.call.id, ORG_A);
    assert.strictEqual(preserved.ai_analysis_status, 'failed');
    assert.ok(preserved.ai_analysis_error.includes('Anthropic API timeout'));
    assert.strictEqual(preserved.recording_url, 'https://recordings.retell.test/resilient.mp3', 'Recording MUST be preserved');
    assert.ok(preserved.transcript.includes('LDPE film'), 'Transcript MUST be preserved');
  });

  await test('15. Manual Call History search, filters (status, outcome, user, unlinkedOnly) & campaign separation', async () => {
    // Insert a campaign call to verify strict separation
    await callsRepo.create({
      organization_id: ORG_A,
      lead_id: createdLeadFull.id,
      campaign_id: '55555555-5555-4555-8555-555555555555',
      call_type: 'campaign',
      created_by: USER_1,
      direction: 'outbound',
      from_number: '+13027860788',
      to_number: '+46701234567',
      status: 'completed',
      duration_seconds: 60,
    });

    const manualOnly = await callsService.getHydratedCalls(ORG_A, { callType: 'manual_outbound' });
    assert.strictEqual(manualOnly.calls.length, 5, 'Must return all 5 manual calls (including failed/no_answer/busy)');
    assert.ok(manualOnly.calls.every((c) => c.campaign_id === null && c.call_type === 'manual_outbound'));

    const campaignOnly = await callsService.getHydratedCalls(ORG_A, { callType: 'campaign' });
    assert.strictEqual(campaignOnly.calls.length, 1);
    assert.strictEqual(campaignOnly.calls[0].campaign_name, 'Q4 Polymer Outreach');

    const bySearchCompany = await callsService.getHydratedCalls(ORG_A, { callType: 'manual_outbound', search: 'Nordic Regrind' });
    assert.strictEqual(bySearchCompany.calls.length, 1);
    assert.strictEqual(bySearchCompany.calls[0].id, linkedManualCall.id);

    const bySearchPhone = await callsService.getHydratedCalls(ORG_A, { callType: 'manual_outbound', search: '7700900456' });
    assert.strictEqual(bySearchPhone.calls.length, 1);
    assert.strictEqual(bySearchPhone.calls[0].outcome, 'BUSY');

    const byUser2 = await callsService.getHydratedCalls(ORG_A, { callType: 'manual_outbound', userId: USER_2 });
    assert.strictEqual(byUser2.calls.length, 1);
    assert.strictEqual(byUser2.calls[0].id, unlinkedManualCall.id);

    const unlinked = await callsService.getHydratedCalls(ORG_A, { callType: 'manual_outbound', unlinkedOnly: true });
    assert.strictEqual(unlinked.calls.length, 3);
  });

  await test('16. Lead deletion with safe archive & active-call blocking', async () => {
    // Active call blocks deletion
    const activeCall = await callsService.initiateManualCall({
      leadId: createdPhoneOnlyLead.id,
      phoneNumber: '+498252998877',
      operatorId: USER_1,
      organizationId: ORG_A,
    });
    await assert.rejects(
      () => leadsService.archiveLead(createdPhoneOnlyLead.id, ORG_A, USER_1),
      /while a live call is in progress/i
    );

    // End call -> archive succeeds safely while preserving call history
    await callsRepo.update(activeCall.call.id, ORG_A, { status: 'completed', ended_at: new Date().toISOString() });
    const archived = await leadsService.archiveLead(createdPhoneOnlyLead.id, ORG_A, USER_1);
    assert.ok(archived.id === createdPhoneOnlyLead.id);
    const remainingCalls = await callsRepo.listCallsWithDetailsForLead(createdPhoneOnlyLead.id, ORG_A);
    assert.ok(remainingCalls.length >= 2, 'Call history MUST be preserved after lead deletion/archiving');
  });

  await test('17. RetellCallService accepts unlinked manual call metadata (organizationId + rmCallId, leadId: null) and rejects missing both', async () => {
    const { RetellCallService } = require('@/services/retell/RetellCallService');
    let capturedPayload = null;
    const mockProvider = {
      startOutboundCall: async (req) => {
        capturedPayload = req;
        return { success: true, provider: 'retell', providerCallId: 'retell_unlinked_ok', status: 'queued' };
      },
    };
    const svc = new RetellCallService(mockProvider);

    const okRes = await svc.startOutboundCall({
      fromNumber: '+13027860788',
      toNumber: '+923419229384',
      agentId: 'agent_test',
      metadata: {
        organizationId: ORG_A,
        leadId: null,
        rmCallId: uuid(),
        operatorId: USER_1,
        callType: 'manual_outbound',
      },
    });
    assert.strictEqual(okRes.success, true);
    assert.strictEqual(capturedPayload.metadata.leadId, null);
    assert.strictEqual(capturedPayload.metadata.callType, 'manual_outbound');
    assert.ok(capturedPayload.metadata.rmCallId);

    await assert.rejects(
      () =>
        svc.startOutboundCall({
          fromNumber: '+13027860788',
          toNumber: '+923419229384',
          metadata: { organizationId: ORG_A },
        }),
      /Metadata must include organizationId and leadId/i
    );
  });

  await test('18. UI & API route wiring integrity checks (Manual Dialpad, Call History, Create Lead from Call, Timeline, Lead Call button)', async () => {
    const dialpadSrc = fs.readFileSync(path.join(projectRoot, 'features/dialer/ManualDialpadStudio.tsx'), 'utf8');
    assert.ok(!dialpadSrc.includes('+1 (415) 890-0000'), 'Must NOT contain hardcoded fake caller IDs');
    assert.ok(dialpadSrc.includes('/api/calls/caller-ids'), 'Must load authorized caller IDs from server');
    assert.ok(dialpadSrc.includes('/api/calls/manual'), 'Must call genuine manual call API');
    assert.ok(dialpadSrc.includes('ManualCallHistoryPanel'), 'Must render dedicated Manual Call History');
    assert.ok(dialpadSrc.includes("num: '+'"), 'Keypad must include dedicated + button');
    assert.ok(dialpadSrc.includes('Clear'), 'Keypad must include Clear button');

    const historySrc = fs.readFileSync(path.join(projectRoot, 'features/dialer/ManualCallHistoryPanel.tsx'), 'utf8');
    assert.ok(historySrc.includes('Create Lead from Call'), 'Must support creating lead from unlinked call');
    assert.ok(historySrc.includes('/create-lead'), 'Must call create-lead endpoint');

    const leadsPageSrc = fs.readFileSync(path.join(projectRoot, 'app/(app)/leads/page.tsx'), 'utf8');
    assert.ok(leadsPageSrc.includes('/workstation?action=dial&leadId='), 'Lead Call button must open pre-populated Manual Dialpad');

    const workstationSrc = fs.readFileSync(path.join(projectRoot, 'app/(app)/workstation/page.tsx'), 'utf8');
    assert.ok(!workstationSrc.includes("'manual_' + Date.now()"), 'Workstation must never synthesize manual_* IDs');

    const timelineSrc = fs.readFileSync(path.join(projectRoot, 'app/api/leads/[id]/timeline/route.ts'), 'utf8');
    assert.ok(timelineSrc.includes('Lead Created') && timelineSrc.includes('Lead Edited') && timelineSrc.includes('Call Ringing') && timelineSrc.includes('Call Answered') && timelineSrc.includes('Transcript Received') && timelineSrc.includes('Recording Available') && timelineSrc.includes('Manual Note Added'));
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
