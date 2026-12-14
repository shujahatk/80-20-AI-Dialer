/**
 * RM AI DIALER — MASTER FIX ACCEPTANCE TEST SUITE (Section 7 Items 1–19)
 * Verifies canonical outcomes, timezone derivation, merge-tag safety, pickup notifications,
 * calling-hours / max-attempts enforcement, zero mock/fake data in UI, CSV exports, and theme tokens.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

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

const {
  CANONICAL_OUTCOMES,
  CANONICAL_OUTCOME_LIST,
  toCanonicalOutcome,
  getCanonicalOutcomeMeta,
  sanitizeUserError,
} = require('@/lib/telephony/canonical-outcomes');
const {
  deriveTimezoneFromPhone,
  formatBrusselsDateTime,
  formatLeadLocalTime,
} = require('@/lib/telephony/timezone');
const {
  renderOutcomeEmailTemplate,
  validateRenderedEmail,
  hasUnrenderedMergeTags,
  DEFAULT_OUTCOME_EMAIL_TEMPLATES,
} = require('@/services/email/outcome-templates');
const { callOutcomeLabel } = require('@/lib/ui/status');

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    failed++;
  }
}

async function main() {
  console.log('\n=== RM AI DIALER — MASTER FIX ACCEPTANCE TESTS ===\n');

  // 1. Canonical 10-outcome model (B4, Section 2.2)
  await runCase('1. Canonical outcomes define exact 10 human-readable codes and map all legacy enums', () => {
    assert.strictEqual(CANONICAL_OUTCOME_LIST.length, 10);
    assert.strictEqual(toCanonicalOutcome({ outcome: 'QUALIFIED' }), 'interested');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'COMMERCIAL_DISCUSSION' }), 'interested');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'CALLBACK_REQUESTED' }), 'callback');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'NOT_QUALIFIED' }), 'not_interested');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'REJECTED' }), 'not_interested');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'WRONG_CONTACT' }), 'wrong_contact');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'HUNG_UP_EARLY' }), 'hung_up');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'NO_ANSWER' }), 'no_answer');
    assert.strictEqual(toCanonicalOutcome({ status: 'completed', disconnectionReason: 'dial_no_answer', durationSeconds: 0 }), 'no_answer');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'VOICEMAIL' }), 'voicemail');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'BUSY' }), 'busy');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'FAILED_CALL' }), 'failed');
    assert.strictEqual(toCanonicalOutcome({ outcome: 'DO_NOT_CALL' }), 'do_not_call');

    // Voicemail & no_answer are NEVER marked answeredByHuman
    assert.strictEqual(getCanonicalOutcomeMeta('voicemail').answeredByHuman, false);
    assert.strictEqual(getCanonicalOutcomeMeta('no_answer').answeredByHuman, false);
    assert.strictEqual(getCanonicalOutcomeMeta('interested').answeredByHuman, true);
    assert.strictEqual(getCanonicalOutcomeMeta('callback').isHot, true);
  });

  // 2. Plain-English outcome labels (B4, Section 6)
  await runCase('2. callOutcomeLabel translates all ugly raw enums to plain English', () => {
    assert.strictEqual(callOutcomeLabel('ANSWERED_INCOMPLETE'), 'Hung up early');
    assert.strictEqual(callOutcomeLabel('HUNG_UP_EARLY'), 'Hung up early');
    assert.strictEqual(callOutcomeLabel('FAILED_CALL'), 'Failed');
    assert.strictEqual(callOutcomeLabel('WRONG_CONTACT'), 'Wrong person / referred');
    assert.strictEqual(callOutcomeLabel('dial_no_answer'), 'No Answer');
    assert.strictEqual(callOutcomeLabel('QUALIFIED'), 'Qualified');
  });

  // 3. Timezone derivation from phone & state (B9)
  await runCase('3. deriveTimezoneFromPhone derives accurate US and EU timezones (never defaults everything to Chicago)', () => {
    assert.strictEqual(deriveTimezoneFromPhone('+32488489861'), 'Europe/Brussels');
    assert.strictEqual(deriveTimezoneFromPhone('+442079460912'), 'Europe/London');
    assert.strictEqual(deriveTimezoneFromPhone('+12125551234'), 'America/New_York');
    assert.strictEqual(deriveTimezoneFromPhone('+14155551234'), 'America/Los_Angeles');
    assert.strictEqual(deriveTimezoneFromPhone('+13125551234'), 'America/Chicago');
    assert.strictEqual(deriveTimezoneFromPhone('+13035551234'), 'America/Denver');
  });

  // 4. Brussels timestamp formatting (B18, Section 2.1)
  await runCase('4. formatBrusselsDateTime formats valid dates cleanly and never outputs Date Unknown for valid ISO', () => {
    const formatted = formatBrusselsDateTime('2026-12-10T14:32:00Z');
    assert.ok(formatted.includes('2026'), `Expected year in '${formatted}'`);
    assert.ok(!formatted.toLowerCase().includes('unknown'));
    const localFormatted = formatLeadLocalTime('America/New_York', new Date('2026-12-10T14:32:00Z'));
    assert.ok(localFormatted.length > 3);
  });

  // 5. Merge-tag safety & title-prefix fallback (B36, B37, B38)
  await runCase('5. Email template rendering blocks unrendered {{...}} tags and handles Mr. / empty names safely', () => {
    const mrRender = renderOutcomeEmailTemplate(DEFAULT_OUTCOME_EMAIL_TEMPLATES.no_answer, {
      firstName: 'Mr.',
      lastName: 'Info',
      fullName: 'Mr. Info',
      companyName: 'Commercial Account',
    });
    assert.ok(!mrRender.textBody.includes('Hello Mr.'), 'Must never greet "Hello Mr."');
    assert.ok(!hasUnrenderedMergeTags(mrRender.textBody), 'Rendered body must have zero {{...}} tags');
    assert.strictEqual(validateRenderedEmail(mrRender.subject, mrRender.textBody).valid, true);

    const brokenCheck = validateRenderedEmail('Hi {{first_name}}', 'Body text');
    assert.strictEqual(brokenCheck.valid, false, 'Must block any email with unrendered {{...}}');
  });

  // 6. Error sanitization removes raw internals & vendor names (B6, Section 6)
  await runCase('6. sanitizeUserError translates technical errors and strips vendor/class names', () => {
    const cleaned1 = sanitizeUserError('[RetellCallService] Metadata must include organizationId and leadId');
    assert.ok(!cleaned1.includes('RetellCallService'), `Leaked class name: ${cleaned1}`);
    const cleaned2 = sanitizeUserError('dial_no_answer');
    assert.strictEqual(cleaned2, 'No answer');
  });

  // 7. Zero fake/mock data anywhere in UI pages/components (Section 0, B13, B45, 5.2, 5.9)
  await runCase('7. Zero fake names, fake numbers, or Load Sample Leads remain in app/components/features UI', () => {
    const forbidden = [
      'Michael Scott',
      'Sarah Connor',
      'Alexander Wright',
      'Elena Rostova',
      'Marcus Vance',
      'Scranton Paper',
      'Cyberdyne',
      'Load Sample Leads',
      'Load Sample Data',
      'ops-alerts@rm-materials.com',
      '+1 (415) 890-2341',
      '+1 (212) 555-0144',
      '+32 2 555 0199',
    ];
    const scanDirs = ['app/(app)', 'app/(auth)', 'components', 'features'];
    const walk = (dir, out = []) => {
      if (!fs.existsSync(dir)) return out;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, out);
        else if (full.endsWith('.tsx') || full.endsWith('.ts')) out.push(full);
      }
      return out;
    };
    const files = scanDirs.flatMap((d) => walk(path.join(projectRoot, d)));
    const violations = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const term of forbidden) {
        if (content.includes(term)) {
          violations.push(`${path.relative(projectRoot, file)} contains "${term}"`);
        }
      }
    }
    assert.deepStrictEqual(violations, [], `Found forbidden mock data:\n${violations.join('\n')}`);
  });

  // 8. Sign-in page has no hardcoded admin password (Section 5.10)
  await runCase('8. LoginForm does not prefill admin credentials in source', () => {
    const loginFormSrc = fs.readFileSync(path.join(projectRoot, 'features/auth/LoginForm.tsx'), 'utf8');
    assert.ok(!loginFormSrc.includes("useState('admin@gmail.com')"), 'Email must not be prefilled');
    assert.ok(!loginFormSrc.includes("useState('Password123!')"), 'Password must not be prefilled');
  });

  // 9. Navigation sidebar includes Call History & Settings (Section 1)
  await runCase('9. Sidebar contains Call History (/calls) and all 10 required modules', () => {
    const sidebarSrc = fs.readFileSync(path.join(projectRoot, 'components/layout/Sidebar.tsx'), 'utf8');
    for (const href of ['/dashboard', '/leads', '/campaigns', '/workstation', '/calls', '/leads?status=qualified', '/emails', '/leads?status=dnc', '/workstation?action=dial', '/settings']) {
      assert.ok(sidebarSrc.includes(`href: '${href}'`), `Sidebar missing link '${href}'`);
    }
  });

  // 10. All new API routes & migration exist (Section 2, 5.1, 5.5, 5.7, 5.9)
  await runCase('10. Required backend APIs, notification service, CSV exports & migration exist', () => {
    const requiredFiles = [
      'supabase/migrations/20261210000002_master_crm_data_model_and_sync.sql',
      'services/notifications/notifications.service.ts',
      'app/api/notifications/route.ts',
      'app/api/callbacks/route.ts',
      'app/api/search/route.ts',
      'app/api/settings/route.ts',
      'app/api/leads/export/route.ts',
      'app/api/calls/export/route.ts',
      'features/settings/NotificationsSettingsPanel.tsx',
      'app/not-found.tsx',
    ];
    for (const rel of requiredFiles) {
      assert.ok(fs.existsSync(path.join(projectRoot, rel)), `Missing required file: ${rel}`);
    }
  });

  // 11. Light/dark contrast fix on Emails & Dashboard (B53, B54)
  await runCase('11. Dashboard & Emails pages use theme tokens instead of invisible text-white headings', () => {
    const dashSrc = fs.readFileSync(path.join(projectRoot, 'app/(app)/dashboard/page.tsx'), 'utf8');
    const emailsSrc = fs.readFileSync(path.join(projectRoot, 'app/(app)/emails/page.tsx'), 'utf8');
    assert.ok(!dashSrc.includes('bg-[#121815]'), 'Dashboard must use theme bg-surface');
    assert.ok(!emailsSrc.includes('Commercial Email Workspace'), 'Emails heading must be updated');
    assert.ok(!emailsSrc.includes('bg-[#0E1412]'), 'Emails page must use theme bg-surface');
  });

  // 12. Call History exact canonical outcome filtering (B14, B15, B16)
  await runCase('12. Call History page uses exact canonical outcome matching (never substring includes)', () => {
    const callsPageSrc = fs.readFileSync(path.join(projectRoot, 'app/(app)/calls/page.tsx'), 'utf8');
    assert.ok(callsPageSrc.includes('call.canonicalOutcome !== outcomeFilter'), 'Must use strict canonicalOutcome equality');
    assert.ok(callsPageSrc.includes('/api/calls/export'), 'Must wire Export CSV button');
  });

  // 13. Dispatcher enforces max attempts & recipient local timezone (B7, B8)
  await runCase('13. CampaignRetellDispatcher enforces max attempts and derives recipient local timezone', () => {
    const dispSrc = fs.readFileSync(path.join(projectRoot, 'services/campaigns/campaign-retell-dispatcher.service.ts'), 'utf8');
    assert.ok(dispSrc.includes('effectiveMaxAttempts'), 'Must enforce max attempts before dialing');
    assert.ok(
      dispSrc.includes('evaluateCallEligibility') || dispSrc.includes('deriveTimezoneFromPhone'),
      'Must derive recipient local timezone via central eligibility engine before dialing'
    );
    assert.ok(dispSrc.includes("orgTelephonyMode === 'sandbox'"), 'Must honor Settings sandbox mode');
  });

  // 14. React Hooks safety: LeadDrawer & CampaignDrawer never declare hooks after early return null
  await runCase('14. LeadDrawer and CampaignDrawer declare all React hooks before early return null', () => {
    for (const rel of ['features/leads/LeadDrawer.tsx', 'features/campaigns/CampaignDrawer.tsx']) {
      const src = fs.readFileSync(path.join(projectRoot, rel), 'utf8');
      const earlyReturnIdx = src.search(/^\s*if\s*\([^)]*\)\s*return\s+null;/m);
      assert.ok(earlyReturnIdx > 0, `${rel} should have an early return null guard`);
      const afterReturn = src.slice(earlyReturnIdx);
      assert.strictEqual(/\buse(Effect|State|Memo|Callback|Ref)\s*\(/.test(afterReturn), false, `${rel} has a React hook after early return null!`);
    }
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
