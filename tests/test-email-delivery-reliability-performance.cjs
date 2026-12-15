/**
 * RM DIALER — COMPLETE EMAIL DELIVERY, CAMPAIGN RELIABILITY & PERFORMANCE SUITE (14 SCENARIOS)
 *
 * Tests all 14 mandatory production scenarios against the real EmailCampaignService,
 * applyResendDelivery webhook processor, corporate signature renderer, and atomic DB RPCs
 * using a faithful in-memory Supabase harness & mocked Resend sender.
 *
 * ZERO real outbound emails or phone calls are sent.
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

const { EmailCampaignService } = loadTs('services/email/email-campaign.service.ts');
const { applyResendDelivery } = loadTs('services/email/delivery.ts');
const { MemoryEmailStore } = loadTs('services/email/memory-store.ts');
const { OFFICIAL_RM_LEGAL_DISCLAIMER, CORPORATE_SIGNATURE_HTML_MARKER } = loadTs('services/email/corporate-signature-renderer.ts');

const EMAIL_RE = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

/**
 * Faithful in-memory Supabase harness mirroring migration 20261215000001:
 * - campaign_email_jobs with UNIQUE (organization_id, campaign_id, lead_id, email_action)
 * - enqueue_campaign_email_jobs RPC (no global cross-campaign dedup!)
 * - claim_campaign_email_jobs RPC (atomic FOR UPDATE SKIP LOCKED)
 * - reclaim_stale_campaign_email_jobs RPC (never resends resend_id != null!)
 * - acquire_worker_lease / release_worker_lease RPCs
 * - get_campaign_email_delivery_stats RPC (exact 12 metrics + emailComplete)
 */
function createInMemorySupabase() {
  let seq = 1;
  const nextId = (prefix) => `${prefix}_${seq++}`;

  const tables = {
    email_automation_settings: [
      {
        organization_id: 'org_1',
        sender_name: 'RM Group',
        sender_email: 'ubaid@rmrg.be',
        reply_to_email: 'ubaid@rmrg.be',
        company_signature: '',
        hourly_send_limit: 100000,
        paused: false,
      },
    ],
    email_suppressions: [],
    email_templates: [
      {
        id: 'tpl_1',
        organization_id: 'org_1',
        name: 'RM Plastics Sourcing',
        subject: 'Plastics Sourcing Opportunity for {{company_name}}',
        body_text: 'Hello {{first_name}},\n\nRM Group is sourcing surplus PP and HDPE material from {{company_name}}.\n\nBest regards,',
      },
    ],
    campaigns: [],
    leads: [],
    campaign_enrollments: [],
    campaign_email_jobs: [],
    email_messages: [],
    audit_logs: [],
    background_worker_locks: [],
  };

  function matchFilters(row, filters) {
    for (const f of filters) {
      if (f.type === 'eq') {
        if (row[f.col] !== f.val) return false;
      } else if (f.type === 'in') {
        if (!f.vals.includes(row[f.col])) return false;
      } else if (f.type === 'gte') {
        if (!row[f.col] || String(row[f.col]) < String(f.val)) return false;
      } else if (f.type === 'is') {
        if (f.val === null && row[f.col] !== null && row[f.col] !== undefined) return false;
      } else if (f.type === 'ilike') {
        const needle = String(f.val).replace(/%/g, '').toLowerCase();
        if (!String(row[f.col] || '').toLowerCase().includes(needle)) return false;
      }
    }
    return true;
  }

  function makeQuery(tableName) {
    const state = {
      op: 'select',
      selectCols: '*',
      selectOpts: null,
      payload: null,
      filters: [],
      limitVal: null,
      single: false,
      returnRows: false,
    };

    const q = {
      select(cols = '*', opts = null) {
        if (state.op === 'insert' || state.op === 'update') {
          state.returnRows = true;
        } else {
          state.op = 'select';
          state.selectCols = cols;
          state.selectOpts = opts;
        }
        return q;
      },
      insert(val) {
        state.op = 'insert';
        state.payload = Array.isArray(val) ? val : [val];
        return q;
      },
      update(val) {
        state.op = 'update';
        state.payload = val;
        return q;
      },
      eq(col, val) {
        state.filters.push({ type: 'eq', col, val });
        return q;
      },
      in(col, vals) {
        state.filters.push({ type: 'in', col, vals });
        return q;
      },
      gte(col, val) {
        state.filters.push({ type: 'gte', col, val });
        return q;
      },
      is(col, val) {
        state.filters.push({ type: 'is', col, val });
        return q;
      },
      ilike(col, val) {
        state.filters.push({ type: 'ilike', col, val });
        return q;
      },
      or() {
        return q;
      },
      order() {
        return q;
      },
      limit(n) {
        state.limitVal = n;
        return q;
      },
      maybeSingle() {
        state.single = true;
        return q.execute();
      },
      execute() {
        const list = tables[tableName] || (tables[tableName] = []);
        if (state.op === 'insert') {
          const inserted = [];
          for (const item of state.payload) {
            const row = { id: item.id || nextId(tableName.slice(0, 4)), ...item };
            list.push(row);
            inserted.push(row);
          }
          const data = state.single ? inserted[0] || null : inserted;
          return Promise.resolve({ data, error: null });
        }
        if (state.op === 'update') {
          const updated = [];
          for (const row of list) {
            if (matchFilters(row, state.filters)) {
              Object.assign(row, state.payload);
              updated.push(row);
            }
          }
          const data = state.single ? updated[0] || null : updated;
          return Promise.resolve({ data, error: null });
        }
        // select
        let matched = list.filter((row) => matchFilters(row, state.filters));
        const total = matched.length;
        if (state.limitVal !== null) matched = matched.slice(0, state.limitVal);
        if (state.selectOpts && state.selectOpts.head) {
          return Promise.resolve({ data: null, count: total, error: null });
        }
        const data = state.single ? matched[0] || null : matched;
        return Promise.resolve({ data, count: total, error: null });
      },
      then(resolve, reject) {
        return q.execute().then(resolve, reject);
      },
    };
    return q;
  }

  const supabase = {
    _tables: tables,
    from(tableName) {
      return makeQuery(tableName);
    },
    async rpc(fn, args = {}) {
      if (fn === 'enqueue_campaign_email_jobs') {
        const orgId = args.p_organization_id;
        const campId = args.p_campaign_id;
        const action = args.p_email_action || 'campaign_send';
        const enrollments = tables.campaign_enrollments.filter(
          (e) => e.organization_id === orgId && e.campaign_id === campId
        );
        const leadMap = new Map(tables.leads.map((l) => [l.id, l]));
        const suppSet = new Set(
          tables.email_suppressions
            .filter((s) => s.organization_id === orgId)
            .map((s) => String(s.email).trim().toLowerCase())
        );
        const existingKeys = new Set(
          tables.campaign_email_jobs
            .filter((j) => j.organization_id === orgId && j.campaign_id === campId && j.email_action === action)
            .map((j) => j.lead_id)
        );
        let enqueued = 0;
        let skippedInvalid = 0;
        let skippedSuppressed = 0;
        const nowIso = new Date().toISOString();

        for (const e of enrollments) {
          if (existingKeys.has(e.lead_id)) continue;
          const l = leadMap.get(e.lead_id);
          if (!l || l.deleted_at) continue;
          const clean = String(l.email || '').trim().toLowerCase();
          let status = 'queued';
          let lastError = null;
          if (l.do_not_call) {
            status = 'skipped';
            lastError = 'Skipped: Lead is on Do Not Call / Do Not Contact list.';
            skippedSuppressed++;
          } else if (!clean || !EMAIL_RE.test(clean)) {
            status = 'skipped';
            lastError = clean
              ? `Skipped: Invalid email address format (${clean}).`
              : 'Skipped: Lead has no email address.';
            skippedInvalid++;
          } else if (suppSet.has(clean)) {
            status = 'skipped';
            lastError = 'Skipped: Email address is on suppression list.';
            skippedSuppressed++;
          } else {
            enqueued++;
          }

          tables.campaign_email_jobs.push({
            id: nextId('job'),
            organization_id: orgId,
            campaign_id: campId,
            lead_id: e.lead_id,
            enrollment_id: e.id,
            email_action: action,
            idempotency_key: `camp_email:${campId}:${e.lead_id}:${action}`,
            recipient_email: clean || null,
            status,
            attempts: 0,
            max_attempts: 5,
            next_attempt_at: null,
            locked_by: null,
            locked_at: null,
            lock_expires_at: null,
            resend_id: null,
            email_message_id: null,
            processing_ms: null,
            last_error: lastError,
            last_http_status: null,
            sent_at: null,
            delivered_at: null,
            opened_at: null,
            clicked_at: null,
            bounced_at: null,
            created_at: nowIso,
            updated_at: nowIso,
          });
          if (['pending', 'skipped', 'queued'].includes(e.email_status || 'pending')) {
            e.email_status =
              status === 'queued'
                ? 'queued'
                : lastError && lastError.includes('no email address')
                  ? 'skipped_no_email'
                  : lastError && lastError.includes('suppression')
                    ? 'suppressed'
                    : 'skipped';
            e.email_last_error = lastError;
          }
        }
        return {
          data: {
            totalAssigned: enrollments.length,
            enqueued,
            skippedInvalid,
            skippedSuppressed,
          },
          error: null,
        };
      }

      if (fn === 'reclaim_stale_campaign_email_jobs') {
        const orgId = args.p_organization_id;
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        let reclaimed = 0;
        for (const j of tables.campaign_email_jobs) {
          if (orgId && j.organization_id !== orgId) continue;
          if (j.status !== 'processing') continue;
          if (!j.lock_expires_at || Date.parse(j.lock_expires_at) >= nowMs) continue;
          if (j.resend_id) {
            j.status = 'sent';
            j.sent_at = j.sent_at || nowIso;
          } else if (j.attempts < j.max_attempts) {
            j.status = 'retrying';
            j.next_attempt_at = nowIso;
            j.last_error = j.last_error || 'Recovered from interrupted worker lease.';
          } else {
            j.status = 'failed';
            j.last_error = j.last_error || 'Worker lease expired after maximum retry attempts.';
          }
          j.locked_by = null;
          j.locked_at = null;
          j.lock_expires_at = null;
          j.updated_at = nowIso;
          reclaimed++;
        }
        return { data: reclaimed, error: null };
      }

      if (fn === 'claim_campaign_email_jobs') {
        await supabase.rpc('reclaim_stale_campaign_email_jobs', { p_organization_id: args.p_organization_id });
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const limit = Math.min(Math.max(args.p_batch_size || 50, 1), 200);
        const leaseSec = args.p_lease_seconds || 180;
        const workerId = args.p_worker_id || 'worker';
        const campMap = new Map(tables.campaigns.map((c) => [c.id, c]));
        const claimed = [];
        for (const j of tables.campaign_email_jobs) {
          if (claimed.length >= limit) break;
          if (args.p_organization_id && j.organization_id !== args.p_organization_id) continue;
          if (args.p_campaign_id && j.campaign_id !== args.p_campaign_id) continue;
          if (!['queued', 'retrying'].includes(j.status)) continue;
          if (j.next_attempt_at && Date.parse(j.next_attempt_at) > nowMs) continue;
          const camp = campMap.get(j.campaign_id);
          if (!camp || camp.status !== 'running' || camp.email_campaign_status !== 'running' || camp.deleted_at) continue;
          // Atomic claim (equivalent to FOR UPDATE SKIP LOCKED)
          j.status = 'processing';
          j.locked_by = workerId;
          j.locked_at = nowIso;
          j.lock_expires_at = new Date(nowMs + leaseSec * 1000).toISOString();
          j.updated_at = nowIso;
          claimed.push({ ...j });
        }
        return { data: claimed, error: null };
      }

      if (fn === 'acquire_worker_lease') {
        const key = args.p_worker_key;
        const workerId = args.p_worker_id;
        const ttl = args.p_ttl_seconds || 120;
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const expiresIso = new Date(nowMs + ttl * 1000).toISOString();
        const existing = tables.background_worker_locks.find((l) => l.worker_key === key);
        if (!existing) {
          tables.background_worker_locks.push({
            worker_key: key,
            locked_by: workerId,
            locked_at: nowIso,
            expires_at: expiresIso,
            last_run_at: null,
            last_duration_ms: 0,
            last_processed_count: 0,
            last_error: null,
            rate_limit_hits: 0,
            total_runs: 0,
          });
          return { data: true, error: null };
        }
        if (!existing.expires_at || Date.parse(existing.expires_at) < nowMs || existing.locked_by === workerId) {
          existing.locked_by = workerId;
          existing.locked_at = nowIso;
          existing.expires_at = expiresIso;
          return { data: true, error: null };
        }
        return { data: false, error: null };
      }

      if (fn === 'release_worker_lease') {
        const existing = tables.background_worker_locks.find((l) => l.worker_key === args.p_worker_key);
        if (existing && (existing.locked_by === args.p_worker_id || !existing.locked_by)) {
          existing.locked_by = null;
          existing.expires_at = null;
          existing.last_run_at = new Date().toISOString();
          existing.last_duration_ms = args.p_duration_ms || 0;
          existing.last_processed_count = args.p_processed || 0;
          existing.last_error = args.p_error || null;
          existing.rate_limit_hits = (existing.rate_limit_hits || 0) + (args.p_rate_limits || 0);
          existing.total_runs = (existing.total_runs || 0) + 1;
        }
        return { data: null, error: null };
      }

      if (fn === 'get_campaign_email_delivery_stats') {
        const orgId = args.p_organization_id;
        const campId = args.p_campaign_id;
        const enrollments = tables.campaign_enrollments.filter(
          (e) => e.organization_id === orgId && e.campaign_id === campId
        );
        const leadMap = new Map(tables.leads.map((l) => [l.id, l]));
        let validEmailAddresses = 0;
        for (const e of enrollments) {
          const l = leadMap.get(e.lead_id);
          if (l?.email && EMAIL_RE.test(String(l.email).trim().toLowerCase())) validEmailAddresses++;
        }
        const jobs = tables.campaign_email_jobs.filter(
          (j) => j.organization_id === orgId && j.campaign_id === campId
        );
        let queued = 0, processing = 0, sent = 0, delivered = 0, opened = 0, clicked = 0, bounced = 0, failed = 0, awaitingRetry = 0, skipped = 0;
        for (const j of jobs) {
          if (j.status === 'queued') queued++;
          else if (j.status === 'processing') processing++;
          else if (j.status === 'retrying') awaitingRetry++;
          else if (j.status === 'failed') failed++;
          else if (j.status === 'skipped' || j.status === 'cancelled') skipped++;
          if (['sent', 'delivered', 'opened', 'clicked'].includes(j.status)) sent++;
          if (['delivered', 'opened', 'clicked'].includes(j.status) || j.delivered_at) delivered++;
          if (['opened', 'clicked'].includes(j.status) || j.opened_at) opened++;
          if (j.status === 'clicked' || j.clicked_at) clicked++;
          if (['bounced', 'complained'].includes(j.status) || j.bounced_at) bounced++;
        }
        const remaining = queued + processing + awaitingRetry;
        return {
          data: {
            totalAssignedLeads: enrollments.length,
            validEmailAddresses,
            queued,
            processing,
            sent,
            delivered,
            opened,
            clicked,
            bounced,
            failed,
            awaitingRetry,
            skippedOrSuppressed: skipped,
            remaining,
            emailComplete: remaining === 0 && enrollments.length > 0,
          },
          error: null,
        };
      }

      return { data: null, error: { message: `Unknown RPC: ${fn}` } };
    },
  };

  return supabase;
}

function seedCampaign(sb, { id, name, type = 'email', leadIds = [] }) {
  sb._tables.campaigns.push({
    id,
    organization_id: 'org_1',
    name,
    campaign_type: type,
    status: 'draft',
    email_campaign_status: 'draft',
    email_template_id: 'tpl_1',
    email_sender_name: 'RM Group',
    email_sender_address: 'ubaid@rmrg.be',
    email_reply_to: 'ubaid@rmrg.be',
    deleted_at: null,
    created_at: new Date().toISOString(),
  });
  for (const leadId of leadIds) {
    sb._tables.campaign_enrollments.push({
      id: `enr_${id}_${leadId}`,
      organization_id: 'org_1',
      campaign_id: id,
      lead_id: leadId,
      state: 'queued',
      email_status: 'pending',
      email_attempts: 0,
      created_at: new Date().toISOString(),
    });
  }
}

function seedLead(sb, { id, name, company, email, do_not_call = false }) {
  sb._tables.leads.push({
    id,
    organization_id: 'org_1',
    name,
    first_name: name.split(' ')[0],
    last_name: name.split(' ').slice(1).join(' '),
    company,
    email,
    phone: '+3232961737',
    do_not_call,
    deleted_at: null,
  });
}

let passed = 0;
async function runTest(name, fn) {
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
  console.log('\nRunning 14-Scenario Email Delivery, Reliability & Performance Suite...\n');

  // ---------------------------------------------------------------------------
  // SCENARIO 1: One lead in one email campaign (queued -> sent -> webhook delivered)
  // ---------------------------------------------------------------------------
  await runTest('Scenario 1: One lead in one email campaign (distinct sent vs delivered)', async () => {
    const sb = createInMemorySupabase();
    seedLead(sb, { id: 'lead_1', name: 'Sophie Peeters', company: 'Benelux Polymers NV', email: 'sophie@beneluxpolymers.be' });
    seedCampaign(sb, { id: 'camp_1', name: 'Campaign 1', leadIds: ['lead_1'] });

    const sentPayloads = [];
    const mockSender = {
      async send(input) {
        sentPayloads.push(input);
        return { ok: true, id: `re_${sentPayloads.length}` };
      },
    };

    const service = new EmailCampaignService(sb);
    const batch = await service.launchCampaign('camp_1', 'org_1', 'user_1', { senderOverride: mockSender });

    assert.equal(batch.sent, 1);
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].to, 'sophie@beneluxpolymers.be');
    assert.equal(sentPayloads[0].from, 'RM Group <ubaid@rmrg.be>');
    assert.equal(sentPayloads[0].replyTo, 'ubaid@rmrg.be');
    assert.ok(sentPayloads[0].subject.includes('Benelux Polymers NV'));

    // Immediately after Resend accept: status MUST be 'sent' (NOT 'delivered')
    const statsBeforeWebhook = await service.getCampaignEmailDeliveryStats('camp_1', 'org_1');
    assert.equal(statsBeforeWebhook.sent, 1);
    assert.equal(statsBeforeWebhook.delivered, 0, 'Must NOT mark delivered merely on Resend acceptance');
    assert.equal(statsBeforeWebhook.remaining, 0);
    assert.equal(statsBeforeWebhook.emailComplete, true);
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 2: Same lead in 3 different campaigns -> 3 separate emails!
  // ---------------------------------------------------------------------------
  await runTest('Scenario 2: Same lead in 3 different campaigns receives 3 independent emails', async () => {
    const sb = createInMemorySupabase();
    seedLead(sb, { id: 'lead_shared', name: 'Marc Janssens', company: 'Antwerp Plastics', email: 'marc@antwerpplastics.be' });
    seedCampaign(sb, { id: 'camp_A', name: 'Campaign A', leadIds: ['lead_shared'] });
    seedCampaign(sb, { id: 'camp_B', name: 'Campaign B', leadIds: ['lead_shared'] });
    seedCampaign(sb, { id: 'camp_C', name: 'Campaign C', leadIds: ['lead_shared'] });

    const sentKeys = [];
    const mockSender = {
      async send(input) {
        sentKeys.push(input.idempotencyKey);
        return { ok: true, id: `re_multi_${sentKeys.length}` };
      },
    };

    const service = new EmailCampaignService(sb);
    const resA = await service.launchCampaign('camp_A', 'org_1', 'user_1', { senderOverride: mockSender });
    const resB = await service.launchCampaign('camp_B', 'org_1', 'user_1', { senderOverride: mockSender });
    const resC = await service.launchCampaign('camp_C', 'org_1', 'user_1', { senderOverride: mockSender });

    assert.equal(resA.sent, 1);
    assert.equal(resB.sent, 1);
    assert.equal(resC.sent, 1);
    assert.equal(sentKeys.length, 3, 'Shared lead must receive 3 separate emails across 3 campaigns');
    assert.equal(new Set(sentKeys).size, 3, 'Each campaign must generate a distinct campaign-scoped idempotency key');
    assert.equal(sb._tables.campaign_email_jobs.length, 3);
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 3: Lead already emailed in Campaign A is included in Campaign B
  // ---------------------------------------------------------------------------
  await runTest('Scenario 3: Lead already emailed in Campaign A is NOT skipped in Campaign B', async () => {
    const sb = createInMemorySupabase();
    seedLead(sb, { id: 'lead_ab', name: 'Elena Rossi', company: 'Milano Regrind Srl', email: 'elena@milanoregrind.it' });
    seedCampaign(sb, { id: 'camp_prev', name: 'Previous Campaign A', leadIds: ['lead_ab'] });

    let sendCount = 0;
    const mockSender = {
      async send() {
        sendCount++;
        return { ok: true, id: `re_ab_${sendCount}` };
      },
    };

    const service = new EmailCampaignService(sb);
    const first = await service.launchCampaign('camp_prev', 'org_1', 'user_1', { senderOverride: mockSender });
    assert.equal(first.sent, 1);
    assert.equal(first.completedCampaign, true);

    // Now create Campaign B later with the exact same lead
    seedCampaign(sb, { id: 'camp_next', name: 'New Campaign B', leadIds: ['lead_ab'] });
    const second = await service.launchCampaign('camp_next', 'org_1', 'user_1', { senderOverride: mockSender });
    assert.equal(second.sent, 1, 'Lead already emailed in Campaign A must receive email from Campaign B');
    assert.equal(second.skippedDuplicate, 0);
    assert.equal(sendCount, 2);
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 4: 1,000-lead campaign progressive batched execution
  // ---------------------------------------------------------------------------
  await runTest('Scenario 4: 1,000-lead campaign progressive batched enqueue & concurrent processing', async () => {
    const sb = createInMemorySupabase();
    const leadIds = [];
    for (let i = 1; i <= 1000; i++) {
      const lid = `lead_1k_${i}`;
      seedLead(sb, { id: lid, name: `Buyer ${i}`, company: `Polymer Co ${i}`, email: `buyer${i}@polymerco.example` });
      leadIds.push(lid);
    }
    seedCampaign(sb, { id: 'camp_1k', name: '1,000 Lead Campaign', leadIds });

    let sent = 0;
    const mockSender = {
      async send() {
        sent++;
        return { ok: true, id: `re_1k_${sent}` };
      },
    };

    const t0 = Date.now();
    const service = new EmailCampaignService(sb);
    await service.launchCampaign('camp_1k', 'org_1', 'user_1', { batchSize: 200, concurrency: 10, senderOverride: mockSender });

    // Drain remaining batches progressively
    let safety = 0;
    while (safety < 15) {
      safety++;
      const res = await service.processBatch('camp_1k', 'org_1', { batchSize: 200, concurrency: 10, senderOverride: mockSender });
      if (res.completedCampaign) break;
    }
    const elapsedMs = Date.now() - t0;

    const stats = await service.getCampaignEmailDeliveryStats('camp_1k', 'org_1');
    assert.equal(stats.totalAssignedLeads, 1000);
    assert.equal(stats.validEmailAddresses, 1000);
    assert.equal(stats.sent, 1000);
    assert.equal(stats.remaining, 0);
    assert.equal(stats.emailComplete, true);
    assert.equal(sent, 1000);
    assert.ok(elapsedMs < 15000, `1,000-lead batch queue took too long: ${elapsedMs}ms`);
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 5: 5,000-lead campaign progressive batched execution
  // ---------------------------------------------------------------------------
  await runTest('Scenario 5: 5,000-lead campaign scales cleanly with progressive batching', async () => {
    const sb = createInMemorySupabase();
    const leadIds = [];
    for (let i = 1; i <= 5000; i++) {
      const lid = `lead_5k_${i}`;
      seedLead(sb, { id: lid, name: `Supplier ${i}`, company: `Film Corp ${i}`, email: `sup${i}@filmcorp.example` });
      leadIds.push(lid);
    }
    seedCampaign(sb, { id: 'camp_5k', name: '5,000 Lead Campaign', leadIds });

    let sent = 0;
    const mockSender = {
      async send() {
        sent++;
        return { ok: true, id: `re_5k_${sent}` };
      },
    };

    const service = new EmailCampaignService(sb);
    await service.launchCampaign('camp_5k', 'org_1', 'user_1', { batchSize: 200, concurrency: 10, senderOverride: mockSender });
    // Verify not marked complete while remaining > 0
    const midStats = await service.getCampaignEmailDeliveryStats('camp_5k', 'org_1');
    assert.equal(midStats.sent, 200);
    assert.equal(midStats.remaining, 4800);
    assert.equal(midStats.emailComplete, false, 'Must NEVER report complete while 4,800 emails remain queued');

    let batches = 0;
    while (batches < 40) {
      batches++;
      const res = await service.processBatch('camp_5k', 'org_1', { batchSize: 200, concurrency: 10, senderOverride: mockSender });
      if (res.completedCampaign) break;
    }

    const finalStats = await service.getCampaignEmailDeliveryStats('camp_5k', 'org_1');
    assert.equal(finalStats.totalAssignedLeads, 5000);
    assert.equal(finalStats.sent, 5000);
    assert.equal(finalStats.remaining, 0);
    assert.equal(finalStats.emailComplete, true);
    assert.equal(sent, 5000);
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 6: Invalid email addresses skipped cleanly without blocking valid leads
  // ---------------------------------------------------------------------------
  await runTest('Scenario 6: Invalid/missing email addresses skipped clearly without blocking valid leads', async () => {
    const sb = createInMemorySupabase();
    seedLead(sb, { id: 'l_valid', name: 'Valid Lead', company: 'Good Plastics', email: 'valid@goodplastics.be' });
    seedLead(sb, { id: 'l_empty', name: 'Empty Email', company: 'NoMail Ltd', email: '' });
    seedLead(sb, { id: 'l_bad', name: 'Bad Email', company: 'Typo Corp', email: 'not-an-email' });
    seedLead(sb, { id: 'l_dnc', name: 'DNC Lead', company: 'DoNotContact', email: 'dnc@example.com', do_not_call: true });
    seedCampaign(sb, { id: 'camp_inv', name: 'Mixed Validity', leadIds: ['l_valid', 'l_empty', 'l_bad', 'l_dnc'] });

    const sentTo = [];
    const mockSender = {
      async send(input) {
        sentTo.push(input.to);
        return { ok: true, id: 're_valid_1' };
      },
    };

    const service = new EmailCampaignService(sb);
    const res = await service.launchCampaign('camp_inv', 'org_1', 'user_1', { senderOverride: mockSender });
    assert.equal(res.sent, 1);
    assert.deepEqual(sentTo, ['valid@goodplastics.be']);

    const stats = await service.getCampaignEmailDeliveryStats('camp_inv', 'org_1');
    assert.equal(stats.totalAssignedLeads, 4);
    assert.equal(stats.validEmailAddresses, 2); // valid + dnc have syntactically valid emails
    assert.equal(stats.sent, 1);
    assert.equal(stats.skippedOrSuppressed, 3);
    assert.equal(stats.remaining, 0);
    assert.equal(stats.emailComplete, true);

    const badJob = sb._tables.campaign_email_jobs.find((j) => j.lead_id === 'l_bad');
    assert.equal(badJob.status, 'skipped');
    assert.ok(badJob.last_error.includes('Invalid email address'));
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 7: Resend temporary errors (500) & HTTP 429 rate limits + permanent 4xx
  // ---------------------------------------------------------------------------
  await runTest('Scenario 7: Resend 429 rate limits & 500 errors trigger backoff retries; permanent 400 marks failed', async () => {
    const sb = createInMemorySupabase();
    seedLead(sb, { id: 'l_429', name: 'Rate Limited', company: 'Co A', email: 'rate@coa.example' });
    seedLead(sb, { id: 'l_500', name: 'Server Err', company: 'Co B', email: 'srv@cob.example' });
    seedLead(sb, { id: 'l_400', name: 'Permanent Fail', company: 'Co C', email: 'perm@coc.example' });
    seedLead(sb, { id: 'l_ok', name: 'Success Lead', company: 'Co D', email: 'ok@cod.example' });
    seedCampaign(sb, { id: 'camp_err', name: 'Error Handling', leadIds: ['l_429', 'l_500', 'l_400', 'l_ok'] });

    let call429 = 0;
    let call500 = 0;
    const mockSender = {
      async send(input) {
        if (input.to === 'rate@coa.example') {
          call429++;
          if (call429 === 1) {
            return { ok: false, retryable: true, statusCode: 429, retryAfterSeconds: 2, error: 'Too Many Requests' };
          }
          return { ok: true, id: 're_429_recovered' };
        }
        if (input.to === 'srv@cob.example') {
          call500++;
          if (call500 === 1) {
            return { ok: false, retryable: true, statusCode: 503, error: 'Resend temporary outage' };
          }
          return { ok: true, id: 're_500_recovered' };
        }
        if (input.to === 'perm@coc.example') {
          return { ok: false, retryable: false, statusCode: 422, error: 'Invalid recipient domain' };
        }
        return { ok: true, id: 're_ok_1' };
      },
    };

    const service = new EmailCampaignService(sb);
    const batch1 = await service.launchCampaign('camp_err', 'org_1', 'user_1', { senderOverride: mockSender });
    assert.equal(batch1.sent, 1, 'Valid lead must succeed even when sibling leads fail');
    assert.equal(batch1.retried, 2, '429 and 503 must transition to retrying');
    assert.equal(batch1.rateLimited, 1, '429 must increment rateLimited telemetry');
    assert.equal(batch1.failed, 1, '422 permanent error must mark failed');
    assert.equal(batch1.completedCampaign, false, 'Campaign must NOT complete while awaitingRetry > 0');

    const midStats = await service.getCampaignEmailDeliveryStats('camp_err', 'org_1');
    assert.equal(midStats.awaitingRetry, 2);
    assert.equal(midStats.failed, 1);
    assert.equal(midStats.sent, 1);
    assert.equal(midStats.emailComplete, false);

    // Simulate backoff elapsed -> retry jobs succeed without resending l_ok!
    for (const j of sb._tables.campaign_email_jobs) {
      if (j.status === 'retrying') j.next_attempt_at = new Date(Date.now() - 1000).toISOString();
    }
    const batch2 = await service.processBatch('camp_err', 'org_1', { senderOverride: mockSender });
    assert.equal(batch2.sent, 2, 'Both retried jobs must recover and send');
    assert.equal(batch2.completedCampaign, true);

    // Retry Failed button re-queues ONLY l_400 (never resends the 3 sent leads!)
    let retrySendTargets = [];
    const retrySender = {
      async send(input) {
        retrySendTargets.push(input.to);
        return { ok: true, id: 're_400_fixed' };
      },
    };
    const retryRes = await service.retryFailed('camp_err', 'org_1', 'user_1', { senderOverride: retrySender });
    assert.equal(retryRes.requeued, 1);
    assert.deepEqual(retrySendTargets, ['perm@coc.example'], 'Retry Failed must ONLY resend failed jobs, never sent/delivered');
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 8: Worker interruption & stuck-job recovery (NEVER resends accepted!)
  // ---------------------------------------------------------------------------
  await runTest('Scenario 8: Worker crash recovery reclaims unsent jobs and preserves already-accepted jobs without resending', async () => {
    const sb = createInMemorySupabase();
    seedLead(sb, { id: 'l_stuck_unsent', name: 'Stuck Unsent', company: 'Crash A', email: 'unsent@crasha.example' });
    seedLead(sb, { id: 'l_stuck_sent', name: 'Stuck After Accept', company: 'Crash B', email: 'accepted@crashb.example' });
    seedCampaign(sb, { id: 'camp_crash', name: 'Crash Recovery', leadIds: ['l_stuck_unsent', 'l_stuck_sent'] });

    const service = new EmailCampaignService(sb);
    sb._tables.campaigns[0].status = 'running';
    sb._tables.campaigns[0].email_campaign_status = 'running';
    await service.enqueueCampaignJobs('camp_crash', 'org_1');

    // Simulate worker crash with expired leases
    const expiredIso = new Date(Date.now() - 60_000).toISOString();
    const jobUnsent = sb._tables.campaign_email_jobs.find((j) => j.lead_id === 'l_stuck_unsent');
    const jobSent = sb._tables.campaign_email_jobs.find((j) => j.lead_id === 'l_stuck_sent');

    jobUnsent.status = 'processing';
    jobUnsent.locked_by = 'dead_worker_1';
    jobUnsent.lock_expires_at = expiredIso;
    jobUnsent.resend_id = null;

    jobSent.status = 'processing';
    jobSent.locked_by = 'dead_worker_1';
    jobSent.lock_expires_at = expiredIso;
    jobSent.resend_id = 're_already_accepted_by_resend';

    const sentTargets = [];
    const mockSender = {
      async send(input) {
        sentTargets.push(input.to);
        return { ok: true, id: 're_recovered_unsent' };
      },
    };

    const batch = await service.processBatch('camp_crash', 'org_1', { senderOverride: mockSender });
    assert.equal(batch.sent, 1);
    assert.deepEqual(sentTargets, ['unsent@crasha.example'], 'Must recover unsent job and NEVER resend already-accepted job');
    assert.equal(jobSent.status, 'sent', 'Already-accepted crashed job must be reconciled to sent');
    assert.equal(jobUnsent.status, 'sent');
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 9: Duplicate concurrent cron / worker execution -> strictly 1 send per lead
  // ---------------------------------------------------------------------------
  await runTest('Scenario 9: Duplicate concurrent cron/worker runs never send duplicate emails', async () => {
    const sb = createInMemorySupabase();
    const leadIds = [];
    for (let i = 1; i <= 20; i++) {
      const lid = `l_conc_${i}`;
      seedLead(sb, { id: lid, name: `Conc ${i}`, company: `Conc Co ${i}`, email: `conc${i}@example.com` });
      leadIds.push(lid);
    }
    seedCampaign(sb, { id: 'camp_conc', name: 'Concurrency Test', leadIds });
    sb._tables.campaigns[0].status = 'running';
    sb._tables.campaigns[0].email_campaign_status = 'running';

    const service = new EmailCampaignService(sb);
    await service.enqueueCampaignJobs('camp_conc', 'org_1');

    // Verify worker lease prevents overlapping cron executions
    const lease1 = await sb.rpc('acquire_worker_lease', { p_worker_key: 'worker:email:org_1', p_worker_id: 'cron_1', p_ttl_seconds: 120 });
    const lease2 = await sb.rpc('acquire_worker_lease', { p_worker_key: 'worker:email:org_1', p_worker_id: 'cron_2', p_ttl_seconds: 120 });
    assert.equal(lease1.data, true);
    assert.equal(lease2.data, false, 'Overlapping cron worker must be blocked by DB lease');
    await sb.rpc('release_worker_lease', { p_worker_key: 'worker:email:org_1', p_worker_id: 'cron_1', p_duration_ms: 50, p_processed: 0 });

    // Even if two workers call processBatch simultaneously, atomic claim guarantees each lead is sent ONCE
    const sentEmails = [];
    const mockSender = {
      async send(input) {
        await new Promise((r) => setTimeout(r, 5));
        sentEmails.push(input.to);
        return { ok: true, id: `re_conc_${sentEmails.length}` };
      },
    };

    const [r1, r2, r3] = await Promise.all([
      service.processBatch('camp_conc', 'org_1', { batchSize: 10, workerId: 'w1', senderOverride: mockSender }),
      service.processBatch('camp_conc', 'org_1', { batchSize: 10, workerId: 'w2', senderOverride: mockSender }),
      service.processBatch('camp_conc', 'org_1', { batchSize: 10, workerId: 'w3', senderOverride: mockSender }),
    ]);

    assert.equal(r1.sent + r2.sent + r3.sent, 20);
    assert.equal(sentEmails.length, 20);
    assert.equal(new Set(sentEmails).size, 20, 'Each recipient must receive strictly ONE email under concurrent workers');
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 10: Duplicate & out-of-order Resend webhook delivery (idempotent!)
  // ---------------------------------------------------------------------------
  await runTest('Scenario 10: Duplicate & out-of-order Resend webhooks are idempotent and never downgrade status', async () => {
    const store = new MemoryEmailStore();
    const now = new Date().toISOString();
    const job = await store.createJob({
      organizationId: 'org_1',
      callId: 'call_wh_1',
      leadId: 'lead_wh_1',
      campaignId: 'camp_wh_1',
      now,
    });
    const msg = await store.insertQueuedMessage(
      {
        jobId: job.id,
        organizationId: 'org_1',
        leadId: 'lead_wh_1',
        campaignId: 'camp_wh_1',
        callId: 'call_wh_1',
        toEmail: 'buyer@supplier.be',
        fromEmail: 'RM GROUP <sales@rm-group.be>',
        replyTo: 'sales@rm-group.be',
        subject: 'Plastics Offer',
        htmlBody: '<p>Hello</p>',
        textBody: 'Hello',
        category: 'email_campaign',
        idempotencyKey: 'camp_email:camp_wh_1:lead_wh_1:campaign_send',
      },
      now
    );
    await store.updateMessage(msg.id, { status: 'accepted', resendId: 're_wh_1', acceptedAt: now }, now);

    // 1. Delivered webhook
    const d1 = await applyResendDelivery(store, {
      providerEventId: 'evt_deliv_1',
      type: 'email.delivered',
      resendId: 're_wh_1',
      recipient: 'buyer@supplier.be',
      occurredAt: now,
    });
    assert.equal(d1.applied, true);
    assert.equal(d1.duplicate, false);
    assert.equal((await store.findMessageByResendId('re_wh_1')).status, 'delivered');

    // 2. Exact duplicate delivered webhook -> rejected as duplicate
    const d2 = await applyResendDelivery(store, {
      providerEventId: 'evt_deliv_1',
      type: 'email.delivered',
      resendId: 're_wh_1',
      recipient: 'buyer@supplier.be',
      occurredAt: now,
    });
    assert.equal(d2.duplicate, true);

    // 3. Out-of-order late email.sent event MUST NOT downgrade 'delivered' back to 'accepted'
    await applyResendDelivery(store, {
      providerEventId: 'evt_sent_late',
      type: 'email.sent',
      resendId: 're_wh_1',
      recipient: 'buyer@supplier.be',
      occurredAt: now,
    });
    assert.equal((await store.findMessageByResendId('re_wh_1')).status, 'delivered');

    // 4. Opened & Clicked update timestamps cleanly
    await applyResendDelivery(store, {
      providerEventId: 'evt_open_1',
      type: 'email.opened',
      resendId: 're_wh_1',
      recipient: 'buyer@supplier.be',
      occurredAt: now,
    });
    await applyResendDelivery(store, {
      providerEventId: 'evt_click_1',
      type: 'email.clicked',
      resendId: 're_wh_1',
      recipient: 'buyer@supplier.be',
      occurredAt: now,
    });
    const finalMsg = await store.findMessageByResendId('re_wh_1');
    assert.ok(finalMsg.openedAt);
    assert.ok(finalMsg.clickedAt);
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 11: Campaign pause, resume & cancel
  // ---------------------------------------------------------------------------
  await runTest('Scenario 11: Pause halts queue, resume continues remaining leads, cancel cancels only unsent jobs', async () => {
    const sb = createInMemorySupabase();
    const leadIds = [];
    for (let i = 1; i <= 10; i++) {
      const lid = `l_prc_${i}`;
      seedLead(sb, { id: lid, name: `Lead ${i}`, company: `Corp ${i}`, email: `lead${i}@prc.example` });
      leadIds.push(lid);
    }
    seedCampaign(sb, { id: 'camp_prc', name: 'Pause Resume Cancel', leadIds });

    let sent = 0;
    const mockSender = {
      async send() {
        sent++;
        return { ok: true, id: `re_prc_${sent}` };
      },
    };

    const service = new EmailCampaignService(sb);
    // Launch sends first 3
    await service.launchCampaign('camp_prc', 'org_1', 'user_1', { batchSize: 3, concurrency: 3, senderOverride: mockSender });
    assert.equal(sent, 3);

    // Pause -> processBatch must send 0
    await service.pauseCampaign('camp_prc', 'org_1', 'user_1');
    const whilePaused = await service.processBatch('camp_prc', 'org_1', { batchSize: 5, senderOverride: mockSender });
    assert.equal(whilePaused.sent, 0);
    assert.equal(sent, 3);

    // Resume -> continues from remaining 7 (sends next 3 = 6 total)
    await service.resumeCampaign('camp_prc', 'org_1', 'user_1', { senderOverride: mockSender });
    // Note: resumeCampaign processes default batchSize (50) unless limited, so let's test cancel on a separate 10-lead campaign!
    assert.equal(sent, 10, 'Resume must finish remaining leads cleanly');

    // Now test Cancel mid-flight: 4 sent, 6 queued -> cancel leaves 4 sent untouched and cancels 6
    const sb2 = createInMemorySupabase();
    const ids2 = [];
    for (let i = 1; i <= 10; i++) {
      const lid = `l_can_${i}`;
      seedLead(sb2, { id: lid, name: `Can ${i}`, company: `Can Co ${i}`, email: `can${i}@example.com` });
      ids2.push(lid);
    }
    seedCampaign(sb2, { id: 'camp_can', name: 'Cancel Test', leadIds: ids2 });
    const svc2 = new EmailCampaignService(sb2);
    let sent2 = 0;
    await svc2.launchCampaign('camp_can', 'org_1', 'user_1', {
      batchSize: 4,
      senderOverride: { async send() { sent2++; return { ok: true, id: `re_c_${sent2}` }; } },
    });
    assert.equal(sent2, 4);

    await svc2.cancelCampaign('camp_can', 'org_1', 'user_1');
    const sentJobs = sb2._tables.campaign_email_jobs.filter((j) => j.status === 'sent');
    const cancelledJobs = sb2._tables.campaign_email_jobs.filter((j) => j.status === 'cancelled');
    assert.equal(sentJobs.length, 4, 'Already-sent emails must remain untouched on cancel');
    assert.equal(cancelledJobs.length, 6, 'Unsent queued jobs must be marked cancelled');
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 12: Corporate email signature appears strictly ONCE in every email
  // ---------------------------------------------------------------------------
  await runTest('Scenario 12: Official RM Group corporate signature appears strictly once in HTML and plain text', async () => {
    const sb = createInMemorySupabase();
    seedLead(sb, { id: 'l_sig', name: 'Pieter De Vries', company: 'Flanders Films', email: 'pieter@flandersfilms.be' });
    seedCampaign(sb, { id: 'camp_sig', name: 'Signature Verification', leadIds: ['l_sig'] });

    const captured = [];
    const mockSender = {
      async send(input) {
        captured.push(input);
        return { ok: true, id: 're_sig_1' };
      },
    };

    const service = new EmailCampaignService(sb);
    await service.launchCampaign('camp_sig', 'org_1', 'user_1', { senderOverride: mockSender });

    assert.equal(captured.length, 1);
    const email = captured[0];
    const htmlMarkerCount = (email.html.match(new RegExp(CORPORATE_SIGNATURE_HTML_MARKER, 'g')) || []).length;
    assert.equal(htmlMarkerCount, 1, 'Corporate signature marker must appear strictly ONCE in HTML');
    assert.ok(email.html.includes('rm-group-signature-banner.jpg'), 'HTML must include official RM Group banner');
    assert.ok(email.html.includes('Raw Materials Recycling BVBA'), 'HTML must include legal entity name');
    assert.ok(email.html.includes('Klein Mechelen 3'), 'HTML must include Belgian address');
    assert.ok(email.html.includes('+1 302 786 0788'), 'HTML must include US Phone');
    assert.ok(email.html.includes('http://www.rm-group.be'), 'HTML must include website');
    assert.ok(email.html.includes(OFFICIAL_RM_LEGAL_DISCLAIMER), 'HTML must include verbatim legal disclaimer');
    assert.ok(email.text.includes('Raw Materials Recycling BVBA'), 'Plain text must include contact details');
    assert.ok(email.text.includes(OFFICIAL_RM_LEGAL_DISCLAIMER), 'Plain text must include verbatim legal disclaimer');
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 13: Campaign 12-metric delivery stats match recipient records 100%
  // ---------------------------------------------------------------------------
  await runTest('Scenario 13: Campaign 12-metric email stats exactly match underlying recipient job records', async () => {
    const sb = createInMemorySupabase();
    const ids = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8'];
    seedLead(sb, { id: 'l1', name: 'L1', company: 'C1', email: 'l1@ex.com' });
    seedLead(sb, { id: 'l2', name: 'L2', company: 'C2', email: 'l2@ex.com' });
    seedLead(sb, { id: 'l3', name: 'L3', company: 'C3', email: 'l3@ex.com' });
    seedLead(sb, { id: 'l4', name: 'L4', company: 'C4', email: 'l4@ex.com' });
    seedLead(sb, { id: 'l5', name: 'L5', company: 'C5', email: 'l5@ex.com' });
    seedLead(sb, { id: 'l6', name: 'L6', company: 'C6', email: 'l6@ex.com' });
    seedLead(sb, { id: 'l7', name: 'L7', company: 'C7', email: 'l7@ex.com' });
    seedLead(sb, { id: 'l8', name: 'L8', company: 'C8', email: 'invalid-email' });
    seedCampaign(sb, { id: 'camp_stats', name: 'Stats Accuracy', leadIds: ids });

    const service = new EmailCampaignService(sb);
    await service.enqueueCampaignJobs('camp_stats', 'org_1');
    const jobs = sb._tables.campaign_email_jobs;
    const nowIso = new Date().toISOString();
    jobs.find((j) => j.lead_id === 'l1').status = 'queued';
    jobs.find((j) => j.lead_id === 'l2').status = 'processing';
    jobs.find((j) => j.lead_id === 'l3').status = 'sent';
    Object.assign(jobs.find((j) => j.lead_id === 'l4'), { status: 'delivered', delivered_at: nowIso });
    Object.assign(jobs.find((j) => j.lead_id === 'l5'), { status: 'opened', delivered_at: nowIso, opened_at: nowIso });
    Object.assign(jobs.find((j) => j.lead_id === 'l6'), { status: 'clicked', delivered_at: nowIso, opened_at: nowIso, clicked_at: nowIso });
    Object.assign(jobs.find((j) => j.lead_id === 'l7'), { status: 'bounced', bounced_at: nowIso });

    const stats = await service.getCampaignEmailDeliveryStats('camp_stats', 'org_1');
    assert.equal(stats.totalAssignedLeads, 8);
    assert.equal(stats.validEmailAddresses, 7);
    assert.equal(stats.queued, 1);
    assert.equal(stats.processing, 1);
    assert.equal(stats.sent, 4); // sent + delivered + opened + clicked
    assert.equal(stats.delivered, 3); // delivered + opened + clicked
    assert.equal(stats.opened, 2); // opened + clicked
    assert.equal(stats.clicked, 1);
    assert.equal(stats.bounced, 1);
    assert.equal(stats.failed, 0);
    assert.equal(stats.awaitingRetry, 0);
    assert.equal(stats.remaining, 2); // queued + processing
    assert.equal(stats.emailComplete, false);
  });

  // ---------------------------------------------------------------------------
  // SCENARIO 14: Backend & frontend performance architecture verification
  // ---------------------------------------------------------------------------
  await runTest('Scenario 14: Large lead list responsiveness, SQL aggregation, pagination & debounce checks', async () => {
    const dashboardRoute = fs.readFileSync(path.join(ROOT, 'app/api/analytics/dashboard/route.ts'), 'utf8');
    assert.ok(
      dashboardRoute.includes("rpc('get_dashboard_lead_pipeline_counts'"),
      'Dashboard route must use O(1) SQL RPC get_dashboard_lead_pipeline_counts instead of full leads scan'
    );
    assert.ok(
      dashboardRoute.includes('X-Response-Time-Ms'),
      'Dashboard route must emit X-Response-Time-Ms telemetry header'
    );

    const modalCode = fs.readFileSync(path.join(ROOT, 'features/campaigns/NewCampaignModal.tsx'), 'utf8');
    assert.ok(!modalCode.includes('limit=500'), 'NewCampaignModal must NOT overfetch limit=500 leads on open');
    assert.ok(modalCode.includes("limit: '50'"), 'NewCampaignModal must use paginated 50/page server fetching');
    assert.ok(modalCode.includes('debouncedLeadSearch'), 'NewCampaignModal must debounce server-side lead search');

    const campDetailCode = fs.readFileSync(path.join(ROOT, 'app/(app)/campaigns/[id]/page.tsx'), 'utf8');
    assert.ok(campDetailCode.includes('Campaign Email Delivery Dashboard'), 'Campaign detail must show Email Delivery Dashboard');
    assert.ok(campDetailCode.includes('debouncedSearch'), 'Campaign detail must debounce recipient search');
    assert.ok(campDetailCode.includes('PAGE_SIZE = 50'), 'Campaign detail must paginate recipients (50/page)');
    assert.ok(campDetailCode.includes('historyLoaded'), 'Campaign detail must lazy-load execution history tab');

    const healthRoute = fs.readFileSync(path.join(ROOT, 'app/api/monitoring/health/route.ts'), 'utf8');
    assert.ok(healthRoute.includes('campaign_email_jobs'), 'Operational health API must monitor campaign_email_jobs');
    assert.ok(healthRoute.includes('background_worker_locks'), 'Operational health API must monitor worker leases');
    assert.ok(healthRoute.includes('dbLatencyMs'), 'Operational health API must measure live DB latency');

    const cronRoute = fs.readFileSync(path.join(ROOT, 'app/api/campaigns/cron/route.ts'), 'utf8');
    assert.ok(cronRoute.includes('acquire_worker_lease'), 'Cron route must guard workers with DB lease');
    assert.ok(cronRoute.includes('Promise.allSettled'), 'Cron route must run calling and email queues in parallel');
  });

  console.log(`\nALL ${passed} SCENARIOS PASSED!\n`);
})();
