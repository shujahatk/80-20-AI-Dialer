/**
 * RM DIALER — SHARED ORGANIZATION CALLING POLICY LOADER
 * Single DB reader used by Campaign Dispatcher, Campaign Scheduler, Manual Dialer, and Dashboard Capacity.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/types';
import {
  DEFAULT_ORG_CALLING_POLICY,
  parseOrgCallingPolicy,
  type OrgCallingPolicy,
} from '@/lib/telephony/calling-eligibility';

export async function loadOrgCallingPolicy(
  supabase: SupabaseClient<Database>,
  organizationId: string
): Promise<OrgCallingPolicy> {
  try {
    const { data, error } = await (supabase.from('organization_settings') as any)
      .select('*')
      .eq('organization_id', organizationId)
      .maybeSingle();

    if (!error && data) {
      return parseOrgCallingPolicy(data as Record<string, any>);
    }
  } catch {
    // Graceful fallback in mock/offline environments
  }
  return { ...DEFAULT_ORG_CALLING_POLICY };
}
