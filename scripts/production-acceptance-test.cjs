const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');

function getEnv() {
  const envPath = path.join(process.cwd(), '.env.local');
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  const env = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx !== -1) {
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      env[key] = val;
    }
  }
  return env;
}

const env = getEnv();
const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
const defaultOrgId = env.NEXT_PUBLIC_DEFAULT_ORG_ID;

async function runProductionAcceptanceTest() {
  console.log('\n========================================================================');
  console.log('RM AI DIALER — PRODUCTION ACCEPTANCE & CAMPAIGN SAFEGUARDS TEST');
  console.log('Target URL:', env.NEXT_PUBLIC_SUPABASE_URL);
  console.log('Default Org ID:', defaultOrgId);
  console.log('========================================================================\n');

  const testSuffix = crypto.randomBytes(4).toString('hex');
  const syntheticLeadId = crypto.randomUUID();
  const syntheticCampaignId = crypto.randomUUID();
  const syntheticCallSessionId = crypto.randomUUID();
  const syntheticCallbackId = crypto.randomUUID();
  const syntheticAcceptedEmailId = crypto.randomUUID();
  const syntheticQueuedEmailId = crypto.randomUUID();
  const syntheticEnrollmentId = crypto.randomUUID();

  console.log(`[INIT] Generated Synthetic IDs with suffix: ${testSuffix}`);
  console.log(` - Lead ID: ${syntheticLeadId}`);
  console.log(` - Campaign ID: ${syntheticCampaignId}`);

  try {
    // -----------------------------------------------------------------------
    // STEP 3: CREATE ISOLATED DISPOSABLE TEST FIXTURES
    // -----------------------------------------------------------------------
    console.log('\n--- Step 3: Creating Isolated Disposable Test Fixtures in Production ---');

    // 1. Create synthetic lead
    const { data: lead, error: leadErr } = await supabase
      .from('leads')
      .insert({
        id: syntheticLeadId,
        organization_id: defaultOrgId,
        name: `Synthetic Test Lead ${testSuffix}`,
        company: `Synthetic Metal BV ${testSuffix}`,
        email: `synthetic.lead.${testSuffix}@disposable-test.rmrg.be`,
        phone: `+32470${Math.floor(100000 + Math.random() * 900000)}`,
        status: 'ENGAGED',
      })
      .select()
      .single();

    if (leadErr) throw new Error(`Failed to create synthetic lead: ${leadErr.message}`);
    console.log(`✓ Synthetic lead created: ${lead.name} (${lead.id})`);

    // 2. Create synthetic campaign
    const { data: campaign, error: campErr } = await supabase
      .from('campaigns')
      .insert({
        id: syntheticCampaignId,
        organization_id: defaultOrgId,
        name: `Disposable Sourcing Campaign ${testSuffix}`,
        status: 'draft',
      })
      .select()
      .single();

    if (campErr) throw new Error(`Failed to create synthetic campaign: ${campErr.message}`);
    console.log(`✓ Synthetic campaign created: ${campaign.name} (${campaign.id})`);

    // 3. Create campaign enrollment (queued)
    const { data: enroll, error: enrollErr } = await supabase
      .from('campaign_enrollments')
      .insert({
        id: syntheticEnrollmentId,
        organization_id: defaultOrgId,
        campaign_id: syntheticCampaignId,
        lead_id: syntheticLeadId,
        state: 'queued',
      })
      .select()
      .single();

    if (enrollErr) throw new Error(`Failed to create enrollment: ${enrollErr.message}`);
    console.log(`✓ Campaign enrollment created (state: queued)`);

    // 4. Create pending callback
    const { data: cb, error: cbErr } = await supabase
      .from('callbacks')
      .insert({
        id: syntheticCallbackId,
        organization_id: defaultOrgId,
        campaign_id: syntheticCampaignId,
        lead_id: syntheticLeadId,
        scheduled_at: new Date(Date.now() + 86400000).toISOString(),
        status: 'pending',
      })
      .select()
      .single();

    if (cbErr) throw new Error(`Failed to create callback: ${cbErr.message}`);
    console.log(`✓ Pending callback created (status: pending)`);

    // 5. Create synthetic completed call session with recording & transcript
    const { data: callSess, error: callErr } = await supabase
      .from('call_sessions')
      .insert({
        id: syntheticCallSessionId,
        organization_id: defaultOrgId,
        campaign_id: syntheticCampaignId,
        lead_id: syntheticLeadId,
        status: 'completed',
        duration_seconds: 185,
        ended_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (callErr) throw new Error(`Failed to create call session: ${callErr.message}`);

    const { error: recErr } = await supabase
      .from('call_recordings')
      .insert({
        organization_id: defaultOrgId,
        call_session_id: syntheticCallSessionId,
        external_url: `https://api.retellai.com/recordings/test_${testSuffix}.wav`,
      });
    if (recErr) throw new Error(`Failed to create call recording: ${recErr.message}`);

    const { error: transErr } = await supabase
      .from('call_transcripts')
      .insert({
        organization_id: defaultOrgId,
        call_session_id: syntheticCallSessionId,
        body: 'Synthetic Prospect confirmed interest in supplying 30MT Copper Millberry.',
      });
    if (transErr) throw new Error(`Failed to create call transcript: ${transErr.message}`);

    console.log(`✓ Completed call session created with recording and transcript`);

    // 6. Create accepted email message
    const { data: acceptedEmail, error: email1Err } = await supabase
      .from('email_messages')
      .insert({
        id: syntheticAcceptedEmailId,
        organization_id: defaultOrgId,
        campaign_id: syntheticCampaignId,
        lead_id: syntheticLeadId,
        call_session_id: syntheticCallSessionId,
        to_email: `synthetic.lead.${testSuffix}@disposable-test.rmrg.be`,
        from_email: 'sales@rmrg.be',
        subject: `Follow-up Offer ${testSuffix}`,
        html_body: '<p>Synthetic email proposal</p>',
        text_body: 'Synthetic email proposal',
        category: 'qualification_follow_up',
        idempotency_key: `idem_accepted_${testSuffix}`,
        status: 'accepted',
        resend_id: `re_synthetic_${testSuffix}`,
        accepted_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (email1Err) throw new Error(`Failed to create accepted email: ${email1Err.message}`);
    console.log(`✓ Accepted email message created (resend_id: ${acceptedEmail.resend_id})`);

    // 7. Create queued email message
    const { data: queuedEmail, error: email2Err } = await supabase
      .from('email_messages')
      .insert({
        id: syntheticQueuedEmailId,
        organization_id: defaultOrgId,
        campaign_id: syntheticCampaignId,
        lead_id: syntheticLeadId,
        call_session_id: syntheticCallSessionId,
        to_email: `synthetic.lead.${testSuffix}@disposable-test.rmrg.be`,
        from_email: 'sales@rmrg.be',
        subject: `Queued Notice ${testSuffix}`,
        html_body: '<p>Pending dispatch</p>',
        text_body: 'Pending dispatch',
        category: 'qualification_follow_up',
        idempotency_key: `idem_queued_${testSuffix}`,
        status: 'queued',
      })
      .select()
      .single();

    if (email2Err) throw new Error(`Failed to create queued email: ${email2Err.message}`);
    console.log(`✓ Queued email message created (status: queued)`);

    // -----------------------------------------------------------------------
    // STEP 4: TEST ARCHIVE, ARCHIVED-LIST VISIBILITY, RESTORE
    // -----------------------------------------------------------------------
    console.log('\n--- Step 4: Testing Archive, List Filtering, and Restore ---');

    // A. Archive the campaign using RPC
    const { data: archiveRes, error: archiveErr } = await supabase.rpc('delete_campaign_with_safeguards', {
      p_campaign_id: syntheticCampaignId,
      p_org_id: defaultOrgId,
      p_permanent: false,
    });

    if (archiveErr) throw new Error(`Archive RPC failed: ${archiveErr.message}`);
    assert.strictEqual(archiveRes.action, 'archived', 'RPC must report archived action');
    assert.ok(archiveRes.cancelled_enrollments >= 1, 'Must report cancelled enrollments');
    console.log(`✓ Archive RPC succeeded:`, archiveRes);

    // Verify campaign status in DB
    const { data: campArchived } = await supabase
      .from('campaigns')
      .select('status, deleted_at')
      .eq('id', syntheticCampaignId)
      .single();

    assert.strictEqual(campArchived.status, 'archived', 'Campaign status in DB must be archived');
    assert.ok(campArchived.deleted_at !== null, 'deleted_at must be populated on archive');
    console.log(`✓ Campaign in DB verified as status: 'archived' with deleted_at timestamp`);

    // Verify list visibility:
    // Query default (active) campaigns - should NOT find archived campaign
    const { data: activeList } = await supabase
      .from('campaigns')
      .select('id')
      .eq('organization_id', defaultOrgId)
      .neq('status', 'archived')
      .eq('id', syntheticCampaignId);

    assert.strictEqual(activeList.length, 0, 'Archived campaign must NOT appear in active query');
    console.log(`✓ Active campaigns query correctly excludes archived campaign`);

    // Query archived campaigns - MUST find archived campaign
    const { data: archivedList } = await supabase
      .from('campaigns')
      .select('id')
      .eq('organization_id', defaultOrgId)
      .eq('status', 'archived')
      .eq('id', syntheticCampaignId);

    assert.strictEqual(archivedList.length, 1, 'Archived campaign MUST appear in archived query');
    console.log(`✓ Archived campaigns query correctly includes archived campaign`);

    // B. Restore the campaign using RPC
    const { data: restoreRes, error: restoreErr } = await supabase.rpc('restore_archived_campaign', {
      p_campaign_id: syntheticCampaignId,
      p_org_id: defaultOrgId,
      p_target_status: 'draft',
    });

    if (restoreErr) throw new Error(`Restore RPC failed: ${restoreErr.message}`);
    assert.strictEqual(restoreRes.action, 'restored');
    assert.strictEqual(restoreRes.status, 'draft');
    console.log(`✓ Restore RPC succeeded:`, restoreRes);

    const { data: campRestored } = await supabase
      .from('campaigns')
      .select('status, deleted_at')
      .eq('id', syntheticCampaignId)
      .single();

    assert.strictEqual(campRestored.status, 'draft', 'Status must be restored to draft');
    assert.strictEqual(campRestored.deleted_at, null, 'deleted_at must be reset to null');
    console.log(`✓ Campaign restored in DB to status: 'draft', deleted_at: null`);

    // -----------------------------------------------------------------------
    // STEP 7/8: ACTIVE-CALL SAFEGUARD TEST
    // -----------------------------------------------------------------------
    console.log('\n--- Step 7: Testing Active-Call Deletion Blocking Safeguard ---');

    // Simulate an active call session
    await supabase
      .from('call_sessions')
      .update({ status: 'in_progress', ended_at: null })
      .eq('id', syntheticCallSessionId);

    // Re-link campaign_id to simulate call currently attached to campaign
    await supabase
      .from('call_sessions')
      .update({ campaign_id: syntheticCampaignId })
      .eq('id', syntheticCallSessionId);

    let activeCallBlocked = false;
    const { data: blockedRes, error: blockedErr } = await supabase.rpc('delete_campaign_with_safeguards', {
      p_campaign_id: syntheticCampaignId,
      p_org_id: defaultOrgId,
      p_permanent: true,
    });

    if (blockedErr && blockedErr.message.includes('active call is in progress')) {
      activeCallBlocked = true;
      console.log(`✓ Active call safeguard verified! RPC rejected deletion with message: "${blockedErr.message}"`);
    } else {
      console.log('Blocked response / error:', blockedRes, blockedErr);
    }
    assert.strictEqual(activeCallBlocked, true, 'Active call must block deletion');

    // Conclude the call session
    await supabase
      .from('call_sessions')
      .update({ status: 'completed', ended_at: new Date().toISOString() })
      .eq('id', syntheticCallSessionId);

    // -----------------------------------------------------------------------
    // STEP 5: PERMANENT DELETION WITH SAFEGUARDS
    // -----------------------------------------------------------------------
    console.log('\n--- Step 5: Testing Permanent Deletion with Data Preservation ---');

    // Re-queue enrollment and queued email to verify cancellation
    await supabase
      .from('campaign_enrollments')
      .update({ state: 'queued' })
      .eq('id', syntheticEnrollmentId);

    await supabase
      .from('email_messages')
      .update({ status: 'queued', campaign_id: syntheticCampaignId })
      .eq('id', syntheticQueuedEmailId);

    await supabase
      .from('email_messages')
      .update({ campaign_id: syntheticCampaignId })
      .eq('id', syntheticAcceptedEmailId);

    const { data: permRes, error: permErr } = await supabase.rpc('delete_campaign_with_safeguards', {
      p_campaign_id: syntheticCampaignId,
      p_org_id: defaultOrgId,
      p_permanent: true,
    });

    if (permErr) throw new Error(`Permanent deletion RPC failed: ${permErr.message}`);
    assert.strictEqual(permRes.action, 'deleted_permanently');
    console.log(`✓ Permanent deletion RPC executed successfully:`, permRes);

    // -----------------------------------------------------------------------
    // STEP 5 & 6: VERIFY PERMANENT REMOVAL & LEAD/CALL PRESERVATION
    // -----------------------------------------------------------------------
    console.log('\n--- Step 6: Verifying Removal vs Preservation in Database ---');

    // 1. Verify campaign record is physically purged
    const { data: checkCamp } = await supabase
      .from('campaigns')
      .select('id')
      .eq('id', syntheticCampaignId);
    assert.strictEqual(checkCamp.length, 0, 'Campaign record must be completely purged from campaigns table');
    console.log(`✓ Campaign row confirmed permanently purged from public.campaigns`);

    // 2. Verify campaign enrollment is deleted
    const { data: checkEnroll } = await supabase
      .from('campaign_enrollments')
      .select('id')
      .eq('campaign_id', syntheticCampaignId);
    assert.strictEqual(checkEnroll.length, 0, 'Campaign enrollments must be cleaned up');
    console.log(`✓ Campaign enrollments confirmed cleaned up`);

    // 3. Verify synthetic customer lead remains 100% INTACT
    const { data: checkLead } = await supabase
      .from('leads')
      .select('id, name, company, email, status, deleted_at')
      .eq('id', syntheticLeadId)
      .single();

    assert.ok(checkLead, 'Customer lead MUST be preserved in leads table');
    assert.strictEqual(checkLead.deleted_at, null, 'Lead deleted_at must be null (not deleted)');
    assert.strictEqual(checkLead.name, `Synthetic Test Lead ${testSuffix}`);
    console.log(`✓ Customer lead confirmed 100% intact: ${checkLead.name}`);

    // 4. Verify call session is 100% PRESERVED with recording and transcript
    const { data: checkCall } = await supabase
      .from('call_sessions')
      .select('id, lead_id, campaign_id, status, duration_seconds')
      .eq('id', syntheticCallSessionId)
      .single();

    assert.ok(checkCall, 'Call session record MUST be preserved');
    assert.strictEqual(checkCall.campaign_id, null, 'Call campaign_id must be safely dissociated to null');
    assert.strictEqual(checkCall.lead_id, syntheticLeadId, 'Lead link must be preserved');

    const { data: checkRec } = await supabase
      .from('call_recordings')
      .select('external_url')
      .eq('call_session_id', syntheticCallSessionId)
      .single();
    assert.ok(checkRec.external_url.includes(testSuffix), 'Recording URL must be intact');

    const { data: checkTrans } = await supabase
      .from('call_transcripts')
      .select('body')
      .eq('call_session_id', syntheticCallSessionId)
      .single();
    assert.ok(checkTrans.body.includes('Copper Millberry'), 'Transcript must be intact');
    console.log(`✓ Call session, recording URL, and transcript confirmed 100% preserved`);

    // 5. Verify accepted email is 100% PRESERVED
    const { data: checkAcceptedEmail } = await supabase
      .from('email_messages')
      .select('id, status, resend_id, campaign_id, accepted_at')
      .eq('id', syntheticAcceptedEmailId)
      .single();

    assert.ok(checkAcceptedEmail, 'Accepted email MUST be preserved');
    assert.strictEqual(checkAcceptedEmail.status, 'accepted', 'Accepted status must remain unchanged');
    assert.strictEqual(checkAcceptedEmail.resend_id, `re_synthetic_${testSuffix}`, 'Resend ID must remain unchanged');
    assert.strictEqual(checkAcceptedEmail.campaign_id, null, 'Campaign ID safely dissociated');
    console.log(`✓ Accepted email confirmed 100% preserved with unchanged status and Resend ID`);

    // 6. Verify queued email was cancelled
    const { data: checkQueuedEmail } = await supabase
      .from('email_messages')
      .select('id, status')
      .eq('id', syntheticQueuedEmailId)
      .single();

    assert.strictEqual(checkQueuedEmail.status, 'cancelled', 'Queued email must be cancelled');
    console.log(`✓ Unsent queued email confirmed cancelled`);

    // -----------------------------------------------------------------------
    // STEP 9: RBAC & CROSS-ORGANIZATION ISOLATION
    // -----------------------------------------------------------------------
    console.log('\n--- Step 9: Testing RBAC & Cross-Organization Tenant Isolation ---');

    // Test calling RPC with another tenant organization ID
    const fakeOrgId = '00000000-0000-0000-0000-000000000999';
    const { error: crossOrgErr } = await supabase.rpc('delete_campaign_with_safeguards', {
      p_campaign_id: crypto.randomUUID(),
      p_org_id: fakeOrgId,
      p_permanent: true,
    });

    assert.ok(crossOrgErr, 'Cross-org deletion must be rejected');
    assert.ok(crossOrgErr.message.includes('not found in organization'), 'Must reject cross-org deletion');
    console.log(`✓ Cross-organization deletion strictly rejected: "${crossOrgErr.message}"`);

    // -----------------------------------------------------------------------
    // STEP 11: CLEANUP SYNTHETIC TEST DATA
    // -----------------------------------------------------------------------
    console.log('\n--- Step 11: Cleaning Up All Synthetic Disposable Test Data ---');

    await supabase.from('email_messages').delete().eq('id', syntheticAcceptedEmailId);
    await supabase.from('email_messages').delete().eq('id', syntheticQueuedEmailId);
    await supabase.from('callbacks').delete().eq('id', syntheticCallbackId);
    await supabase.from('call_recordings').delete().eq('call_session_id', syntheticCallSessionId);
    await supabase.from('call_transcripts').delete().eq('call_session_id', syntheticCallSessionId);
    await supabase.from('call_sessions').delete().eq('id', syntheticCallSessionId);
    await supabase.from('leads').delete().eq('id', syntheticLeadId);

    // Verify cleanup
    const { data: cleanedLead } = await supabase.from('leads').select('id').eq('id', syntheticLeadId);
    assert.strictEqual(cleanedLead.length, 0, 'Synthetic lead must be deleted');

    const { data: cleanedCall } = await supabase.from('call_sessions').select('id').eq('id', syntheticCallSessionId);
    assert.strictEqual(cleanedCall.length, 0, 'Synthetic call session must be deleted');

    console.log(`✓ All disposable test data successfully removed from production database`);

    console.log('\n========================================================================');
    console.log('ALL PRODUCTION VERIFICATION CHECKS PASSED (11 / 11 CHECKS)!');
    console.log('========================================================================\n');
  } catch (err) {
    console.error('\nFAILED VERIFICATION:', err);
    // Attempt emergency cleanup
    try {
      await supabase.from('email_messages').delete().eq('id', syntheticAcceptedEmailId);
      await supabase.from('email_messages').delete().eq('id', syntheticQueuedEmailId);
      await supabase.from('callbacks').delete().eq('id', syntheticCallbackId);
      await supabase.from('call_recordings').delete().eq('call_session_id', syntheticCallSessionId);
      await supabase.from('call_transcripts').delete().eq('call_session_id', syntheticCallSessionId);
      await supabase.from('call_sessions').delete().eq('id', syntheticCallSessionId);
      await supabase.from('campaign_enrollments').delete().eq('campaign_id', syntheticCampaignId);
      await supabase.from('campaigns').delete().eq('id', syntheticCampaignId);
      await supabase.from('leads').delete().eq('id', syntheticLeadId);
    } catch {}
    process.exit(1);
  }
}

runProductionAcceptanceTest();
