const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const path = require('path');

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

async function check() {
  console.log('--- Checking Production Supabase ---');
  console.log('Target URL:', env.NEXT_PUBLIC_SUPABASE_URL);

  // 1. Check if deleted_at exists on campaigns
  const { data: cols, error: colErr } = await supabase
    .from('campaigns')
    .select('id, name, status, deleted_at')
    .limit(1);

  if (colErr) {
    console.log('[FAIL] Query with deleted_at column:', colErr.message);
  } else {
    console.log('[PASS] Column deleted_at exists on public.campaigns');
  }

  // 2. Check if delete_campaign_with_safeguards RPC exists
  const dummyId = '00000000-0000-0000-0000-000000000000';
  const { data: rpc1Data, error: rpc1Err } = await supabase.rpc('delete_campaign_with_safeguards', {
    p_campaign_id: dummyId,
    p_org_id: dummyId,
    p_permanent: false,
  });

  if (rpc1Err) {
    if (rpc1Err.message.includes('not found in organization')) {
      console.log('[PASS] RPC delete_campaign_with_safeguards exists and executes correctly (rejected dummy id as expected)');
    } else {
      console.log('[FAIL/UNKNOWN] RPC delete_campaign_with_safeguards error:', rpc1Err.message);
    }
  } else {
    console.log('[PASS] RPC delete_campaign_with_safeguards returned:', rpc1Data);
  }

  // 3. Check if restore_archived_campaign RPC exists
  const { data: rpc2Data, error: rpc2Err } = await supabase.rpc('restore_archived_campaign', {
    p_campaign_id: dummyId,
    p_org_id: dummyId,
  });

  if (rpc2Err) {
    if (rpc2Err.message.includes('not found in organization')) {
      console.log('[PASS] RPC restore_archived_campaign exists and executes correctly (rejected dummy id as expected)');
    } else {
      console.log('[FAIL/UNKNOWN] RPC restore_archived_campaign error:', rpc2Err.message);
    }
  } else {
    console.log('[PASS] RPC restore_archived_campaign returned:', rpc2Data);
  }
}

check().catch(console.error);
