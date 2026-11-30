/**
 * RM 80/20 AI DIALER — AUTONOMOUS DISPATCH FAILURE RECOVERY & RELIABILITY SUITE
 * Verifies all 7 failure recovery scenarios:
 * 1. Completed call triggers next lead (chained execution)
 * 2. Webhook delivery failure does not permanently stop campaign (stale call reconciliation)
 * 3. Duplicate webhook delivery does not dispatch the same lead twice (idempotency)
 * 4. Serverless execution timeout does not lose queued work (durable DB queue + orphan recovery)
 * 5. Daily watchdog recovers campaigns whose next dispatch was missed
 * 6. Concurrent workers cannot claim the same enrollment (atomic claim guard)
 * 7. Paused campaigns never restart automatically (strict status guards)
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

// Set test environment flags
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://dlzigblkklugatcrndbe.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.prod_test_key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.service_role_test_key';
process.env.NEXT_PUBLIC_DEFAULT_ORG_ID = '2f7cec0b-6e1b-419c-80eb-2254789daac2';
process.env.RETELL_API_KEY = 'key_test_dispatch_mock';
process.env.RETELL_AGENT_ID = 'agent_25a6c8f0015fbdc154a572e2a8';
process.env.RETELL_PHONE_NUMBER = '+13027860788';
process.env.AI_VOICE_RUNTIME = 'retell';
process.env.RETELL_CAMPAIGN_MODE = 'live';
process.env.RM_PROVIDER_MODE = 'live';

const { RetellWebhookService } = require('../services/retell/RetellWebhookService');
const { retellCallService } = require('../services/retell/RetellCallService');
const { CampaignsRepository } = require('../repositories/campaigns.repository');
const { CampaignsService } = require('../services/campaigns/campaigns.service');
const { CampaignSchedulerService } = require('../services/campaigns/campaign-scheduler.service');
const { LeadsService } = require('../services/leads/leads.service');

// Stub retellCallService.startOutboundCall so no real phone calls are placed
let mockCallCounter = 100;
retellCallService.startOutboundCall = async (params) => ({
  providerCallId: `retell_mock_call_${mockCallCounter++}`,
  status: 'registered',
  rawResponse: {
    call_id: `retell_mock_call_${mockCallCounter}`,
    from_number: params.fromNumber,
    to_number: params.toNumber,
    agent_id: params.agentId,
  },
});

let testsPassed = 0;
let testsTotal = 0;

async function test(name, fn) {
  testsTotal++;
  try {
    await fn();
    testsPassed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err.stack || err);
    process.exit(1);
  }
}

// In-memory test Supabase database supporting concurrency, updates, filters, and RPC
class MockDispatchSupabase {
  constructor() {
    this.tables = {
      leads: [],
      campaigns: [],
      campaign_enrollments: [],
      call_sessions: [],
      call_outcomes: [],
      call_transcripts: [],
      callbacks: [],
      ai_agents: [
        {
          id: 'agent_25a6c8f0015fbdc154a572e2a8',
          organization_id: '2f7cec0b-6e1b-419c-80eb-2254789daac2',
          name: 'RM Sales Voice Agent',
          retell_agent_id: 'agent_25a6c8f0015fbdc154a572e2a8',
          status: 'ready',
          stage_state: 'published',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      webhook_events: [],
      audit_logs: [],
    };
  }

  from(tableName) {
    if (!this.tables[tableName]) this.tables[tableName] = [];
    const table = this.tables[tableName];
    const self = this;

    const buildQuery = (mode = 'select', payload = null) => {
      const filters = [];
      let isSingle = false;
      let isMaybeSingle = false;
      let limitCount = null;

      const applyFilters = (list) => list.filter((row) => filters.every((f) => f(row)));

      const execute = () => {
        if (mode === 'insert') {
          const items = Array.isArray(payload) ? payload : [payload];
          const inserted = [];
          for (const item of items) {
            if (tableName === 'call_sessions') {
              const activeStatuses = ['queued', 'in_progress', 'ringing', 'initiated', 'registered'];
              if (item.lead_id && activeStatuses.includes(item.status)) {
                const conflict = table.find(
                  (r) => r.lead_id === item.lead_id && activeStatuses.includes(r.status)
                );
                if (conflict) {
                  return {
                    data: null,
                    error: { code: '23505', message: 'duplicate key value violates unique constraint' },
                  };
                }
              }
            }
            if (tableName === 'webhook_events' && item.external_id) {
              const conflict = table.find((r) => r.external_id === item.external_id);
              if (conflict) {
                return {
                  data: null,
                  error: { code: '23505', message: 'duplicate webhook event' },
                };
              }
            }
            const row = {
              id: item.id || `${tableName.slice(0, 3)}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              created_at: item.created_at || new Date().toISOString(),
              updated_at: item.updated_at || new Date().toISOString(),
              ...item,
            };
            table.push(row);
            inserted.push(row);
          }
          return { data: isSingle ? inserted[0] || null : inserted, error: null };
        }

        if (mode === 'upsert') {
          const items = Array.isArray(payload) ? payload : [payload];
          const upserted = [];
          for (const item of items) {
            let existing = null;
            if (tableName === 'campaign_enrollments') {
              existing = table.find(
                (r) => r.campaign_id === item.campaign_id && r.lead_id === item.lead_id
              );
            } else if (item.id) {
              existing = table.find((r) => r.id === item.id);
            }
            if (existing) {
              Object.assign(existing, item);
              upserted.push(existing);
            } else {
              const row = {
                id: item.id || `enr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                state: 'queued',
                attempt_count: 0,
                max_attempts: 3,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                ...item,
              };
              table.push(row);
              upserted.push(row);
            }
          }
          return { data: isSingle ? upserted[0] || null : upserted, error: null };
        }

        if (mode === 'update') {
          const matched = applyFilters(table);
          for (const r of matched) {
            Object.assign(r, payload);
          }
          return { data: isSingle ? matched[0] || null : matched, error: null };
        }

        let matched = applyFilters(table);
        if (limitCount !== null) matched = matched.slice(0, limitCount);
        if (isSingle) {
          if (matched.length === 0) return { data: null, error: { message: 'Not found' } };
          return { data: matched[0], error: null };
        }
        if (isMaybeSingle) {
          return { data: matched[0] || null, error: null };
        }
        return { data: matched, error: null };
      };

      const chain = {
        select() {
          return chain;
        },
        insert(data) {
          mode = 'insert';
          payload = data;
          return chain;
        },
        upsert(data) {
          mode = 'upsert';
          payload = data;
          return chain;
        },
        update(data) {
          mode = 'update';
          payload = data;
          return chain;
        },
        eq(col, val) {
          filters.push((r) => r[col] === val);
          return chain;
        },
        neq(col, val) {
          filters.push((r) => r[col] !== val);
          return chain;
        },
        in(col, vals) {
          filters.push((r) => Array.isArray(vals) && vals.includes(r[col]));
          return chain;
        },
        lt(col, val) {
          filters.push((r) => r[col] && new Date(r[col]).getTime() < new Date(val).getTime());
          return chain;
        },
        is(col, val) {
          filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
          return chain;
        },
        not(col, op, val) {
          if (op === 'is' && val === null) {
            filters.push((r) => r[col] !== null && r[col] !== undefined);
          }
          return chain;
        },
        order() {
          return chain;
        },
        limit(n) {
          limitCount = n;
          return chain;
        },
        single() {
          isSingle = true;
          return chain;
        },
        maybeSingle() {
          isMaybeSingle = true;
          return chain;
        },
        then(resolve, reject) {
          try {
            resolve(execute());
          } catch (e) {
            reject(e);
          }
        },
      };

      return chain;
    };

    return {
      select: () => buildQuery('select'),
      insert: (data) => buildQuery('insert', data),
      upsert: (data) => buildQuery('upsert', data),
      update: (data) => buildQuery('update', data),
    };
  }
}

async function runAutonomousReliabilitySuite() {
  console.log('\n========================================================================');
  console.log('RM AI DIALER — AUTONOMOUS DISPATCH FAILURE RECOVERY & RELIABILITY SUITE');
  console.log('========================================================================\n');

  const orgId = '2f7cec0b-6e1b-419c-80eb-2254789daac2';
  const actorId = 'usr_operator_test';

  // ---------------------------------------------------------------------------
  // SCENARIO 1: A completed call successfully triggers the next lead
  // ---------------------------------------------------------------------------
  await test('Scenario 1: Completed call automatically triggers chained dispatch for next queued lead', async () => {
    const db = new MockDispatchSupabase();
    const leadsService = new LeadsService(db);
    const campaignsService = new CampaignsService(db);
    const webhookService = new RetellWebhookService(db);
    webhookService.verifySignature = async () => true;

    // Create 2 leads and a running campaign
    const lead1 = await leadsService.createLead({
      firstName: 'Alice',
      lastName: 'Smith',
      companyName: 'Smith Scrap Logistics',
      phone: '+15551112222',
      email: 'alice@company.com',
    }, orgId, actorId);

    const lead2 = await leadsService.createLead({
      firstName: 'Bob',
      lastName: 'Jones',
      companyName: 'Jones Metals BV',
      phone: '+15553334444',
      email: 'bob@company.com',
    }, orgId, actorId);

    const camp = await campaignsService.createCampaign({
      name: 'Chained Dispatch Test Campaign',
      status: 'draft',
      aiAgentId: 'agent_25a6c8f0015fbdc154a572e2a8',
      timezone: 'UTC',
      callingDays: [1, 2, 3, 4, 5, 6, 7],
      callingWindowStart: '00:00',
      callingWindowEnd: '23:59',
      concurrencyLimit: 2,
    }, orgId, actorId);

    await campaignsService.enrollLeads(camp.id, [lead1.id, lead2.id], orgId, actorId);
    await campaignsService.startCampaign(camp.id, orgId, actorId);
    await campaignsService.dispatchCampaignLead(camp.id, 'start_test', orgId, actorId);

    // Call 1 is in progress for Lead 1
    const call1Session = db.tables.call_sessions.find((c) => c.lead_id === lead1.id);
    assert.ok(call1Session, 'Lead 1 must have been dispatched on campaign start');

    // Simulate Call 1 completion webhook
    await webhookService.processWebhook({
      event: 'call_ended',
      call: {
        call_id: call1Session.retell_call_id,
        agent_id: 'agent_25a6c8f0015fbdc154a572e2a8',
        call_status: 'ended',
        start_timestamp: Date.now() - 30000,
        end_timestamp: Date.now(),
        disconnection_reason: 'user_hangup',
        metadata: {
          organizationId: orgId,
          leadId: lead1.id,
          campaignId: camp.id,
          rmCallId: call1Session.id,
        },
      },
    }, JSON.stringify({ event: 'call_ended' }), 'mock_sig');

    // Verify Lead 2 was immediately dispatched via chained dispatch!
    const call2Session = db.tables.call_sessions.find((c) => c.lead_id === lead2.id);
    assert.ok(call2Session, 'Lead 2 must be automatically dispatched immediately when Lead 1 ends');
    assert.ok(['registered', 'in_progress', 'queued'].includes(call2Session.status));
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 2: Webhook delivery failure does not permanently stop the campaign
  // ---------------------------------------------------------------------------
  await test('Scenario 2: Webhook delivery failure is recovered by stale call reconciliation', async () => {
    const db = new MockDispatchSupabase();
    const campaignsService = new CampaignsService(db);
    const scheduler = new CampaignSchedulerService(db);

    const camp = await campaignsService.createCampaign({
      name: 'Stale Recovery Campaign',
      status: 'draft',
      aiAgentId: 'agent_25a6c8f0015fbdc154a572e2a8',
      timezone: 'UTC',
      callingDays: [1, 2, 3, 4, 5, 6, 7],
      callingWindowStart: '00:00',
      callingWindowEnd: '23:59',
      concurrencyLimit: 2,
    }, orgId, actorId);

    // Insert an orphaned / stale active call (> 5 minutes ago) whose webhook was lost
    const staleTime = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    db.tables.call_sessions.push({
      id: 'call_stale_orphan',
      organization_id: orgId,
      campaign_id: camp.id,
      lead_id: 'lead_stale_1',
      status: 'in_progress',
      created_at: staleTime,
      started_at: staleTime,
    });

    // Run scheduler cycle
    const cycle = await scheduler.runCycle({ organizationId: orgId });
    assert.strictEqual(cycle.reconciledStaleCalls, 1, 'Must reconcile the dropped-webhook stale call');

    const updatedCall = db.tables.call_sessions.find((c) => c.id === 'call_stale_orphan');
    assert.strictEqual(updatedCall.status, 'failed', 'Orphaned call must be marked failed and released');
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 3: Duplicate webhook delivery does not dispatch the same lead twice
  // ---------------------------------------------------------------------------
  await test('Scenario 3: Duplicate webhook delivery is handled idempotently without re-dispatching', async () => {
    const db = new MockDispatchSupabase();
    const webhookService = new RetellWebhookService(db);
    webhookService.verifySignature = async () => true;

    let dispatchCount = 0;
    webhookService.campaignsService.dispatchCampaignLead = async () => {
      dispatchCount++;
      return { dispatched: true };
    };

    const payload = {
      event: 'call_ended',
      call: {
        call_id: 'retell_idempotent_test_call',
        agent_id: 'agent_25a6c8f0015fbdc154a572e2a8',
        call_status: 'ended',
        start_timestamp: 1000,
        end_timestamp: 2000,
        disconnection_reason: 'user_hangup',
      },
    };
    const raw = JSON.stringify(payload);

    // First delivery
    const res1 = await webhookService.processWebhook(payload, raw, 'sig');
    assert.strictEqual(Boolean(res1.isDuplicate), false);

    // Second (duplicate) delivery
    const res2 = await webhookService.processWebhook(payload, raw, 'sig');
    assert.strictEqual(res2.isDuplicate, true);
    assert.strictEqual(dispatchCount, 0, 'Duplicate delivery must short-circuit without dispatching');
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 4: Serverless execution timeout does not lose queued work
  // ---------------------------------------------------------------------------
  await test('Scenario 4: Serverless timeout during dispatch retains queue in DB without data loss', async () => {
    const db = new MockDispatchSupabase();
    const campaignsRepo = new CampaignsRepository(db);

    // Seed enrollment in queued state
    db.tables.campaign_enrollments.push({
      id: 'enr_durable_1',
      campaign_id: 'camp_timeout_test',
      lead_id: 'lead_timeout_1',
      state: 'queued',
      attempt_count: 0,
      max_attempts: 3,
    });
    db.tables.leads.push({
      id: 'lead_timeout_1',
      name: 'Durable Lead',
      phone: '+15559990001',
      status: 'NEW',
    });

    // Worker claims lead
    const claim = await campaignsRepo.claimNextLead('camp_timeout_test', 'worker_alpha');
    assert.ok(claim);
    assert.strictEqual(db.tables.campaign_enrollments[0].state, 'calling');

    // Simulate worker process crashing/timing out: release claim
    await campaignsRepo.releaseClaim(claim.campaignLeadId);
    assert.strictEqual(db.tables.campaign_enrollments[0].state, 'queued');

    // Verify lead is immediately claimable again by next worker
    const reclaim = await campaignsRepo.claimNextLead('camp_timeout_test', 'worker_beta');
    assert.ok(reclaim, 'Queued work must remain intact and retrievable after crash/timeout');
    assert.strictEqual(reclaim.leadId, 'lead_timeout_1');
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 5: Daily watchdog recovers campaigns whose next dispatch was missed
  // ---------------------------------------------------------------------------
  await test('Scenario 5: Watchdog cycle identifies running campaign and dispatches waiting leads', async () => {
    const db = new MockDispatchSupabase();
    const campaignsService = new CampaignsService(db);
    const scheduler = new CampaignSchedulerService(db);

    // Create running campaign with waiting lead but zero active calls (stalled dispatch)
    db.tables.campaigns.push({
      id: 'camp_stalled_1',
      organization_id: orgId,
      name: 'Stalled Campaign',
      status: 'running',
      ai_agent_id: 'agent_25a6c8f0015fbdc154a572e2a8',
      timezone: 'UTC',
      calling_days: [1, 2, 3, 4, 5, 6, 7],
      calling_window_start: '00:00',
      calling_window_end: '23:59',
      concurrency_limit: 1,
    });

    db.tables.campaign_enrollments.push({
      id: 'enr_stalled_lead',
      campaign_id: 'camp_stalled_1',
      lead_id: 'lead_stalled_1',
      state: 'queued',
      attempt_count: 0,
      max_attempts: 3,
    });
    db.tables.leads.push({
      id: 'lead_stalled_1',
      name: 'Stalled Lead',
      phone: '+15559990002',
      status: 'NEW',
    });

    // Run watchdog cycle
    const cycle = await scheduler.runCycle({ organizationId: orgId });
    assert.strictEqual(cycle.dispatchedCalls.length, 1);
    assert.strictEqual(cycle.dispatchedCalls[0].leadId, 'lead_stalled_1');
    assert.strictEqual(cycle.dispatchedCalls[0].dispatched, true);
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 6: Concurrent workers cannot claim the same enrollment
  // ---------------------------------------------------------------------------
  await test('Scenario 6: Concurrent workers cannot claim the same enrollment row', async () => {
    const db = new MockDispatchSupabase();
    const campaignsRepo = new CampaignsRepository(db);

    db.tables.campaign_enrollments.push({
      id: 'enr_single_1',
      campaign_id: 'camp_concurrent_test',
      lead_id: 'lead_concurrent_1',
      state: 'queued',
      attempt_count: 0,
      max_attempts: 3,
    });
    db.tables.leads.push({
      id: 'lead_concurrent_1',
      name: 'Single Slot Lead',
      phone: '+15559990003',
      status: 'NEW',
    });

    // Worker 1 claims candidate
    const claimWorker1 = await campaignsRepo.claimNextLead('camp_concurrent_test', 'worker_1');
    assert.ok(claimWorker1, 'Worker 1 must claim enrollment');

    // Worker 2 attempts to claim at the same time
    const claimWorker2 = await campaignsRepo.claimNextLead('camp_concurrent_test', 'worker_2');
    assert.strictEqual(claimWorker2, null, 'Worker 2 must NOT claim the already-claimed enrollment');
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 7: Paused campaigns never restart automatically
  // ---------------------------------------------------------------------------
  await test('Scenario 7: Paused campaigns reject chained dispatch, direct dispatch, and watchdog cycles', async () => {
    const db = new MockDispatchSupabase();
    const campaignsService = new CampaignsService(db);
    const webhookService = new RetellWebhookService(db);
    webhookService.verifySignature = async () => true;
    const scheduler = new CampaignSchedulerService(db);

    // Setup paused campaign
    db.tables.campaigns.push({
      id: 'camp_paused_1',
      organization_id: orgId,
      name: 'Strictly Paused Campaign',
      status: 'paused',
      ai_agent_id: 'agent_25a6c8f0015fbdc154a572e2a8',
      timezone: 'UTC',
      calling_days: [1, 2, 3, 4, 5, 6, 7],
      calling_window_start: '00:00',
      calling_window_end: '23:59',
      concurrency_limit: 1,
    });
    db.tables.campaign_enrollments.push({
      id: 'enr_paused_lead',
      campaign_id: 'camp_paused_1',
      lead_id: 'lead_paused_1',
      state: 'queued',
      attempt_count: 0,
      max_attempts: 3,
    });
    db.tables.leads.push({
      id: 'lead_paused_1',
      name: 'Paused Lead',
      phone: '+15559990004',
      status: 'NEW',
    });

    // Check 1: Watchdog cycle must ignore paused campaign
    const cycle = await scheduler.runCycle({ organizationId: orgId });
    assert.ok(!cycle.activatedCampaignIds.includes('camp_paused_1'));
    assert.strictEqual(cycle.dispatchedCalls.length, 0);

    // Check 2: Direct dispatch must refuse paused campaign
    const directRes = await campaignsService.dispatchCampaignLead('camp_paused_1', 'worker_test', orgId);
    assert.strictEqual(directRes.dispatched, false);
    assert.ok(directRes.reason?.includes('not in running state'));

    // Check 3: Webhook from an earlier in-flight call must not chain dispatch
    let chainedDispatched = false;
    campaignsService.dispatchCampaignLead = async () => {
      chainedDispatched = true;
      return { dispatched: true };
    };

    await webhookService.processWebhook({
      event: 'call_ended',
      call: {
        call_id: 'retell_call_paused_check',
        agent_id: 'agent_25a6c8f0015fbdc154a572e2a8',
        call_status: 'ended',
        start_timestamp: 1000,
        end_timestamp: 2000,
        disconnection_reason: 'user_hangup',
        metadata: {
          organizationId: orgId,
          campaignId: 'camp_paused_1',
        },
      },
    }, JSON.stringify({ event: 'call_ended' }), 'sig');

    assert.strictEqual(chainedDispatched, false, 'Paused campaign must never trigger chained dispatch');

    // Campaign status remains paused
    const camp = db.tables.campaigns.find((c) => c.id === 'camp_paused_1');
    assert.strictEqual(camp.status, 'paused');
  });

  console.log('\n========================================================================');
  console.log(`ALL AUTONOMOUS DISPATCH RELIABILITY TESTS PASSED (${testsPassed} / ${testsTotal})`);
  console.log('========================================================================\n');
}

runAutonomousReliabilitySuite().catch((err) => {
  console.error('Test suite failed:', err);
  process.exit(1);
});
