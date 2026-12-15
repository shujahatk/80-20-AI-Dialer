/**
 * RM DIALER — CENTRALIZED GLOBAL CORPORATE EMAIL SIGNATURE RENDERER
 * Client- and server-safe (zero Node.js / DB imports).
 *
 * Guarantees:
 * - Preserves official RM Group + EcoVadis Platinum banner without distortion.
 * - Responsive email-client-safe HTML table layout + matching plain-text fallback.
 * - Clickable tel: and website links with safe HTML escaping.
 * - Verbatim legal disclaimer preserved without alteration.
 * - Strict deduplication: signature appears at most ONCE per outgoing email.
 */

export interface CorporateSignatureConfig {
  enabled: boolean;
  bannerImageUrl: string;
  bannerAlt: string;
  companyName: string;
  addressLines: string[];
  phone: string;
  phoneDirect: string;
  mobile: string;
  fax: string;
  usPhone: string;
  website: string;
  disclaimer: string;
}

export const DEFAULT_PRODUCTION_APP_URL = 'https://80-20-ai-dialer.vercel.app';
export const DEFAULT_SIGNATURE_BANNER_PATH = '/images/rm-group-signature-banner.jpg';
export const DEFAULT_EMAIL_SENDER_NAME = 'RM Group';
export const DEFAULT_EMAIL_FROM_ADDRESS = 'ubaid@rmrg.be';
export const DEFAULT_EMAIL_REPLY_TO = 'ubaid@rmrg.be';

const DEPRECATED_EMAIL_ADDRESSES = new Set(['sales@rmrg.be', 'support@rmrg.be']);

/**
 * Extracts the bare email address from either "Name <email@domain>" or "email@domain".
 */
export function extractEmailAddress(fromOrEmail: string): string {
  const raw = String(fromOrEmail || '').trim();
  const match = raw.match(/<([^>]+)>/);
  return (match ? match[1] : raw).trim();
}

/**
 * Resolves the authoritative global RM Group sender display name.
 * Prevents individual modules from reverting to legacy display names.
 */
export function resolveAuthoritativeSenderName(candidate?: string | null): string {
  const trimmed = String(candidate || '').trim();
  if (
    !trimmed ||
    trimmed.toLowerCase() === 'rm global materials' ||
    trimmed.toLowerCase() === 'rm group (raw materials recycling bvba)' ||
    trimmed.toLowerCase() === 'rm group'
  ) {
    return DEFAULT_EMAIL_SENDER_NAME;
  }
  return trimmed;
}

/**
 * Resolves the authoritative global From email address (ubaid@rmrg.be).
 * Never silently falls back to deprecated sales@rmrg.be or support@rmrg.be.
 */
export function resolveAuthoritativeSenderEmail(candidate?: string | null): string {
  const extracted = extractEmailAddress(String(candidate || '')).toLowerCase();
  if (!extracted || !extracted.includes('@') || DEPRECATED_EMAIL_ADDRESSES.has(extracted)) {
    return DEFAULT_EMAIL_FROM_ADDRESS;
  }
  return extracted;
}

/**
 * Resolves the authoritative global Reply-To email address (ubaid@rmrg.be).
 * Ensures every outgoing email carries Reply-To: ubaid@rmrg.be consistently.
 */
export function resolveAuthoritativeReplyTo(candidate?: string | null): string {
  const extracted = extractEmailAddress(String(candidate || '')).toLowerCase();
  if (!extracted || !extracted.includes('@') || DEPRECATED_EMAIL_ADDRESSES.has(extracted)) {
    return DEFAULT_EMAIL_REPLY_TO;
  }
  return extracted;
}

/**
 * Formats an RFC-5322 From header with an explicit sender display name (defaults to "RM Group").
 * Always ensures outgoing emails never ship with a bare email address or deprecated sales@rmrg.be fallback.
 */
export function formatSenderFromHeader(
  fromOrEmail: string,
  senderName?: string | null
): string {
  const emailAddr = resolveAuthoritativeSenderEmail(fromOrEmail);
  const cleanName = resolveAuthoritativeSenderName(senderName);
  return `${cleanName} <${emailAddr}>`;
}

export const OFFICIAL_RM_LEGAL_DISCLAIMER =
  'The information contained in this electronic communication and any accompanying document is confidential, may be attorney-client privileged, and is intended only for the use of the addressee. It is the property of Raw Materials Recycling BVBA. Any unauthorized use, disclosure or copying of this communication, or any part of it, is strictly prohibited and may be unlawful. If you have received this communication in error, please notify the sender immediately by return email, and destroy this communication and all copies of it, including all attachments. Electronic communication may be susceptible to data corruption, interception and unauthorized tampering disclaims all liability of Raw Materials Recycling BVBA of any kind for such actions or any consequences that may arise directly or indirectly therefrom. Any views expressed in this message are those of the individual sender and may not necessarily reflect the views of Raw Materials Recycling BVBA.';

export const DEFAULT_CORPORATE_SIGNATURE_CONFIG: CorporateSignatureConfig = {
  enabled: true,
  bannerImageUrl: `${DEFAULT_PRODUCTION_APP_URL}${DEFAULT_SIGNATURE_BANNER_PATH}`,
  bannerAlt: 'RM Group — EcoVadis Platinum Top 1% Sustainability Rating',
  companyName: 'Raw Materials Recycling BVBA',
  addressLines: ['Klein Mechelen 3', '2880 Bornem', 'Belgium - Belgique'],
  phone: '+32 3296 17 37',
  phoneDirect: '+32 3337 32 23',
  mobile: '+32 483 24 3274',
  fax: '+32 3297 04 53',
  usPhone: '+1 302 786 0788',
  website: 'http://www.rm-group.be',
  disclaimer: OFFICIAL_RM_LEGAL_DISCLAIMER,
};

export const CORPORATE_SIGNATURE_HTML_MARKER = 'data-rm-corporate-signature="true"';

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toTelHref(phone: string): string {
  const digits = String(phone || '').replace(/[^+\d]/g, '');
  return digits ? `tel:${digits}` : '';
}

function toSafeWebsiteHref(url: string): string {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmed)) return `http://${trimmed}`;
  return '';
}

/**
 * Resolves the signature banner URL to a publicly accessible HTTPS URL.
 * Rejects local file://, javascript:, or non-HTTPS URLs (falling back safely to production asset).
 */
export function resolvePublicBannerUrl(rawUrl?: string | null, appUrl?: string | null): string {
  const baseUrl = String(appUrl || DEFAULT_PRODUCTION_APP_URL)
    .trim()
    .replace(/\/$/, '');
  const safeBase = /^https:\/\//i.test(baseUrl) ? baseUrl : DEFAULT_PRODUCTION_APP_URL;

  const candidate = String(rawUrl || '').trim();
  if (!candidate) {
    return `${safeBase}${DEFAULT_SIGNATURE_BANNER_PATH}`;
  }
  if (candidate.startsWith('/')) {
    return `${safeBase}${candidate}`;
  }
  if (/^https:\/\//i.test(candidate)) {
    return candidate;
  }
  return `${safeBase}${DEFAULT_SIGNATURE_BANNER_PATH}`;
}

export function mergeCorporateSignatureConfig(
  stored?: Partial<CorporateSignatureConfig> | Record<string, unknown> | null,
  enabledOverride?: boolean | null
): CorporateSignatureConfig {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const addressLines = Array.isArray(s.addressLines)
    ? s.addressLines.map((line) => String(line ?? '').trim()).filter(Boolean)
    : DEFAULT_CORPORATE_SIGNATURE_CONFIG.addressLines;

  return {
    enabled:
      typeof enabledOverride === 'boolean'
        ? enabledOverride
        : typeof s.enabled === 'boolean'
          ? s.enabled
          : DEFAULT_CORPORATE_SIGNATURE_CONFIG.enabled,
    bannerImageUrl:
      typeof s.bannerImageUrl === 'string' && s.bannerImageUrl.trim()
        ? s.bannerImageUrl.trim()
        : DEFAULT_CORPORATE_SIGNATURE_CONFIG.bannerImageUrl,
    bannerAlt:
      typeof s.bannerAlt === 'string' && s.bannerAlt.trim()
        ? s.bannerAlt.trim()
        : DEFAULT_CORPORATE_SIGNATURE_CONFIG.bannerAlt,
    companyName:
      typeof s.companyName === 'string' && s.companyName.trim()
        ? s.companyName.trim()
        : DEFAULT_CORPORATE_SIGNATURE_CONFIG.companyName,
    addressLines: addressLines.length > 0 ? addressLines : DEFAULT_CORPORATE_SIGNATURE_CONFIG.addressLines,
    phone:
      typeof s.phone === 'string' ? s.phone.trim() : DEFAULT_CORPORATE_SIGNATURE_CONFIG.phone,
    phoneDirect:
      typeof s.phoneDirect === 'string' ? s.phoneDirect.trim() : DEFAULT_CORPORATE_SIGNATURE_CONFIG.phoneDirect,
    mobile:
      typeof s.mobile === 'string' ? s.mobile.trim() : DEFAULT_CORPORATE_SIGNATURE_CONFIG.mobile,
    fax:
      typeof s.fax === 'string' ? s.fax.trim() : DEFAULT_CORPORATE_SIGNATURE_CONFIG.fax,
    usPhone:
      typeof s.usPhone === 'string' ? s.usPhone.trim() : DEFAULT_CORPORATE_SIGNATURE_CONFIG.usPhone,
    website:
      typeof s.website === 'string' ? s.website.trim() : DEFAULT_CORPORATE_SIGNATURE_CONFIG.website,
    disclaimer:
      typeof s.disclaimer === 'string' && s.disclaimer.trim()
        ? s.disclaimer.trim()
        : DEFAULT_CORPORATE_SIGNATURE_CONFIG.disclaimer,
  };
}

export function hasCorporateSignatureHtml(html: string): boolean {
  const str = String(html || '');
  if (!str) return false;
  if (str.includes(CORPORATE_SIGNATURE_HTML_MARKER)) return true;
  if (str.includes('rm-group-signature-banner') && str.includes('Raw Materials Recycling BVBA')) return true;
  if (
    str.includes('Raw Materials Recycling BVBA') &&
    str.includes('Klein Mechelen 3') &&
    str.includes('attorney-client privileged')
  ) {
    return true;
  }
  return false;
}

export function hasCorporateSignatureText(
  text: string,
  config?: CorporateSignatureConfig | null
): boolean {
  const str = String(text || '');
  if (!str) return false;
  if (
    str.includes('Raw Materials Recycling BVBA') &&
    str.includes('Klein Mechelen 3') &&
    str.includes('attorney-client privileged')
  ) {
    return true;
  }
  if (config) {
    const hasCompany = config.companyName && str.includes(config.companyName);
    const disclaimerPrefix = config.disclaimer ? config.disclaimer.slice(0, 60) : '';
    const hasDisclaimer = disclaimerPrefix && str.includes(disclaimerPrefix);
    const hasSeparator = str.includes('------------------------------------------------------------');
    if (hasSeparator && hasCompany && (hasDisclaimer || (config.website && str.includes(config.website)))) {
      return true;
    }
  }
  return false;
}

/**
 * Renders the responsive, email-client-compatible HTML corporate signature.
 */
export function renderCorporateSignatureHtml(
  config: CorporateSignatureConfig = DEFAULT_CORPORATE_SIGNATURE_CONFIG,
  appUrl?: string | null
): string {
  const bannerSrc = resolvePublicBannerUrl(config.bannerImageUrl, appUrl);
  const safeWebsiteHref = toSafeWebsiteHref(config.website);

  const contactRows: string[] = [];
  if (config.phone) {
    const href = toTelHref(config.phone);
    contactRows.push(
      `Phone: ${href ? `<a href="${escapeHtml(href)}" style="color:#1b4332;text-decoration:none;">${escapeHtml(config.phone)}</a>` : escapeHtml(config.phone)}`
    );
  }
  if (config.phoneDirect) {
    const href = toTelHref(config.phoneDirect);
    contactRows.push(
      `Phone Direct: ${href ? `<a href="${escapeHtml(href)}" style="color:#1b4332;text-decoration:none;">${escapeHtml(config.phoneDirect)}</a>` : escapeHtml(config.phoneDirect)}`
    );
  }
  if (config.mobile) {
    const href = toTelHref(config.mobile);
    contactRows.push(
      `Mobile: ${href ? `<a href="${escapeHtml(href)}" style="color:#1b4332;text-decoration:none;">${escapeHtml(config.mobile)}</a>` : escapeHtml(config.mobile)}`
    );
  }
  if (config.fax) {
    contactRows.push(`Fax: ${escapeHtml(config.fax)}`);
  }
  if (config.usPhone) {
    const href = toTelHref(config.usPhone);
    contactRows.push(
      `US Phone: ${href ? `<a href="${escapeHtml(href)}" style="color:#1b4332;text-decoration:none;">${escapeHtml(config.usPhone)}</a>` : escapeHtml(config.usPhone)}`
    );
  }

  const addressHtml = [
    `<strong style="color:#111827;font-size:13px;">${escapeHtml(config.companyName)}</strong>`,
    ...config.addressLines.map((line) => escapeHtml(line)),
  ].join('<br />');

  const websiteHtml = config.website
    ? `<div style="margin-top:8px;">Website: ${
        safeWebsiteHref
          ? `<a href="${escapeHtml(safeWebsiteHref)}" target="_blank" rel="noopener noreferrer" style="color:#1b4332;text-decoration:underline;">${escapeHtml(config.website)}</a>`
          : escapeHtml(config.website)
      }</div>`
    : '';

  const disclaimerHtml = config.disclaimer
    ? `<tr>
        <td style="padding-top:14px;border-top:1px solid #e5e7eb;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:1.45;color:#64748b;">
          <strong style="color:#475569;">Disclaimer:</strong><br />
          ${escapeHtml(config.disclaimer)}
        </td>
      </tr>`
    : '';

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" ${CORPORATE_SIGNATURE_HTML_MARKER} style="max-width:600px;width:100%;border-collapse:collapse;margin-top:24px;border-top:1px solid #d1d5db;font-family:Arial,Helvetica,sans-serif;">
  <tr>
    <td style="padding-top:16px;padding-bottom:14px;">
      <img src="${escapeHtml(bannerSrc)}" alt="${escapeHtml(config.bannerAlt)}" width="480" style="display:block;width:100%;max-width:480px;height:auto;border:0;outline:none;text-decoration:none;" />
    </td>
  </tr>
  <tr>
    <td style="padding-bottom:14px;font-family:Arial,Helvetica,sans-serif;font-size:12.5px;line-height:1.55;color:#334155;">
      <div>${addressHtml}</div>
      ${contactRows.length > 0 ? `<div style="margin-top:8px;">${contactRows.join('<br />')}</div>` : ''}
      ${websiteHtml}
    </td>
  </tr>
  ${disclaimerHtml}
</table>`;
}

/**
 * Renders the matching plain-text corporate signature fallback.
 */
export function renderCorporateSignatureText(
  config: CorporateSignatureConfig = DEFAULT_CORPORATE_SIGNATURE_CONFIG
): string {
  const lines: string[] = [
    '------------------------------------------------------------',
    config.companyName,
    ...config.addressLines,
    '',
  ];
  if (config.phone) lines.push(`Phone: ${config.phone}`);
  if (config.phoneDirect) lines.push(`Phone Direct: ${config.phoneDirect}`);
  if (config.mobile) lines.push(`Mobile: ${config.mobile}`);
  if (config.fax) lines.push(`Fax: ${config.fax}`);
  if (config.usPhone) lines.push(`US Phone: ${config.usPhone}`);
  if (config.website) {
    lines.push('');
    lines.push(`Website: ${config.website}`);
  }
  if (config.disclaimer) {
    lines.push('');
    lines.push('Disclaimer:');
    lines.push(config.disclaimer);
  }
  return lines.join('\n');
}

/**
 * Applies the global corporate signature to HTML and plain-text email bodies exactly once.
 */
export function applyCorporateSignature(input: {
  html: string;
  text: string;
  config?: CorporateSignatureConfig | null;
  appUrl?: string | null;
}): { html: string; text: string; applied: boolean } {
  const config = input.config ?? DEFAULT_CORPORATE_SIGNATURE_CONFIG;
  if (!config.enabled) {
    return { html: input.html, text: input.text, applied: false };
  }

  let html = String(input.html || '');
  let text = String(input.text || '');
  let applied = false;

  if (!hasCorporateSignatureHtml(html)) {
    const sigHtml = renderCorporateSignatureHtml(config, input.appUrl);
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${sigHtml}</body>`);
    } else {
      html = `${html}${sigHtml}`;
    }
    applied = true;
  }

  if (!hasCorporateSignatureText(text, config)) {
    const sigText = renderCorporateSignatureText(config);
    text = text.trim() ? `${text.trim()}\n\n${sigText}` : sigText;
    applied = true;
  }

  return { html, text, applied };
}
