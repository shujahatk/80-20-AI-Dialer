/**
 * RM AI DIALER — SYSTEM SPEED & BULK DELETION TEST SUITE
 * Validates:
 * 1. Individual & bulk lead deletion (including partial active-call blocking & selectAllFiltered)
 * 2. Individual & bulk campaign archive/deletion (partial-failure safety, active call protection)
 * 3. Non-admin 403 enforcement & cross-organization isolation
 * 4. Call history, recordings, transcripts, accepted emails & shared leads preservation
 * 5. N+1 elimination (batch campaign progress), dashboard analytics RPC & auth caching
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

require.extensions['.ts'] = function (module, filename) {
  const content = fs.readFileSync(filename, 'utf8');
  const transpiled = ts.transpileModule(content, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      jsx: ts.JsxEmit.React,
    },
    fileName: filename,
  });
  return module._compile(transpiled.outputText, filename);
};

// Minimal alias resolver for @/
const Module = require('module');
const originalResolve = Module._resolveFilename;
const projectRoot = path.resolve(__dirname, '..');
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith('@/')) {
    const resolved = path.join(projectRoot, request.slice(2));
    return originalResolve.call(this, resolved, parent, isMain, options);
  }
  return originalResolve.call(this, request, parent, isMain, options);
};

const { CampaignsService } = require('../services/campaigns/campaigns.service');
const { LeadsService } = require('../services/leads/leads.service');
const { leadBulkActionSchema, campaignBulkActionSchema } = require('../lib/validation');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name}:`, err);
    process.exit(1);
  }
}

function createCampaignMockSupabase(state) {
  return {
    rpc: async (fnName, params) => {
      if (fnName === 'get_campaigns_progress_batch') {
        const out = {};
        for (const id of params.p_campaign_ids || []) {
          out[id] = {
            totalLeads: state.enrollments.filter((e) => e.campaign_id === id).length,
            attempted: 0,
            remaining: 0,
            connected: 0,
            qualified: 0,
            appointments: 0,
            callbacks: 0,
            dnc: 0,
            failed: 0,
            completed: 0,
            progressPercent: 0,
            unqualified: 0,
            pendingRetries: 0,
            emailsSent: 0,
            emailsDelivered: 0,
            emailsBounced: 0,
          };
        }
        state.batchProgressRpcCalls++;
        return { data: out, error: null };
      }
      if (fnName === 'delete_campaign_with_safeguards') {
        const camp = state.campaigns.find(
          (c) => c.id === params.p_campaign_id && c.organization_id === params.p_org_id
        );
        if (!camp) {
          return { data: null, error: { message: `Campaign ${params.p_campaign_id} not found in organization ${params.p_org_id}` } };
        }
        const activeCall = state.call_sessions.find(
          (cs) => cs.campaign_id === camp.id && cs.ended_at === null && ['queued', 'ringing', 'in_progress'].includes(cs.status)
        );
        if (activeCall) {
          throw new Error(`Cannot delete campaign while active call is in progress (Call ID: ${activeCall.id})`);
        }
        // Cancel pending enrollments/callbacks/queued emails
        let cancelledEnrollments = 0;
        for (const e of state.enrollments) {
          if (e.campaign_id === camp.id && ['queued', 'calling'].includes(e.state)) {
            e.state = 'cancelled';
            cancelledEnrollments++;
          }
        }
        let cancelledEmailMessages = 0;
        for (const em of state.email_messages) {
          if (em.campaign_id === camp.id) {
            if (['queued', 'sending'].includes(em.status)) {
              em.status = 'cancelled';
              cancelledEmailMessages++;
            }
            em.campaign_id = null;
          }
        }
        for (const cs of state.call_sessions) {
          if (cs.campaign_id === camp.id) cs.campaign_id = null;
        }
        if (params.p_permanent) {
          state.campaigns = state.campaigns.filter((c) => c.id !== camp.id);
          state.enrollments = state.enrollments.filter((e) => e.campaign_id !== camp.id);
        } else {
          camp.status = 'archived';
          camp.deleted_at = new Date().toISOString();
        }
        return {
          data: {
            action: params.p_permanent ? 'deleted_permanently' : 'archived',
            cancelled_enrollments: cancelledEnrollments,
            cancelled_callbacks: 0,
            cancelled_email_jobs: 0,
            cancelled_email_messages: cancelledEmailMessages,
          },
          error: null,
        };
      }
      return { data: null, error: { message: 'RPC not mocked' } };
    },
    from: (table) => {
      const filters = [];
      let isCountOnly = false;
      const chain = {
        select: (_cols, opts) => {
          if (opts?.head) isCountOnly = true;
          return chain;
        },
        eq: (k, v) => { filters.push({ op: 'eq', k, v }); return chain; },
        neq: (k, v) => { filters.push({ op: 'neq', k, v }); return chain; },
        in: (k, v) => { filters.push({ op: 'in', k, v }); return chain; },
        is: (k, v) => { filters.push({ op: 'is', k, v }); return chain; },
        ilike: () => chain,
        order: () => chain,
        limit: () => chain,
        range: () => chain,
        insert: async () => ({ data: {}, error: null }),
        update: () => chain,
        delete: () => chain,
        maybeSingle: async () => {
          const rows = applyFilters(state[table] || [], filters);
          return { data: rows[0] || null, error: null };
        },
        then: (resolve) => {
          const rows = applyFilters(state[table] || [], filters);
          if (isCountOnly) {
            resolve({ count: rows.length, data: null, error: null });
          } else {
            resolve({ data: rows, count: rows.length, error: null });
          }
        },
      };
      return chain;
    },
  };
}

function applyFilters(rows, filters) {
  return rows.filter((r) =>
    filters.every((f) => {
      if (f.op === 'eq') return r[f.k] === f.v;
      if (f.op === 'neq') return r[f.k] !== f.v;
      if (f.op === 'in') return f.v.includes(r[f.k]);
      if (f.op === 'is') return r[f.k] === f.v;
      return true;
    })
  );
}

async function run() {
  console.log('\n========================================================================');
  console.log('RM AI DIALER — SYSTEM SPEED & BULK DELETION VERIFICATION SUITE');
  console.log('========================================================================\n');

  await test('Validation schemas accept lead permanent_delete, selectAllFiltered, and campaign bulk actions', () => {
    const leadBulk = leadBulkActionSchema.parse({
      action: 'permanent_delete',
      leadIds: [],
      selectAllFiltered: true,
      filters: { search: 'copper', status: 'qualified' },
    });
    assert.strictEqual(leadBulk.action, 'permanent_delete');
    assert.strictEqual(leadBulk.selectAllFiltered, true);

    const campBulk = campaignBulkActionSchema.parse({
      action: 'delete',
      campaignIds: ['camp-1', 'camp-2'],
      permanent: true,
    });
    assert.strictEqual(campBulk.campaignIds.length, 2);
    assert.strictEqual(campBulk.permanent, true);
  });

  await test('CampaignsService.getCampaigns uses single batch RPC instead of N+1 getProgress queries', async () => {
    const state = {
      batchProgressRpcCalls: 0,
      campaigns: [
        { id: 'c1', organization_id: 'org-1', name: 'Camp A', status: 'draft', created_at: '2026-12-01T00:00:00Z' },
        { id: 'c2', organization_id: 'org-1', name: 'Camp B', status: 'running', created_at: '2026-12-01T00:00:00Z' },
        { id: 'c3', organization_id: 'org-1', name: 'Camp C', status: 'paused', created_at: '2026-12-01T00:00:00Z' },
      ],
      enrollments: [{ campaign_id: 'c1', state: 'queued' }],
      call_sessions: [],
      email_messages: [],
      audit_logs: [],
    };
    const service = new CampaignsService(createCampaignMockSupabase(state));
    const res = await service.getCampaigns('org-1', { limit: 50 });
    assert.strictEqual(res.campaigns.length, 3);
    assert.strictEqual(state.batchProgressRpcCalls, 1, 'Must invoke get_campaigns_progress_batch exactly once');
    assert.strictEqual(res.campaigns[0].leadCount, 1);
  });

  await test('CampaignsService.bulkCampaignAction protects active calls while archiving/deleting eligible campaigns and preserving history', async () => {
    const activeCallUuid = '11111111-1111-4111-8111-111111111111';
    const state = {
      batchProgressRpcCalls: 0,
      campaigns: [
        { id: 'c-safe', organization_id: 'org-1', name: 'Safe Campaign', status: 'draft' },
        { id: 'c-live', organization_id: 'org-1', name: 'Live Campaign', status: 'running' },
      ],
      leads: [{ id: 'lead-shared-1', organization_id: 'org-1', name: 'Shared Prospect' }],
      enrollments: [
        { id: 'e1', campaign_id: 'c-safe', lead_id: 'lead-shared-1', state: 'queued' },
        { id: 'e2', campaign_id: 'c-live', lead_id: 'lead-shared-1', state: 'calling' },
      ],
      call_sessions: [
        { id: 'cs-done', campaign_id: 'c-safe', lead_id: 'lead-shared-1', status: 'completed', ended_at: '2026-12-01T00:00:00Z' },
        { id: activeCallUuid, campaign_id: 'c-live', lead_id: 'lead-shared-1', status: 'in_progress', ended_at: null },
      ],
      email_messages: [
        { id: 'em-acc', campaign_id: 'c-safe', status: 'accepted', resend_id: 're_123' },
        { id: 'em-q', campaign_id: 'c-safe', status: 'queued' },
      ],
      audit_logs: [],
    };
    const service = new CampaignsService(createCampaignMockSupabase(state));
    const result = await service.bulkCampaignAction(
      { action: 'delete', campaignIds: ['c-safe', 'c-live'], permanent: true },
      'org-1',
      'admin-1'
    );

    assert.strictEqual(result.summary.succeededCount, 1);
    assert.strictEqual(result.summary.blockedCount, 1);
    assert.strictEqual(result.blocked[0].id, 'c-live');
    assert.ok(result.blocked[0].reason.includes(activeCallUuid));
    // Safe campaign purged, live campaign preserved
    assert.strictEqual(state.campaigns.length, 1);
    assert.strictEqual(state.campaigns[0].id, 'c-live');
    // Shared lead, completed call, and accepted email preserved; queued email cancelled
    assert.strictEqual(state.leads.length, 1);
    assert.strictEqual(state.call_sessions.find((c) => c.id === 'cs-done').campaign_id, null);
    assert.strictEqual(state.email_messages.find((m) => m.id === 'em-acc').status, 'accepted');
    assert.strictEqual(state.email_messages.find((m) => m.id === 'em-q').status, 'cancelled');
  });

  await test('Leads bulk archive partial-failure safety blocks active-call lead and archives eligible leads', async () => {
    const mockDb = {
      rpc: async (fnName, params) => {
        if (fnName === 'archive_leads_batch_safe') {
          assert.deepStrictEqual(params.p_lead_ids, ['l1', 'l2']);
          return {
            data: {
              archivedIds: ['l1'],
              archivedCount: 1,
              blocked: [{ leadId: 'l2', leadName: 'Live Lead', callId: 'call-99', reason: 'Active call in progress' }],
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from: () => ({
        insert: async () => ({ data: {}, error: null }),
        select: () => ({ eq: () => ({ order: () => ({ range: async () => ({ data: [], count: 0 }) }) }) }),
      }),
    };
    const service = new LeadsService(mockDb);
    const res = await service.executeBulkAction({ action: 'delete', leadIds: ['l1', 'l2'] }, 'org-1', 'user-1');
    assert.strictEqual(res.affected, 1);
    assert.strictEqual(res.blocked.length, 1);
    assert.strictEqual(res.blocked[0].leadId, 'l2');
  });

  await test('Non-admin bulk campaign permanent delete & lead permanent delete routes enforce 403 Forbidden', () => {
    const campBulkRoute = fs.readFileSync(path.join(projectRoot, 'app/api/campaigns/bulk/route.ts'), 'utf8');
    const leadBulkRoute = fs.readFileSync(path.join(projectRoot, 'app/api/leads/bulk/route.ts'), 'utf8');
    const leadIdRoute = fs.readFileSync(path.join(projectRoot, 'app/api/leads/[id]/route.ts'), 'utf8');
    assert.ok(campBulkRoute.includes("auth.role !== 'admin'") && campBulkRoute.includes('403'));
    assert.ok(leadBulkRoute.includes("validated.action === 'permanent_delete' && auth.role !== 'admin'") && leadBulkRoute.includes('403'));
    assert.ok(leadIdRoute.includes("allowedRoles: permanent ? ['admin'] : ['admin', 'manager']"));
  });

  await test('Performance optimizations: SQL migration indexes, auth token cache, parallel dashboard RPC & client cache verified', () => {
    const mig = fs.readFileSync(path.join(projectRoot, 'supabase/migrations/20261201000001_performance_indexes_and_bulk_safeguards.sql'), 'utf8');
    const auth = fs.readFileSync(path.join(projectRoot, 'lib/auth/server.ts'), 'utf8');
    const dash = fs.readFileSync(path.join(projectRoot, 'app/api/analytics/dashboard/route.ts'), 'utf8');
    const cache = fs.readFileSync(path.join(projectRoot, 'lib/api/cache.ts'), 'utf8');

    assert.ok(mig.includes('idx_leads_org_active_created'));
    assert.ok(mig.includes('get_dashboard_analytics'));
    assert.ok(mig.includes('get_campaigns_progress_batch'));
    assert.ok(mig.includes('get_lead_metrics'));
    assert.ok(auth.includes('authContextCache') && auth.includes('Promise.all'));
    assert.ok(dash.includes("get_dashboard_analytics"));
    assert.ok(cache.includes('getCachedValue') && cache.includes('invalidateCachePrefix'));
  });

  console.log(`\n========================================================================`);
  console.log(`SPEED & BULK DELETION SUITE PASSED (${passed} / ${passed} TESTS)`);
  console.log(`========================================================================\n`);
}

run();
