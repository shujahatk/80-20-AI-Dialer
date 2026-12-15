import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerEnv } from '@/lib/env';
import {
  getOrgCorporateSignatureConfig,
  resolveAuthoritativeReplyTo,
  resolveAuthoritativeSenderEmail,
  resolveAuthoritativeSenderName,
} from '@/services/email/corporate-signature';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface VerifiedDomainInfo {
  name: string;
  status: string;
  region?: string;
}

async function fetchVerifiedResendDomains(apiKey?: string): Promise<{
  domains: VerifiedDomainInfo[];
  apiHealthy: boolean;
  error: string | null;
}> {
  if (!apiKey || apiKey.includes('mock') || apiKey.includes('your-')) {
    return { domains: [], apiHealthy: false, error: 'RESEND_API_KEY is not configured.' };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch('https://api.resend.com/domains', {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!res.ok) {
        return { domains: [], apiHealthy: false, error: `Resend returned HTTP ${res.status}.` };
      }
      const json = (await res.json().catch(() => ({}))) as { data?: Array<{ name: string; status: string; region?: string }> };
      const all = Array.isArray(json.data) ? json.data : [];
      return {
        domains: all.map((d) => ({ name: d.name, status: d.status, region: d.region })),
        apiHealthy: true,
        error: null,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err: unknown) {
    return {
      domains: [],
      apiHealthy: false,
      error: err instanceof Error ? err.message : 'Could not reach Resend API.',
    };
  }
}

function isVerifiedSenderAddress(email: string, verifiedDomains: string[]): boolean {
  const cleaned = String(email || '').trim().toLowerCase();
  const atIdx = cleaned.lastIndexOf('@');
  if (atIdx <= 0) return false;
  const domain = cleaned.slice(atIdx + 1);
  if (!domain) return false;
  return verifiedDomains.some((d) => d.toLowerCase() === domain);
}

/**
 * GET /api/email/settings — Returns editable Email Sender Settings + live verified Resend domains
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator', 'agent', 'viewer'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const env = getServerEnv();
    const db = createAdminClient();

    const [{ data: row }, resendCheck, corporateSignature] = await Promise.all([
      db
        .from('email_automation_settings')
        .select('*')
        .eq('organization_id', auth.organizationId)
        .maybeSingle(),
      fetchVerifiedResendDomains(env.RESEND_API_KEY),
      getOrgCorporateSignatureConfig(auth.organizationId),
    ]);

    const verifiedDomains = resendCheck.domains
      .filter((d) => d.status === 'verified')
      .map((d) => d.name);

    const envFrom = (env.RESEND_FROM_EMAIL || '').trim();
    const effectiveFrom = resolveAuthoritativeSenderEmail((row as any)?.sender_email || envFrom);
    const effectiveReplyTo = resolveAuthoritativeReplyTo((row as any)?.reply_to_email || env.RESEND_REPLY_TO);

    // Suggested verified sender addresses based on verified domains + authoritative default
    const suggestedSenders = Array.from(
      new Set(
        [
          effectiveFrom,
          'ubaid@rmrg.be',
          ...verifiedDomains.flatMap((d) => [`ubaid@${d}`, `commercial@${d}`, `sourcing@${d}`, `info@${d}`]),
        ].filter(Boolean)
      )
    );

    return NextResponse.json(
      {
        success: true,
        data: {
          settings: {
            senderName: resolveAuthoritativeSenderName(row?.sender_name),
            senderEmail: effectiveFrom,
            replyToEmail: effectiveReplyTo,
            defaultSubject: (row as any)?.default_subject || 'Material Sourcing Inquiry — RM Group',
            defaultTemplateId: (row as any)?.default_template_id || null,
            companySignature:
              (row as any)?.company_signature ||
              'Kind regards,\nRM Group (Raw Materials Recycling BVBA)',
            hourlySendLimit: row?.hourly_send_limit ?? 1000,
            enabled: Boolean(row?.enabled),
            paused: Boolean(row?.paused),
          },
          corporateSignature,
          resend: {
            apiHealthy: resendCheck.apiHealthy,
            error: resendCheck.error,
            domains: resendCheck.domains,
            verifiedDomains,
            suggestedSenders,
            webhookConfigured: Boolean(env.RESEND_WEBHOOK_SECRET),
          },
        },
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    console.error('[API /api/email/settings GET] Error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load email settings.' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/email/settings — Persist Email Sender Settings with strict verified-domain validation
 */
export async function PATCH(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      return NextResponse.json({ success: false, error: 'Invalid JSON payload.' }, { status: 400 });
    }

    const env = getServerEnv();
    const db = createAdminClient();

    // Enforce verified Resend sender domain whenever senderEmail is updated
    if (typeof body.senderEmail === 'string' && body.senderEmail.trim()) {
      const candidateEmail = body.senderEmail.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidateEmail)) {
        return NextResponse.json({ success: false, error: 'Invalid sender email address format.' }, { status: 400 });
      }
      const resendCheck = await fetchVerifiedResendDomains(env.RESEND_API_KEY);
      const verifiedDomains = resendCheck.domains
        .filter((d) => d.status === 'verified')
        .map((d) => d.name);

      if (verifiedDomains.length > 0 && !isVerifiedSenderAddress(candidateEmail, verifiedDomains)) {
        return NextResponse.json(
          {
            success: false,
            error: `Sender address "${candidateEmail}" is not on a verified Resend domain. Verified domain(s): ${verifiedDomains.join(', ')}.`,
          },
          { status: 400 }
        );
      }
    }

    if (typeof body.replyToEmail === 'string' && body.replyToEmail.trim()) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.replyToEmail.trim())) {
        return NextResponse.json({ success: false, error: 'Invalid Reply-To email address format.' }, { status: 400 });
      }
    }

    const { data: existing } = await db
      .from('email_automation_settings')
      .select('*')
      .eq('organization_id', auth.organizationId)
      .maybeSingle();

    const now = new Date().toISOString();
    const upsertPayload: Record<string, unknown> = {
      organization_id: auth.organizationId,
      sender_name:
        typeof body.senderName === 'string' && body.senderName.trim()
          ? resolveAuthoritativeSenderName(body.senderName.trim().slice(0, 100))
          : resolveAuthoritativeSenderName(existing?.sender_name),
      sender_email:
        typeof body.senderEmail === 'string' && body.senderEmail.trim()
          ? body.senderEmail.trim().toLowerCase()
          : resolveAuthoritativeSenderEmail((existing as any)?.sender_email || env.RESEND_FROM_EMAIL),
      reply_to_email:
        typeof body.replyToEmail === 'string' && body.replyToEmail.trim()
          ? body.replyToEmail.trim().toLowerCase()
          : resolveAuthoritativeReplyTo((existing as any)?.reply_to_email || env.RESEND_REPLY_TO),
      default_subject:
        typeof body.defaultSubject === 'string'
          ? body.defaultSubject.trim().slice(0, 200)
          : (existing as any)?.default_subject || 'Material Sourcing Inquiry — RM Group',
      default_template_id:
        body.defaultTemplateId !== undefined
          ? (typeof body.defaultTemplateId === 'string' && body.defaultTemplateId.trim() ? body.defaultTemplateId.trim() : null)
          : (existing as any)?.default_template_id || null,
      company_signature:
        typeof body.companySignature === 'string'
          ? body.companySignature.trim().slice(0, 1000)
          : (existing as any)?.company_signature || '',
      hourly_send_limit:
        typeof body.hourlySendLimit === 'number' && Number.isFinite(body.hourlySendLimit)
          ? Math.min(500, Math.max(1, Math.round(body.hourlySendLimit)))
          : existing?.hourly_send_limit ?? 30,
      sender_domain_verified: true,
      updated_at: now,
    };

    const { data: saved, error } = await db
      .from('email_automation_settings')
      .upsert(upsertPayload as any, { onConflict: 'organization_id' })
      .select()
      .single();

    if (error) throw error;

    return NextResponse.json({
      success: true,
      message: 'Email settings saved.',
      data: saved,
    });
  } catch (err: unknown) {
    console.error('[API /api/email/settings PATCH] Error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Could not save email settings.' },
      { status: 500 }
    );
  }
}
