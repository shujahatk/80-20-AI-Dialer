/**
 * RM DIALER — GLOBAL CORPORATE EMAIL SIGNATURE TEST SUITE
 * Verifies official banner asset, contact details, verbatim legal disclaimer,
 * strict single-occurrence deduplication, plain-text fallback, XSS & HTTPS URL safety,
 * mocked end-to-end campaign/test/automated email rendering, and central wiring across all pathways.
 * (ZERO live emails or calls are sent.)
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

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  return String(haystack || '').split(needle).length - 1;
}

const EXACT_DISCLAIMER =
  'The information contained in this electronic communication and any accompanying document is confidential, may be attorney-client privileged, and is intended only for the use of the addressee. It is the property of Raw Materials Recycling BVBA. Any unauthorized use, disclosure or copying of this communication, or any part of it, is strictly prohibited and may be unlawful. If you have received this communication in error, please notify the sender immediately by return email, and destroy this communication and all copies of it, including all attachments. Electronic communication may be susceptible to data corruption, interception and unauthorized tampering disclaims all liability of Raw Materials Recycling BVBA of any kind for such actions or any consequences that may arise directly or indirectly therefrom. Any views expressed in this message are those of the individual sender and may not necessarily reflect the views of Raw Materials Recycling BVBA.';

function createMockDb(seed = {}) {
  const tables = {
    email_automation_settings: [...(seed.email_automation_settings || [])],
    email_suppressions: [...(seed.email_suppressions || [])],
    email_messages: [...(seed.email_messages || [])],
    email_templates: [...(seed.email_templates || [])],
    leads: [...(seed.leads || [])],
    campaigns: [...(seed.campaigns || [])],
    campaign_enrollments: [...(seed.campaign_enrollments || [])],
    audit_logs: [],
  };

  function makeBuilder(tableName) {
    const state = {
      filters: [],
      inFilters: [],
      insertPayload: null,
      updatePayload: null,
      upsertPayload: null,
      limitCount: null,
    };

    const matchRows = () => {
      let rows = [...(tables[tableName] || [])];
      for (const f of state.filters) {
        rows = rows.filter((r) => String(r[f.col] ?? '') === String(f.val ?? ''));
      }
      for (const f of state.inFilters) {
        rows = rows.filter((r) => f.vals.includes(r[f.col]));
      }
      if (state.limitCount !== null) {
        rows = rows.slice(0, state.limitCount);
      }
      return rows;
    };

    const exec = () => {
      if (state.insertPayload) {
        const items = Array.isArray(state.insertPayload) ? state.insertPayload : [state.insertPayload];
        const inserted = items.map((item, idx) => ({
          id: item.id || `${tableName}_${Date.now()}_${idx}`,
          ...item,
        }));
        tables[tableName] = tables[tableName] || [];
        tables[tableName].push(...inserted);
        return { data: inserted, error: null };
      }
      if (state.updatePayload) {
        const matched = matchRows();
        for (const r of matched) Object.assign(r, state.updatePayload);
        return { data: matched, error: null };
      }
      if (state.upsertPayload) {
        const items = Array.isArray(state.upsertPayload) ? state.upsertPayload : [state.upsertPayload];
        tables[tableName] = tables[tableName] || [];
        tables[tableName].push(...items);
        return { data: items, error: null };
      }
      return { data: matchRows(), error: null };
    };

    const builder = {
      select() { return builder; },
      eq(col, val) { state.filters.push({ col, val }); return builder; },
      ilike(col, val) { state.filters.push({ col, val }); return builder; },
      in(col, vals) { state.inFilters.push({ col, vals }); return builder; },
      is() { return builder; },
      order() { return builder; },
      limit(n) { state.limitCount = n; return builder; },
      insert(payload) { state.insertPayload = payload; return builder; },
      update(payload) { state.updatePayload = payload; return builder; },
      upsert(payload) { state.upsertPayload = payload; return builder; },
      maybeSingle() {
        const res = exec();
        return Promise.resolve({ data: Array.isArray(res.data) ? (res.data[0] || null) : res.data, error: res.error });
      },
      single() {
        const res = exec();
        return Promise.resolve({ data: Array.isArray(res.data) ? (res.data[0] || null) : res.data, error: res.error });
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
  console.log('Running Global Corporate Email Signature Test Suite...\n');

  const renderer = loadTs('services/email/corporate-signature-renderer.ts');
  const draftMod = loadTs('services/email/draft.ts');
  const { EmailCampaignService } = loadTs('services/email/email-campaign.service.ts');

  await test('1. Official RM Group signature banner image exists in public/images as unmodified JPEG', () => {
    const imgPath = path.join(ROOT, 'public', 'images', 'rm-group-signature-banner.jpg');
    assert.ok(fs.existsSync(imgPath), 'Expected public/images/rm-group-signature-banner.jpg to exist');
    const buf = fs.readFileSync(imgPath);
    assert.ok(buf.length > 10000, `Expected real JPEG image (>10KB), got ${buf.length} bytes`);
    assert.equal(buf[0], 0xff, 'Invalid JPEG magic byte 0');
    assert.equal(buf[1], 0xd8, 'Invalid JPEG magic byte 1');
    assert.equal(buf[2], 0xff, 'Invalid JPEG magic byte 2');
  });

  await test('2. Default config is enabled with public HTTPS banner URL and exact verbatim legal disclaimer', () => {
    const cfg = renderer.DEFAULT_CORPORATE_SIGNATURE_CONFIG;
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.bannerImageUrl, 'https://80-20-ai-dialer.vercel.app/images/rm-group-signature-banner.jpg');
    assert.equal(cfg.companyName, 'Raw Materials Recycling BVBA');
    assert.deepEqual(cfg.addressLines, ['Klein Mechelen 3', '2880 Bornem', 'Belgium - Belgique']);
    assert.equal(cfg.phone, '+32 3296 17 37');
    assert.equal(cfg.phoneDirect, '+32 3337 32 23');
    assert.equal(cfg.mobile, '+32 483 24 3274');
    assert.equal(cfg.fax, '+32 3297 04 53');
    assert.equal(cfg.usPhone, '+1 302 786 0788');
    assert.equal(cfg.website, 'http://www.rm-group.be');
    assert.equal(cfg.disclaimer, EXACT_DISCLAIMER);
    assert.equal(renderer.DEFAULT_EMAIL_SENDER_NAME, 'RM Group');
    assert.equal(renderer.DEFAULT_EMAIL_FROM_ADDRESS, 'ubaid@rmrg.be');
    assert.equal(renderer.DEFAULT_EMAIL_REPLY_TO, 'ubaid@rmrg.be');
    assert.equal(renderer.formatSenderFromHeader('ubaid@rmrg.be'), 'RM Group <ubaid@rmrg.be>');
    assert.equal(renderer.formatSenderFromHeader('sales@rmrg.be'), 'RM Group <ubaid@rmrg.be>');
    assert.equal(renderer.formatSenderFromHeader('RM Global Materials <sales@rmrg.be>'), 'RM Group <ubaid@rmrg.be>');
    assert.equal(renderer.formatSenderFromHeader('ubaid@rmrg.be', 'RM Group'), 'RM Group <ubaid@rmrg.be>');
    assert.equal(renderer.resolveAuthoritativeReplyTo('support@rmrg.be'), 'ubaid@rmrg.be');
    assert.equal(renderer.resolveAuthoritativeReplyTo(null), 'ubaid@rmrg.be');
  });

  await test('3. HTML signature includes responsive banner, clickable tel:/website links, and verbatim disclaimer', () => {
    const html = renderer.renderCorporateSignatureHtml(renderer.DEFAULT_CORPORATE_SIGNATURE_CONFIG);
    assert.ok(html.includes(renderer.CORPORATE_SIGNATURE_HTML_MARKER), 'Missing corporate signature marker');
    assert.ok(html.includes('https://80-20-ai-dialer.vercel.app/images/rm-group-signature-banner.jpg'), 'Missing HTTPS banner src');
    assert.ok(html.includes('max-width:480px;height:auto'), 'Banner image must be responsive without distortion');
    assert.ok(html.includes('Raw Materials Recycling BVBA'));
    assert.ok(html.includes('Klein Mechelen 3'));
    assert.ok(html.includes('2880 Bornem'));
    assert.ok(html.includes('Belgium - Belgique'));
    assert.ok(html.includes('href="tel:+3232961737"'), 'Missing clickable Phone tel: link');
    assert.ok(html.includes('href="tel:+3233373223"'), 'Missing clickable Phone Direct tel: link');
    assert.ok(html.includes('href="tel:+32483243274"'), 'Missing clickable Mobile tel: link');
    assert.ok(html.includes('+32 3297 04 53'), 'Missing Fax number');
    assert.ok(html.includes('href="tel:+13027860788"'), 'Missing clickable US Phone tel: link');
    assert.ok(html.includes('href="http://www.rm-group.be"'), 'Missing clickable website link');
    assert.ok(html.includes(EXACT_DISCLAIMER), 'Disclaimer must match verbatim');
    assert.ok(!/\{\{[^}]+\}\}/.test(html), 'Signature HTML must never contain unresolved placeholders');
  });

  await test('4. Plain-text fallback includes separator, all contact details, website, and verbatim disclaimer', () => {
    const text = renderer.renderCorporateSignatureText(renderer.DEFAULT_CORPORATE_SIGNATURE_CONFIG);
    assert.ok(text.includes('Raw Materials Recycling BVBA'));
    assert.ok(text.includes('Klein Mechelen 3'));
    assert.ok(text.includes('2880 Bornem'));
    assert.ok(text.includes('Belgium - Belgique'));
    assert.ok(text.includes('Phone: +32 3296 17 37'));
    assert.ok(text.includes('Phone Direct: +32 3337 32 23'));
    assert.ok(text.includes('Mobile: +32 483 24 3274'));
    assert.ok(text.includes('Fax: +32 3297 04 53'));
    assert.ok(text.includes('US Phone: +1 302 786 0788'));
    assert.ok(text.includes('Website: http://www.rm-group.be'));
    assert.ok(text.includes(EXACT_DISCLAIMER));
  });

  await test('5. Security: resolvePublicBannerUrl blocks local/insecure URLs and HTML renderer escapes XSS', () => {
    assert.equal(
      renderer.resolvePublicBannerUrl('file:///C:/Users/Asus/banner.jpg'),
      'https://80-20-ai-dialer.vercel.app/images/rm-group-signature-banner.jpg'
    );
    assert.equal(
      renderer.resolvePublicBannerUrl('javascript:alert(1)'),
      'https://80-20-ai-dialer.vercel.app/images/rm-group-signature-banner.jpg'
    );
    assert.equal(
      renderer.resolvePublicBannerUrl('http://localhost:3000/images/test.jpg'),
      'https://80-20-ai-dialer.vercel.app/images/rm-group-signature-banner.jpg'
    );
    assert.equal(
      renderer.resolvePublicBannerUrl('/images/rm-group-signature-banner.jpg', 'https://80-20-ai-dialer.vercel.app'),
      'https://80-20-ai-dialer.vercel.app/images/rm-group-signature-banner.jpg'
    );

    const xssHtml = renderer.renderCorporateSignatureHtml({
      ...renderer.DEFAULT_CORPORATE_SIGNATURE_CONFIG,
      companyName: 'RM <script>alert(1)</script> Group',
    });
    assert.ok(!xssHtml.includes('<script>'), 'XSS script tag must be escaped');
    assert.ok(xssHtml.includes('&lt;script&gt;'));
  });

  await test('6. Deduplication: applyCorporateSignature appends signature strictly ONCE across repeated calls', () => {
    const first = renderer.applyCorporateSignature({
      html: '<p>Hello Supplier, we purchase BOPP and PET film lots.</p>',
      text: 'Hello Supplier, we purchase BOPP and PET film lots.',
    });
    assert.equal(first.applied, true);
    assert.equal(countOccurrences(first.html, renderer.CORPORATE_SIGNATURE_HTML_MARKER), 1);
    assert.equal(countOccurrences(first.html, 'rm-group-signature-banner.jpg'), 1);
    assert.equal(countOccurrences(first.text, 'Klein Mechelen 3'), 1);
    assert.equal(countOccurrences(first.text, 'attorney-client privileged'), 1);

    const second = renderer.applyCorporateSignature({
      html: first.html,
      text: first.text,
    });
    assert.equal(second.applied, false);
    assert.equal(countOccurrences(second.html, renderer.CORPORATE_SIGNATURE_HTML_MARKER), 1);
    assert.equal(countOccurrences(second.html, 'rm-group-signature-banner.jpg'), 1);
    assert.equal(countOccurrences(second.text, 'Klein Mechelen 3'), 1);
    assert.equal(countOccurrences(second.text, 'attorney-client privileged'), 1);

    // Custom company config deduplication
    const customConfig = {
      ...renderer.DEFAULT_CORPORATE_SIGNATURE_CONFIG,
      companyName: 'RM Custom Trading NV',
    };
    const customFirst = renderer.applyCorporateSignature({
      html: '<html><body><p>Custom body</p></body></html>',
      text: 'Custom body',
      config: customConfig,
    });
    assert.ok(customFirst.html.includes('</table></body></html>'), 'Signature should insert cleanly before </body>');
    const customSecond = renderer.applyCorporateSignature({
      html: customFirst.html,
      text: customFirst.text,
      config: customConfig,
    });
    assert.equal(customSecond.applied, false);
    assert.equal(countOccurrences(customSecond.html, renderer.CORPORATE_SIGNATURE_HTML_MARKER), 1);
    assert.equal(countOccurrences(customSecond.text, 'RM Custom Trading NV'), 1);
  });

  await test('7. Disabled config cleanly omits signature when turned off by admin', () => {
    const res = renderer.applyCorporateSignature({
      html: '<p>Plain email body</p>',
      text: 'Plain email body',
      config: { ...renderer.DEFAULT_CORPORATE_SIGNATURE_CONFIG, enabled: false },
    });
    assert.equal(res.applied, false);
    assert.equal(res.html, '<p>Plain email body</p>');
    assert.equal(res.text, 'Plain email body');
  });

  await test('8. Automated follow-up appendFooter injects corporate signature once before unsubscribe link', () => {
    const out = draftMod.appendFooter(
      'Hello John,\n\nWe tried reaching you regarding surplus PP regrind.',
      '<p>Hello John,</p><p>We tried reaching you regarding surplus PP regrind.</p>',
      'RM Group',
      'https://80-20-ai-dialer.vercel.app/api/email/unsubscribe?token=abc'
    );
    assert.equal(countOccurrences(out.htmlBody, renderer.CORPORATE_SIGNATURE_HTML_MARKER), 1);
    assert.equal(countOccurrences(out.textBody, 'Klein Mechelen 3'), 1);
    assert.equal(countOccurrences(out.textBody, 'attorney-client privileged'), 1);
    assert.ok(out.htmlBody.includes('rm-group-signature-banner.jpg'));
    assert.ok(out.htmlBody.includes('unsubscribe'));
    assert.ok(out.textBody.includes('unsubscribe'));
    assert.ok(!/\{\{[^}]+\}\}/.test(out.htmlBody));
  });

  await test('9. EmailCampaignService campaign, answered_no_details & test sends all include signature once (mocked Resend)', async () => {
    const sentPayloads = [];
    const mockSender = {
      async send(input) {
        sentPayloads.push(input);
        return { ok: true, id: `re_mock_${sentPayloads.length}` };
      },
    };
    const db = createMockDb({
      email_automation_settings: [
        {
          organization_id: 'org-1',
          sender_name: 'RM Group',
          sender_email: 'sales@rmrg.be',
          reply_to_email: 'trading@rmrg.be',
          corporate_signature_enabled: true,
          corporate_signature_config: {},
        },
      ],
    });

    const svc = new EmailCampaignService(db);

    const campaignRes = await svc.sendSingleCampaignEmail({
      organizationId: 'org-1',
      campaignId: 'camp-1',
      lead: {
        id: 'lead-1',
        name: 'Sarah Buyer',
        company: 'Plastics Corp',
        email: 'sarah@plasticscorp.example',
        phone: '+13025550101',
      },
      senderName: 'RM Group',
      senderEmail: 'sales@rmrg.be',
      replyTo: 'trading@rmrg.be',
      subjectTemplate: 'Material Sourcing Inquiry — {{company_name}}',
      bodyTemplate: 'Hello {{first_name}},\n\nRM Group purchases surplus plastic films and regrind from {{company_name}}.',
      category: 'answered_no_details',
      idempotencyKey: 'test-key-1',
      senderOverride: mockSender,
    });

    assert.equal(campaignRes.status, 'sent', `Expected sent, got ${campaignRes.status}: ${campaignRes.error || ''}`);

    const testRes = await svc.sendTestEmail('org-1', {
      toEmail: 'admin@rmrg.be',
      senderName: 'RM Group',
      senderEmail: 'sales@rmrg.be',
      replyTo: 'trading@rmrg.be',
      subjectTemplate: 'Test Preview for {{company_name}}',
      bodyTemplate: 'Hello {{first_name}}, this is a controlled template test.',
      sampleLead: {
        firstName: 'Alex',
        lastName: 'Test',
        fullName: 'Alex Test',
        companyName: 'Sample Polymer Ltd',
        email: 'admin@rmrg.be',
        phone: '+13025550199',
        senderName: 'RM Group',
      },
      senderOverride: mockSender,
    });

    assert.equal(testRes.ok, true, `Expected test send ok, got: ${testRes.error || ''}`);
    assert.equal(sentPayloads.length, 2);

    for (const payload of sentPayloads) {
      assert.equal(countOccurrences(payload.html, renderer.CORPORATE_SIGNATURE_HTML_MARKER), 1, 'HTML signature must appear once');
      assert.equal(countOccurrences(payload.html, 'rm-group-signature-banner.jpg'), 1, 'Banner must appear once');
      assert.ok(payload.html.includes('Raw Materials Recycling BVBA'));
      assert.ok(payload.html.includes(EXACT_DISCLAIMER));
      assert.equal(countOccurrences(payload.text, 'Klein Mechelen 3'), 1, 'Text signature must appear once');
      assert.equal(countOccurrences(payload.text, 'attorney-client privileged'), 1, 'Text disclaimer must appear once');
      assert.ok(payload.text.includes(EXACT_DISCLAIMER));
      assert.ok(!/\{\{[^}]+\}\}/.test(payload.subject), 'No unresolved placeholders in subject');
      assert.ok(!/\{\{[^}]+\}\}/.test(payload.html), 'No unresolved placeholders in HTML');
      assert.ok(!/\{\{[^}]+\}\}/.test(payload.text), 'No unresolved placeholders in text');
    }

    assert.equal(db.tables.email_messages.length, 2);
    assert.equal(countOccurrences(db.tables.email_messages[0].html_body, renderer.CORPORATE_SIGNATURE_HTML_MARKER), 1);
    assert.equal(countOccurrences(db.tables.email_messages[1].html_body, renderer.CORPORATE_SIGNATURE_HTML_MARKER), 1);
  });

  await test('10. Centralized wiring covers every outgoing email pathway, API route, migration, and Settings UI', () => {
    const mustContain = [
      ['services/email/email-renderer.ts', 'applyCorporateSignature'],
      ['services/email/resend.ts', 'renderOutgoingEmail'],
      ['services/email/engine.ts', 'getOrgCorporateSignatureConfig'],
      ['services/email/draft.ts', 'renderOutgoingEmail'],
      ['services/email/email-campaign.service.ts', 'renderOutgoingEmail'],
      ['app/api/email/send/route.ts', 'renderOutgoingEmail'],
      ['services/email/inbound-reply.service.ts', 'renderOutgoingEmail'],
      ['services/notifications/notifications.service.ts', 'renderOutgoingEmail'],
      ['app/api/email/signature/route.ts', 'restore_default'],
      ['app/api/email/signature/route.ts', 'saveOrgCorporateSignatureConfig'],
      ['app/api/email/settings/route.ts', 'corporateSignature'],
      ['features/settings/CorporateSignaturePanel.tsx', 'corporate-signature-renderer'],
      ['features/settings/EmailAutomationPanel.tsx', 'CorporateSignaturePanel'],
      ['features/emails/EmailSenderSettingsPanel.tsx', 'CorporateSignaturePanel'],
      ['supabase/migrations/20261214000002_global_corporate_email_signature.sql', 'corporate_signature_enabled'],
      ['app/api/webhooks/resend/route.ts', 'applyResendDelivery'],
      ['services/email/delivery.ts', 'email.delivered'],
    ];

    for (const [relFile, token] of mustContain) {
      const fullPath = path.join(ROOT, relFile);
      assert.ok(fs.existsSync(fullPath), `Missing expected file: ${relFile}`);
      const content = fs.readFileSync(fullPath, 'utf8');
      assert.ok(content.includes(token), `Expected ${relFile} to reference ${token}`);
    }

    // Ensure client component NEVER imports server-only loader
    const panelSrc = fs.readFileSync(path.join(ROOT, 'features/settings/CorporateSignaturePanel.tsx'), 'utf8');
    assert.ok(
      !panelSrc.includes("from '@/services/email/corporate-signature'"),
      'Client CorporateSignaturePanel must only import client-safe corporate-signature-renderer'
    );
  });

  console.log(`\nGlobal Corporate Email Signature Suite: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
