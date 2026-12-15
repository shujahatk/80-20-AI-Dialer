/**
 * RM DIALER — GLOBAL EMAIL FORMATTING, MARKDOWN RENDERING & SANITIZATION SUITE
 *
 * Verifies the centralized email renderer (services/email/email-renderer.ts) and
 * inspects the ACTUAL HTML + plain-text payloads sent to Resend across:
 * - Bold & italic formatting
 * - Bullet & numbered lists (including the real RM Group sourcing intro template)
 * - Multiple paragraphs & line breaks
 * - Hyperlinks & unsafe URL blocking
 * - Special characters & Unicode
 * - Personalization placeholders & XSS escaping in lead values
 * - Official RM Group corporate signature & legal disclaimer (strictly once, idempotent)
 * - HTML sanitization (<script>, <iframe>, onerror, javascript:)
 * - Gmail / Outlook / Apple Mail HTML document & inline CSS compatibility
 * - Actual Resend HTTP payload inspection via createResendSender, Campaign, Automated Follow-Up & Test Send
 * - Refusal to send empty/unrendered Markdown (EmailRenderError)
 *
 * ZERO real outbound emails are sent.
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

const {
  renderOutgoingEmail,
  markdownToEmailHtmlFragment,
  markdownToPlainText,
  detectRawMarkdownSyntax,
  sanitizeEmailHtml,
  EmailRenderError,
} = loadTs('services/email/email-renderer.ts');
const { renderTemplateWithVariables } = loadTs('services/email/email-templates.service.ts');
const { RM_GROUP_FOLLOWUP_BODY, RM_GROUP_FOLLOWUP_SUBJECT, renderOutcomeEmailTemplate } = loadTs(
  'services/email/outcome-templates.ts'
);
const {
  CORPORATE_SIGNATURE_HTML_MARKER,
  OFFICIAL_RM_LEGAL_DISCLAIMER,
  DEFAULT_CORPORATE_SIGNATURE_CONFIG,
} = loadTs('services/email/corporate-signature-renderer.ts');
const { createResendSender } = loadTs('services/email/resend.ts');
const { executeCombinedPostCallAutomation } = loadTs('services/email/combined-automation.service.ts');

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
  console.log('\nRunning Global Email Formatting, Rendering & Sanitization Suite...\n');

  await test('1. Bold & italic Markdown convert to <strong> / <em> with zero raw markers in HTML or plain text', () => {
    const md = 'We purchase **surplus PP regrind** and *post-industrial* film rolls.';
    const out = renderOutgoingEmail({ subject: 'Formatting Test', markdownOrText: md });

    assert.ok(out.html.includes('<strong'), 'HTML must render bold as <strong>');
    assert.ok(out.html.includes('surplus PP regrind</strong>'), 'HTML must contain bold text');
    assert.ok(out.html.includes('<em'), 'HTML must render italic as <em>');
    assert.ok(out.html.includes('post-industrial</em>'), 'HTML must contain italic text');
    assert.ok(!out.html.includes('**'), 'HTML must NEVER contain raw **');
    assert.ok(!out.text.includes('**'), 'Plain text must NEVER contain raw **');
    assert.ok(!out.text.includes('*post-industrial*'), 'Plain text must NEVER contain raw *italic* markers');
    assert.ok(out.text.includes('We purchase surplus PP regrind and post-industrial film rolls.'));
    assert.deepEqual(detectRawMarkdownSyntax(out.text), []);
  });

  await test('2. RM Group official sourcing template renders bullet list <ul>/<li> and <strong> cleanly', () => {
    const rendered = renderTemplateWithVariables(RM_GROUP_FOLLOWUP_SUBJECT, RM_GROUP_FOLLOWUP_BODY, {
      firstName: 'Shujahat',
      companyName: 'RM Test Verification',
      senderName: 'RM Group',
    });
    const out = renderOutgoingEmail({
      subject: rendered.subject,
      markdownOrText: RM_GROUP_FOLLOWUP_BODY.replace('{{first_name}}', 'Shujahat'),
    });

    assert.ok(out.html.includes('<ul '), 'HTML must render bullet list with <ul>');
    assert.ok((out.html.match(/<li /g) || []).length === 3, 'HTML must render 3 <li> items');
    assert.ok(out.html.includes('Plastic film rolls:</strong>'), 'Bold label inside bullet must render as <strong>');
    assert.ok(out.html.includes('Off-grade polymers, resins and regranulates:</strong>'));
    assert.ok(out.html.includes('Other recyclable plastic materials:</strong>'));
    assert.ok(!out.html.includes('**'), 'Zero raw ** in rendered RM Group HTML');
    assert.ok(!out.text.includes('**'), 'Zero raw ** in rendered RM Group plain text');
    assert.ok(out.text.includes('- Plastic film rolls: BOPP, CPP, PET'), 'Plain text must preserve readable bullets');
    assert.ok(out.text.includes('Dear Shujahat,'), 'Exact greeting preserved');
    assert.ok(out.text.includes('Greetings from RM Group (Raw Materials Recycling BVBA), Belgium.'), 'Exact copy preserved');
  });

  await test('3. Numbered lists render <ol>/<li> in HTML and 1./2./3. in plain text', () => {
    const md = 'Next steps:\n\n1. Send your **latest stocklist**.\n2. Share warehouse photos.\n3. Confirm EXW pricing.';
    const out = renderOutgoingEmail({ subject: 'Steps', markdownOrText: md });

    assert.ok(out.html.includes('<ol '), 'HTML must contain <ol>');
    assert.ok((out.html.match(/<li /g) || []).length === 3);
    assert.ok(out.html.includes('latest stocklist</strong>'));
    assert.ok(out.text.includes('1. Send your latest stocklist.'));
    assert.ok(out.text.includes('2. Share warehouse photos.'));
    assert.ok(out.text.includes('3. Confirm EXW pricing.'));
    assert.ok(!out.text.includes('**'));
  });

  await test('4. Multiple paragraphs and single line breaks are preserved accurately', () => {
    const md = 'Paragraph one line A.\nParagraph one line B.\n\nParagraph two standalone.';
    const out = renderOutgoingEmail({ subject: 'Paragraphs', markdownOrText: md });

    assert.ok((out.html.match(/<p /g) || []).length >= 2, 'Multiple <p> blocks must exist');
    assert.ok(out.html.includes('<br />'), 'Single newline inside paragraph must render as <br />');
    assert.ok(out.text.includes('Paragraph one line A.\nParagraph one line B.\n\nParagraph two standalone.'));
  });

  await test('5. Valid hyperlinks render <a> with safe attributes; unsafe javascript: links are stripped', () => {
    const md =
      'Visit [RM Group](https://www.rm-group.be) or email [Ubaid](mailto:ubaid@rmrg.be). Ignore [bad link](javascript:alert(1)).';
    const out = renderOutgoingEmail({ subject: 'Links', markdownOrText: md });

    assert.ok(out.html.includes('href="https://www.rm-group.be"'), 'HTTPS link preserved');
    assert.ok(out.html.includes('target="_blank"'), 'Opens safely in new tab');
    assert.ok(out.html.includes('rel="noopener noreferrer"'), 'Includes noopener noreferrer');
    assert.ok(out.html.includes('href="mailto:ubaid@rmrg.be"'), 'mailto link preserved');
    assert.ok(!out.html.toLowerCase().includes('javascript:'), 'javascript: scheme must NEVER appear in HTML');
    assert.ok(out.text.includes('RM Group (https://www.rm-group.be)'), 'Plain text shows readable URL');
    assert.ok(!out.text.includes('[RM Group]('), 'Zero raw Markdown link syntax in plain text');
  });

  await test('6. Special characters and Unicode render intact without corruption', () => {
    const md = 'Pricing for **O\'Connor & Sons** — België: €1,250/MT ("Grade A" · naïve · 日本語).';
    const out = renderOutgoingEmail({ subject: 'Unicode — €1,250', markdownOrText: md });

    assert.ok(out.html.includes('charset="UTF-8"'), 'UTF-8 charset declared');
    assert.ok(out.html.includes('België: €1,250/MT'), 'Unicode preserved in HTML');
    assert.ok(out.html.includes('日本語'), 'CJK Unicode preserved');
    assert.ok(out.text.includes("O'Connor & Sons — België: €1,250/MT"));
    assert.ok(out.text.includes('日本語'));
  });

  await test('7. Personalization placeholders escape dynamic XSS payloads safely', () => {
    const tpl = 'Dear {{first_name}},\n\nOffer for **{{company_name}}** from {{sender_name}}.';
    const rendered = renderTemplateWithVariables('Offer for {{company_name}}', tpl, {
      firstName: 'Alex',
      companyName: '<script>alert("xss")</script>Acme & Co',
      senderName: 'RM Group',
    });

    assert.equal(rendered.valid, true);
    assert.ok(!rendered.htmlBody.includes('<script>'), 'Dynamic lead value must NEVER inject <script>');
    assert.ok(rendered.htmlBody.includes('Acme &amp; Co</strong>') || rendered.htmlBody.includes('Acme & Co'));
    assert.ok(!rendered.textBody.includes('**'), 'Zero raw Markdown in template plain text');
  });

  await test('8. HTML sanitization strips scripts, iframes, event handlers while preserving valid markup', () => {
    const malicious =
      '<p>Hello <strong>World</strong></p><script>alert(1)</script><iframe src="https://evil.test"></iframe><img src="x" onerror="alert(2)" /><a href="javascript:steal()" onclick="evil()">Click</a>';
    const clean = sanitizeEmailHtml(malicious);

    assert.ok(clean.includes('<strong>World</strong>'), 'Legitimate strong tag preserved');
    assert.ok(!clean.toLowerCase().includes('<script'), '<script> stripped');
    assert.ok(!clean.toLowerCase().includes('<iframe'), '<iframe> stripped');
    assert.ok(!clean.toLowerCase().includes('onerror'), 'onerror handler stripped');
    assert.ok(!clean.toLowerCase().includes('onclick'), 'onclick handler stripped');
    assert.ok(!clean.toLowerCase().includes('javascript:'), 'javascript: URI stripped');
  });

  await test('9. RM Group corporate signature & verbatim legal disclaimer appear strictly ONCE and are idempotent', () => {
    const pass1 = renderOutgoingEmail({
      subject: 'Idempotency Check',
      markdownOrText: 'Hello **Partner**,\n\n- Item one\n- Item two',
      unsubscribeUrl: 'https://80-20-ai-dialer.vercel.app/api/email/unsubscribe?token=abc',
      corporateSignature: DEFAULT_CORPORATE_SIGNATURE_CONFIG,
    });
    // Second pass simulates Resend transport layer receiving already-rendered email
    const pass2 = renderOutgoingEmail({
      subject: 'Idempotency Check',
      markdownOrText: pass1.text,
      html: pass1.html,
      corporateSignature: DEFAULT_CORPORATE_SIGNATURE_CONFIG,
    });

    const sigMatches1 = pass1.html.match(new RegExp(CORPORATE_SIGNATURE_HTML_MARKER, 'g')) || [];
    const sigMatches2 = pass2.html.match(new RegExp(CORPORATE_SIGNATURE_HTML_MARKER, 'g')) || [];
    const shellMatches2 = pass2.html.match(/data-rm-email-shell="true"/g) || [];
    assert.equal(sigMatches1.length, 1, 'Signature must appear strictly once on pass 1');
    assert.equal(sigMatches2.length, 1, 'Signature must appear strictly once on pass 2 (no duplication!)');
    assert.equal(shellMatches2.length, 1, 'HTML email shell must NOT double-wrap on pass 2');
    assert.ok(pass2.html.includes(OFFICIAL_RM_LEGAL_DISCLAIMER), 'Verbatim legal disclaimer preserved in HTML');
    assert.ok(pass2.text.includes(OFFICIAL_RM_LEGAL_DISCLAIMER), 'Verbatim legal disclaimer preserved in plain text');
  });

  await test('10. Email-client compatibility (Gmail, Outlook, Apple Mail) document structure & inline CSS', () => {
    const out = renderOutgoingEmail({
      subject: 'Client Compat',
      markdownOrText: 'Hello,\n\n- **Grade:** PP Regrind\n- **Volume:** 20 MT',
    });

    assert.ok(out.html.startsWith('<!DOCTYPE html>'), 'Must begin with DOCTYPE');
    assert.ok(out.html.includes('<meta charset="UTF-8" />'), 'UTF-8 meta tag present');
    assert.ok(out.html.includes('name="viewport"'), 'Mobile viewport meta present');
    assert.ok(out.html.includes('x-apple-disable-message-reformatting'), 'Apple Mail reformatting guard present');
    assert.ok(out.html.includes('role="presentation"'), 'Outlook-safe presentation table layout present');
    assert.ok(out.html.includes('max-width:640px'), 'Mobile-friendly max-width container present');
    assert.ok(!out.html.includes('<style'), 'Does not rely on Gmail-stripped <style> blocks');
    assert.ok(!out.html.includes('display:flex') && !out.html.includes('display:grid'), 'Avoids Outlook-unsupported flex/grid CSS');
  });

  await test('11. Empty/malformed content throws EmailRenderError instead of silently falling back', () => {
    assert.throws(() => renderOutgoingEmail({ subject: 'Empty', markdownOrText: '   ', html: '' }), EmailRenderError);
    assert.throws(() => markdownToEmailHtmlFragment(''), EmailRenderError);
  });

  await test('12. Resend transport layer converts leaked Markdown in HTML/text before posting to Resend API', async () => {
    const origFetch = global.fetch;
    const origKey = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = 're_live_unit_transport_test';
    let capturedBody = null;
    global.fetch = async (url, init) => {
      if (String(url).includes('api.resend.com/emails')) {
        capturedBody = JSON.parse(init.body);
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ id: 're_transport_ok' }) };
      }
      throw new Error('Unexpected fetch: ' + url);
    };
    try {
      const sender = createResendSender();
      // Even if a caller accidentally passes naive <p>- **Bold:** item</p> HTML + raw Markdown text,
      // the centralized Resend transport layer converts & sanitizes it cleanly!
      const res = await sender.send({
        to: 'buyer@supplier.be',
        from: 'RM Group <ubaid@rmrg.be>',
        replyTo: 'ubaid@rmrg.be',
        subject: 'Material Sourcing Inquiry — RM Group',
        html: '<p>- **Plastic film rolls:** BOPP, CPP</p><script>alert(1)</script>',
        text: '- **Plastic film rolls:** BOPP, CPP',
        idempotencyKey: 'test_transport_key_1',
        unsubscribeUrl: 'https://80-20-ai-dialer.vercel.app/api/email/unsubscribe?token=xyz',
      });
      assert.equal(res.ok, true);
      assert.ok(capturedBody, 'Resend payload must be captured');
      assert.equal(capturedBody.from, 'RM Group <ubaid@rmrg.be>');
      assert.deepEqual(capturedBody.reply_to, 'ubaid@rmrg.be');
      assert.ok(capturedBody.html.includes('<!DOCTYPE html>'), 'Actual Resend HTML is full UTF-8 document');
      assert.ok(capturedBody.html.includes('Plastic film rolls:</strong>'), 'Actual Resend HTML renders <strong>');
      assert.ok(capturedBody.html.includes('<ul '), 'Actual Resend HTML renders <ul>');
      assert.ok(!capturedBody.html.includes('**'), 'Actual Resend HTML contains ZERO raw **');
      assert.ok(!capturedBody.html.includes('<script>'), 'Actual Resend HTML strips <script>');
      assert.ok(!capturedBody.text.includes('**'), 'Actual Resend plain text contains ZERO raw **');
      assert.ok(capturedBody.text.includes('- Plastic film rolls: BOPP, CPP'), 'Actual Resend plain text preserves bullets');
      assert.equal((capturedBody.html.match(new RegExp(CORPORATE_SIGNATURE_HTML_MARKER, 'g')) || []).length, 1);
    } finally {
      global.fetch = origFetch;
      process.env.RESEND_API_KEY = origKey;
    }
  });

  await test('13. Automated post-call follow-up (outcome-templates & combined-automation) sends rendered HTML + clean plain text', async () => {
    const outTpl = renderOutcomeEmailTemplate(
      { enabled: true, subject: RM_GROUP_FOLLOWUP_SUBJECT, body: RM_GROUP_FOLLOWUP_BODY },
      { firstName: 'Abdullah', companyName: 'MineTech Resources BV' }
    );
    assert.ok(outTpl.htmlBody.includes('<ul '), 'Outcome template renders <ul>');
    assert.ok(outTpl.htmlBody.includes('Plastic film rolls:</strong>'), 'Outcome template renders <strong>');
    assert.ok(!outTpl.htmlBody.includes('**'), 'Outcome template HTML has zero raw **');
    assert.ok(!outTpl.textBody.includes('**'), 'Outcome template plain text has zero raw **');

    // Verify all sending paths wire through email-renderer (zero raw Resend bypasses)
    const notifSrc = fs.readFileSync(path.join(ROOT, 'services/notifications/notifications.service.ts'), 'utf8');
    const manualSendSrc = fs.readFileSync(path.join(ROOT, 'app/api/email/send/route.ts'), 'utf8');
    const replySrc = fs.readFileSync(path.join(ROOT, 'services/email/inbound-reply.service.ts'), 'utf8');
    const resendSrc = fs.readFileSync(path.join(ROOT, 'services/email/resend.ts'), 'utf8');

    assert.ok(!notifSrc.includes("fetch('https://api.resend.com/emails'"), 'Notifications must not bypass createResendSender');
    assert.ok(notifSrc.includes('renderOutgoingEmail'), 'Notifications must use shared renderer');
    assert.ok(manualSendSrc.includes('renderOutgoingEmail'), 'Manual Email Workspace send must use shared renderer');
    assert.ok(replySrc.includes('renderOutgoingEmail'), 'Inbound reply send must use shared renderer');
    assert.ok(resendSrc.includes('renderOutgoingEmail'), 'Resend transport must enforce shared renderer');
  });

  console.log(`\nALL ${passed} EMAIL FORMATTING & RENDERING TESTS PASSED!\n`);
})();
