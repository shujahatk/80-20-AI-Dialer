import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { getAuthorizedCallerIds } from '@/lib/telephony/caller-ids';
import { getServerEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function maskSecret(val?: string | null): string | null {
  if (!val || !val.trim()) return null;
  const trimmed = val.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••••••${trimmed.slice(-4)}`;
}

/**
 * GET /api/settings — Loads real persisted organization settings, calling rules,
 * notifications, real agents, real team users, real caller IDs, and masked provider status.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const supabase = await createServerClient(req);
    const admin = createAdminClient();
    const orgId = auth.organizationId;
    const env = getServerEnv();

    const [orgRes, settingsRes, agentsRes, membersRes, profilesRes, emailSettingsRes] = await Promise.all([
      supabase.from('organizations').select('id, name, created_at, updated_at').eq('id', orgId).maybeSingle(),
      (supabase.from('organization_settings') as any).select('*').eq('organization_id', orgId).maybeSingle(),
      supabase.from('ai_agents').select('id, name, description, voice, status, retell_agent_id, prompt, updated_at').eq('organization_id', orgId).order('created_at', { ascending: true }),
      admin.from('organization_memberships').select('user_id, role, status, created_at').eq('organization_id', orgId),
      admin.from('profiles').select('id, display_name, email, role, status, created_at').eq('organization_id', orgId),
      (supabase.from('email_automation_settings' as any) as any).select('*').eq('organization_id', orgId).maybeSingle(),
    ]);

    const settings = (settingsRes.data || {}) as Record<string, any>;
    const callerIds = getAuthorizedCallerIds();

    // Merge real auth users from profiles + memberships (zero fake users!)
    const roleMap = new Map<string, string>();
    for (const m of (membersRes.data || []) as any[]) {
      roleMap.set(m.user_id, m.role);
    }
    const users = ((profilesRes.data || []) as any[]).map((p) => ({
      id: p.id,
      name: p.display_name || p.email?.split('@')[0] || 'User',
      email: p.email || '',
      role: roleMap.get(p.id) || p.role || 'operator',
      status: p.status || 'active',
      createdAt: p.created_at,
    }));

    return NextResponse.json(
      {
        success: true,
        data: {
          organization: {
            id: orgId,
            name: settings.org_display_name || orgRes.data?.name || 'RM Group – Raw Materials Recycling BVBA',
            timezone: settings.timezone || 'Europe/Brussels',
            escalationEmail: settings.escalation_email || '',
            telephonyMode: settings.telephony_mode || 'live',
          },
          workingHours: {
            callingEnabled: settings.calling_enabled !== false,
            callingHourStart: String(settings.calling_hour_start || '09:00').slice(0, 5),
            callingHourEnd: String(settings.calling_hour_end || '17:00').slice(0, 5),
            callingDays: Array.isArray(settings.calling_days) ? settings.calling_days : [1, 2, 3, 4, 5],
            blockWeekends: settings.block_weekends !== false,
            blockHolidays: Boolean(settings.block_holidays),
            useRecipientTimezone: settings.use_recipient_timezone !== false,
            retryCooldownMinutes: Number(settings.retry_cooldown_minutes ?? 240),
            maxLifetimeAttempts: Number(settings.max_lifetime_attempts ?? 4),
            concurrentCallLimit: Number(settings.concurrent_call_limit ?? 5),
          },
          notifications: {
            recipients: Array.isArray(settings.notification_emails) ? settings.notification_emails : [],
            notifyOnEveryPickup: settings.notify_on_every_pickup !== false,
            notifyOnlyHot: Boolean(settings.notify_only_hot),
            notifyDailySummary: settings.notify_daily_summary !== false,
            notifyFailures: Boolean(settings.notify_failures),
          },
          calling: {
            callerIds,
            defaultFromNumber: settings.default_from_number || callerIds[0]?.e164 || '',
            concurrentCallLimit: Number(settings.concurrent_call_limit ?? 5),
          },
          agents: (agentsRes.data || []) as any[],
          users,
          emailAutomation: emailSettingsRes.data || null,
          connections: {
            callingConfigured: Boolean(env.RETELL_API_KEY && (env.RETELL_AGENT_ID || (agentsRes.data || []).length > 0)),
            callingKeyMasked: maskSecret(env.RETELL_API_KEY),
            phoneLineConfigured: Boolean(env.RETELL_PHONE_NUMBER || env.TWILIO_PHONE_NUMBER),
            phoneNumber: env.RETELL_PHONE_NUMBER || env.TWILIO_PHONE_NUMBER || null,
            aiAnalysisConfigured: Boolean(env.ANTHROPIC_API_KEY),
            aiKeyMasked: maskSecret(env.ANTHROPIC_API_KEY),
            aiModel: env.ANTHROPIC_MODEL || 'claude-sonnet-4-6',
            emailConfigured: Boolean(env.RESEND_API_KEY),
            emailKeyMasked: maskSecret(env.RESEND_API_KEY),
            emailWebhookConfigured: Boolean(env.RESEND_WEBHOOK_SECRET),
            emailFrom: env.RESEND_FROM_EMAIL || 'sales@rmrg.be',
            emailReplyTo: env.RESEND_REPLY_TO || 'support@rmrg.be',
            databaseConfigured: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL),
          },
        },
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load settings' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/settings — Persists organization, working hours, calling, and notification settings to Supabase.
 */
export async function PATCH(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager'] });
    if (!isAuthContext(auth)) return auth;

    const body = await req.json();
    const admin = createAdminClient();
    const orgId = auth.organizationId;
    const now = new Date().toISOString();

    if (body.organization?.name && typeof body.organization.name === 'string') {
      await admin
        .from('organizations')
        .update({ name: body.organization.name.trim(), updated_at: now })
        .eq('id', orgId);
    }

    const patch: Record<string, unknown> = {
      organization_id: orgId,
      updated_at: now,
    };

    if (body.organization) {
      if (body.organization.name !== undefined) patch.org_display_name = String(body.organization.name).trim();
      if (body.organization.timezone !== undefined) patch.timezone = String(body.organization.timezone).trim();
      if (body.organization.escalationEmail !== undefined) patch.escalation_email = String(body.organization.escalationEmail).trim();
      if (body.organization.telephonyMode === 'live' || body.organization.telephonyMode === 'sandbox') {
        patch.telephony_mode = body.organization.telephonyMode;
      }
    }

    if (body.workingHours) {
      const wh = body.workingHours;
      if (typeof wh.callingEnabled === 'boolean') patch.calling_enabled = wh.callingEnabled;
      if (typeof wh.callingHourStart === 'string') patch.calling_hour_start = wh.callingHourStart;
      if (typeof wh.callingHourEnd === 'string') patch.calling_hour_end = wh.callingHourEnd;
      if (Array.isArray(wh.callingDays)) patch.calling_days = wh.callingDays.map(Number).filter((d: number) => d >= 1 && d <= 7);
      if (typeof wh.blockWeekends === 'boolean') patch.block_weekends = wh.blockWeekends;
      if (typeof wh.blockHolidays === 'boolean') patch.block_holidays = wh.blockHolidays;
      if (typeof wh.useRecipientTimezone === 'boolean') patch.use_recipient_timezone = wh.useRecipientTimezone;
      if (wh.retryCooldownMinutes !== undefined) patch.retry_cooldown_minutes = Math.max(5, Math.min(2880, Number(wh.retryCooldownMinutes)));
      if (wh.maxLifetimeAttempts !== undefined) patch.max_lifetime_attempts = Math.max(1, Math.min(20, Number(wh.maxLifetimeAttempts)));
      if (wh.concurrentCallLimit !== undefined) patch.concurrent_call_limit = Math.max(1, Math.min(25, Number(wh.concurrentCallLimit)));
    }

    if (body.calling) {
      if (typeof body.calling.defaultFromNumber === 'string') patch.default_from_number = body.calling.defaultFromNumber;
      if (body.calling.concurrentCallLimit !== undefined) {
        patch.concurrent_call_limit = Math.max(1, Math.min(25, Number(body.calling.concurrentCallLimit)));
      }
    }

    if (body.notifications) {
      const n = body.notifications;
      if (Array.isArray(n.recipients)) {
        patch.notification_emails = n.recipients
          .map((e: unknown) => String(e || '').trim().toLowerCase())
          .filter((e: string) => e.includes('@'));
      }
      if (typeof n.notifyOnEveryPickup === 'boolean') patch.notify_on_every_pickup = n.notifyOnEveryPickup;
      if (typeof n.notifyOnlyHot === 'boolean') patch.notify_only_hot = n.notifyOnlyHot;
      if (typeof n.notifyDailySummary === 'boolean') patch.notify_daily_summary = n.notifyDailySummary;
      if (typeof n.notifyFailures === 'boolean') patch.notify_failures = n.notifyFailures;
    }

    const { error } = await (admin.from('organization_settings') as any)
      .upsert(patch, { onConflict: 'organization_id' });

    if (error) throw error;

    return NextResponse.json({ success: true, message: 'Settings saved successfully.' });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to save settings' },
      { status: 500 }
    );
  }
}
