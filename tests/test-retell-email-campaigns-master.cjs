/**
 * MASTER IMPLEMENTATION ACCEPTANCE SUITE — RETELL AI, EMAIL CAMPAIGNS & COMBINED AUTOMATION
 * 100% isolated with mocked providers / dry-run (ZERO real Retell calls, ZERO real Resend emails).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');

// Lightweight TypeScript transpiler loader for CJS test execution
const tsCache = new Map();
function loadTsModule(relPath) {
  const absPath = path.resolve(ROOT, relPath);
  if (tsCache.has(absPath)) return tsCache.get(absPath).exports;

  const source = fs.readFileSync(absPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      resolveJsonModule: true,
    },
    fileName: absPath,
  }).outputText;

  const mod = { exports: {} };
  tsCache.set(absPath, mod);

  const customRequire = (spec) => {
    if (spec.startsWith('@/')) {
      const targetRel = spec.slice(2);
      for (const candidate of [`${targetRel}.ts`, `${targetRel}.tsx`, `${targetRel}/index.ts`, targetRel]) {
        const full = path.resolve(ROOT, candidate);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          return loadTsModule(candidate);
        }
      }
    }
    if (spec.startsWith('.')) {
      const baseDir = path.dirname(absPath);
      for (const candidate of [`${spec}.ts`, `${spec}.tsx`, `${spec}/index.ts`, spec]) {
        const full = path.resolve(baseDir, candidate);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          return loadTsModule(path.relative(ROOT, full));
        }
      }
    }
    return require(spec);
  };

  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', transpiled);
  fn(customRequire, mod, mod.exports, absPath, path.dirname(absPath));
  return mod.exports;
}

// Minimal in-memory Supabase mock for EmailCampaignService & CombinedAutomation tests
function createMockSupabase(seed = {}) {
  const tables = {
    campaigns: [...(seed.campaigns || [])],
    campaign_enrollments: [...(seed.campaign_enrollments || [])],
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
      if (tableName === 'campaign_enrollments') {
        matched = matched.map((e) => ({
          ...e,
          leads: tables.leads.find((l) => l.id === e.lead_id) || null,
        }));
      }
      if (limitCount !== null) matched = matched.slice(0, limitCount);
      if (selectOpts?.head) {
        return { data: null, count: matched.length, error: null };
      }
      return { data: matched, count: matched.length, error: null };
    };

    const q = {
      select(_cols, opts) {
        selectOpts = opts || null;
        return q;
      },
      insert(val) {
        op = 'insert';
        insertData = val;
        return q;
      },
      upsert(val) {
        op = 'upsert';
        insertData = val;
        return q;
      },
      update(val) {
        op = 'update';
        updateData = val;
        return q;
      },
      eq(col, val) {
        filters.push({ type: 'eq', col, val });
        return q;
      },
      neq(col, val) {
        filters.push({ type: 'neq', col, val });
        return q;
      },
      in(col, vals) {
        filters.push({ type: 'in', col, vals });
        return q;
      },
      gte(col, val) {
        filters.push({ type: 'gte', col, val });
        return q;
      },
      or() {
        return q;
      },
      order() {
        return q;
      },
      limit(n) {
        limitCount = n;
        return q;
      },
      async maybeSingle() {
        const res = await execute();
        const data = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
        return { data, error: res.error };
      },
      async single() {
        const res = await execute();
        const data = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
        return { data, error: res.error };
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
    };
    return q;
  }

  return {
    tables,
    from(tableName) {
      return makeQuery(tableName);
    },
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
  console.log('Running Master Retell + Email Campaigns + Combined Automation Acceptance Tests...\n');

  const { verifyRetellIntegration } = loadTsModule('services/retell/RetellHealthService.ts');
  const { renderTemplateWithVariables, findUnresolvedPlaceholders } = loadTsModule(
    'services/email/email-templates.service.ts'
  );
  const { EmailCampaignService } = loadTsModule('services/email/email-campaign.service.ts');
  const { parseResendWebhook } = loadTsModule('services/email/resend.ts');
  const { applyResendDelivery } = loadTsModule('services/email/delivery.ts');
  const { MemoryEmailStore } = loadTsModule('services/email/memory-store.ts');
  const {
    normalizeOutcomeToAutomationKey,
    mergeAutomationRules,
    executeCombinedPostCallAutomation,
  } = loadTsModule('services/email/combined-automation.service.ts');

  // -------------------------------------------------------------------------
  // 1. RETELL LIVE VERIFICATION & HEALTH CHECKS (MOCKED — ZERO LIVE CALLS)
  // -------------------------------------------------------------------------
  await test('1. RetellHealthService verifies connected API, agent & bound outbound phone without exposing secrets', async () => {
    const prevKey = process.env.RETELL_API_KEY;
    const prevAgent = process.env.RETELL_AGENT_ID;
    const prevPhone = process.env.RETELL_PHONE_NUMBER;
    process.env.RETELL_API_KEY = 'key_test_secret_do_not_leak';
    process.env.RETELL_AGENT_ID = 'agent_25a6c8f0015fbdc154a572e2a8';
    process.env.RETELL_PHONE_NUMBER = '+13027860788';

    const mockFetch = async (url) => {
      if (String(url).includes('/get-agent/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            agent_id: 'agent_25a6c8f0015fbdc154a572e2a8',
            agent_name: 'RM Group Outbound Sales Agent',
            voice_id: 'retell-Marissa',
          }),
        };
      }
      if (String(url).includes('/get-phone-number/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            phone_number: '+13027860788',
            outbound_agents: [{ agent_id: 'agent_25a6c8f0015fbdc154a572e2a8', weight: 1 }],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    try {
      const report = await verifyRetellIntegration({ fetchImpl: mockFetch });
      assert.equal(report.connected, true);
      assert.equal(report.apiAuth.status, 'authenticated');
      assert.equal(report.agent.status, 'configured');
      assert.equal(report.phone.status, 'configured');
      assert.equal(report.phone.agentAttached, true);
      assert.equal(report.latestError, null);
      assert.ok(report.lastSuccessfulCheck);
      assert.ok(!JSON.stringify(report).includes('key_test_secret_do_not_leak'), 'API key must NEVER leak');
    } finally {
      if (prevKey !== undefined) process.env.RETELL_API_KEY = prevKey;
      if (prevAgent !== undefined) process.env.RETELL_AGENT_ID = prevAgent;
      if (prevPhone !== undefined) process.env.RETELL_PHONE_NUMBER = prevPhone;
    }
  });

  await test('2. RetellHealthService reports Disconnected with explicit error on 401 auth failure', async () => {
    const prevKey = process.env.RETELL_API_KEY;
    process.env.RETELL_API_KEY = 'key_invalid_401';
    const mockFetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ message: 'Unauthorized' }),
    });
    try {
      const report = await verifyRetellIntegration({ fetchImpl: mockFetch });
      assert.equal(report.connected, false);
      assert.equal(report.apiAuth.status, 'invalid');
      assert.ok(report.latestError && report.latestError.length > 0);
      assert.ok(!JSON.stringify(report).includes('key_invalid_401'));
    } finally {
      if (prevKey !== undefined) process.env.RETELL_API_KEY = prevKey;
    }
  });

  // -------------------------------------------------------------------------
  // 2. EMAIL TEMPLATE VARIABLE RENDERING & SAFETY GUARDS
  // -------------------------------------------------------------------------
  await test('3. Template engine substitutes all 7 required variables accurately', () => {
    const res = renderTemplateWithVariables(
      'Inquiry for {{company_name}} from {{sender_name}}',
      'Dear {{first_name}} {{last_name}} ({{full_name}}),\nEmail: {{email}}\nPhone: {{phone}}\nCompany: {{company_name}}\nRegards,\n{{sender_name}}',
      {
        firstName: 'Elena',
        lastName: 'Voss',
        fullName: 'Elena Voss',
        companyName: 'Nordic Polymer GmbH',
        email: 'elena@nordicpolymer.de',
        phone: '+4930123456',
        senderName: 'RM Group',
      }
    );
    assert.equal(res.valid, true);
    assert.deepEqual(res.unresolvedTags, []);
    assert.equal(res.subject, 'Inquiry for Nordic Polymer GmbH from RM Group');
    assert.ok(res.textBody.includes('Dear Elena Voss (Elena Voss),'));
    assert.ok(res.textBody.includes('elena@nordicpolymer.de'));
    assert.ok(res.textBody.includes('+4930123456'));
  });

  await test('4. Template engine gracefully handles missing name/company and blocks unresolved {{unknown}} tags', () => {
    const missing = renderTemplateWithVariables(
      'Supply inquiry for {{company_name}}',
      'Dear {{first_name}},\nWe buy recycled plastics from {{company_name}}.',
      { firstName: '', companyName: '', senderName: 'RM Group' }
    );
    assert.equal(missing.valid, true);
    assert.ok(missing.textBody.startsWith('Dear Sir or Madam,'));
    assert.ok(missing.textBody.includes('your company'));
    assert.deepEqual(findUnresolvedPlaceholders(missing.textBody), []);

    const bad = renderTemplateWithVariables(
      'Hello {{company_name}}',
      'Dear {{first_name}}, please confirm {{unmapped_custom_tag}}.',
      { firstName: 'Mark', companyName: 'Apex Plastics', senderName: 'RM Group' }
    );
    assert.equal(bad.valid, false);
    assert.deepEqual(bad.unresolvedTags, ['{{unmapped_custom_tag}}']);
  });

  // -------------------------------------------------------------------------
  // 3. INDIVIDUALIZED RESEND EMAIL CAMPAIGN ENGINE (ZERO REAL EMAILS)
  // -------------------------------------------------------------------------
  await test('5. EmailCampaignService sends individualized emails (1 per lead, zero CC/BCC), skips DNC/suppressed/invalid, prevents duplicates', async () => {
    const orgId = 'org-test-1';
    const campId = 'camp-email-1';
    const db = createMockSupabase({
      email_automation_settings: [
        {
          organization_id: orgId,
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
          id: 'tpl-1',
          organization_id: orgId,
          name: 'Plastic Sourcing Intro',
          subject: 'Material Sourcing — {{company_name}}',
          body_text: 'Hello {{first_name}},\nDoes {{company_name}} have surplus PP or HDPE film?\nBest,\n{{sender_name}}',
        },
      ],
      campaigns: [
        {
          id: campId,
          organization_id: orgId,
          name: 'EU Film Suppliers Email Wave',
          campaign_type: 'email',
          status: 'draft',
          email_campaign_status: 'idle',
          email_template_id: 'tpl-1',
          email_sender_name: 'RM Group',
          email_sender_address: 'sales@rmrg.be',
          email_reply_to: 'trading@rmrg.be',
        },
      ],
      leads: [
        { id: 'l1', organization_id: orgId, name: 'Sarah Connor', company: 'PolyTech', email: 'sarah@polytech.com', phone: '+13025550101', do_not_call: false },
        { id: 'l2', organization_id: orgId, name: 'John Miller', company: 'EcoFilm', email: 'john@ecofilm.eu', phone: '+13025550102', do_not_call: false },
        { id: 'l3', organization_id: orgId, name: 'DNC Contact', company: 'BlockedCo', email: 'dnc@blocked.com', phone: '+13025550103', do_not_call: true },
        { id: 'l4', organization_id: orgId, name: 'Bounced Contact', company: 'OldCo', email: 'bounced@oldco.com', phone: '+13025550104', do_not_call: false },
        { id: 'l5', organization_id: orgId, name: 'No Email Lead', company: 'PhoneOnly', email: null, phone: '+13025550105', do_not_call: false },
      ],
      email_suppressions: [
        { organization_id: orgId, email: 'bounced@oldco.com', reason: 'bounce' },
      ],
      campaign_enrollments: [
        { id: 'e1', organization_id: orgId, campaign_id: campId, lead_id: 'l1', state: 'queued', email_status: 'pending', email_attempts: 0 },
        { id: 'e2', organization_id: orgId, campaign_id: campId, lead_id: 'l2', state: 'queued', email_status: 'pending', email_attempts: 0 },
        { id: 'e3', organization_id: orgId, campaign_id: campId, lead_id: 'l3', state: 'queued', email_status: 'pending', email_attempts: 0 },
        { id: 'e4', organization_id: orgId, campaign_id: campId, lead_id: 'l4', state: 'queued', email_status: 'pending', email_attempts: 0 },
        { id: 'e5', organization_id: orgId, campaign_id: campId, lead_id: 'l5', state: 'queued', email_status: 'pending', email_attempts: 0 },
      ],
    });

    const sentCalls = [];
    const mockSender = {
      async send(input) {
        sentCalls.push(input);
        return { ok: true, id: `re_mock_${sentCalls.length}` };
      },
    };

    const svc = new EmailCampaignService(db);
    const batch = await svc.launchCampaign(campId, orgId, 'admin-1', { senderOverride: mockSender });

    assert.equal(batch.sent, 2, 'Exactly 2 eligible leads should be sent');
    assert.equal(batch.suppressed, 3, 'DNC, suppressed, and missing-email leads must be skipped');
    assert.equal(batch.failed, 0);
    assert.equal(batch.completedCampaign, true, 'Standalone email campaign should auto-complete when queue empties');
    assert.equal(sentCalls.length, 2, 'Must make 1 individual Resend API call per eligible lead');
    assert.equal(sentCalls[0].to, 'sarah@polytech.com');
    assert.ok(sentCalls[0].subject.includes('PolyTech'));
    assert.ok(sentCalls[0].text.includes('Hello Sarah,'));
    assert.ok(!sentCalls[0].text.includes('EcoFilm'), 'Zero cross-lead leakage');
    assert.equal(sentCalls[1].to, 'john@ecofilm.eu');
    assert.ok(sentCalls[1].subject.includes('EcoFilm'));
    assert.ok(sentCalls[1].unsubscribeUrl.includes('/api/email/unsubscribe?token='));

    // Re-attempting same lead in same campaign must NOT send a duplicate
    const dupRes = await svc.sendSingleCampaignEmail({
      organizationId: orgId,
      campaignId: campId,
      enrollmentId: 'e1',
      lead: db.tables.leads[0],
      subjectTemplate: 'Material Sourcing — {{company_name}}',
      bodyTemplate: 'Hello {{first_name}}',
      senderName: 'RM Group',
      senderEmail: 'sales@rmrg.be',
      idempotencyKey: `email_camp:${campId}:l1`,
      senderOverride: mockSender,
    });
    assert.equal(dupRes.status, 'duplicate');
    assert.equal(sentCalls.length, 2, 'Duplicate send must not invoke Resend again');
  });

  await test('6. EmailCampaignService handles Resend 429 retry backoff & retryFailed recovery', async () => {
    const orgId = 'org-test-2';
    const campId = 'camp-retry-1';
    const db = createMockSupabase({
      email_automation_settings: [
        { organization_id: orgId, sender_name: 'RM Group', sender_email: 'sales@rmrg.be', hourly_send_limit: 50, paused: false },
      ],
      email_templates: [
        { id: 'tpl-2', organization_id: orgId, name: 'Follow-Up', subject: 'Hello {{company_name}}', body_text: 'Hi {{first_name}}, checking availability.' },
      ],
      campaigns: [
        { id: campId, organization_id: orgId, name: 'Retry Test', campaign_type: 'email', status: 'draft', email_template_id: 'tpl-2', email_sender_address: 'sales@rmrg.be' },
      ],
      leads: [
        { id: 'lr1', organization_id: orgId, name: 'Paul Grey', company: 'GreyPlast', email: 'paul@greyplast.com', do_not_call: false },
      ],
      campaign_enrollments: [
        { id: 'er1', organization_id: orgId, campaign_id: campId, lead_id: 'lr1', state: 'queued', email_status: 'pending', email_attempts: 0 },
      ],
    });

    const svc = new EmailCampaignService(db);
    // First attempt hits 429 rate-limit -> scheduled for retry
    const first = await svc.launchCampaign(campId, orgId, 'admin-1', {
      senderOverride: { async send() { return { ok: false, retryable: true, error: 'Resend returned 429.' }; } },
    });
    assert.equal(first.retried, 1);
    assert.ok(['retry', 'retrying'].includes(db.tables.campaign_enrollments[0].email_status));
    assert.ok(db.tables.campaign_enrollments[0].email_next_attempt_at);

    // Retry failed/retry recovers cleanly when Resend responds 200
    const recovered = await svc.retryFailed(campId, orgId, 'admin-1', {
      senderOverride: { async send() { return { ok: true, id: 're_recovered_1' }; } },
    });
    assert.equal(recovered.requeued, 1);
    assert.equal(recovered.batch.sent, 1);
    assert.equal(db.tables.campaign_enrollments[0].email_status, 'sent');
    assert.equal(db.tables.campaign_enrollments[0].email_resend_id, 're_recovered_1');
  });

  // -------------------------------------------------------------------------
  // 4. RESEND WEBHOOK DELIVERY / OPEN / CLICK / BOUNCE / COMPLAINT SYNC
  // -------------------------------------------------------------------------
  await test('7. Resend webhook parser and delivery processor sync delivered, opened, clicked, bounced & enrollment state', async () => {
    for (const evtType of ['email.sent', 'email.delivered', 'email.opened', 'email.clicked', 'email.bounced', 'email.complained', 'email.failed']) {
      const parsed = parseResendWebhook({
        type: evtType,
        created_at: '2026-12-13T10:00:00Z',
        data: { email_id: 're_wh_123', to: ['buyer@plastics.com'] },
      });
      assert.ok(parsed, `parseResendWebhook must parse ${evtType}`);
      assert.equal(parsed.type, evtType);
      assert.equal(parsed.resendId, 're_wh_123');
    }

    const store = new MemoryEmailStore();
    const syncedEnrollments = [];
    store.syncEnrollmentByResendId = async (resendId, eventType, occurredAt) => {
      syncedEnrollments.push({ resendId, eventType, occurredAt });
    };

    const job = await store.createJob({
      organizationId: 'org-wh',
      callId: 'call-wh-1',
      leadId: 'lead-wh-1',
      campaignId: 'camp-wh-1',
      now: '2026-12-13T10:00:00Z',
    });
    const msg = await store.insertQueuedMessage(
      {
        jobId: job.id,
        organizationId: 'org-wh',
        leadId: 'lead-wh-1',
        campaignId: 'camp-wh-1',
        callId: 'call-wh-1',
        toEmail: 'buyer@plastics.com',
        fromEmail: 'RM Group <sales@rmrg.be>',
        replyTo: 'sales@rmrg.be',
        subject: 'Plastic Supply Inquiry',
        htmlBody: '<p>Hello</p>',
        textBody: 'Hello',
        category: 'email_campaign',
        idempotencyKey: 'wh-test-1',
      },
      '2026-12-13T10:00:00Z'
    );
    await store.updateMessage(msg.id, { status: 'accepted', resendId: 're_wh_123', acceptedAt: '2026-12-13T10:00:01Z' }, '2026-12-13T10:00:01Z');

    // Delivered -> Opened -> Clicked -> Duplicate Opened
    const d1 = await applyResendDelivery(store, {
      providerEventId: 'evt_del_1',
      type: 'email.delivered',
      resendId: 're_wh_123',
      recipient: 'buyer@plastics.com',
      occurredAt: '2026-12-13T10:01:00Z',
    });
    assert.equal(d1.applied, true);

    const o1 = await applyResendDelivery(store, {
      providerEventId: 'evt_open_1',
      type: 'email.opened',
      resendId: 're_wh_123',
      recipient: 'buyer@plastics.com',
      occurredAt: '2026-12-13T10:02:00Z',
    });
    assert.equal(o1.applied, true);

    const c1 = await applyResendDelivery(store, {
      providerEventId: 'evt_click_1',
      type: 'email.clicked',
      resendId: 're_wh_123',
      recipient: 'buyer@plastics.com',
      occurredAt: '2026-12-13T10:03:00Z',
    });
    assert.equal(c1.applied, true);

    // Duplicate providerEventId must be rejected cleanly
    const dup = await applyResendDelivery(store, {
      providerEventId: 'evt_open_1',
      type: 'email.opened',
      resendId: 're_wh_123',
      recipient: 'buyer@plastics.com',
      occurredAt: '2026-12-13T10:04:00Z',
    });
    assert.equal(dup.duplicate, true);
    assert.equal(dup.applied, false);

    const updatedMsg = await store.findMessageByResendId('re_wh_123');
    assert.equal(updatedMsg.status, 'delivered');
    assert.equal(updatedMsg.openedAt, '2026-12-13T10:02:00Z');
    assert.equal(updatedMsg.clickedAt, '2026-12-13T10:03:00Z');
    assert.deepEqual(
      syncedEnrollments.map((s) => s.eventType),
      ['email.delivered', 'email.opened', 'email.clicked']
    );
  });

  // -------------------------------------------------------------------------
  // 5. COMBINED CALLING + EMAIL AUTOMATION RULES
  // -------------------------------------------------------------------------
  await test('8. Combined automation routes NO_ANSWER -> email, QUALIFIED -> configured template, NOT_INTERESTED -> none, DO_NOT_CALL -> suppress', async () => {
    assert.equal(normalizeOutcomeToAutomationKey('NO_ANSWER'), 'no_answer');
    assert.equal(normalizeOutcomeToAutomationKey('QUALIFIED'), 'qualified');
    assert.equal(normalizeOutcomeToAutomationKey('NOT_INTERESTED'), 'not_interested');
    assert.equal(normalizeOutcomeToAutomationKey('DO_NOT_CALL'), 'do_not_call');

    const safeRules = mergeAutomationRules({
      do_not_call: { enabled: false, action: 'send_template' }, // Must be overridden by safety invariant!
    });
    assert.equal(safeRules.do_not_call.action, 'suppress');

    const orgId = 'org-comb';
    const campId = 'camp-comb-1';
    const db = createMockSupabase({
      email_automation_settings: [
        { organization_id: orgId, sender_name: 'RM Group', sender_email: 'sales@rmrg.be', hourly_send_limit: 50, paused: false },
      ],
      email_templates: [
        { id: 'tpl-no-ans', organization_id: orgId, name: 'Missed Call Intro', subject: 'Tried reaching {{company_name}}', body_text: 'Hi {{first_name}}, we called {{company_name}}.' },
        { id: 'tpl-qual', organization_id: orgId, name: 'Qualified Next Steps', subject: 'Next Steps — {{company_name}}', body_text: 'Hi {{first_name}}, thank you for confirming stock at {{company_name}}.' },
      ],
      campaigns: [
        {
          id: campId,
          organization_id: orgId,
          name: 'Combined Plastics Outreach',
          campaign_type: 'combined',
          status: 'running',
          email_sender_name: 'RM Group',
          email_sender_address: 'sales@rmrg.be',
          automation_rules: {
            no_answer: { enabled: true, action: 'send_template', templateId: 'tpl-no-ans' },
            qualified: { enabled: true, action: 'send_template', templateId: 'tpl-qual' },
            not_interested: { enabled: false, action: 'none', templateId: null },
            do_not_call: { enabled: true, action: 'suppress', templateId: null },
          },
        },
      ],
      leads: [
        { id: 'lc1', organization_id: orgId, name: 'Anna Lee', company: 'AlphaFilm', email: 'anna@alphafilm.com', do_not_call: false },
        { id: 'lc2', organization_id: orgId, name: 'Ben Ford', company: 'BetaResin', email: 'ben@betaresin.com', do_not_call: false },
        { id: 'lc3', organization_id: orgId, name: 'Carl No', company: 'GammaPack', email: 'carl@gammapack.com', do_not_call: false },
        { id: 'lc4', organization_id: orgId, name: 'Dana Stop', company: 'DeltaPlast', email: 'dana@deltaplast.com', do_not_call: false },
      ],
      campaign_enrollments: [
        { id: 'ec1', organization_id: orgId, campaign_id: campId, lead_id: 'lc1', state: 'queued', email_status: 'pending', email_attempts: 0 },
        { id: 'ec2', organization_id: orgId, campaign_id: campId, lead_id: 'lc2', state: 'completed', email_status: 'pending', email_attempts: 0 },
        { id: 'ec3', organization_id: orgId, campaign_id: campId, lead_id: 'lc3', state: 'completed', email_status: 'pending', email_attempts: 0 },
        { id: 'ec4', organization_id: orgId, campaign_id: campId, lead_id: 'lc4', state: 'dnc', email_status: 'pending', email_attempts: 0 },
      ],
    });

    const sent = [];
    const mockSender = {
      async send(input) {
        sent.push(input);
        return { ok: true, id: `re_comb_${sent.length}` };
      },
    };

    const r1 = await executeCombinedPostCallAutomation(db, {
      organizationId: orgId, campaignId: campId, leadId: 'lc1', callId: 'call-1', rawOutcome: 'NO_ANSWER', senderOverride: mockSender,
    });
    assert.equal(r1.handled, true);
    assert.equal(r1.action, 'send_template');
    assert.equal(r1.emailStatus, 'sent');
    assert.ok(sent[0].subject.includes('Tried reaching AlphaFilm'));

    const r2 = await executeCombinedPostCallAutomation(db, {
      organizationId: orgId, campaignId: campId, leadId: 'lc2', callId: 'call-2', rawOutcome: 'QUALIFIED', senderOverride: mockSender,
    });
    assert.equal(r2.handled, true);
    assert.equal(r2.emailStatus, 'sent');
    assert.ok(sent[1].subject.includes('Next Steps — BetaResin'));

    const r3 = await executeCombinedPostCallAutomation(db, {
      organizationId: orgId, campaignId: campId, leadId: 'lc3', callId: 'call-3', rawOutcome: 'NOT_INTERESTED', senderOverride: mockSender,
    });
    assert.equal(r3.handled, true);
    assert.equal(r3.action, 'none');
    assert.equal(r3.emailStatus, 'skipped');

    const r4 = await executeCombinedPostCallAutomation(db, {
      organizationId: orgId, campaignId: campId, leadId: 'lc4', callId: 'call-4', rawOutcome: 'DO_NOT_CALL', senderOverride: mockSender,
    });
    assert.equal(r4.handled, true);
    assert.equal(r4.action, 'suppress');
    assert.equal(r4.emailStatus, 'suppressed');
    assert.equal(sent.length, 2, 'NOT_INTERESTED and DO_NOT_CALL must never send emails');
    assert.ok(
      db.tables.email_suppressions.some((s) => s.email === 'dana@deltaplast.com'),
      'DO_NOT_CALL must add lead email to email_suppressions immediately'
    );
  });

  // -------------------------------------------------------------------------
  // 6. ROUTES, UI COMPONENTS & SECURITY HYGIENE CHECKS
  // -------------------------------------------------------------------------
  await test('9. All new API routes, pages, and UI modules exist with auth enforcement and zero hardcoded secrets', () => {
    const requiredFiles = [
      'services/retell/RetellHealthService.ts',
      'app/api/retell/status/route.ts',
      'features/settings/RetellStatusCard.tsx',
      'services/email/email-templates.service.ts',
      'services/email/email-campaign.service.ts',
      'services/email/combined-automation.service.ts',
      'app/api/email/settings/route.ts',
      'app/api/email/templates/route.ts',
      'app/api/email/templates/[id]/route.ts',
      'app/api/email/templates/[id]/duplicate/route.ts',
      'app/api/email/campaigns/[id]/actions/route.ts',
      'app/api/campaigns/[id]/history/route.ts',
      'app/(app)/campaigns/[id]/page.tsx',
      'features/emails/EmailSenderSettingsPanel.tsx',
      'features/emails/EmailTemplatesManager.tsx',
      'features/emails/EmailCampaignsTab.tsx',
      'supabase/migrations/20261213000001_campaigns_email_templates_and_automation.sql',
    ];

    for (const rel of requiredFiles) {
      const full = path.resolve(ROOT, rel);
      assert.ok(fs.existsSync(full), `Missing required file: ${rel}`);
      const content = fs.readFileSync(full, 'utf8');
      assert.ok(!/re_[A-Za-z0-9]{20,}/.test(content), `Potential hardcoded Resend key in ${rel}`);
      assert.ok(!/key_[A-Za-z0-9]{20,}/.test(content), `Potential hardcoded Retell key in ${rel}`);
      assert.ok(!/sk-ant-[A-Za-z0-9-]{20,}/.test(content), `Potential hardcoded Anthropic key in ${rel}`);
      if (rel.startsWith('app/api/')) {
        assert.ok(content.includes('authenticateRequest'), `API route ${rel} must enforce authenticateRequest`);
      }
    }
  });

  console.log(`\nALL ${passed} MASTER RETELL + EMAIL CAMPAIGN + COMBINED AUTOMATION TESTS PASSED!\n`);
})();
