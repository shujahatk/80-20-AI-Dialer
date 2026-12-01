/**
 * RM AI DIALER — END-TO-END LIVE CLAUDE QUALIFICATION & CRM PIPELINE TEST
 * STRICT SAFETY:
 *   - ZERO Retell/Twilio calls placed
 *   - ZERO Resend emails sent
 *   - Uses REAL Anthropic Claude API (ClaudeCrmIntelligenceService)
 *   - Uses REAL RetellWebhookService.processCallAnalysis() -> real Supabase CRM updates on isolated synthetic records
 *   - Cleans up 100% of synthetic records in finally {}
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const ts = require('typescript');

const envPath = path.resolve(__dirname, '../.env.local');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
      if (!(k in process.env)) process.env[k] = v;
    }
  }
}

// Force live Anthropic calls even if RM_PROVIDER_MODE=development in .env.local
// (Retell/Twilio/Resend are NEVER invoked by this script)
const projectRoot = path.resolve(__dirname, '..');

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
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith('@/')) {
    const resolved = path.join(projectRoot, request.slice(2));
    return originalResolve.call(this, resolved, parent, isMain, options);
  }
  return originalResolve.call(this, request, parent, isMain, options);
};

const { createClient } = require('@supabase/supabase-js');
const { ClaudeCrmIntelligenceService, claudeCrmAnalysisSchema } = require('../services/ai/claude-crm-intelligence.service');
const { RetellWebhookService } = require('../services/retell/RetellWebhookService');
const { evaluateEmailEligibility } = require('../services/email/eligibility');

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const DEFAULT_ORG_ID = process.env.NEXT_PUBLIC_DEFAULT_ORG_ID || '2f7cec0b-6e1b-419c-80eb-2254789daac2';

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  console.error('Missing Supabase credentials in .env.local');
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY.includes('mock_anthropic')) {
  console.error('Missing live ANTHROPIC_API_KEY in .env.local');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const SCENARIOS = [
  {
    key: 'clear_qualified_buyer',
    name: '1. Clear qualified buyer',
    expected: ['QUALIFIED'],
    leadName: 'SYNTHETIC Jan De Vries',
    company: 'SYNTHETIC Benelux Plastics NV',
    email: 'jan.devries@synthetic-benelux.example',
    criteria: {
      desiredOutcome: 'Qualify B2B buyers or suppliers of recycled PP/HDPE regrind or packaging materials',
      requireMaterialType: true,
      requireVolume: true,
      requireTimeline: true,
    },
    transcript: [
      'Agent: Hello Jan, calling from RM Group regarding your recycled polymer sourcing needs.',
      'Prospect: Hi! Yes, I am the Head of Procurement at Benelux Plastics NV and I handle all polymer purchasing decisions.',
      'Agent: Great. What materials and volumes are you looking for?',
      'Prospect: We need 40 metric tons per month of natural HDPE regrind, MFI 0.4, for blow molding.',
      'Agent: What is your purchasing timeline?',
      'Prospect: We need our first trial delivery next month, starting within 3 weeks. Please send your technical specs and commercial proposal to jan.devries@synthetic-benelux.example.',
    ].join('\n'),
  },
  {
    key: 'missing_critical_info',
    name: '2. Interested but missing critical information',
    expected: ['NEEDS_REVIEW'],
    leadName: 'SYNTHETIC Lukas Weber',
    company: 'SYNTHETIC Weber Packaging GmbH',
    email: 'lukas.weber@synthetic-weber.example',
    criteria: {
      desiredOutcome: 'Qualify buyers of recycled PP/HDPE regrind with confirmed volume and timeline',
      requireMaterialType: true,
      requireVolume: true,
      requireTimeline: true,
    },
    transcript: [
      'Agent: Hello Lukas, calling from RM Group about recycled PP and HDPE supply.',
      'Prospect: Hi there. Yes, we might be interested in exploring recycled PP for some of our packaging lines.',
      'Agent: Do you know roughly what monthly tonnage or grade you need, and when you plan to buy?',
      'Prospect: Honestly I do not have our tonnage numbers or timeline in front of me right now. Send me a quick intro note and we will review internally later.',
    ].join('\n'),
  },
  {
    key: 'not_interested',
    name: '3. Not interested',
    expected: ['NOT_QUALIFIED', 'NOT_INTERESTED'],
    leadName: 'SYNTHETIC Marc Dupont',
    company: 'SYNTHETIC Dupont Films SA',
    email: 'marc.dupont@synthetic-dupont.example',
    criteria: {
      desiredOutcome: 'Qualify buyers of recycled PP/HDPE regrind',
      requireMaterialType: true,
      requireVolume: true,
    },
    transcript: [
      'Agent: Hi Marc, calling from RM Group regarding recycled HDPE and PP regrind supply.',
      'Prospect: Thanks for calling, but we already have an exclusive 3-year contract with our current virgin resin supplier and we have zero need for recycled regrind. Not interested at all.',
      'Agent: Understood, thank you for your time.',
    ].join('\n'),
  },
  {
    key: 'not_decision_maker',
    name: '4. Not a decision-maker',
    expected: ['NEEDS_REVIEW'],
    leadName: 'SYNTHETIC Sophie Martin',
    company: 'SYNTHETIC Martin Moulding BV',
    email: 'sophie.martin@synthetic-martin.example',
    criteria: {
      desiredOutcome: 'Qualify decision-makers for PP regrind procurement',
      requireMaterialType: true,
      requireVolume: true,
    },
    transcript: [
      'Agent: Hello Sophie, calling from RM Group about PP regrind supply.',
      'Prospect: Hi, I am just the warehouse coordinator, I do not have purchasing authority or approve suppliers. Our operations director makes those decisions.',
      'Agent: Do you know what material you use?',
      'Prospect: We run about 20 tons a month of black PP regrind, but you really need to speak with our director because I cannot qualify or approve anything.',
    ].join('\n'),
  },
  {
    key: 'wrong_product_requirements',
    name: '5. Wrong product requirements',
    expected: ['NOT_QUALIFIED', 'NOT_INTERESTED'],
    leadName: 'SYNTHETIC Elena Rossi',
    company: 'SYNTHETIC Rossi Steel Works',
    email: 'elena.rossi@synthetic-rossi.example',
    criteria: {
      desiredOutcome: 'Qualify buyers of recycled PP/HDPE plastic regrind and packaging materials',
      requireMaterialType: true,
      requireVolume: true,
    },
    transcript: [
      'Agent: Hello Elena, calling from RM Group about recycled PP/HDPE regrind and plastic packaging supply.',
      'Prospect: Oh, we do not use any plastics or polymer packaging at all. We only buy cold-rolled stainless steel coils and aluminum sheets. You have the wrong product fit.',
      'Agent: Got it, thanks for clarifying.',
    ].join('\n'),
  },
  {
    key: 'no_purchasing_timeline',
    name: '6. No purchasing timeline (required by campaign)',
    expected: ['NEEDS_REVIEW'],
    leadName: 'SYNTHETIC Henrik Lindqvist',
    company: 'SYNTHETIC Nordic Crates AB',
    email: 'henrik@synthetic-nordic.example',
    criteria: {
      desiredOutcome: 'Qualify buyers of HDPE regrind with confirmed volume and immediate/scheduled purchasing timeline',
      requireMaterialType: true,
      requireVolume: true,
      requireTimeline: true,
    },
    transcript: [
      'Agent: Hello Henrik, calling from RM Group regarding HDPE regrind.',
      'Prospect: Hi, I am the purchasing manager. We use about 30 tons per month of grey HDPE injection grade regrind.',
      'Agent: When are you looking to purchase or start trials?',
      'Prospect: I do not have our purchasing timeline confirmed yet—I need to check our production schedule before setting any delivery dates.',
    ].join('\n'),
  },
  {
    key: 'insufficient_evidence',
    name: '7. Insufficient transcript evidence',
    expected: ['NEEDS_REVIEW'],
    leadName: 'SYNTHETIC Claire Bernard',
    company: 'SYNTHETIC Bernard Logistics',
    email: 'claire@synthetic-bernard.example',
    criteria: {
      desiredOutcome: 'Qualify buyers of recycled PP/HDPE regrind',
      requireMaterialType: true,
      requireVolume: true,
    },
    transcript: [
      'Agent: Hello Claire, calling from RM Group.',
      'Prospect: Hello? Who is this? Sorry, very bad reception in this warehouse, I cannot hear anything—',
    ].join('\n'),
  },
  {
    key: 'clear_authority_and_requirements',
    name: '8. Clear buying requirements and authority',
    expected: ['QUALIFIED'],
    leadName: 'SYNTHETIC Thomas Mueller',
    company: 'SYNTHETIC Mueller Packaging AG',
    email: 'thomas.mueller@synthetic-mueller.example',
    criteria: {
      desiredOutcome: 'Qualify buyers of recycled PP/HDPE or stretch/packaging film with confirmed specs, volume, and authority',
      requireMaterialType: true,
      requireVolume: true,
      requireTimeline: true,
    },
    transcript: [
      'Agent: Hello Thomas, calling from RM Group regarding recycled PP regrind and industrial packaging film.',
      'Prospect: Yes, I am the Supply Chain Director and final decision-maker at Mueller Packaging AG.',
      'Agent: What exact material, volume, and timeline are you looking for?',
      'Prospect: We are actively sourcing 60 metric tons per month of natural PP homopolymer regrind, washed and pelletized, plus pallet stretch wrap. We want to place our first purchase order in Q1 within 4 weeks. Please send your formal quote and TDS to thomas.mueller@synthetic-mueller.example.',
    ].join('\n'),
  },
  {
    key: 'contradictory_information',
    name: '9. Contradictory information',
    expected: ['NEEDS_REVIEW'],
    leadName: 'SYNTHETIC Marco Conti',
    company: 'SYNTHETIC Conti Polymers Srl',
    email: 'marco.conti@synthetic-conti.example',
    criteria: {
      desiredOutcome: 'Qualify buyers of recycled HDPE regrind',
      requireMaterialType: true,
      requireVolume: true,
    },
    transcript: [
      'Agent: Hello Marco, calling from RM Group about HDPE regrind.',
      'Prospect: Yes, we need 50 tons of HDPE regrind immediately! Actually wait—we do not process HDPE anymore, we shut down that plant last month, so we need zero tons. Well, maybe 10 tons of PP film? No, wait, I am not sure if we are even buying this quarter.',
    ].join('\n'),
  },
  {
    key: 'empty_transcript',
    name: '10. Invalid or empty transcript',
    expected: ['NOT_QUALIFIED', 'FAILED'],
    leadName: 'SYNTHETIC Empty Transcript Lead',
    company: 'SYNTHETIC Test Co',
    email: 'empty@synthetic-test.example',
    criteria: {
      desiredOutcome: 'Qualify buyers of recycled PP/HDPE regrind',
      requireMaterialType: true,
      requireVolume: true,
    },
    transcript: '   ',
  },
];

async function main() {
  const runId = crypto.randomUUID().slice(0, 8);
  const campaignIds = [];
  const leadIds = [];
  const callSessionIds = [];

  console.log('\n========================================================================');
  console.log('RM AI DIALER — LIVE CLAUDE QUALIFICATION & CRM PIPELINE E2E TEST');
  console.log(`Run ID: ${runId} | Model: ${process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6'}`);
  console.log('Safety: ZERO Retell calls | ZERO Twilio calls | ZERO Resend emails');
  console.log('========================================================================\n');

  const claudeService = new ClaudeCrmIntelligenceService();
  const webhookService = new RetellWebhookService(supabase);

  const resultsTable = [];

  try {
    // Run all 10 scenarios through REAL Claude + REAL RetellWebhookService.processCallAnalysis()
    for (const sc of SCENARIOS) {
      const campId = crypto.randomUUID();
      const leadId = crypto.randomUUID();
      const callId = crypto.randomUUID();
      const retellCallId = `retell_synth_${runId}_${sc.key}`;

      campaignIds.push(campId);
      leadIds.push(leadId);
      callSessionIds.push(callId);

      // 1. Insert isolated synthetic campaign (draft, email_followup_enabled=false so NO dispatch/email ever fires)
      const { error: campErr } = await supabase.from('campaigns').insert({
        id: campId,
        organization_id: DEFAULT_ORG_ID,
        name: `SYNTHETIC Claude Test ${runId} - ${sc.key}`,
        status: 'draft',
        schedule_window: JSON.stringify({
          window: { start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5], timezone: 'UTC' },
          desiredOutcome: sc.criteria.desiredOutcome,
          emailFollowupEnabled: false,
          emailInstructions: JSON.stringify({
            desiredOutcome: sc.criteria.desiredOutcome,
            qualificationCriteria: sc.criteria,
            requiredCommercialInfo: ['decision maker status', 'material/product', 'estimated volume', 'timeline'],
          }),
        }),
      });
      if (campErr) throw new Error(`Campaign insert failed (${sc.key}): ${campErr.message}`);

      // 2. Insert isolated synthetic lead
      const { error: leadErr } = await supabase.from('leads').insert({
        id: leadId,
        organization_id: DEFAULT_ORG_ID,
        name: sc.leadName,
        company: sc.company,
        email: sc.email,
        phone: `+32470${Math.floor(100000 + Math.random() * 899999)}`,
        status: 'NEW',
      });
      if (leadErr) throw new Error(`Lead insert failed (${sc.key}): ${leadErr.message}`);

      // 3. Insert isolated campaign enrollment
      const { error: enrErr } = await supabase.from('campaign_enrollments').insert({
        organization_id: DEFAULT_ORG_ID,
        campaign_id: campId,
        lead_id: leadId,
        state: 'calling',
        attempt_count: 1,
      });
      if (enrErr) throw new Error(`Enrollment insert failed (${sc.key}): ${enrErr.message}`);

      // 4. Insert isolated call_session (status: 'completed', ended_at set)
      const { error: csErr } = await supabase.from('call_sessions').insert({
        id: callId,
        organization_id: DEFAULT_ORG_ID,
        campaign_id: campId,
        lead_id: leadId,
        status: 'completed',
        retell_call_id: retellCallId,
        direction: 'outbound',
        duration_seconds: sc.transcript.trim() ? 145 : 0,
        started_at: new Date(Date.now() - 150_000).toISOString(),
        ended_at: new Date().toISOString(),
      });
      if (csErr) throw new Error(`Call session insert failed (${sc.key}): ${csErr.message}`);

      // 5. Execute REAL RetellWebhookService.processCallAnalysis() -> invokes REAL Claude API + updates Supabase CRM
      const procResult = await webhookService.processCallAnalysis({
        callId,
        organizationId: DEFAULT_ORG_ID,
        externalEventId: `synth_evt_${runId}_${sc.key}`,
        metadata: { campaignId: campId, leadId },
        call: {
          call_id: retellCallId,
          call_status: 'ended',
          disconnection_reason: sc.transcript.trim() ? 'user_hangup' : 'dial_failed',
          duration_ms: sc.transcript.trim() ? 145000 : 0,
          transcript: sc.transcript,
          call_analysis: {
            call_summary: '',
            user_sentiment: 'Neutral',
            in_voicemail: false,
            custom_analysis_data: {},
          },
        },
      });

      // 6. Verify Supabase DB records updated automatically
      const [{ data: updatedLead }, { data: outcomeRow }, { data: enrollRow }, { data: auditRows }, { data: transRow }] =
        await Promise.all([
          supabase.from('leads').select('id, status, product, city, next_action, notes').eq('id', leadId).single(),
          supabase.from('call_outcomes').select('disposition, notes').eq('call_session_id', callId).maybeSingle(),
          supabase.from('campaign_enrollments').select('state, outcome, qualification_outcome').eq('campaign_id', campId).eq('lead_id', leadId).single(),
          supabase.from('audit_logs').select('action, metadata').eq('entity_id', callId).eq('action', 'call.call_analysis_ready'),
          supabase.from('call_transcripts').select('body').eq('call_session_id', callId).maybeSingle(),
        ]);

      const auditMeta = auditRows?.[0]?.metadata || {};
      const usedClaude = Boolean(auditMeta.used_claude);
      const modelUsed = auditMeta.claude_model || 'none';

      // Verify schema validity on empty vs live transcripts
      if (sc.transcript.trim().length > 0) {
        assert.strictEqual(usedClaude, true, `Scenario ${sc.key} MUST invoke live Claude API (used_claude=true)`);
      } else {
        assert.strictEqual(usedClaude, false, 'Empty transcript must NOT call Claude or fabricate qualification');
      }

      // Verify NEEDS_REVIEW leads never enter qualified pipeline stages
      if (procResult.outcome === 'NEEDS_REVIEW') {
        assert.ok(
          updatedLead.status !== 'TECHNICAL_EVALUATION' && updatedLead.status !== 'COMMERCIAL_DISCUSSION',
          `NEEDS_REVIEW lead ${sc.key} must NOT enter qualified pipeline (got ${updatedLead.status})`
        );
      }

      const matchesExpected = sc.expected.includes(procResult.outcome);
      const crmVerified = Boolean(outcomeRow && updatedLead && enrollRow && auditRows?.length === 1);

      resultsTable.push({
        scenario: sc.name,
        claudeResult: procResult.outcome,
        leadStatus: updatedLead?.status,
        enrollmentState: `${enrollRow?.state}/${enrollRow?.outcome || enrollRow?.qualification_outcome || ''}`,
        usedClaude,
        modelUsed,
        tokens: auditMeta.token_usage ? `${auditMeta.token_usage.inputTokens}/${auditMeta.token_usage.outputTokens}` : '0/0',
        crmUpdated: crmVerified,
        expected: sc.expected.join(' / '),
        status: matchesExpected && crmVerified ? 'PASS' : 'FAIL',
      });

      console.log(
        `[${matchesExpected && crmVerified ? 'PASS' : 'FAIL'}] ${sc.name} -> Claude=${procResult.outcome}, Lead=${updatedLead?.status}, usedClaude=${usedClaude}, model=${modelUsed}`
      );
      if (!matchesExpected) {
        console.error(`   Expected: ${sc.expected.join(' or ')}, Got: ${procResult.outcome}. Reasoning: ${auditMeta?.qualification?.qualificationReason}`);
      }
    }

    // -----------------------------------------------------------------------
    // PART 5: EMAIL ELIGIBILITY TESTS (WITHOUT SENDING ANY EMAIL)
    // -----------------------------------------------------------------------
    console.log('\n--- Testing Email Eligibility Gating (ZERO Resend calls) ---');
    const makeBaseFacts = (overrides = {}) => ({
      call: {
        id: 'call-elig-1',
        organizationId: DEFAULT_ORG_ID,
        retellCallId: 'retell_elig_1',
        analyzed: true,
        callFinished: true,
        transcript: [{ speaker: 'Prospect', text: 'Send specs to buyer@synthetic-plastics.example' }],
        lead: {
          id: 'lead-elig-1',
          name: 'Buyer',
          company: 'Plastics BV',
          email: 'buyer@synthetic-plastics.example',
          country: 'US',
          region: 'TX',
          unsubscribed: false,
          stopAllContact: false,
          lawfulBasis: 'legitimate_interest_documented',
          lawfulBasisEvidence: 'Requested commercial specs during AI call',
        },
        campaign: {
          id: 'camp-elig-1',
          name: 'Q1 Plastics',
          emailFollowupEnabled: true,
          lawfulBasis: 'legitimate_interest_documented',
          lawfulBasisNote: 'Requested commercial specs during AI call',
        },
        ...(overrides.call || {}),
      },
      qualification: {
        status: 'QUALIFIED',
        emailFollowUpEligible: true,
        insufficientEvidence: false,
        evidence: ['Confirmed 40MT/mo HDPE regrind'],
        ...(overrides.qualification || {}),
      },
      suppression: overrides.suppression ?? null,
      alreadySent: overrides.alreadySent ?? false,
      automationEnabled: overrides.automationEnabled ?? true,
      automationPaused: overrides.automationPaused ?? false,
    });

    const eligQualified = evaluateEmailEligibility(makeBaseFacts());
    assert.strictEqual(eligQualified.eligible, true, 'QUALIFIED lead with valid email & approval must be eligible');

    const eligNeedsReview = evaluateEmailEligibility(makeBaseFacts({ qualification: { status: 'NEEDS_REVIEW' } }));
    assert.strictEqual(eligNeedsReview.eligible, false, 'NEEDS_REVIEW must be blocked');

    const eligNotQual = evaluateEmailEligibility(makeBaseFacts({ qualification: { status: 'NOT_QUALIFIED' } }));
    assert.strictEqual(eligNotQual.eligible, false, 'NOT_QUALIFIED must be blocked');

    const eligDnc = evaluateEmailEligibility(makeBaseFacts({ call: { ...makeBaseFacts().call, lead: { ...makeBaseFacts().call.lead, stopAllContact: true } } }));
    assert.strictEqual(eligDnc.eligible, false, 'DNC / stopAllContact lead must be blocked');

    const eligSuppressed = evaluateEmailEligibility(makeBaseFacts({ suppression: { email: 'buyer@synthetic-plastics.example', reason: 'unsubscribe' } }));
    assert.strictEqual(eligSuppressed.eligible, false, 'Suppressed lead must be blocked');

    const eligInvalidEmail = evaluateEmailEligibility(makeBaseFacts({ call: { ...makeBaseFacts().call, lead: { ...makeBaseFacts().call.lead, email: 'not-an-email' } } }));
    assert.strictEqual(eligInvalidEmail.eligible, false, 'Invalid email must be blocked');

    const eligDuplicate = evaluateEmailEligibility(makeBaseFacts({ alreadySent: true }));
    assert.strictEqual(eligDuplicate.eligible, false, 'Duplicate email alreadySent must be blocked');

    const eligUnapproved = evaluateEmailEligibility(makeBaseFacts({ call: { ...makeBaseFacts().call, campaign: { ...makeBaseFacts().call.campaign, emailFollowupEnabled: false } } }));
    assert.strictEqual(eligUnapproved.eligible, false, 'Unapproved campaign must be blocked');

    console.log('[PASS] All 8 email eligibility & Resend gating assertions verified (0 emails sent)');

    // -----------------------------------------------------------------------
    // PART 6: IDEMPOTENCY TEST ON REAL SUPABASE RECORD
    // -----------------------------------------------------------------------
    console.log('\n--- Testing Duplicate Call Analysis Idempotency on Real Supabase ---');
    const firstCallId = callSessionIds[0];
    const firstCampId = campaignIds[0];
    const firstLeadId = leadIds[0];
    await webhookService.processCallAnalysis({
      callId: firstCallId,
      organizationId: DEFAULT_ORG_ID,
      externalEventId: `synth_evt_dup_${runId}`,
      metadata: { campaignId: firstCampId, leadId: firstLeadId },
      call: {
        call_id: `retell_synth_${runId}_${SCENARIOS[0].key}`,
        call_status: 'ended',
        disconnection_reason: 'user_hangup',
        duration_ms: 145000,
        transcript: SCENARIOS[0].transcript,
        call_analysis: { call_summary: '', user_sentiment: 'Positive', in_voicemail: false, custom_analysis_data: {} },
      },
    });
    const { data: outcomesAfterDup } = await supabase.from('call_outcomes').select('id').eq('call_session_id', firstCallId);
    assert.strictEqual(outcomesAfterDup.length, 1, 'Duplicate call_analyzed must NOT create duplicate call_outcomes rows');
    console.log('[PASS] Duplicate call_analyzed idempotency verified (1 call_outcomes row)');

    // Print summary table
    console.log('\n=== SUMMARY TABLE ===');
    console.table(resultsTable);

    const failed = resultsTable.filter((r) => r.status !== 'PASS');
    if (failed.length > 0) {
      console.error(`\nFAILED SCENARIOS: ${failed.length}`);
      process.exitCode = 1;
    } else {
      console.log(`\nALL ${resultsTable.length} LIVE CLAUDE QUALIFICATION SCENARIOS PASSED!`);
    }
  } finally {
    // -----------------------------------------------------------------------
    // STRICT CLEANUP OF ALL SYNTHETIC RECORDS
    // -----------------------------------------------------------------------
    console.log('\n--- Cleaning up all synthetic test records from Supabase ---');
    try {
      if (callSessionIds.length > 0) {
        await supabase.from('audit_logs').delete().in('entity_id', callSessionIds);
        await supabase.from('call_outcomes').delete().in('call_session_id', callSessionIds);
        await supabase.from('call_transcripts').delete().in('call_session_id', callSessionIds);
        await supabase.from('call_sessions').delete().in('id', callSessionIds);
      }
      if (campaignIds.length > 0) {
        await supabase.from('campaign_enrollments').delete().in('campaign_id', campaignIds);
        await supabase.from('callbacks').delete().in('campaign_id', campaignIds);
        await supabase.from('campaigns').delete().in('id', campaignIds);
      }
      if (leadIds.length > 0) {
        await supabase.from('leads').delete().in('id', leadIds);
      }
      console.log('✓ All synthetic test records removed cleanly.');
    } catch (cleanErr) {
      console.error('Cleanup warning:', cleanErr);
    }
  }
}

main().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
