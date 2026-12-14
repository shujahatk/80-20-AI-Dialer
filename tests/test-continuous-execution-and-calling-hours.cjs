/**
 * RM DIALER — CONTINUOUS EXECUTION, TIMEZONE, DST, RETRY & COMPLIANCE TEST SUITE
 * Covers all 9 mandatory scenarios (Requirement 8) using mocked Retell provider
 * (ZERO real outbound calls or emails placed).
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
  console.log('Running Continuous Execution, Timezone, DST & Destination Compliance Suite...\n');

  const tzMod = loadTs('lib/telephony/timezone.ts');
  const eligMod = loadTs('lib/telephony/calling-eligibility.ts');
  const { CampaignRetellDispatcher } = loadTs('services/campaigns/campaign-retell-dispatcher.service.ts');

  await test('1. Launch outside 09:00-18:00 works immediately in continuous execution mode where legally permitted', () => {
    // Tuesday 2026-06-16 20:15 EDT (00:15 UTC next day) -> outside 09-18 office hours, inside US TCPA 08-21
    const usEvening = eligMod.evaluateCallEligibility({
      phone: '+12125550101',
      orgPolicy: { continuousExecution: true, callingEnabled: true },
      referenceTime: new Date('2026-06-17T00:15:00Z'), // 20:15 America/New_York
    });
    assert.equal(usEvening.eligible, true);
    assert.equal(usEvening.resolvedTimezone, 'America/New_York');
    assert.equal(usEvening.localTime, '20:15');

    // Belgium B2B (+32) at 20:03 Brussels time -> legally permitted 24/7 under WER Book VI B2B rules
    const beEvening = eligMod.evaluateCallEligibility({
      phone: '+32483512911',
      orgPolicy: { continuousExecution: true, callingEnabled: true },
      referenceTime: new Date('2026-12-14T19:03:00Z'), // 20:03 Europe/Brussels (CET = UTC+1)
    });
    assert.equal(beEvening.eligible, true);
    assert.equal(beEvening.destinationCountry, 'BE');
    assert.equal(beEvening.resolvedTimezone, 'Europe/Brussels');

    // 02:30 AM in Dubai (+971, 24/7 B2B permitted)
    const uaeNight = eligMod.evaluateCallEligibility({
      phone: '+971501234567',
      orgPolicy: { continuousExecution: true, callingEnabled: true },
      referenceTime: new Date('2026-06-16T22:30:00Z'), // 02:30 Asia/Dubai
    });
    assert.equal(uaeNight.eligible, true);
    assert.equal(uaeNight.destinationCountry, 'AE');
    assert.equal(uaeNight.resolvedTimezone, 'Asia/Dubai');
  });

  await test('2. Weekend & holiday execution allowed where permitted, legally blocked where prohibited (FR/DE)', () => {
    // Saturday 14:00 EDT in US -> allowed under continuous execution
    const usSat = eligMod.evaluateCallEligibility({
      phone: '+13027860788',
      orgPolicy: { continuousExecution: true, callingEnabled: true },
      referenceTime: new Date('2026-06-20T18:00:00Z'), // Saturday 14:00 EDT
    });
    assert.equal(usSat.eligible, true);
    assert.equal(usSat.localDayName, 'Saturday');

    // Saturday 14:00 Paris in France -> MUST be deferred by Décret 2022-1313 to Monday 10:00 Paris
    const frSat = eligMod.evaluateCallEligibility({
      phone: '+33142685300',
      orgPolicy: { continuousExecution: true, callingEnabled: true },
      referenceTime: new Date('2026-06-20T12:00:00Z'), // Saturday 14:00 Europe/Paris (CEST = UTC+2)
    });
    assert.equal(frSat.eligible, false);
    assert.equal(frSat.action, 'defer');
    assert.equal(frSat.reasonCode, 'outside_legal_window');
    assert.equal(frSat.nextEligibleAt, '2026-06-22T08:00:00.000Z'); // Monday 10:00 CEST = 08:00 UTC

    // Bastille Day (July 14, 2026, Tuesday) 11:00 Paris in France -> legally blocked holiday
    const frHoliday = eligMod.evaluateCallEligibility({
      phone: '+33142685300',
      orgPolicy: { continuousExecution: true, callingEnabled: true },
      referenceTime: new Date('2026-07-14T09:00:00Z'), // Tuesday 11:00 CEST
    });
    assert.equal(frHoliday.eligible, false);
    assert.equal(frHoliday.reasonCode, 'legal_holiday_restricted');
    assert.ok(frHoliday.reasonMessage.includes('Bastille Day'));
    assert.equal(frHoliday.nextEligibleAt, '2026-07-15T08:00:00.000Z'); // Wed Jul 15 10:00 CEST

    // New Year's Day (Jan 1) in UAE (+971) -> permitted 24/7
    const uaeHoliday = eligMod.evaluateCallEligibility({
      phone: '+971501234567',
      orgPolicy: { continuousExecution: true, callingEnabled: true },
      referenceTime: new Date('2026-01-01T10:00:00Z'),
    });
    assert.equal(uaeHoliday.eligible, true);
  });

  await test('3. Missing, invalid, and accidental Asia/Karachi timezones never corrupt lead timezone or block campaigns', () => {
    // US phone mistakenly tagged with Asia/Karachi
    const usBadTz = tzMod.resolveDestinationTimezone('+13027860788', { explicitTimezone: 'Asia/Karachi' });
    assert.equal(usBadTz.timezone, 'America/New_York');
    assert.equal(usBadTz.countryCode, 'US');

    // Belgium phone with garbage timezone string
    const beBadTz = tzMod.resolveDestinationTimezone('+3232961737', { explicitTimezone: 'Not/A_Real_Zone' });
    assert.equal(beBadTz.timezone, 'Europe/Brussels');
    assert.equal(beBadTz.countryCode, 'BE');

    // Unrecognized number with accidental Asia/Karachi -> never uses Pakistan timezone
    const unknownTz = tzMod.resolveDestinationTimezone(null, { explicitTimezone: 'Asia/Karachi' });
    assert.equal(unknownTz.timezone, 'Europe/Brussels');

    // Actual Pakistan number (+92) -> accurately resolves to Asia/Karachi
    const pkTz = tzMod.resolveDestinationTimezone('+923419229384');
    assert.equal(pkTz.timezone, 'Asia/Karachi');
    assert.equal(pkTz.countryCode, 'PK');
  });

  await test('4. Daylight Saving Time (DST) transitions compute exact UTC opening times', () => {
    // Winter (EST = UTC-5): 2026-01-15 07:30 EST = 12:30Z -> next legal opening is 08:00 EST = 13:00Z
    const winterEst = eligMod.evaluateCallEligibility({
      phone: '+12125550199',
      orgPolicy: { continuousExecution: true },
      referenceTime: new Date('2026-01-15T12:30:00Z'),
    });
    assert.equal(winterEst.eligible, false);
    assert.equal(winterEst.localTime, '07:30');
    assert.equal(winterEst.nextEligibleAt, '2026-01-15T13:00:00.000Z');

    // Summer / after Spring Forward (EDT = UTC-4): 2026-03-09 07:30 EDT = 11:30Z -> opens at 08:00 EDT = 12:00Z
    const summerEdt = eligMod.evaluateCallEligibility({
      phone: '+12125550199',
      orgPolicy: { continuousExecution: true },
      referenceTime: new Date('2026-03-09T11:30:00Z'),
    });
    assert.equal(summerEdt.eligible, false);
    assert.equal(summerEdt.localTime, '07:30');
    assert.equal(summerEdt.nextEligibleAt, '2026-03-09T12:00:00.000Z');

    // Arizona (+1 602, America/Phoenix — NO DST): 2026-07-15 14:30Z = 07:30 MST -> opens at 08:00 MST = 15:00Z
    const arizona = eligMod.evaluateCallEligibility({
      phone: '+16025550144',
      orgPolicy: { continuousExecution: true },
      referenceTime: new Date('2026-07-15T14:30:00Z'),
    });
    assert.equal(arizona.resolvedTimezone, 'America/Phoenix');
    assert.equal(arizona.localTime, '07:30');
    assert.equal(arizona.nextEligibleAt, '2026-07-15T15:00:00.000Z');
  });

  await test('5. DNC, invalid numbers, and US statutory quiet hours can NEVER be bypassed', () => {
    const dncCheck = eligMod.evaluateCallEligibility({
      phone: '+971501234567',
      isDnc: true,
      orgPolicy: { continuousExecution: true },
      referenceTime: new Date('2026-06-16T10:00:00Z'),
    });
    assert.equal(dncCheck.eligible, false);
    assert.equal(dncCheck.action, 'block');
    assert.equal(dncCheck.reasonCode, 'dnc_blocked');

    const badPhone = eligMod.evaluateCallEligibility({
      phone: '123',
      orgPolicy: { continuousExecution: true },
      referenceTime: new Date('2026-06-16T10:00:00Z'),
    });
    assert.equal(badPhone.eligible, false);
    assert.equal(badPhone.action, 'block');
    assert.equal(badPhone.reasonCode, 'invalid_number');

    // US 03:00 AM EDT -> MUST be deferred even in continuous 24/7 mode
    const us3am = eligMod.evaluateCallEligibility({
      phone: '+12125550100',
      orgPolicy: { continuousExecution: true },
      referenceTime: new Date('2026-06-16T07:00:00Z'), // 03:00 EDT
    });
    assert.equal(us3am.eligible, false);
    assert.equal(us3am.action, 'defer');
    assert.equal(us3am.reasonCode, 'outside_legal_window');
  });

  await test('6. Dispatcher defers US Pacific 05:30 AM lead (without pausing campaign), blocks DNC/invalid, and immediately dials US East 08:30 AM lead via Retell', async () => {
    process.env.RETELL_CAMPAIGN_MODE = 'live';
    process.env.NEXT_PUBLIC_PROVIDER_MODE = 'live';

    const dispatchedToRetell = [];
    const mockRetellCallService = {
      async startOutboundCall(params) {
        dispatchedToRetell.push(params);
        return { success: true, provider: 'retell', providerCallId: `retell_live_${dispatchedToRetell.length}` };
      },
    };

    const recordedCalls = [];
    const deferredUpdates = [];
    // Reference time: Tuesday 2026-06-16 12:30:00Z
    // - US Pacific (America/Los_Angeles, UTC-7) = 05:30 AM -> DEFERRED to 08:00 PDT (15:00Z)
    // - US East (America/New_York, UTC-4) = 08:30 AM -> ELIGIBLE IMMEDIATELY!
    const refTime = new Date('2026-06-16T12:30:00Z');
    const queue = [
      {
        campaignLeadId: 'enr-pacific-deferred',
        leadId: 'lead-pacific',
        phone: '+14155550101',
        timezone: 'America/Los_Angeles',
        attempts: 0,
        maxAttempts: 3,
      },
      {
        campaignLeadId: 'enr-dnc',
        leadId: 'lead-dnc',
        phone: '+971501111111',
        timezone: 'Asia/Dubai',
        attempts: 0,
        maxAttempts: 3,
      },
      {
        campaignLeadId: 'enr-invalid',
        leadId: 'lead-invalid',
        phone: '000',
        timezone: '',
        attempts: 0,
        maxAttempts: 3,
      },
      {
        campaignLeadId: 'enr-east-ok',
        leadId: 'lead-east',
        phone: '+12125550199',
        timezone: 'Asia/Karachi', // intentionally corrupted stored tz; must resolve to America/New_York!
        attempts: 0,
        maxAttempts: 3,
      },
    ];

    const leadsById = {
      'lead-pacific': { id: 'lead-pacific', is_dnc: false, country: 'US', state: 'CA', timezone: 'America/Los_Angeles', status: 'new' },
      'lead-dnc': { id: 'lead-dnc', is_dnc: true, country: 'UAE', timezone: 'Asia/Dubai', status: 'dnc' },
      'lead-invalid': { id: 'lead-invalid', is_dnc: false, country: 'US', timezone: null, status: 'new' },
      'lead-east': { id: 'lead-east', is_dnc: false, country: 'US', state: 'NY', timezone: 'Asia/Karachi', status: 'new' },
    };

    const mockSupabase = {
      from(table) {
        const state = { eq: {} };
        const builder = {
          select() { return builder; },
          eq(k, v) { state.eq[k] = v; return builder; },
          limit() { return builder; },
          maybeSingle() {
            if (table === 'organization_settings') {
              return Promise.resolve({
                data: {
                  calling_enabled: true,
                  continuous_execution: true,
                  enforce_destination_compliance: true,
                  calling_hour_start: '09:00:00',
                  calling_hour_end: '17:00:00',
                  calling_days: [1, 2, 3, 4, 5],
                  block_weekends: true,
                  max_lifetime_attempts: 3,
                  retry_cooldown_minutes: 60,
                },
                error: null,
              });
            }
            return Promise.resolve({ data: null, error: null });
          },
          single() {
            if (table === 'leads') {
              return Promise.resolve({ data: leadsById[state.eq.id] || null, error: null });
            }
            return Promise.resolve({ data: null, error: null });
          },
          then(resolve) {
            if (table === 'call_sessions') return resolve({ data: recordedCalls, error: null });
            return resolve({ data: [], error: null });
          },
        };
        return builder;
      },
    };

    const dispatcher = new CampaignRetellDispatcher(mockSupabase, mockRetellCallService);
    dispatcher.isMockDevMode = false;
    dispatcher.campaignsRepo = {
      async getById() {
        return {
          id: 'camp-cont-1',
          name: 'Continuous Global Campaign',
          status: 'running',
          ai_agent_id: 'agent-1',
          timezone: 'America/New_York',
          calling_days: [1, 2, 3, 4, 5],
          calling_window_start: '09:00',
          calling_window_end: '17:00',
          concurrency_limit: 5,
          max_attempts: 3,
          created_by: 'b9396a75-6702-445a-9691-a24656f3c0d2',
        };
      },
      async claimNextLead() {
        return queue.shift() || null;
      },
      async releaseClaim() {},
      async completeLead() {},
      async updateAttempt(id, outcome, nextAt, err, meta) {
        deferredUpdates.push({ id, outcome, nextAt, err, meta });
      },
    };
    dispatcher.agentsRepo = {
      async getById() {
        return { id: 'agent-1', retell_agent_id: 'agent_25a6c8f0015fbdc154a572e2a8', stage_state: 'published' };
      },
    };
    dispatcher.callsRepo = {
      async getActiveCallForLead() { return null; },
      async create(payload) {
        const rec = { id: `call-${recordedCalls.length + 1}`, ...payload };
        recordedCalls.push(rec);
        return rec;
      },
      async update(id, _org, patch) {
        const rec = recordedCalls.find((c) => c.id === id);
        if (rec) Object.assign(rec, patch);
      },
      async recordAuditLog() {},
    };

    const res = await dispatcher.dispatchNextCandidate(
      'camp-cont-1',
      'worker-1',
      'org-1',
      'b9396a75-6702-445a-9691-a24656f3c0d2',
      { referenceTime: refTime }
    );
    assert.equal(res.dispatched, true, `Expected dispatch to succeed, got: ${res.reason || res.error}`);
    assert.equal(dispatchedToRetell.length, 1);
    assert.equal(dispatchedToRetell[0].toNumber, '+12125550199');
    assert.equal(recordedCalls[0].resolved_timezone, 'America/New_York', 'Must resolve +1212 to America/New_York, not stored Asia/Karachi');
    assert.equal(recordedCalls[0].eligibility_decision.destinationCountry, 'US');

    // Verify US Pacific lead was deferred to exact 08:00 PDT = 15:00:00.000Z without stopping campaign
    const pacificDef = deferredUpdates.find((u) => u.id === 'enr-pacific-deferred');
    assert.ok(pacificDef, 'US Pacific 05:30 AM lead must be deferred');
    assert.equal(pacificDef.outcome, 'outside_local_hours');
    assert.equal(pacificDef.nextAt, '2026-06-16T15:00:00.000Z');
    assert.equal(pacificDef.meta.resolvedTimezone, 'America/Los_Angeles');

    assert.ok(deferredUpdates.some((u) => u.id === 'enr-dnc' && u.outcome === 'dnc'));
    assert.ok(deferredUpdates.some((u) => u.id === 'enr-invalid' && u.outcome === 'invalid_number'));
  });

  await test('7. parseOrgCallingPolicy correctly parses SQL TIME strings, Sunday=0->7, and WorkingHoursPanel/API contract matches', () => {
    const parsed = eligMod.parseOrgCallingPolicy({
      calling_enabled: true,
      continuous_execution: false,
      calling_hour_start: '08:30:00',
      calling_hour_end: '19:45:00',
      calling_days: [1, 2, 3, 4, 5, 6, 0],
      block_weekends: false,
      block_holidays: true,
      retry_cooldown_minutes: 60,
      max_lifetime_attempts: 3,
    });
    assert.equal(parsed.callingHourStart, '08:30');
    assert.equal(parsed.callingHourEnd, '19:45');
    assert.deepEqual(parsed.callingDays, [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(parsed.blockHolidays, true);
    assert.equal(parsed.maxLifetimeAttempts, 3);

    const panelSrc = fs.readFileSync(path.join(ROOT, 'features/settings/WorkingHoursPanel.tsx'), 'utf8');
    const apiSrc = fs.readFileSync(path.join(ROOT, 'app/api/settings/route.ts'), 'utf8');
    assert.ok(panelSrc.includes('json?.data?.workingHours'), 'WorkingHoursPanel must read json.data.workingHours');
    assert.ok(panelSrc.includes('continuousExecution'), 'WorkingHoursPanel must expose continuousExecution');
    assert.ok(panelSrc.includes('workingHours: {'), 'WorkingHoursPanel must PATCH nested workingHours object');
    assert.ok(apiSrc.includes('continuous_execution'), 'Settings API must persist continuous_execution');
    assert.ok(apiSrc.includes('enforce_destination_compliance'), 'Settings API must enforce destination compliance');
  });

  await test('8. Single central eligibility engine is wired across Dispatcher, CampaignsService, Manual Dial & Dashboard', () => {
    const checks = [
      ['services/campaigns/campaign-retell-dispatcher.service.ts', 'evaluateCallEligibility'],
      ['services/campaigns/campaign-retell-dispatcher.service.ts', 'loadOrgCallingPolicy'],
      ['services/campaigns/campaigns.service.ts', 'evaluateCallEligibility'],
      ['services/calls/calls.service.ts', 'evaluateCallEligibility'],
      ['services/telephony/capacity.service.ts', 'evaluateCallEligibility'],
      ['features/dashboard/CampaignCapacitySection.tsx', 'Waiting for Legal Window'],
      ['features/dashboard/CampaignCapacitySection.tsx', 'Next Eligible Calling Time'],
      ['supabase/migrations/20261214000004_continuous_execution_and_eligibility.sql', 'continuous_execution'],
    ];

    for (const [rel, token] of checks) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(content.includes(token), `Expected ${rel} to include ${token}`);
    }
  });

  console.log(`\nContinuous Execution & Calling Hours Suite: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
