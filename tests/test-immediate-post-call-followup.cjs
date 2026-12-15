/**
 * RM DIALER — IMMEDIATE EVENT-DRIVEN POST-CALL FOLLOW-UP EMAIL SUITE
 *
 * Tests all mandatory scenarios for immediate follow-up emails after campaign calls:
 * 1. NO_ANSWER -> sends immediately
 * 2. BUSY -> sends immediately
 * 3. REJECTED -> sends immediately
 * 4. ANSWERED_NO_DETAILS -> sends immediately & updates existing queued campaign_email_jobs row
 * 5. DISCONNECTED_NO_DETAILS -> sends immediately
 * 6. FAILED_CALL (temporary failure) -> sends immediately
 * 7. QUALIFIED -> does NOT send generic follow-up email
 * 8. DO_NOT_CALL / DNC lead -> suppresses immediately, sends 0 emails
 * 9. Invalid / missing email -> skips with clear reason
 * 10. Duplicate webhook replay -> strictly 1 email sent per (campaignId, leadId)
 * 11. Same lead in Campaign A & Campaign B -> receives separate email from each campaign
 * 12. Paused / cancelled campaign -> sends 0 emails
 * 13. Resend 429 temporary error -> marks retrying with backoff, never silently marks sent
 * 14. Schema integrity guard -> zero references to non-existent leads.custom_fields or campaigns.started_at
 *
 * ZERO real emails or calls are sent.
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

process.env.NEXT_PUBLIC_APP_URL = 'https://80-20-ai-dialer.vercel.app';
process.env.RESEND_FROM_EMAIL = 'ubaid@rmrg.be';
process.env.RESEND_REPLY_TO = 'ubaid@rmrg.be';
process.env.EMAIL_UNSUBSCRIBE_SECRET = 'test-secret-key';

const { executeCombinedPostCallAutomation } = loadTs('services/email/combined-automation.service.ts');
const { CORPORATE_SIGNATURE_HTML_MARKER, OFFICIAL_RM_LEGAL_DISCLAIMER } = loadTs(
  'services/email/corporate-signature-renderer.ts'
);

function createMockDb() {
  let seq = 1;
  const nextId = (p) => `${p}_${seq++}`;
  const tables = {
    email_automation_settings: [
      {
        organization_id: 'org_1',
        sender_name: 'RM Group',
        sender_email: 'ubaid@rmrg.be',
        reply_to_email: 'ubaid@rmrg.be',
        company_signature: '',
        hourly_send_limit: 1000,
        paused: false,
      },
    ],
    email_templates: [
      {
        id: 'tpl_rm',
        organization_id: 'org_1',
        name: 'RM Group Material Sourcing Intro',
        subject: 'Material Sourcing Inquiry — RM Group',
        body_text: 'Dear {{first_name}},\n\nGreetings from RM Group regarding {{company_name}}.\n\nKind regards,\nRM Group',
        is_default: true,
        is_active: true,
      },
    ],
    email_suppressions: [],
    campaigns: [],
    leads: [],
    campaign_enrollments: [],
    campaign_email_jobs: [],
    email_messages: [],
    audit_logs: [],
  };

  function match(row, filters) {
    for (const f of filters) {
      if (f.t === 'eq' && row[f.c] !== f.v) return false;
      if (f.t === 'in' && !f.v.includes(row[f.c])) return false;
      if (f.t === 'gte' && (!row[f.c] || String(row[f.c]) < String(f.v))) return false;
    }
    return true;
  }

  function makeQ(name) {
    const st = { op: 'select', payload: null, filters: [], single: false, limit: null, head: false };
    const q = {
      select(cols = '*', opts = null) {
        if (st.op === 'select') {
          // Strict schema guard: reject non-existent production column custom_fields!
          if (name === 'leads' && String(cols).includes('custom_fields')) {
            st.schemaError = 'column leads.custom_fields does not exist';
          }
          if (opts && opts.head) st.head = true;
        }
        return q;
      },
      insert(v) {
        st.op = 'insert';
        st.payload = Array.isArray(v) ? v : [v];
        return q;
      },
      upsert(v) {
        st.op = 'upsert';
        st.payload = Array.isArray(v) ? v : [v];
        return q;
      },
      update(v) {
        st.op = 'update';
        st.payload = v;
        if (name === 'campaigns' && ('started_at' in v || 'completed_at' in v)) {
          st.schemaError = 'column started_at/completed_at does not exist on campaigns';
        }
        return q;
      },
      eq(c, v) { st.filters.push({ t: 'eq', c, v }); return q; },
      in(c, v) { st.filters.push({ t: 'in', c, v }); return q; },
      gte(c, v) { st.filters.push({ t: 'gte', c, v }); return q; },
      order() { return q; },
      limit(n) { st.limit = n; return q; },
      maybeSingle() { st.single = true; return q.exec(); },
      exec() {
        if (st.schemaError) {
          return Promise.resolve({ data: null, error: { code: '42703', message: st.schemaError } });
        }
        const arr = tables[name] || (tables[name] = []);
        if (st.op === 'insert' || st.op === 'upsert') {
          const out = [];
          for (const item of st.payload) {
            const row = { id: item.id || nextId(name.slice(0, 4)), ...item };
            arr.push(row);
            out.push(row);
          }
          return Promise.resolve({ data: st.single ? out[0] || null : out, error: null });
        }
        if (st.op === 'update') {
          const out = [];
          for (const row of arr) {
            if (match(row, st.filters)) {
              Object.assign(row, st.payload);
              out.push(row);
            }
          }
          return Promise.resolve({ data: st.single ? out[0] || null : out, error: null });
        }
        let rows = arr.filter((r) => match(r, st.filters));
        const count = rows.length;
        if (st.limit !== null) rows = rows.slice(0, st.limit);
        if (st.head) return Promise.resolve({ data: null, count, error: null });
        return Promise.resolve({ data: st.single ? rows[0] || null : rows, count, error: null });
      },
      then(res, rej) { return q.exec().then(res, rej); },
    };
    return q;
  }

  return { _tables: tables, from: makeQ };
}

function seedScenario(db, { campId = 'camp_1', campStatus = 'running', campType = 'combined', leadId = 'lead_1', email = 'buyer@plastics.be', dnc = false, existingQueuedJob = false }) {
  if (!db._tables.campaigns.some((c) => c.id === campId)) {
    db._tables.campaigns.push({
      id: campId,
      organization_id: 'org_1',
      name: `Campaign ${campId}`,
      campaign_type: campType,
      status: campStatus,
      email_campaign_status: 'running',
      email_template_id: 'tpl_rm',
      email_sender_name: 'RM Group',
      email_sender_address: 'ubaid@rmrg.be',
      email_reply_to: 'ubaid@rmrg.be',
      answered_no_details_email_enabled: true,
      automation_rules: {},
    });
  }
  if (!db._tables.leads.some((l) => l.id === leadId)) {
    db._tables.leads.push({
      id: leadId,
      organization_id: 'org_1',
      name: 'Jan Peeters',
      first_name: 'Jan',
      last_name: 'Peeters',
      company: 'Flanders Regrind NV',
      email,
      phone: '+3232961737',
      do_not_call: dnc,
      unsubscribed: false,
      notes: '',
    });
  }
  const enrId = `enr_${campId}_${leadId}`;
  db._tables.campaign_enrollments.push({
    id: enrId,
    organization_id: 'org_1',
    campaign_id: campId,
    lead_id: leadId,
    state: 'completed',
    email_status: existingQueuedJob ? 'queued' : 'pending',
    email_attempts: 0,
  });
  if (existingQueuedJob) {
    db._tables.campaign_email_jobs.push({
      id: `job_pre_${campId}_${leadId}`,
      organization_id: 'org_1',
      campaign_id: campId,
      lead_id: leadId,
      enrollment_id: enrId,
      email_action: 'campaign_send',
      idempotency_key: `camp_email:${campId}:${leadId}:campaign_send`,
      recipient_email: email,
      status: 'queued',
      attempts: 0,
      max_attempts: 5,
      created_at: new Date().toISOString(),
    });
  }
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.stack || err.message}`);
    process.exit(1);
  }
}

(async () => {
  console.log('\nRunning Immediate Post-Call Follow-Up Email Suite...\n');

  for (const [label, rawOutcome] of [
    ['1. NO_ANSWER triggers immediate follow-up email', 'NO_ANSWER'],
    ['2. BUSY triggers immediate follow-up email', 'BUSY'],
    ['3. REJECTED triggers immediate follow-up email', 'REJECTED'],
    ['4. ANSWERED_NO_DETAILS triggers immediate follow-up email & updates queued job', 'ANSWERED_NO_DETAILS'],
    ['5. DISCONNECTED_NO_DETAILS triggers immediate follow-up email', 'DISCONNECTED_NO_DETAILS'],
    ['6. FAILED_CALL triggers immediate follow-up email', 'FAILED_CALL'],
  ]) {
    await test(label, async () => {
      const db = createMockDb();
      seedScenario(db, { existingQueuedJob: rawOutcome === 'ANSWERED_NO_DETAILS' });
      const sent = [];
      const res = await executeCombinedPostCallAutomation(db, {
        organizationId: 'org_1',
        campaignId: 'camp_1',
        leadId: 'lead_1',
        callId: 'call_1',
        rawOutcome,
        senderOverride: {
          async send(input) {
            sent.push(input);
            return { ok: true, id: `re_${rawOutcome.toLowerCase()}` };
          },
        },
      });
      assert.equal(res.handled, true);
      assert.equal(res.emailStatus, 'sent');
      assert.equal(sent.length, 1);
      assert.equal(sent[0].from, 'RM Group <ubaid@rmrg.be>');
      assert.equal(sent[0].replyTo, 'ubaid@rmrg.be');
      assert.equal(sent[0].to, 'buyer@plastics.be');
      const sigMatches = sent[0].html.match(new RegExp(CORPORATE_SIGNATURE_HTML_MARKER, 'g')) || [];
      assert.equal(sigMatches.length, 1, 'Corporate signature must appear strictly once');
      assert.ok(sent[0].html.includes(OFFICIAL_RM_LEGAL_DISCLAIMER));
      assert.equal(db._tables.campaign_email_jobs.length, 1);
      assert.equal(db._tables.campaign_email_jobs[0].status, 'sent');
      assert.equal(db._tables.campaign_email_jobs[0].resend_id, `re_${rawOutcome.toLowerCase()}`);
      assert.equal(db._tables.campaign_enrollments[0].email_status, 'sent');
    });
  }

  await test('7. QUALIFIED lead does NOT receive generic no-details follow-up email', async () => {
    const db = createMockDb();
    seedScenario(db, { existingQueuedJob: true });
    let sent = 0;
    const res = await executeCombinedPostCallAutomation(db, {
      organizationId: 'org_1',
      campaignId: 'camp_1',
      leadId: 'lead_1',
      callId: 'call_qual',
      rawOutcome: 'QUALIFIED',
      senderOverride: { async send() { sent++; return { ok: true, id: 'never' }; } },
    });
    assert.equal(sent, 0);
    assert.equal(res.emailStatus, 'skipped');
    assert.equal(db._tables.campaign_email_jobs[0].status, 'skipped');
  });

  await test('8. DO_NOT_CALL / DNC lead is suppressed immediately and receives 0 emails', async () => {
    const db = createMockDb();
    seedScenario(db, { existingQueuedJob: true });
    let sent = 0;
    const res = await executeCombinedPostCallAutomation(db, {
      organizationId: 'org_1',
      campaignId: 'camp_1',
      leadId: 'lead_1',
      callId: 'call_dnc',
      rawOutcome: 'DO_NOT_CALL',
      senderOverride: { async send() { sent++; return { ok: true, id: 'never' }; } },
    });
    assert.equal(sent, 0);
    assert.equal(res.emailStatus, 'suppressed');
    assert.equal(db._tables.email_suppressions.length, 1);
    assert.equal(db._tables.campaign_email_jobs[0].status, 'skipped');
  });

  await test('9. Invalid/missing email is skipped with clear reason without throwing', async () => {
    const db = createMockDb();
    seedScenario(db, { email: 'not-valid' });
    let sent = 0;
    const res = await executeCombinedPostCallAutomation(db, {
      organizationId: 'org_1',
      campaignId: 'camp_1',
      leadId: 'lead_1',
      callId: 'call_inv',
      rawOutcome: 'ANSWERED_NO_DETAILS',
      senderOverride: { async send() { sent++; return { ok: true, id: 'never' }; } },
    });
    assert.equal(sent, 0);
    assert.equal(res.emailStatus, 'skipped_no_email');
    assert.equal(db._tables.campaign_email_jobs[0].status, 'skipped');
  });

  await test('10. Repeated duplicate webhook for same campaign+lead sends strictly ONE email', async () => {
    const db = createMockDb();
    seedScenario(db, {});
    let sent = 0;
    const senderOverride = { async send() { sent++; return { ok: true, id: `re_dup_${sent}` }; } };
    const r1 = await executeCombinedPostCallAutomation(db, {
      organizationId: 'org_1', campaignId: 'camp_1', leadId: 'lead_1', callId: 'call_a', rawOutcome: 'ANSWERED_NO_DETAILS', senderOverride,
    });
    const r2 = await executeCombinedPostCallAutomation(db, {
      organizationId: 'org_1', campaignId: 'camp_1', leadId: 'lead_1', callId: 'call_a', rawOutcome: 'ANSWERED_NO_DETAILS', senderOverride,
    });
    assert.equal(r1.emailStatus, 'sent');
    assert.equal(r2.emailStatus, 'duplicate');
    assert.equal(sent, 1);
  });

  await test('11. Same lead in Campaign A and Campaign B receives separate follow-up in each campaign', async () => {
    const db = createMockDb();
    seedScenario(db, { campId: 'camp_A', leadId: 'lead_shared' });
    seedScenario(db, { campId: 'camp_B', leadId: 'lead_shared' });
    const sentKeys = [];
    const senderOverride = { async send(i) { sentKeys.push(i.idempotencyKey); return { ok: true, id: `re_${sentKeys.length}` }; } };
    const rA = await executeCombinedPostCallAutomation(db, {
      organizationId: 'org_1', campaignId: 'camp_A', leadId: 'lead_shared', callId: 'call_A', rawOutcome: 'NO_ANSWER', senderOverride,
    });
    const rB = await executeCombinedPostCallAutomation(db, {
      organizationId: 'org_1', campaignId: 'camp_B', leadId: 'lead_shared', callId: 'call_B', rawOutcome: 'ANSWERED_NO_DETAILS', senderOverride,
    });
    assert.equal(rA.emailStatus, 'sent');
    assert.equal(rB.emailStatus, 'sent');
    assert.equal(sentKeys.length, 2);
    assert.equal(new Set(sentKeys).size, 2);
  });

  await test('12. Paused campaign sends 0 emails', async () => {
    const db = createMockDb();
    seedScenario(db, { campStatus: 'paused' });
    let sent = 0;
    const res = await executeCombinedPostCallAutomation(db, {
      organizationId: 'org_1', campaignId: 'camp_1', leadId: 'lead_1', callId: 'call_p', rawOutcome: 'NO_ANSWER',
      senderOverride: { async send() { sent++; return { ok: true, id: 'never' }; } },
    });
    assert.equal(sent, 0);
    assert.equal(res.emailStatus, 'skipped');
  });

  await test('13. Resend 429 temporary error schedules retrying with backoff and NEVER silently marks sent', async () => {
    const db = createMockDb();
    seedScenario(db, {});
    const res = await executeCombinedPostCallAutomation(db, {
      organizationId: 'org_1', campaignId: 'camp_1', leadId: 'lead_1', callId: 'call_429', rawOutcome: 'ANSWERED_NO_DETAILS',
      senderOverride: {
        async send() {
          return { ok: false, retryable: true, statusCode: 429, retryAfterSeconds: 5, error: 'Rate limit exceeded' };
        },
      },
    });
    assert.equal(res.emailStatus, 'retry');
    assert.equal(db._tables.campaign_email_jobs[0].status, 'retrying');
    assert.equal(db._tables.campaign_email_jobs[0].last_http_status, 429);
    assert.ok(db._tables.campaign_email_jobs[0].next_attempt_at);
    assert.equal(db._tables.email_messages.length, 0);
  });

  await test('14. Static schema integrity: zero non-existent column queries in email automation services', () => {
    const combinedSrc = fs.readFileSync(path.join(ROOT, 'services/email/combined-automation.service.ts'), 'utf8');
    const campaignSrc = fs.readFileSync(path.join(ROOT, 'services/email/email-campaign.service.ts'), 'utf8');
    assert.ok(!combinedSrc.includes(', custom_fields'), 'combined-automation.service.ts must not select leads.custom_fields');
    assert.ok(!campaignSrc.includes('started_at:'), 'email-campaign.service.ts must not write non-existent campaigns.started_at');
    assert.ok(!campaignSrc.includes('completed_at:'), 'email-campaign.service.ts must not write non-existent campaigns.completed_at');
    assert.ok(!campaignSrc.includes(', custom_fields'), 'email-campaign.service.ts must not select non-existent leads.custom_fields');
  });

  console.log(`\nALL ${passed} IMMEDIATE POST-CALL FOLLOW-UP TESTS PASSED!\n`);
})();
