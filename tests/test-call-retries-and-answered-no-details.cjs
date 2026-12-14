/**
 * RM DIALER — TWO CALL RETRIES (MAX 3 ATTEMPTS) & ANSWERED_NO_DETAILS EMAIL REGRESSION SUITE
 * Covers all 10 mandatory verification scenarios using mocked Retell & Resend providers
 * (ZERO real calls, ZERO real bulk emails).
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

function createMockDb(seed = {}) {
  const tables = {
    campaigns: [...(seed.campaigns || [])],
    campaign_enrollments: [...(seed.campaign_enrollments || [])],
    call_sessions: [...(seed.call_sessions || [])],
    leads: [...(seed.leads || [])],
    email_templates: [...(seed.email_templates || [])],
    email_automation_settings: [...(seed.email_automation_settings || [])],
    email_messages: [...(seed.email_messages || [])],
    email_suppressions: [...(seed.email_suppressions || [])],
    audit_logs: [...(seed.audit_logs || [])],
  };

  function makeQuery(tableName) {
    let op = 'select';
    let filters = [];
    let insertData = null;
    let updateData = null;
    let limitCount = null;
    let selectOpts = null;

    const matchRow = (row) =>
      filters.every((f) => {
        if (f.type === 'eq') return row[f.col] === f.val;
        if (f.type === 'neq') return row[f.col] !== f.val;
        if (f.type === 'in') return f.vals.includes(row[f.col]);
        if (f.type === 'gte') return String(row[f.col] || '') >= String(f.val);
        return true;
      });

    const execute = async () => {
      const rows = tables[tableName] || (tables[tableName] = []);
      if (op === 'insert') {
        const items = Array.isArray(insertData) ? insertData : [insertData];
        const inserted = items.map((item) => {
          const rec = { id: item.id || `${tableName}_${rows.length + 1}`, ...item };
          rows.push(rec);
          return rec;
        });
        return { data: inserted.length === 1 ? inserted[0] : inserted, error: null };
      }
      if (op === 'upsert') {
        const items = Array.isArray(insertData) ? insertData : [insertData];
        for (const item of items) {
          const idx = rows.findIndex(
            (r) => r.organization_id === item.organization_id && r.email && item.email && r.email === item.email
          );
          if (idx >= 0) rows[idx] = { ...rows[idx], ...item };
          else rows.push({ id: `${tableName}_${rows.length + 1}`, ...item });
        }
        return { data: items, error: null };
      }
      if (op === 'update') {
        const updated = [];
        for (const r of rows) {
          if (matchRow(r)) {
            Object.assign(r, updateData);
            updated.push(r);
          }
        }
        return { data: updated, error: null };
      }
      let matched = rows.filter(matchRow);
      if (limitCount !== null) matched = matched.slice(0, limitCount);
      if (selectOpts?.head) return { data: null, count: matched.length, error: null };
      return { data: matched, count: matched.length, error: null };
    };

    const q = {
      select(_cols, opts) { selectOpts = opts || null; return q; },
      insert(v) { op = 'insert'; insertData = v; return q; },
      upsert(v) { op = 'upsert'; insertData = v; return q; },
      update(v) { op = 'update'; updateData = v; return q; },
      eq(col, val) { filters.push({ type: 'eq', col, val }); return q; },
      neq(col, val) { filters.push({ type: 'neq', col, val }); return q; },
      in(col, vals) { filters.push({ type: 'in', col, vals }); return q; },
      gte(col, val) { filters.push({ type: 'gte', col, val }); return q; },
      or() { return q; },
      order() { return q; },
      limit(n) { limitCount = n; return q; },
      async maybeSingle() {
        const res = await execute();
        return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data, error: res.error };
      },
      async single() {
        const res = await execute();
        return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data, error: res.error };
      },
      then(resolve, reject) { return execute().then(resolve, reject); },
    };
    return q;
  }

  return {
    tables,
    from(t) { return makeQuery(t); },
  };
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
    throw err;
  }
}

(async () => {
  console.log('Running Call Retries (Max 2 Retries / 3 Total Attempts) & Answered-No-Details Email Regression Suite...\n');

  const { CampaignsRepository, computeRetryDelayMinutes } = loadTs('repositories/campaigns.repository.ts');
  const { isAnsweredNoDetailsCall } = loadTs('services/campaigns/campaign-qualification.service.ts');
  const { executeCombinedPostCallAutomation } = loadTs('services/email/combined-automation.service.ts');
  const { applyResendDelivery } = loadTs('services/email/delivery.ts');
  const { MemoryEmailStore } = loadTs('services/email/memory-store.ts');

  const ORG_ID = '2f7cec0b-6e1b-419c-80eb-2254789daac2';
  const CAMP_ID = '11111111-1111-4111-8111-111111111111';
  const LEAD_A = '22222222-2222-4222-8222-222222222221';
  const LEAD_B = '22222222-2222-4222-8222-222222222222';
  const LEAD_C = '22222222-2222-4222-8222-222222222223';
  const LEAD_D = '22222222-2222-4222-8222-222222222224';
  const LEAD_NO_EMAIL = '22222222-2222-4222-8222-222222222225';

  // Ensure non-mock DB mode so CampaignsRepository uses our mock Supabase client
  const prevMockMode = process.env.NEXT_PUBLIC_ENABLE_MOCK_MODE;
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.NEXT_PUBLIC_ENABLE_MOCK_MODE = 'false';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test-isolated.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-isolated-anon-key';

  try {
    // -----------------------------------------------------------------------
    // TESTS 1–4: 1 INITIAL CALL + 2 RETRIES (MAX 3 TOTAL) -> EXHAUSTED (NO 4TH)
    // -----------------------------------------------------------------------
    await test('1-4. Initial call -> Retry 1 (No Answer) -> Retry 2 (Busy/Rejected) -> Exhausted after 3rd attempt (NO 4th attempt possible)', async () => {
      assert.equal(computeRetryDelayMinutes('rejected', 1, 60, { retryOnRejected: true }), 60);
      assert.equal(computeRetryDelayMinutes('invalid_number', 1, 60, { retryOnRejected: true }), null);
      assert.equal(computeRetryDelayMinutes('do_not_call', 1, 60, { retryOnRejected: true }), null);
      assert.equal(computeRetryDelayMinutes('answered_no_details', 1, 60, { retryOnRejected: true }), null);

      const db = createMockDb({
        campaigns: [
          {
            id: CAMP_ID,
            organization_id: ORG_ID,
            name: 'Retry Policy Campaign',
            campaign_type: 'calling',
            status: 'running',
            auto_retry_enabled: true,
            max_retries: 2,
            retry_policy: JSON.stringify({ maxAttempts: 3, maxRetries: 2, autoRetryEnabled: true, retryDelayMinutes: 60 }),
          },
        ],
        leads: [
          { id: LEAD_A, organization_id: ORG_ID, name: 'Test Lead A', company: 'PlasticCo', phone: '+13025550111', email: 'shujahatk17@gmail.com', do_not_call: false, status: 'NEW' },
        ],
        campaign_enrollments: [
          {
            id: 'enr-1',
            organization_id: ORG_ID,
            campaign_id: CAMP_ID,
            lead_id: LEAD_A,
            state: 'queued',
            retry_status: 'pending',
            attempt_count: 0,
            max_attempts: 3,
            next_attempt_at: null,
          },
        ],
      });

      const repo = new CampaignsRepository(db);

      // Attempt 1 (Initial Call)
      const claim1 = await repo.claimNextLead(CAMP_ID, 'worker_1');
      assert.ok(claim1, 'Initial call must claim lead');
      assert.equal(claim1.attempts, 0);
      assert.equal(db.tables.campaign_enrollments[0].last_attempt_idempotency_key, `camp:${CAMP_ID}:lead:${LEAD_A}:attempt:1`);

      // Concurrent worker must NOT claim same lead while calling
      const concurrentClaim = await repo.claimNextLead(CAMP_ID, 'worker_2');
      assert.equal(concurrentClaim, null, 'Concurrent call to same lead must be blocked');

      db.tables.call_sessions.push({ id: 'call-1', campaign_id: CAMP_ID, lead_id: LEAD_A, status: 'no_answer' });
      const res1 = await repo.recordAttemptAndScheduleRetry({
        campaignId: CAMP_ID,
        leadId: LEAD_A,
        campaignLeadId: 'enr-1',
        callId: 'call-1',
        outcome: 'no_answer',
        qualificationOutcome: 'NO_ANSWER',
      });
      assert.equal(res1.attemptCount, 1);
      assert.equal(res1.maxAttempts, 3);
      assert.equal(res1.state, 'queued');
      assert.equal(res1.retryStatus, 'retry_scheduled');
      assert.ok(res1.nextAttemptAt, 'Retry 1 must schedule future nextAttemptAt');

      // Tight loop guard: cannot claim before next_attempt_at is due!
      const tooEarly = await repo.claimNextLead(CAMP_ID, 'worker_1');
      assert.equal(tooEarly, null, 'Must not retry immediately in a tight loop');

      // Advance clock past Retry 1 delay -> Claim Attempt 2 (Retry 1)
      db.tables.campaign_enrollments[0].next_attempt_at = new Date(Date.now() - 1000).toISOString();
      const claim2 = await repo.claimNextLead(CAMP_ID, 'worker_1');
      assert.ok(claim2, 'Retry 1 must claim lead when interval has elapsed');
      assert.equal(claim2.attempts, 1);
      assert.equal(db.tables.campaign_enrollments[0].last_attempt_idempotency_key, `camp:${CAMP_ID}:lead:${LEAD_A}:attempt:2`);

      db.tables.call_sessions.push({ id: 'call-2', campaign_id: CAMP_ID, lead_id: LEAD_A, status: 'busy' });
      const res2 = await repo.recordAttemptAndScheduleRetry({
        campaignId: CAMP_ID,
        leadId: LEAD_A,
        campaignLeadId: 'enr-1',
        callId: 'call-2',
        outcome: 'busy',
        qualificationOutcome: 'BUSY',
      });
      assert.equal(res2.attemptCount, 2);
      assert.equal(res2.state, 'queued');
      assert.equal(res2.retryStatus, 'retry_scheduled');
      assert.ok(res2.nextAttemptAt, 'Retry 2 must schedule future nextAttemptAt');

      // Advance clock past Retry 2 delay -> Claim Attempt 3 (Retry 2)
      db.tables.campaign_enrollments[0].next_attempt_at = new Date(Date.now() - 1000).toISOString();
      const claim3 = await repo.claimNextLead(CAMP_ID, 'worker_1');
      assert.ok(claim3, 'Retry 2 (Attempt 3 of 3) must claim lead');
      assert.equal(claim3.attempts, 2);
      assert.equal(db.tables.campaign_enrollments[0].last_attempt_idempotency_key, `camp:${CAMP_ID}:lead:${LEAD_A}:attempt:3`);

      db.tables.call_sessions.push({ id: 'call-3', campaign_id: CAMP_ID, lead_id: LEAD_A, status: 'failed' });
      const res3 = await repo.recordAttemptAndScheduleRetry({
        campaignId: CAMP_ID,
        leadId: LEAD_A,
        campaignLeadId: 'enr-1',
        callId: 'call-3',
        outcome: 'no_answer',
        qualificationOutcome: 'NO_ANSWER',
      });
      assert.equal(res3.attemptCount, 3);
      assert.equal(res3.state, 'completed');
      assert.equal(res3.retryStatus, 'exhausted', 'After 3rd attempt, calling status must be exhausted');
      assert.equal(res3.nextAttemptAt, null);

      // Verify NO 4th attempt is possible
      const claim4 = await repo.claimNextLead(CAMP_ID, 'worker_1');
      assert.equal(claim4, null, '4th call attempt must be strictly impossible');
    });

    // -----------------------------------------------------------------------
    // TESTS 5 & 6: ANSWERED_NO_DETAILS TRIGGERS ONE EMAIL; DUPLICATES BLOCKED;
    //              MISSING EMAIL RECORDS skipped_no_email
    // -----------------------------------------------------------------------
    await test('5-6. answered_no_details triggers ONE personalized Resend email; duplicate webhooks & reprocessing blocked; missing email -> skipped_no_email', async () => {
      assert.equal(
        isAnsweredNoDetailsCall({
          outcome: 'NEEDS_REVIEW',
          answeredByHuman: true,
          durationSeconds: 32,
          materialInterest: null,
          estimatedVolume: null,
          transcriptText: 'Agent: Hi, do you have plastic film? Prospect: Sorry I am busy right now, just send me an email.',
        }),
        true
      );
      assert.equal(
        isAnsweredNoDetailsCall({
          outcome: 'QUALIFIED',
          answeredByHuman: true,
          durationSeconds: 120,
          materialInterest: 'PP Regrind',
          estimatedVolume: '40 MT/mo',
        }),
        false
      );
      assert.equal(
        isAnsweredNoDetailsCall({ outcome: 'NO_ANSWER', answeredByHuman: false, durationSeconds: 0 }),
        false
      );

      const db = createMockDb({
        email_automation_settings: [
          {
            organization_id: ORG_ID,
            sender_name: 'RM Group',
            sender_email: 'sales@rmrg.be',
            reply_to_email: 'trading@rmrg.be',
            company_signature: 'RM Group Belgium',
            hourly_send_limit: 50,
            paused: false,
          },
        ],
        email_templates: [
          {
            id: 'tpl-nodetails',
            organization_id: ORG_ID,
            name: 'RM Group Material Sourcing Intro',
            subject: 'Material Sourcing Inquiry — {{company_name}}',
            body_text: 'Dear {{first_name}},\n\nWe are {{sender_name}} sourcing plastic scrap from {{company_name}}. Please reply with your materials and specifications.',
            is_default: true,
            is_active: true,
          },
        ],
        campaigns: [
          {
            id: CAMP_ID,
            organization_id: ORG_ID,
            name: 'US Plastics Calling Campaign',
            campaign_type: 'calling',
            status: 'running',
            answered_no_details_email_enabled: true,
            answered_no_details_template_id: 'tpl-nodetails',
            answered_no_details_subject: 'Follow-Up for {{company_name}} — RM Group',
            email_sender_name: 'RM Group',
            email_sender_address: 'sales@rmrg.be',
            email_reply_to: 'trading@rmrg.be',
          },
        ],
        leads: [
          { id: LEAD_B, organization_id: ORG_ID, name: 'Shujahat Khan', company: 'RM Test Co', email: 'shujahatk17@gmail.com', phone: '+13025550112', do_not_call: false },
          { id: LEAD_NO_EMAIL, organization_id: ORG_ID, name: 'Phone Only Lead', company: 'NoEmail Plastics', email: null, phone: '+13025550119', do_not_call: false },
        ],
        campaign_enrollments: [
          { id: 'enr-b', organization_id: ORG_ID, campaign_id: CAMP_ID, lead_id: LEAD_B, state: 'completed', email_status: 'pending', email_attempts: 0 },
          { id: 'enr-noemail', organization_id: ORG_ID, campaign_id: CAMP_ID, lead_id: LEAD_NO_EMAIL, state: 'completed', email_status: 'pending', email_attempts: 0 },
        ],
      });

      const sentPayloads = [];
      const mockSender = {
        async send(input) {
          sentPayloads.push(input);
          return { ok: true, id: `re_nodetails_${sentPayloads.length}` };
        },
      };

      // First trigger -> sends exactly ONE individualized email
      const first = await executeCombinedPostCallAutomation(db, {
        organizationId: ORG_ID,
        campaignId: CAMP_ID,
        leadId: LEAD_B,
        callId: 'call-b-1',
        rawOutcome: 'ANSWERED_NO_DETAILS',
        senderOverride: mockSender,
      });
      assert.equal(first.handled, true);
      assert.equal(first.outcomeKey, 'answered_no_details');
      assert.equal(first.emailStatus, 'sent');
      assert.ok(first.automationEventId, 'Must record automationEventId');
      assert.ok(first.messageId, 'Must record messageId');
      assert.equal(sentPayloads.length, 1);
      assert.equal(sentPayloads[0].to, 'shujahatk17@gmail.com');
      assert.equal(sentPayloads[0].subject, 'Follow-Up for RM Test Co — RM Group');
      assert.ok(sentPayloads[0].text.includes('Dear Shujahat,'));
      assert.ok(!/\{\{[^}]+\}\}/.test(sentPayloads[0].text), 'Zero unresolved placeholders');

      // Duplicate webhook / reprocessing same call -> MUST NOT send second email
      const duplicate = await executeCombinedPostCallAutomation(db, {
        organizationId: ORG_ID,
        campaignId: CAMP_ID,
        leadId: LEAD_B,
        callId: 'call-b-1',
        rawOutcome: 'ANSWERED_NO_DETAILS',
        senderOverride: mockSender,
      });
      assert.equal(duplicate.emailStatus, 'duplicate');
      assert.equal(sentPayloads.length, 1, 'Duplicate webhook must NEVER trigger another email');

      // Lead with no valid email -> records explicit `skipped_no_email`
      const noEmailRes = await executeCombinedPostCallAutomation(db, {
        organizationId: ORG_ID,
        campaignId: CAMP_ID,
        leadId: LEAD_NO_EMAIL,
        callId: 'call-noemail-1',
        rawOutcome: 'ANSWERED_NO_DETAILS',
        senderOverride: mockSender,
      });
      assert.equal(noEmailRes.emailStatus, 'skipped_no_email');
      assert.equal(db.tables.campaign_enrollments[1].email_status, 'skipped_no_email');
      assert.equal(sentPayloads.length, 1);
    });

    // -----------------------------------------------------------------------
    // TEST 7: QUALIFIED / INTERESTED CALLS DO NOT TRIGGER NO-DETAILS EMAIL
    // -----------------------------------------------------------------------
    await test('7. Qualified and Interested calls do NOT trigger answered_no_details email', async () => {
      const db = createMockDb({
        email_automation_settings: [
          { organization_id: ORG_ID, sender_name: 'RM Group', sender_email: 'sales@rmrg.be', hourly_send_limit: 50, paused: false },
        ],
        campaigns: [
          {
            id: CAMP_ID,
            organization_id: ORG_ID,
            name: 'Calling Campaign',
            campaign_type: 'calling',
            status: 'running',
            answered_no_details_email_enabled: true,
          },
        ],
        leads: [
          { id: LEAD_C, organization_id: ORG_ID, name: 'Qualified Buyer', company: 'PrimePoly', email: 'buyer@primepoly.com', do_not_call: false },
        ],
        campaign_enrollments: [
          { id: 'enr-c', organization_id: ORG_ID, campaign_id: CAMP_ID, lead_id: LEAD_C, state: 'completed', email_status: 'pending', email_attempts: 0 },
        ],
      });

      let callsCount = 0;
      const mockSender = { async send() { callsCount++; return { ok: true, id: 're_unexpected' }; } };

      const qRes = await executeCombinedPostCallAutomation(db, {
        organizationId: ORG_ID,
        campaignId: CAMP_ID,
        leadId: LEAD_C,
        callId: 'call-c-1',
        rawOutcome: 'QUALIFIED',
        senderOverride: mockSender,
      });
      assert.equal(qRes.handled, false);
      assert.equal(callsCount, 0, 'Qualified call must NOT trigger answered_no_details email');
    });

    // -----------------------------------------------------------------------
    // TEST 8: DNC REQUESTS STOP RETRIES AND SUPPRESS PROHIBITED OUTREACH
    // -----------------------------------------------------------------------
    await test('8. DNC requests stop retries immediately and suppress prohibited email outreach', async () => {
      const db = createMockDb({
        campaigns: [
          {
            id: CAMP_ID,
            organization_id: ORG_ID,
            name: 'Combined Campaign',
            campaign_type: 'combined',
            status: 'running',
            auto_retry_enabled: true,
            max_retries: 2,
          },
        ],
        leads: [
          { id: LEAD_D, organization_id: ORG_ID, name: 'DNC Contact', company: 'StopCo', phone: '+13025550114', email: 'stop@stopco.com', do_not_call: true, status: 'DNC' },
        ],
        campaign_enrollments: [
          { id: 'enr-d', organization_id: ORG_ID, campaign_id: CAMP_ID, lead_id: LEAD_D, state: 'queued', retry_status: 'retry_scheduled', attempt_count: 1, max_attempts: 3, outcome: 'no_answer', email_status: 'pending' },
        ],
      });

      const repo = new CampaignsRepository(db);
      const claimDnc = await repo.claimNextLead(CAMP_ID, 'worker_dnc');
      assert.equal(claimDnc, null, 'DNC lead must never be retried');
      assert.equal(db.tables.campaign_enrollments[0].retry_status, 'dnc');

      let sent = 0;
      const dncEmail = await executeCombinedPostCallAutomation(db, {
        organizationId: ORG_ID,
        campaignId: CAMP_ID,
        leadId: LEAD_D,
        callId: 'call-d-1',
        rawOutcome: 'DO_NOT_CALL',
        senderOverride: { async send() { sent++; return { ok: true, id: 'never' }; } },
      });
      assert.equal(dncEmail.action, 'suppress');
      assert.equal(dncEmail.emailStatus, 'suppressed');
      assert.equal(sent, 0);
      assert.ok(db.tables.email_suppressions.some((s) => s.email === 'stop@stopco.com'));
    });

    // -----------------------------------------------------------------------
    // TEST 9: EMAIL DELIVERY STATUS SYNCHRONIZES INTO CRM & ENROLLMENT
    // -----------------------------------------------------------------------
    await test('9. Resend delivery webhook synchronizes Delivered status into email_messages & campaign_enrollments', async () => {
      const store = new MemoryEmailStore();
      const synced = [];
      store.syncEnrollmentByResendId = async (resendId, eventType, occurredAt) => {
        synced.push({ resendId, eventType, occurredAt });
      };

      const msg = await store.insertQueuedMessage(
        {
          jobId: '',
          organizationId: ORG_ID,
          leadId: LEAD_B,
          campaignId: CAMP_ID,
          callId: 'call-b-1',
          toEmail: 'shujahatk17@gmail.com',
          fromEmail: 'RM Group <sales@rmrg.be>',
          replyTo: 'trading@rmrg.be',
          subject: 'Follow-Up for RM Test Co',
          htmlBody: '<p>Hi</p>',
          textBody: 'Hi',
          category: 'answered_no_details',
          idempotencyKey: `answered_no_details:${CAMP_ID}:${LEAD_B}`,
        },
        '2026-12-14T10:00:00Z'
      );
      await store.updateMessage(msg.id, { status: 'accepted', resendId: 're_sync_99', acceptedAt: '2026-12-14T10:00:01Z' }, '2026-12-14T10:00:01Z');

      const delivered = await applyResendDelivery(store, {
        providerEventId: 'evt_del_99',
        type: 'email.delivered',
        resendId: 're_sync_99',
        recipient: 'shujahatk17@gmail.com',
        occurredAt: '2026-12-14T10:00:05Z',
      });
      assert.equal(delivered.applied, true);
      const updated = await store.findMessageByResendId('re_sync_99');
      assert.equal(updated.status, 'delivered');
      assert.equal(updated.deliveredAt, '2026-12-14T10:00:05Z');
      assert.equal(synced.length, 1);
      assert.equal(synced[0].eventType, 'email.delivered');
    });

    // -----------------------------------------------------------------------
    // TEST 10: CAMPAIGN PAUSE & CANCELLATION STOP PENDING RETRIES
    // -----------------------------------------------------------------------
    await test('10. Campaign pause and cancellation immediately stop pending retries', async () => {
      const db = createMockDb({
        campaigns: [
          {
            id: CAMP_ID,
            organization_id: ORG_ID,
            name: 'Pause/Cancel Test Campaign',
            campaign_type: 'calling',
            status: 'paused',
            auto_retry_enabled: true,
            max_retries: 2,
          },
        ],
        leads: [
          { id: LEAD_A, organization_id: ORG_ID, name: 'Pending Retry Lead', company: 'PolyCo', phone: '+13025550111', do_not_call: false, status: 'CONTACTED' },
        ],
        campaign_enrollments: [
          {
            id: 'enr-p',
            organization_id: ORG_ID,
            campaign_id: CAMP_ID,
            lead_id: LEAD_A,
            state: 'queued',
            retry_status: 'retry_scheduled',
            attempt_count: 1,
            max_attempts: 3,
            outcome: 'no_answer',
            next_attempt_at: new Date(Date.now() - 5000).toISOString(),
          },
        ],
      });

      const repo = new CampaignsRepository(db);

      // Paused campaign must NOT dispatch pending retry
      const pausedClaim = await repo.claimNextLead(CAMP_ID, 'worker_pause');
      assert.equal(pausedClaim, null, 'Paused campaign must stop pending retries');

      // Cancelled campaign must NOT dispatch pending retry
      db.tables.campaigns[0].status = 'cancelled';
      const cancelledClaim = await repo.claimNextLead(CAMP_ID, 'worker_cancel');
      assert.equal(cancelledClaim, null, 'Cancelled campaign must stop pending retries');

      // Recording attempt on paused/cancelled campaign must NOT schedule another retry
      const afterCancel = await repo.recordAttemptAndScheduleRetry({
        campaignId: CAMP_ID,
        leadId: LEAD_A,
        campaignLeadId: 'enr-p',
        callId: 'call-after-cancel',
        outcome: 'no_answer',
        qualificationOutcome: 'NO_ANSWER',
      });
      assert.equal(afterCancel.nextAttemptAt, null, 'Cancelled campaign must not schedule new retries');
    });

    console.log(`\nALL ${passed} CALL RETRY + ANSWERED_NO_DETAILS EMAIL REGRESSION TESTS PASSED!\n`);
  } finally {
    if (prevMockMode !== undefined) process.env.NEXT_PUBLIC_ENABLE_MOCK_MODE = prevMockMode;
    else delete process.env.NEXT_PUBLIC_ENABLE_MOCK_MODE;
    if (prevUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    else delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (prevAnon !== undefined) process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
    else delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  }
})();
