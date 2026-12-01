/**
 * RM AI DIALER — CLAUDE QUALIFICATION FAILURE, RECOVERY & IDEMPOTENCY REGRESSION SUITE
 * Covers all failure/recovery/idempotency cases & regression fixes discovered during live testing.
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

const { ClaudeCrmIntelligenceService } = require('../services/ai/claude-crm-intelligence.service');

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

function makeValidClaudeJson(overrides = {}) {
  return JSON.stringify({
    contactName: 'Jan De Vries',
    companyName: 'Benelux Plastics NV',
    phoneNumber: '+32470123456',
    email: 'jan@benelux.example',
    jobTitle: 'Head of Procurement',
    decisionMakerStatus: 'confirmed',
    decisionMakerIdentified: true,
    materialOrProduct: 'HDPE regrind',
    estimatedVolume: '40 metric tons/month',
    materialGrade: 'MFI 0.4 natural',
    frequency: 'monthly',
    location: 'Antwerp',
    timeline: 'within 3 weeks',
    purchasingInterest: 'high',
    pricingRequest: true,
    proposalRequest: true,
    interestLevel: 'high',
    objections: [],
    requirements: ['MFI 0.4', '40 MT/month'],
    nextSteps: 'Send TDS and proposal',
    nextAction: 'Send proposal',
    callbackRequested: false,
    callbackDateTime: null,
    callbackDate: null,
    callbackTime: null,
    followUpDate: null,
    dncRequested: false,
    desiredOutcomeAchieved: true,
    qualificationStatus: 'QUALIFIED',
    technicalStatus: 'COMPLETED',
    qualificationReasoning: 'All criteria confirmed.',
    callSummary: 'Confirmed 40 MT/month HDPE regrind within 3 weeks.',
    commercialSummary: '40 MT/month HDPE regrind.',
    evidenceQuotes: ['We need 40 metric tons per month of natural HDPE regrind'],
    missingInformation: [],
    confidence: 0.95,
    recommendedPipelineStage: 'COMMERCIAL_DISCUSSION',
    ...overrides,
  });
}

async function run() {
  console.log('\n========================================================================');
  console.log('RM AI DIALER — CLAUDE QUALIFICATION FAILURE & REGRESSION SUITE');
  console.log('========================================================================\n');

  await test('1. Claude timeout retries once and falls back safely without fabricating QUALIFIED', async () => {
    let attempts = 0;
    const svc = new ClaudeCrmIntelligenceService({
      completeJson: async () => {
        attempts++;
        throw new Error('Request timed out after 25000ms');
      },
    });
    const res = await svc.analyzeCompletedCall({
      callId: 't-timeout',
      transcriptText: 'Prospect: Hello, yes we use plastics.',
      callStatus: 'ended',
      durationSeconds: 30,
    });
    assert.strictEqual(attempts, 2, 'Must retry once on timeout');
    assert.strictEqual(res.claudeAnalysis.analysisSource, 'deterministic_fallback');
    assert.ok(res.claudeAnalysis.analysisError.includes('timed out'));
    assert.notStrictEqual(res.claudeAnalysis.qualificationStatus, 'QUALIFIED');
  });

  await test('2. Claude API authentication failure (401) falls back safely with recorded error', async () => {
    const svc = new ClaudeCrmIntelligenceService({
      completeJson: async () => {
        throw new Error('401 authentication_error: invalid x-api-key');
      },
    });
    const res = await svc.analyzeCompletedCall({
      callId: 't-auth',
      transcriptText: 'Prospect: Interested in PP regrind.',
      callStatus: 'ended',
      durationSeconds: 40,
    });
    assert.strictEqual(res.claudeAnalysis.analysisSource, 'deterministic_fallback');
    assert.ok(res.claudeAnalysis.analysisError.includes('401'));
    assert.notStrictEqual(res.claudeAnalysis.qualificationStatus, 'QUALIFIED');
  });

  await test('3. Claude rate limit (429) retries once and succeeds on retry', async () => {
    let attempts = 0;
    const svc = new ClaudeCrmIntelligenceService({
      completeJson: async () => {
        attempts++;
        if (attempts === 1) throw new Error('429 rate_limit_error');
        return { text: makeValidClaudeJson(), usage: { inputTokens: 100, outputTokens: 80 } };
      },
    });
    const res = await svc.analyzeCompletedCall({
      callId: 't-429',
      transcriptText: 'Prospect: We need 40 tons/mo HDPE regrind in 3 weeks.',
      callStatus: 'ended',
      durationSeconds: 120,
    });
    assert.strictEqual(attempts, 2);
    assert.strictEqual(res.claudeAnalysis.analysisSource, 'claude_live');
    assert.strictEqual(res.claudeAnalysis.qualificationStatus, 'QUALIFIED');
  });

  await test('4. Malformed JSON response from Claude is caught cleanly without crashing', async () => {
    const svc = new ClaudeCrmIntelligenceService({
      completeJson: async () => ({ text: '{ invalid json :::', usage: { inputTokens: 10, outputTokens: 5 } }),
    });
    const res = await svc.analyzeCompletedCall({
      callId: 't-malformed',
      transcriptText: 'Prospect: Some conversation happened.',
      callStatus: 'ended',
      durationSeconds: 45,
    });
    assert.strictEqual(res.claudeAnalysis.analysisSource, 'deterministic_fallback');
    assert.ok(res.claudeAnalysis.analysisError.includes('not valid JSON'));
  });

  await test('5. Confidence 0-100 scale (e.g. 95) normalizes cleanly to 0.95 instead of failing schema', async () => {
    const svc = new ClaudeCrmIntelligenceService({
      completeJson: async () => ({
        text: makeValidClaudeJson({ confidence: 95, qualificationStatus: 'NOT_QUALIFIED', desiredOutcomeAchieved: false }),
        usage: { inputTokens: 100, outputTokens: 80 },
      }),
    });
    const res = await svc.analyzeCompletedCall({
      callId: 't-conf',
      transcriptText: 'Prospect: Wrong product, we buy stainless steel.',
      callStatus: 'ended',
      durationSeconds: 60,
    });
    assert.strictEqual(res.claudeAnalysis.analysisSource, 'claude_live');
    assert.strictEqual(res.claudeAnalysis.confidence, 0.95);
    assert.strictEqual(res.claudeAnalysis.qualificationStatus, 'NOT_QUALIFIED');
  });

  await test('6. Missing required timeline / non-decision-maker / missing volume downgrades QUALIFIED to NEEDS_REVIEW', async () => {
    const svcNoDm = new ClaudeCrmIntelligenceService({
      completeJson: async () => ({
        text: makeValidClaudeJson({ decisionMakerStatus: 'not_decision_maker', decisionMakerIdentified: false }),
        usage: { inputTokens: 100, outputTokens: 80 },
      }),
    });
    const resNoDm = await svcNoDm.analyzeCompletedCall({
      callId: 't-nodm',
      transcriptText: 'Prospect: I am warehouse staff, not decision maker, we use 20t PP.',
      callStatus: 'ended',
      durationSeconds: 90,
    });
    assert.strictEqual(resNoDm.claudeAnalysis.qualificationStatus, 'NEEDS_REVIEW');

    const svcNoTimeline = new ClaudeCrmIntelligenceService({
      completeJson: async () => ({
        text: makeValidClaudeJson({ timeline: null }),
        usage: { inputTokens: 100, outputTokens: 80 },
      }),
    });
    const resNoTimeline = await svcNoTimeline.analyzeCompletedCall({
      callId: 't-notime',
      transcriptText: 'Prospect: We use 30t HDPE, no timeline yet.',
      callStatus: 'ended',
      durationSeconds: 90,
      campaignContext: {
        id: 'c1',
        name: 'Camp',
        qualificationCriteria: { requireMaterialType: true, requireVolume: true, requireTimeline: true },
      },
    });
    assert.strictEqual(resNoTimeline.claudeAnalysis.qualificationStatus, 'NEEDS_REVIEW');
  });

  await test('7. Empty / whitespace transcript never invokes Claude client and never fabricates qualification', async () => {
    let called = false;
    const svc = new ClaudeCrmIntelligenceService({
      completeJson: async () => {
        called = true;
        return { text: makeValidClaudeJson(), usage: { inputTokens: 1, outputTokens: 1 } };
      },
    });
    const res = await svc.analyzeCompletedCall({
      callId: 't-empty',
      transcriptText: '    ',
      callStatus: 'ended',
      durationSeconds: 0,
    });
    assert.strictEqual(called, false, 'Empty transcript must not call Claude');
    assert.strictEqual(res.claudeAnalysis.qualificationStatus, 'NOT_QUALIFIED');
    assert.strictEqual(res.claudeAnalysis.desiredOutcomeAchieved, false);
  });

  await test('8. RetellWebhookService preserves live Claude qualificationEval instead of RetellMapper Unqualified default', () => {
    const webhookCode = fs.readFileSync(path.join(projectRoot, 'services/retell/RetellWebhookService.ts'), 'utf8');
    assert.ok(
      webhookCode.includes('const qualificationEval = usedClaude\n      ? claudeResult.qualificationEval') ||
        webhookCode.includes('const qualificationEval = usedClaude\r\n      ? claudeResult.qualificationEval'),
      'RetellWebhookService must use claudeResult.qualificationEval when usedClaude is true'
    );
  });

  console.log(`\n========================================================================`);
  console.log(`CLAUDE QUALIFICATION REGRESSION SUITE PASSED (${passed} / ${passed} TESTS)`);
  console.log(`========================================================================\n`);
}

run();
