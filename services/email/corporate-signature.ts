/**
 * RM DIALER — SERVER-SIDE CORPORATE SIGNATURE LOADER & PERSISTENCE
 * Loads per-organization global corporate signature settings with safe default fallback (Enabled).
 */

import { createAdminClient } from '@/lib/supabase/admin';
import { getServerEnv } from '@/lib/env';
import {
  DEFAULT_CORPORATE_SIGNATURE_CONFIG,
  applyCorporateSignature,
  mergeCorporateSignatureConfig,
  type CorporateSignatureConfig,
} from './corporate-signature-renderer';

export {
  DEFAULT_CORPORATE_SIGNATURE_CONFIG,
  DEFAULT_EMAIL_SENDER_NAME,
  DEFAULT_EMAIL_FROM_ADDRESS,
  DEFAULT_EMAIL_REPLY_TO,
  DEFAULT_PRODUCTION_APP_URL,
  DEFAULT_SIGNATURE_BANNER_PATH,
  OFFICIAL_RM_LEGAL_DISCLAIMER,
  CORPORATE_SIGNATURE_HTML_MARKER,
  applyCorporateSignature,
  extractEmailAddress,
  formatSenderFromHeader,
  resolveAuthoritativeSenderName,
  resolveAuthoritativeSenderEmail,
  resolveAuthoritativeReplyTo,
  mergeCorporateSignatureConfig,
  renderCorporateSignatureHtml,
  renderCorporateSignatureText,
  resolvePublicBannerUrl,
  hasCorporateSignatureHtml,
  hasCorporateSignatureText,
  type CorporateSignatureConfig,
} from './corporate-signature-renderer';

interface CacheEntry {
  config: CorporateSignatureConfig;
  expiresAt: number;
}

const CACHE_TTL_MS = 30_000;
const signatureCache = new Map<string, CacheEntry>();

export function invalidateCorporateSignatureCache(organizationId?: string | null): void {
  if (organizationId) {
    signatureCache.delete(organizationId);
  } else {
    signatureCache.clear();
  }
}

export async function getOrgCorporateSignatureConfig(
  organizationId?: string | null
): Promise<CorporateSignatureConfig> {
  const cacheKey = organizationId || '__default__';
  const cached = signatureCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.config;
  }

  try {
    const db = createAdminClient();
    let query = db
      .from('email_automation_settings')
      .select('organization_id, corporate_signature_enabled, corporate_signature_config');

    if (organizationId) {
      query = query.eq('organization_id', organizationId);
    }

    const { data, error } = await query.limit(1).maybeSingle();
    if (!error && data) {
      const row = data as Record<string, any>;
      const config = mergeCorporateSignatureConfig(
        row.corporate_signature_config,
        typeof row.corporate_signature_enabled === 'boolean' ? row.corporate_signature_enabled : true
      );
      signatureCache.set(cacheKey, { config, expiresAt: Date.now() + CACHE_TTL_MS });
      return config;
    }
    const fallback = { ...DEFAULT_CORPORATE_SIGNATURE_CONFIG };
    signatureCache.set(cacheKey, { config: fallback, expiresAt: Date.now() + CACHE_TTL_MS });
    return fallback;
  } catch {
    // Graceful fallback to official defaults in offline/unit-test environments
    const fallback = { ...DEFAULT_CORPORATE_SIGNATURE_CONFIG };
    signatureCache.set(cacheKey, { config: fallback, expiresAt: Date.now() + CACHE_TTL_MS });
    return fallback;
  }
}

export async function saveOrgCorporateSignatureConfig(
  organizationId: string,
  patch: Partial<CorporateSignatureConfig>
): Promise<CorporateSignatureConfig> {
  const existing = await getOrgCorporateSignatureConfig(organizationId);
  const next = mergeCorporateSignatureConfig({ ...existing, ...patch }, patch.enabled ?? existing.enabled);

  const db = createAdminClient();
  const { error } = await db
    .from('email_automation_settings')
    .upsert(
      {
        organization_id: organizationId,
        corporate_signature_enabled: next.enabled,
        corporate_signature_config: next as unknown as Record<string, unknown>,
        updated_at: new Date().toISOString(),
      } as any,
      { onConflict: 'organization_id' }
    );

  if (error) {
    throw new Error(`Failed to save corporate email signature: ${error.message}`);
  }

  invalidateCorporateSignatureCache(organizationId);
  invalidateCorporateSignatureCache(null);
  return next;
}

export async function applyOrgCorporateSignature(input: {
  organizationId?: string | null;
  html: string;
  text: string;
}): Promise<{ html: string; text: string; applied: boolean; config: CorporateSignatureConfig }> {
  const config = await getOrgCorporateSignatureConfig(input.organizationId);
  let appUrl: string | null = null;
  try {
    const env = getServerEnv();
    appUrl = env.PUBLIC_URL || env.NEXT_PUBLIC_APP_URL || null;
  } catch {
    appUrl = null;
  }
  const result = applyCorporateSignature({
    html: input.html,
    text: input.text,
    config,
    appUrl,
  });
  return { ...result, config };
}
