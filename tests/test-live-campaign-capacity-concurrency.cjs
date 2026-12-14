/**
 * RM DIALER — LIVE CAMPAIGN CAPACITY & MULTI-CAMPAIGN CALL CONCURRENCY TEST SUITE
 * Verifies:
 * 1. Live Retell concurrency parsing (zero hardcoded/invented limits)
 * 2. Multiple campaigns sharing one account-wide concurrency limit (A=4, B=3, C=2 -> Total 9/10 -> max 1 more)
 * 3. Parallel race-condition dispatch protection (total active never exceeds account limit)
 * 4. Immediate slot release on call end/failure & safe stale-lock recovery
 * 5. Strict separation: queued != active, ringing != connected
 * 6. Lead upload statistics (all 8 metrics + exclusion reasons)
 * 7. Dashboard live capacity snapshot & estimated completion time
 * 8. Full migration, scheduler, dispatcher, webhook & UI wiring
 * (ZERO real calls or emails are placed.)
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');

const tsCache = new Map();
function loadTs(relPath) {
  const absPath = path.resolve(ROOT, relPath);
  if (tsCache.has(absPath)) return tsCache.get(absPath).exports;
  const source = fs.readFileSync(absPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: absPath,
  }).outputText;
  const mod = { exports: {} };
  tsCache.set(absPath, mod);
  const customRequire = (spec) => {
    if (spec.startsWith('@/')) {
      const targetRel = spec.slice(2);
      for (const c of [`${targetRel}.ts`, `${targetRel}.tsx`, `${targetRel}/index.ts`, targetRel]) {
        const full = path.resolve(ROOT, c);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return loadTs(c);
      }
    }
    if (spec.startsWith('.')) {
      const dir = path.dirname(absPath);
      for (const c of [`${spec}.ts`, `${spec}.tsx`, `${spec}/index.ts`, spec]) {
        const full = path.resolve(dir, c);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return loadTs(path.relative(ROOT, full));
      }
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', '__filename', '__dirname', transpiled)(
    customRequire,
    mod,
    mod.exports,
    absPath,
    path.dirname(absPath)
  );
  return mod.exports;
}

/**
 * In-memory atomic simulator matching the PostgreSQL RPC semantics of
 * acquire_call_concurrency_slot, attach_call_to_concurrency_slot,
 * release_call_concurrency_slot, and reclaim_stale_call_concurrency_slots.
 */
function createAtomicConcurrencyDb(seed = {}) {
  const tables = {
    call_concurrency_slots: [...(seed.call_concurrency_slots || [])],
    call_sessions: [...(seed.call_sessions || [])],
    campaigns: [...(seed.campaigns || [])],
    campaign_enrollments: [...(seed.campaign_enrollments || [])],
    leads: [...(seed.leads || [])],
    organization_settings: [...(seed.organization_settings || [])],
  };

  let slotSeq = 1;
  const ACTIVE_CS = new Set(['initiated', 'registered', 'dialing', 'ringing', 'in_progress', 'answered', 'ai_active']);
  const TERMINAL_CS = new Set(['completed', 'failed', 'no_answer', 'busy', 'cancelled', 'voicemail', 'rejected', 'ended']);

  function reclaim(orgId) {
    const nowMs = Date.now();
    let count = 0;
    for (const s of tables.call_concurrency_slots) {
      if (s.released_at) continue;
      if (orgId && s.organization_id !== orgId) continue;

      const linkedCs = tables.call_sessions.find(
        (cs) =>
          (s.call_session_id && cs.id === s.call_session_id) ||
          (s.provider_call_id && cs.retell_call_id === s.provider_call_id)
      );
      if (linkedCs && (linkedCs.ended_at || TERMINAL_CS.has(String(linkedCs.status || '').toLowerCase()))) {
        s.state = 'released';
        s.released_at = new Date().toISOString();
        s.release_reason = 'reconciled_terminal_call';
        count++;
        continue;
      }
      if (s.expires_at && Date.parse(s.expires_at) < nowMs) {
        s.state = 'expired';
        s.released_at = new Date().toISOString();
        s.release_reason = 'stale_lease_expired';
        count++;
      }
    }
    return count;
  }

  function countActiveEntries(orgId, campaignId) {
    const nowMs = Date.now();
    const entries = new Map();
    for (const s of tables.call_concurrency_slots) {
      if (s.organization_id !== orgId || s.released_at) continue;
      if (s.expires_at && Date.parse(s.expires_at) <= nowMs) continue;
      if (!['reserved', 'dialing', 'ringing', 'connected'].includes(s.state)) continue;
      const key = s.call_session_id ? `cs:${s.call_session_id}` : `slot:${s.id}`;
      entries.set(key, s.campaign_id || null);
    }
    for (const cs of tables.call_sessions) {
      if (cs.organization_id !== orgId || cs.ended_at) continue;
      if (!ACTIVE_CS.has(String(cs.status || '').toLowerCase())) continue;
      entries.set(`cs:${cs.id}`, cs.campaign_id || null);
    }
    let accountActive = 0;
    let campaignActive = 0;
    for (const cId of entries.values()) {
      accountActive++;
      if (campaignId && cId === campaignId) campaignActive++;
    }
    return { accountActive, campaignActive };
  }

  function makeBuilder(tableName) {
    const state = { filters: [], isNullCols: [], gteFilters: [], countMode: false };
    const exec = () => {
      let rows = [...(tables[tableName] || [])];
      for (const f of state.filters) {
        rows = rows.filter((r) => String(r[f.col] ?? '') === String(f.val ?? ''));
      }
      for (const col of state.isNullCols) {
        rows = rows.filter((r) => r[col] === null || r[col] === undefined);
      }
      for (const g of state.gteFilters) {
        rows = rows.filter((r) => String(r[g.col] ?? '') >= String(g.val));
      }
      return { data: rows, count: rows.length, error: null };
    };
    const builder = {
      select(_cols, opts) {
        if (opts && opts.count) state.countMode = true;
        return builder;
      },
      eq(col, val) { state.filters.push({ col, val }); return builder; },
      is(col, val) { if (val === null) state.isNullCols.push(col); return builder; },
      gte(col, val) { state.gteFilters.push({ col, val }); return builder; },
      order() { return builder; },
      limit() { return builder; },
      maybeSingle() {
        const res = exec();
        return Promise.resolve({ data: res.data[0] || null, error: null });
      },
      then(resolve, reject) {
        try { resolve(exec()); } catch (e) { reject(e); }
      },
    };
    return builder;
  }

  return {
    tables,
    from(tableName) {
      return makeBuilder(tableName);
    },
    async rpc(fnName, args) {
      if (fnName === 'reclaim_stale_call_concurrency_slots') {
        return { data: reclaim(args.p_organization_id), error: null };
      }
      if (fnName === 'acquire_call_concurrency_slot') {
        reclaim(args.p_organization_id);
        const accountLimit = Math.max(1, Number(args.p_max_account_concurrency || 1));
        const campaignLimit = Math.min(accountLimit, Math.max(1, Number(args.p_max_campaign_concurrency || accountLimit)));

        if (args.p_enrollment_id) {
          const dup = tables.call_concurrency_slots.find(
            (s) => s.enrollment_id === args.p_enrollment_id && !s.released_at
          );
          if (dup) {
            return { data: { acquired: false, reason: 'enrollment_already_active' }, error: null };
          }
        }

        const { accountActive, campaignActive } = countActiveEntries(args.p_organization_id, args.p_campaign_id);
        if (accountActive >= accountLimit) {
          return {
            data: {
              acquired: false,
              reason: 'account_concurrency_limit_reached',
              account_active: accountActive,
              account_limit: accountLimit,
              available_slots: 0,
              campaign_active: campaignActive,
              campaign_limit: campaignLimit,
            },
            error: null,
          };
        }
        if (args.p_campaign_id && campaignActive >= campaignLimit) {
          return {
            data: {
              acquired: false,
              reason: 'campaign_concurrency_limit_reached',
              account_active: accountActive,
              account_limit: accountLimit,
              available_slots: Math.max(0, accountLimit - accountActive),
              campaign_active: campaignActive,
              campaign_limit: campaignLimit,
            },
            error: null,
          };
        }

        const slotId = `slot_${slotSeq++}`;
        tables.call_concurrency_slots.push({
          id: slotId,
          organization_id: args.p_organization_id,
          campaign_id: args.p_campaign_id || null,
          enrollment_id: args.p_enrollment_id || null,
          call_session_id: null,
          provider_call_id: null,
          worker_id: args.p_worker_id || 'scheduler',
          state: 'reserved',
          acquired_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + (args.p_lease_ttl_seconds || 600) * 1000).toISOString(),
          released_at: null,
          release_reason: null,
        });

        return {
          data: {
            acquired: true,
            slot_id: slotId,
            account_active: accountActive + 1,
            account_limit: accountLimit,
            available_slots: Math.max(0, accountLimit - (accountActive + 1)),
            campaign_active: campaignActive + 1,
            campaign_limit: campaignLimit,
          },
          error: null,
        };
      }
      if (fnName === 'attach_call_to_concurrency_slot') {
        const s = tables.call_concurrency_slots.find((r) => r.id === args.p_slot_id && !r.released_at);
        if (s) {
          s.call_session_id = args.p_call_session_id || s.call_session_id;
          s.provider_call_id = args.p_provider_call_id || s.provider_call_id;
          s.state = args.p_state || 'dialing';
        }
        return { data: Boolean(s), error: null };
      }
      if (fnName === 'release_call_concurrency_slot') {
        let released = 0;
        for (const s of tables.call_concurrency_slots) {
          if (s.organization_id !== args.p_organization_id || s.released_at) continue;
          if (
            (args.p_slot_id && s.id === args.p_slot_id) ||
            (args.p_call_session_id && s.call_session_id === args.p_call_session_id) ||
            (args.p_provider_call_id && s.provider_call_id === args.p_provider_call_id) ||
            (args.p_enrollment_id && s.enrollment_id === args.p_enrollment_id)
          ) {
            s.state = 'released';
            s.released_at = new Date().toISOString();
            s.release_reason = args.p_reason || 'call_ended';
            released++;
          }
        }
        return { data: released, error: null };
      }
      return { data: null, error: { message: `Unknown rpc ${fnName}` } };
    },
  };
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err && err.stack ? err.stack : err}`);
  }
}

async function run() {
  console.log('Running Live Campaign Capacity & Multi-Campaign Call Concurrency Suite...\n');

  const capacityMod = loadTs('services/telephony/capacity.service.ts');
  const importerMod = loadTs('lib/csv/importer.ts');

  await test('1. fetchRetellLiveConcurrency reads actual Retell limit without inventing fake capacity', async () => {
    process.env.RETELL_API_KEY = 'key_test_verified';
    process.env.RETELL_PHONE_NUMBER = '+13027860788';

    const okSnap = await capacityMod.fetchRetellLiveConcurrency({
      forceRefresh: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          current_concurrency: 3,
          concurrency_limit: 20,
          base_concurrency: 20,
          purchased_concurrency: 0,
          remaining_purchase_limit: 180,
          concurrency_burst_enabled: true,
          concurrency_burst_limit: 60,
        }),
      }),
    });

    assert.equal(okSnap.verified, true);
    assert.equal(okSnap.source, 'retell_api');
    assert.equal(okSnap.concurrencyLimit, 20);
    assert.equal(okSnap.currentConcurrency, 3);
    assert.equal(okSnap.burstEnabled, true);
    assert.equal(okSnap.burstLimit, 60);

    const errSnap = await capacityMod.fetchRetellLiveConcurrency({
      forceRefresh: true,
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        text: async () => 'Service unavailable',
      }),
    });

    assert.equal(errSnap.verified, false);
    assert.equal(errSnap.source, 'unavailable');
    assert.equal(errSnap.concurrencyLimit, 0);
    assert.ok(errSnap.error && errSnap.error.includes('503'));
  });

  await test('2. Multi-campaign shared capacity (A=4, B=3, C=2 -> Total 9/10): only 1 more slot permitted across all campaigns', async () => {
    const nowIso = new Date().toISOString();
    const db = createAtomicConcurrencyDb({
      call_sessions: [
        // Campaign A: 4 active calls (2 connected, 2 ringing)
        { id: 'a1', organization_id: 'org-1', campaign_id: 'camp-A', status: 'in_progress', created_at: nowIso, ended_at: null },
        { id: 'a2', organization_id: 'org-1', campaign_id: 'camp-A', status: 'in_progress', created_at: nowIso, ended_at: null },
        { id: 'a3', organization_id: 'org-1', campaign_id: 'camp-A', status: 'ringing', created_at: nowIso, ended_at: null },
        { id: 'a4', organization_id: 'org-1', campaign_id: 'camp-A', status: 'ringing', created_at: nowIso, ended_at: null },
        // Campaign B: 3 active calls
        { id: 'b1', organization_id: 'org-1', campaign_id: 'camp-B', status: 'in_progress', created_at: nowIso, ended_at: null },
        { id: 'b2', organization_id: 'org-1', campaign_id: 'camp-B', status: 'ringing', created_at: nowIso, ended_at: null },
        { id: 'b3', organization_id: 'org-1', campaign_id: 'camp-B', status: 'dialing', created_at: nowIso, ended_at: null },
        // Campaign C: 2 active calls
        { id: 'c1', organization_id: 'org-1', campaign_id: 'camp-C', status: 'in_progress', created_at: nowIso, ended_at: null },
        { id: 'c2', organization_id: 'org-1', campaign_id: 'camp-C', status: 'ringing', created_at: nowIso, ended_at: null },
        // Queued calls must NEVER count as active
        { id: 'q1', organization_id: 'org-1', campaign_id: 'camp-A', status: 'queued', created_at: nowIso, ended_at: null },
        { id: 'q2', organization_id: 'org-1', campaign_id: 'camp-B', status: 'queued', created_at: nowIso, ended_at: null },
      ],
    });

    const lockMgr = new capacityMod.CallConcurrencyLockManager(db);

    // 10th call (across Campaign C) succeeds
    const tenth = await lockMgr.acquireSlot({
      organizationId: 'org-1',
      campaignId: 'camp-C',
      enrollmentId: 'enr-c3',
      maxAccountConcurrency: 10,
      maxCampaignConcurrency: 5,
    });
    assert.equal(tenth.acquired, true);
    assert.equal(tenth.accountActive, 10);
    assert.equal(tenth.availableSlots, 0);

    // 11th call attempt from Campaign A, B, or C MUST be blocked
    const eleventhA = await lockMgr.acquireSlot({
      organizationId: 'org-1',
      campaignId: 'camp-A',
      enrollmentId: 'enr-a5',
      maxAccountConcurrency: 10,
      maxCampaignConcurrency: 10,
    });
    assert.equal(eleventhA.acquired, false);
    assert.equal(eleventhA.reason, 'account_concurrency_limit_reached');
    assert.equal(eleventhA.availableSlots, 0);

    const eleventhB = await lockMgr.acquireSlot({
      organizationId: 'org-1',
      campaignId: 'camp-B',
      enrollmentId: 'enr-b4',
      maxAccountConcurrency: 10,
      maxCampaignConcurrency: 10,
    });
    assert.equal(eleventhB.acquired, false);
    assert.equal(eleventhB.reason, 'account_concurrency_limit_reached');
  });

  await test('3. Parallel race-condition dispatch across 3 campaigns never exceeds account limit of 10', async () => {
    const db = createAtomicConcurrencyDb();
    const lockMgr = new capacityMod.CallConcurrencyLockManager(db);

    const campaigns = ['camp-A', 'camp-B', 'camp-C'];
    const attempts = Array.from({ length: 24 }, (_, idx) =>
      lockMgr.acquireSlot({
        organizationId: 'org-1',
        campaignId: campaigns[idx % 3],
        enrollmentId: `enr-${idx}`,
        maxAccountConcurrency: 10,
        maxCampaignConcurrency: 10,
      })
    );

    const results = await Promise.all(attempts);
    const acquired = results.filter((r) => r.acquired);
    const blocked = results.filter((r) => !r.acquired);

    assert.equal(acquired.length, 10, 'Exactly 10 calls should acquire slots');
    assert.equal(blocked.length, 14, 'Remaining 14 parallel calls must be blocked');
    assert.ok(blocked.every((b) => b.reason === 'account_concurrency_limit_reached'));

    // Also verify duplicate enrollment lock protection
    const dupEnroll = await lockMgr.acquireSlot({
      organizationId: 'org-1',
      campaignId: 'camp-A',
      enrollmentId: 'enr-0',
      maxAccountConcurrency: 20,
      maxCampaignConcurrency: 20,
    });
    assert.equal(dupEnroll.acquired, false);
    assert.equal(dupEnroll.reason, 'enrollment_already_active');
  });

  await test('4. Slot release on call end/failure and stale lease recovery immediately frees capacity', async () => {
    const db = createAtomicConcurrencyDb({
      call_concurrency_slots: [
        // Stale expired slot
        {
          id: 'stale-1',
          organization_id: 'org-1',
          campaign_id: 'camp-A',
          enrollment_id: 'enr-old',
          call_session_id: null,
          provider_call_id: null,
          state: 'reserved',
          expires_at: new Date(Date.now() - 60_000).toISOString(),
          released_at: null,
        },
      ],
    });
    const lockMgr = new capacityMod.CallConcurrencyLockManager(db);

    const s1 = await lockMgr.acquireSlot({
      organizationId: 'org-1',
      campaignId: 'camp-A',
      enrollmentId: 'enr-1',
      maxAccountConcurrency: 1,
      maxCampaignConcurrency: 1,
    });
    assert.equal(s1.acquired, true, 'Stale slot must be automatically reclaimed before checking capacity');

    // Account full (1/1)
    const blocked = await lockMgr.acquireSlot({
      organizationId: 'org-1',
      campaignId: 'camp-B',
      enrollmentId: 'enr-2',
      maxAccountConcurrency: 1,
      maxCampaignConcurrency: 1,
    });
    assert.equal(blocked.acquired, false);

    // Attach & release on call end
    await lockMgr.attachCall({ slotId: s1.slotId, callSessionId: 'cs-1', providerCallId: 'retell-1', state: 'connected' });
    const releasedCount = await lockMgr.releaseSlot({
      organizationId: 'org-1',
      providerCallId: 'retell-1',
      reason: 'completed',
    });
    assert.equal(releasedCount, 1);

    // Next call can now acquire the freed slot
    const s2 = await lockMgr.acquireSlot({
      organizationId: 'org-1',
      campaignId: 'camp-B',
      enrollmentId: 'enr-2',
      maxAccountConcurrency: 1,
      maxCampaignConcurrency: 1,
    });
    assert.equal(s2.acquired, true);
  });

  await test('5. Live capacity snapshot strictly separates queued vs active and ringing vs connected', async () => {
    const nowIso = new Date().toISOString();
    const db = createAtomicConcurrencyDb({
      campaigns: [
        { id: 'camp-A', organization_id: 'org-1', name: 'EU Plastics A', status: 'running', campaign_type: 'calling', retry_policy: JSON.stringify({ concurrencyLimit: 5 }), deleted_at: null },
        { id: 'camp-B', organization_id: 'org-1', name: 'US Regrind B', status: 'running', campaign_type: 'calling', retry_policy: JSON.stringify({ concurrencyLimit: 5 }), deleted_at: null },
      ],
      call_sessions: [
        { id: 'cs1', organization_id: 'org-1', campaign_id: 'camp-A', status: 'ringing', duration_seconds: 0, created_at: nowIso, ended_at: null },
        { id: 'cs2', organization_id: 'org-1', campaign_id: 'camp-A', status: 'in_progress', duration_seconds: 0, created_at: nowIso, ended_at: null },
        { id: 'cs3', organization_id: 'org-1', campaign_id: 'camp-B', status: 'dialing', duration_seconds: 0, created_at: nowIso, ended_at: null },
        { id: 'cs4', organization_id: 'org-1', campaign_id: 'camp-B', status: 'queued', duration_seconds: 0, created_at: nowIso, ended_at: null },
        { id: 'cs5', organization_id: 'org-1', campaign_id: 'camp-A', status: 'completed', duration_seconds: 120, created_at: nowIso, ended_at: nowIso },
        { id: 'cs6', organization_id: 'org-1', campaign_id: 'camp-B', status: 'completed', duration_seconds: 60, created_at: nowIso, ended_at: nowIso },
        { id: 'cs7', organization_id: 'org-1', campaign_id: 'camp-B', status: 'failed', duration_seconds: 0, created_at: nowIso, ended_at: nowIso },
      ],
      campaign_enrollments: [
        { id: 'e1', organization_id: 'org-1', campaign_id: 'camp-A', state: 'queued', attempts: 0, max_attempts: 3 },
        { id: 'e2', organization_id: 'org-1', campaign_id: 'camp-A', state: 'queued', attempts: 1, max_attempts: 3 },
        { id: 'e3', organization_id: 'org-1', campaign_id: 'camp-B', state: 'queued', attempts: 0, max_attempts: 3 },
        { id: 'e4', organization_id: 'org-1', campaign_id: 'camp-A', state: 'completed', attempts: 1, max_attempts: 3 },
      ],
      leads: [
        { id: 'l1', organization_id: 'org-1', created_at: nowIso },
        { id: 'l2', organization_id: 'org-1', created_at: nowIso },
      ],
    });

    process.env.RETELL_API_KEY = 'key_test_live';
    const snap = await capacityMod.getLiveCapacitySnapshot(db, 'org-1', {
      forceRefreshRetell: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          current_concurrency: 3,
          concurrency_limit: 10,
          base_concurrency: 10,
          purchased_concurrency: 0,
        }),
      }),
    });

    assert.equal(snap.maxConcurrentCalls, 10);
    assert.equal(snap.dialingCalls, 1);
    assert.equal(snap.ringingCalls, 1, 'Ringing must be tracked separately from connected');
    assert.equal(snap.connectedCalls, 1, 'Only answered/in_progress calls count as connected');
    assert.equal(snap.activeCalls, 3, 'Queued calls must NOT count as active');
    assert.equal(snap.availableSlots, 7);
    assert.equal(snap.queuedCalls, 3);
    assert.equal(snap.completedCallsToday, 2);
    assert.equal(snap.failedCallsToday, 1);
    assert.equal(snap.averageCallDurationSeconds, 90);
    assert.equal(snap.leadsUploadedToday, 2);
    assert.equal(snap.totalLeadsAcrossCampaigns, 4);
    assert.ok(snap.estimatedCompletionMinutes >= 1);
    assert.equal(snap.activeCampaignsCount, 2);
    assert.equal(snap.campaigns.length, 2);
  });

  await test('6. Lead Upload Statistics accurately computes all 8 required counters and exclusion reasons', () => {
    const rawRows = [
      { Name: 'Alice Buyer', Company: 'PolyCo', Phone: '+13025550101', Email: 'alice@polyco.com' }, // valid + callable
      { Name: 'Bob Film', Company: 'FilmInc', Phone: '+13025550102', Email: '' }, // valid + callable (no email)
      { Name: 'Carol EmailOnly', Company: 'ResinLtd', Phone: '', Email: 'carol@resin.com' }, // valid, excluded from calling (no phone)
      { Name: 'Alice Dup', Company: 'PolyCo', Phone: '+13025550101', Email: 'alice@polyco.com' }, // intra-file duplicate
      { Name: 'Dan Invalid', Company: 'BadCo', Phone: '123', Email: 'not-an-email' }, // invalid
      { Name: 'Eve DNC', Company: 'OptOutCo', Phone: '+13025550199', Email: 'eve@optout.com' }, // existing DNC
    ];
    const mappings = { Name: 'full_name', Company: 'company_name', Phone: 'phone', Email: 'email' };
    const normalized = importerMod.normalizeCsvRows(rawRows, mappings, 'US');
    const existingLeads = [
      { id: 'existing-dnc', name: 'Eve DNC', company: 'OptOutCo', phone: '+13025550199', email: 'eve@optout.com', is_dnc: true },
    ];
    const { annotatedRows } = importerMod.detectDuplicatesAndDnc(normalized, existingLeads);
    const stats = importerMod.computeLeadUploadStatistics(annotatedRows);

    assert.equal(stats.totalUploaded, 6);
    assert.equal(stats.validLeads, 5);
    assert.equal(stats.invalidLeads, 1);
    assert.equal(stats.duplicateLeads, 2); // Alice Dup + Eve DNC existing DB match
    assert.equal(stats.validPhoneLeads, 4);
    assert.equal(stats.validEmailLeads, 4);
    assert.equal(stats.eligibleForCalling, 2); // Alice Buyer + Bob Film
    assert.equal(stats.excludedFromCalling, 4); // Carol (no phone) + Alice Dup + Dan (invalid) + Eve (DNC/dup)
    assert.equal(stats.excludedReasons.invalidData, 1);
    assert.equal(stats.excludedReasons.missingPhone, 1);
  });

  await test('7. Static verification of migration, scheduler, dispatcher, webhook, API & UI wiring', () => {
    const checks = [
      ['supabase/migrations/20261214000003_account_call_concurrency_capacity.sql', 'pg_advisory_xact_lock'],
      ['supabase/migrations/20261214000003_account_call_concurrency_capacity.sql', 'acquire_call_concurrency_slot'],
      ['supabase/migrations/20261214000003_account_call_concurrency_capacity.sql', 'release_call_concurrency_slot'],
      ['supabase/migrations/20261214000003_account_call_concurrency_capacity.sql', 'reclaim_stale_call_concurrency_slots'],
      ['services/campaigns/campaign-retell-dispatcher.service.ts', 'lockManager.acquireSlot'],
      ['services/campaigns/campaign-retell-dispatcher.service.ts', 'lockManager.releaseSlot'],
      ['services/campaigns/campaign-scheduler.service.ts', 'reclaimStaleSlots'],
      ['services/campaigns/campaign-scheduler.service.ts', 'fetchRetellLiveConcurrency'],
      ['services/retell/RetellWebhookService.ts', 'lockMgr.releaseSlot'],
      ['app/api/capacity/route.ts', 'getLiveCapacitySnapshot'],
      ['features/dashboard/CampaignCapacitySection.tsx', '/api/capacity'],
      ['app/(app)/dashboard/page.tsx', 'CampaignCapacitySection'],
      ['features/campaigns/NewCampaignModal.tsx', '/api/capacity'],
      ['features/campaigns/NewCampaignModal.tsx', 'estimatedTotalAttempts'],
      ['features/leads/CsvImportModal.tsx', 'Eligible for Calling'],
      ['features/leads/CsvImportStudio.tsx', 'Eligible for Calling'],
      ['features/leads/AddLeadModal.tsx', 'Eligible for Calling'],
    ];

    for (const [relFile, token] of checks) {
      const fullPath = path.join(ROOT, relFile);
      assert.ok(fs.existsSync(fullPath), `Missing file: ${relFile}`);
      const content = fs.readFileSync(fullPath, 'utf8');
      assert.ok(content.includes(token), `Expected ${relFile} to include ${token}`);
    }
  });

  console.log(`\nLive Campaign Capacity & Call Concurrency Suite: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
