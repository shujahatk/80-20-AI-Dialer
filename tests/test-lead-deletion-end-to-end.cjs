const fs = require('fs');
const assert = require('assert');
const { createClient } = require('@supabase/supabase-js');

const envFile = fs.readFileSync('.env.local', 'utf8');
const env = {};
envFile.split(/\r?\n/).forEach(line => {
  const m = line.match(/^([^=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim().replace(/^["']|["']$/g, '');
});

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

async function run() {
  console.log('=== LEAD DELETION END-TO-END TEST SUITE ===\n');
  const orgId = '2f7cec0b-6e1b-419c-80eb-2254789daac2';
  const userId = 'b9396a75-6702-445a-9691-a24656f3c0d2';

  // 1. Create 3 test leads
  console.log('1. Creating 3 test leads...');
  const { data: createdLeads, error: createErr } = await supabase
    .from('leads')
    .insert([
      { organization_id: orgId, name: 'E2E Del Lead 1', phone: '+15550000001', company: 'Del Co 1', status: 'NEW' },
      { organization_id: orgId, name: 'E2E Del Lead 2', phone: '+15550000002', company: 'Del Co 2', status: 'NEW' },
      { organization_id: orgId, name: 'E2E Del Lead 3', phone: '+15550000003', company: 'Del Co 3', status: 'NEW' },
    ])
    .select();

  assert.ifError(createErr);
  assert.strictEqual(createdLeads.length, 3);
  const [l1, l2, l3] = createdLeads;
  console.log('   Created leads:', l1.id, l2.id, l3.id);

  // 2. Test single lead archive via archive_lead_records RPC
  console.log('\n2. Testing single lead archive (Lead 1)...');
  const { data: rpc1, error: rpcErr1 } = await supabase.rpc('archive_lead_records', {
    p_lead_ids: [l1.id],
    p_org_id: orgId,
  });
  assert.ifError(rpcErr1);
  assert.strictEqual(rpc1, 1, 'Should have archived exactly 1 lead');

  const { data: checkL1 } = await supabase.from('leads').select('deleted_at').eq('id', l1.id).single();
  assert.ok(checkL1.deleted_at !== null, 'Lead 1 deleted_at must be populated');
  console.log('   Lead 1 soft-deleted successfully at:', checkL1.deleted_at);

  // 3. Test bulk archive on Lead 2 & 3
  console.log('\n3. Testing bulk lead archive (Lead 2 and Lead 3)...');
  const { data: rpcBulk, error: rpcErrBulk } = await supabase.rpc('archive_lead_records', {
    p_lead_ids: [l2.id, l3.id],
    p_org_id: orgId,
  });
  assert.ifError(rpcErrBulk);
  assert.strictEqual(rpcBulk, 2, 'Should have archived exactly 2 leads');

  const { data: checkBulk } = await supabase.from('leads').select('id, deleted_at').in('id', [l2.id, l3.id]);
  assert.strictEqual(checkBulk.length, 2);
  checkBulk.forEach(l => assert.ok(l.deleted_at !== null, `Lead ${l.id} deleted_at must be populated`));
  console.log('   Lead 2 & 3 bulk soft-deleted successfully.');

  // 4. Verify leads query with deleted_at IS NULL excludes all 3
  console.log('\n4. Verifying active CRM list excludes deleted leads...');
  const { data: activeList } = await supabase
    .from('leads')
    .select('id')
    .eq('organization_id', orgId)
    .in('id', [l1.id, l2.id, l3.id])
    .is('deleted_at', null);

  assert.strictEqual(activeList.length, 0, 'Active query must return 0 of the deleted leads');
  console.log('   Active query returned 0 of deleted leads as expected.');

  // 5. Test active call protection
  console.log('\n5. Testing active call deletion protection...');
  const { data: lActive } = await supabase
    .from('leads')
    .insert({ organization_id: orgId, name: 'Active Call Lead', phone: '+15550000004', company: 'Active Co', status: 'NEW' })
    .select()
    .single();

  // Insert mock call session in 'in_progress' status
  const { data: cActive, error: callErr } = await supabase
    .from('call_sessions')
    .insert({
      organization_id: orgId,
      lead_id: lActive.id,
      status: 'in_progress',
      direction: 'outbound',
      provider: 'live',
      approved_at: new Date().toISOString(),
      started_at: new Date().toISOString(),
    })
    .select()
    .single();

  assert.ifError(callErr);
  console.log('   Created active call session:', cActive.id);

  // Attempt RPC archive while call is in progress
  const { data: blockedRpc, error: blockedErr } = await supabase.rpc('archive_lead_records', {
    p_lead_ids: [lActive.id],
    p_org_id: orgId,
  });

  assert.ok(blockedErr !== null, 'RPC must fail when live call is in progress');
  console.log('   Blocked error message from PostgreSQL:', blockedErr.message);
  assert.ok(blockedErr.message.includes('Cannot delete lead while a live call is in progress'));

  // Clean up mock call session and leads
  console.log('\n6. Cleaning up test records...');
  await supabase.from('call_sessions').delete().eq('id', cActive.id);
  await supabase.from('leads').delete().in('id', [l1.id, l2.id, l3.id, lActive.id]);
  console.log('   Cleanup complete.');

  console.log('\n>>> ALL 6 LEAD DELETION CHECKS PASSED SUCCESSFULLY! <<<\n');
}

run().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
