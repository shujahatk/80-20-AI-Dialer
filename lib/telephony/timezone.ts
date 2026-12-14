/**
 * RM AI DIALER — DESTINATION TIMEZONE RESOLUTION & DATE FORMATTING ENGINE
 *
 * Guarantees:
 * - Resolves accurate IANA timezones from destination E.164 phone country/area codes,
 *   US/CA state/province, and destination country.
 * - Never interprets the server timezone or Pakistan (Asia/Karachi) timezone as a lead's
 *   timezone unless the destination phone number (+92) or country is actually Pakistan.
 * - Rejects malformed/invalid timezone identifiers safely.
 * - Handles Daylight Saving Time (DST) transitions natively via Intl.DateTimeFormat.
 */

const PACIFIC_AREA_CODES = new Set([
  '206','209','213','236','250','253','310','323','360','408','415','424','425','442','458','503','509','510','530','541','559','562','564','604','619','626','628','650','657','661','669','672','702','707','714','725','747','760','775','778','805','818','831','858','909','916','925','949','951','971',
]);

const ARIZONA_AREA_CODES = new Set(['480', '520', '602', '623', '928']);

const MOUNTAIN_AREA_CODES = new Set([
  '208','303','307','368','385','403','406','435','505','575','587','719','720','780','801','825','915','970',
]);

const CENTRAL_AREA_CODES = new Set([
  '204','205','210','214','217','218','224','225','228','251','254','256','262','281','306','308','309','312','314','316','318','319','320','325','331','334','337','346','361','402','405','409','414','417','430','431','432','469','479','501','504','507','512','515','531','534','539','563','573','580','601','605','608','612','615','618','620','630','636','639','641','651','660','662','682','701','708','712','713','715','731','737','763','769','773','779','785','806','815','816','817','830','832','847','850','870','901','903','913','918','920','936','938','940','952','956','972','979','985',
]);

const ALASKA_AREA_CODES = new Set(['907']);
const HAWAII_AREA_CODES = new Set(['808']);

const CANADA_AREA_CODES = new Set([
  '204','226','236','249','250','289','306','343','365','367','368','403','416','418','431','437','438','450','506','514','519','548','579','581','587','604','613','639','647','672','705','709','742','778','780','782','807','819','825','867','873','902','905',
]);

const US_TOLL_FREE_AREA_CODES = new Set(['800', '833', '844', '855', '866', '877', '888']);

const US_STATE_TIMEZONES: Record<string, string> = {
  CA: 'America/Los_Angeles', WA: 'America/Los_Angeles', OR: 'America/Los_Angeles', NV: 'America/Los_Angeles',
  AK: 'America/Anchorage', HI: 'Pacific/Honolulu',
  AZ: 'America/Phoenix', CO: 'America/Denver', UT: 'America/Denver', NM: 'America/Denver', ID: 'America/Denver', MT: 'America/Denver', WY: 'America/Denver',
  TX: 'America/Chicago', IL: 'America/Chicago', WI: 'America/Chicago', MN: 'America/Chicago', MO: 'America/Chicago', IA: 'America/Chicago', KS: 'America/Chicago', NE: 'America/Chicago', OK: 'America/Chicago', AR: 'America/Chicago', LA: 'America/Chicago', MS: 'America/Chicago', AL: 'America/Chicago', TN: 'America/Chicago', ND: 'America/Chicago', SD: 'America/Chicago',
  NY: 'America/New_York', NJ: 'America/New_York', PA: 'America/New_York', MA: 'America/New_York', CT: 'America/New_York', RI: 'America/New_York', NH: 'America/New_York', VT: 'America/New_York', ME: 'America/New_York', MD: 'America/New_York', DE: 'America/New_York', DC: 'America/New_York', VA: 'America/New_York', WV: 'America/New_York', NC: 'America/New_York', SC: 'America/New_York', GA: 'America/New_York', FL: 'America/New_York', OH: 'America/New_York', MI: 'America/New_York', IN: 'America/New_York', KY: 'America/New_York',
};

const COUNTRY_PREFIX_MAP: Array<{ prefix: string; countryCode: string; timezone: string }> = [
  // Longer prefixes first to prevent collisions
  { prefix: '+971', countryCode: 'AE', timezone: 'Asia/Dubai' },
  { prefix: '+966', countryCode: 'SA', timezone: 'Asia/Riyadh' },
  { prefix: '+852', countryCode: 'HK', timezone: 'Asia/Hong_Kong' },
  { prefix: '+420', countryCode: 'CZ', timezone: 'Europe/Prague' },
  { prefix: '+358', countryCode: 'FI', timezone: 'Europe/Helsinki' },
  { prefix: '+353', countryCode: 'IE', timezone: 'Europe/Dublin' },
  { prefix: '+352', countryCode: 'LU', timezone: 'Europe/Luxembourg' },
  { prefix: '+351', countryCode: 'PT', timezone: 'Europe/Lisbon' },
  { prefix: '+32', countryCode: 'BE', timezone: 'Europe/Brussels' },
  { prefix: '+31', countryCode: 'NL', timezone: 'Europe/Amsterdam' },
  { prefix: '+33', countryCode: 'FR', timezone: 'Europe/Paris' },
  { prefix: '+49', countryCode: 'DE', timezone: 'Europe/Berlin' },
  { prefix: '+44', countryCode: 'GB', timezone: 'Europe/London' },
  { prefix: '+39', countryCode: 'IT', timezone: 'Europe/Rome' },
  { prefix: '+34', countryCode: 'ES', timezone: 'Europe/Madrid' },
  { prefix: '+46', countryCode: 'SE', timezone: 'Europe/Stockholm' },
  { prefix: '+48', countryCode: 'PL', timezone: 'Europe/Warsaw' },
  { prefix: '+41', countryCode: 'CH', timezone: 'Europe/Zurich' },
  { prefix: '+43', countryCode: 'AT', timezone: 'Europe/Vienna' },
  { prefix: '+45', countryCode: 'DK', timezone: 'Europe/Copenhagen' },
  { prefix: '+47', countryCode: 'NO', timezone: 'Europe/Oslo' },
  { prefix: '+90', countryCode: 'TR', timezone: 'Europe/Istanbul' },
  { prefix: '+92', countryCode: 'PK', timezone: 'Asia/Karachi' },
  { prefix: '+91', countryCode: 'IN', timezone: 'Asia/Kolkata' },
  { prefix: '+61', countryCode: 'AU', timezone: 'Australia/Sydney' },
  { prefix: '+64', countryCode: 'NZ', timezone: 'Pacific/Auckland' },
  { prefix: '+65', countryCode: 'SG', timezone: 'Asia/Singapore' },
  { prefix: '+81', countryCode: 'JP', timezone: 'Asia/Tokyo' },
  { prefix: '+82', countryCode: 'KR', timezone: 'Asia/Seoul' },
  { prefix: '+86', countryCode: 'CN', timezone: 'Asia/Shanghai' },
  { prefix: '+52', countryCode: 'MX', timezone: 'America/Mexico_City' },
  { prefix: '+55', countryCode: 'BR', timezone: 'America/Sao_Paulo' },
  { prefix: '+27', countryCode: 'ZA', timezone: 'Africa/Johannesburg' },
];

const COUNTRY_NAME_MAP: Array<{ match: string[]; countryCode: string; timezone: string }> = [
  { match: ['united states', 'usa', 'u.s.', 'us'], countryCode: 'US', timezone: 'America/New_York' },
  { match: ['canada', 'ca'], countryCode: 'CA', timezone: 'America/Toronto' },
  { match: ['belgium', 'belgique', 'belgie', 'be'], countryCode: 'BE', timezone: 'Europe/Brussels' },
  { match: ['netherlands', 'holland', 'nl'], countryCode: 'NL', timezone: 'Europe/Amsterdam' },
  { match: ['germany', 'deutschland', 'de'], countryCode: 'DE', timezone: 'Europe/Berlin' },
  { match: ['france', 'fr'], countryCode: 'FR', timezone: 'Europe/Paris' },
  { match: ['united kingdom', 'uk', 'gb', 'great britain', 'england'], countryCode: 'GB', timezone: 'Europe/London' },
  { match: ['italy', 'italia', 'it'], countryCode: 'IT', timezone: 'Europe/Rome' },
  { match: ['spain', 'espana', 'es'], countryCode: 'ES', timezone: 'Europe/Madrid' },
  { match: ['switzerland', 'ch'], countryCode: 'CH', timezone: 'Europe/Zurich' },
  { match: ['austria', 'at'], countryCode: 'AT', timezone: 'Europe/Vienna' },
  { match: ['poland', 'pl'], countryCode: 'PL', timezone: 'Europe/Warsaw' },
  { match: ['sweden', 'se'], countryCode: 'SE', timezone: 'Europe/Stockholm' },
  { match: ['australia', 'au'], countryCode: 'AU', timezone: 'Australia/Sydney' },
  { match: ['united arab emirates', 'uae', 'dubai', 'ae'], countryCode: 'AE', timezone: 'Asia/Dubai' },
  { match: ['saudi arabia', 'sa'], countryCode: 'SA', timezone: 'Asia/Riyadh' },
  { match: ['singapore', 'sg'], countryCode: 'SG', timezone: 'Asia/Singapore' },
  { match: ['india', 'in'], countryCode: 'IN', timezone: 'Asia/Kolkata' },
  { match: ['pakistan', 'pk'], countryCode: 'PK', timezone: 'Asia/Karachi' },
  { match: ['japan', 'jp'], countryCode: 'JP', timezone: 'Asia/Tokyo' },
  { match: ['mexico', 'mx'], countryCode: 'MX', timezone: 'America/Mexico_City' },
  { match: ['brazil', 'br'], countryCode: 'BR', timezone: 'America/Sao_Paulo' },
];

export interface DestinationTimezoneResolution {
  timezone: string;
  countryCode: string;
  source:
    | 'phone_area_code'
    | 'phone_country_code'
    | 'lead_state'
    | 'lead_country'
    | 'explicit_valid_tz'
    | 'fallback_safe';
  isReliable: boolean;
  warning: string | null;
}

export function isValidIanaTimezone(tz?: string | null): boolean {
  const cleaned = String(tz || '').trim();
  if (!cleaned || cleaned.toLowerCase() === 'recipient_local') return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: cleaned });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the destination timezone and country code from E.164 phone number and lead metadata.
 * Phone country/area code takes strict priority over stale/incorrect stored timezones (e.g. accidental Asia/Karachi or UTC).
 */
export function resolveDestinationTimezone(
  phoneE164?: string | null,
  options?: { state?: string | null; country?: string | null; explicitTimezone?: string | null }
): DestinationTimezoneResolution {
  const clean = String(phoneE164 || '').replace(/[\s\-().]/g, '');
  const st = String(options?.state || '').trim().toUpperCase();
  const explicitTz = String(options?.explicitTimezone || '').trim();
  const explicitValid = isValidIanaTimezone(explicitTz) ? explicitTz : null;

  // 1. Check international non-+1 prefixes first
  for (const entry of COUNTRY_PREFIX_MAP) {
    if (clean.startsWith(entry.prefix)) {
      return {
        timezone: entry.timezone,
        countryCode: entry.countryCode,
        source: 'phone_country_code',
        isReliable: true,
        warning: null,
      };
    }
  }

  // 2. North America (+1) area-code & state resolution
  if (clean.startsWith('+1') && clean.length >= 5) {
    const area = clean.slice(2, 5);
    const isCanada = CANADA_AREA_CODES.has(area);
    const countryCode = isCanada ? 'CA' : 'US';

    if (US_TOLL_FREE_AREA_CODES.has(area)) {
      if (st && US_STATE_TIMEZONES[st]) {
        return {
          timezone: US_STATE_TIMEZONES[st],
          countryCode: 'US',
          source: 'lead_state',
          isReliable: true,
          warning: null,
        };
      }
      if (explicitValid && explicitValid.startsWith('America/')) {
        return {
          timezone: explicitValid,
          countryCode: 'US',
          source: 'explicit_valid_tz',
          isReliable: true,
          warning: null,
        };
      }
      return {
        timezone: 'America/New_York',
        countryCode: 'US',
        source: 'phone_country_code',
        isReliable: true,
        warning: 'Toll-free +1 number without state; defaulted to America/New_York.',
      };
    }

    if (ALASKA_AREA_CODES.has(area)) {
      return { timezone: 'America/Anchorage', countryCode: 'US', source: 'phone_area_code', isReliable: true, warning: null };
    }
    if (HAWAII_AREA_CODES.has(area)) {
      return { timezone: 'Pacific/Honolulu', countryCode: 'US', source: 'phone_area_code', isReliable: true, warning: null };
    }
    if (ARIZONA_AREA_CODES.has(area)) {
      return { timezone: 'America/Phoenix', countryCode: 'US', source: 'phone_area_code', isReliable: true, warning: null };
    }
    if (PACIFIC_AREA_CODES.has(area)) {
      return {
        timezone: isCanada ? 'America/Vancouver' : 'America/Los_Angeles',
        countryCode,
        source: 'phone_area_code',
        isReliable: true,
        warning: null,
      };
    }
    if (MOUNTAIN_AREA_CODES.has(area)) {
      return {
        timezone: isCanada ? 'America/Edmonton' : 'America/Denver',
        countryCode,
        source: 'phone_area_code',
        isReliable: true,
        warning: null,
      };
    }
    if (CENTRAL_AREA_CODES.has(area)) {
      return {
        timezone: isCanada ? 'America/Winnipeg' : 'America/Chicago',
        countryCode,
        source: 'phone_area_code',
        isReliable: true,
        warning: null,
      };
    }
    if (st && US_STATE_TIMEZONES[st]) {
      return {
        timezone: US_STATE_TIMEZONES[st],
        countryCode,
        source: 'lead_state',
        isReliable: true,
        warning: null,
      };
    }
    return {
      timezone: isCanada ? 'America/Toronto' : 'America/New_York',
      countryCode,
      source: 'phone_area_code',
      isReliable: true,
      warning: null,
    };
  }

  // 3. Lead country fallback
  const countryLower = String(options?.country || '').trim().toLowerCase();
  if (countryLower) {
    for (const c of COUNTRY_NAME_MAP) {
      if (c.match.some((m) => countryLower === m || countryLower.includes(m))) {
        if (c.countryCode === 'US' && st && US_STATE_TIMEZONES[st]) {
          return {
            timezone: US_STATE_TIMEZONES[st],
            countryCode: 'US',
            source: 'lead_state',
            isReliable: true,
            warning: null,
          };
        }
        return {
          timezone: c.timezone,
          countryCode: c.countryCode,
          source: 'lead_country',
          isReliable: true,
          warning: null,
        };
      }
    }
  }

  // 4. US State fallback
  if (st && US_STATE_TIMEZONES[st]) {
    return {
      timezone: US_STATE_TIMEZONES[st],
      countryCode: 'US',
      source: 'lead_state',
      isReliable: true,
      warning: null,
    };
  }

  // 5. Explicit valid IANA timezone (explicitly rejects accidental server/Asia/Karachi without +92/PK evidence)
  if (explicitValid && explicitValid !== 'Asia/Karachi') {
    return {
      timezone: explicitValid,
      countryCode: explicitValid.startsWith('America/')
        ? 'US'
        : explicitValid.startsWith('Europe/')
          ? 'BE'
          : 'OTHER',
      source: 'explicit_valid_tz',
      isReliable: false,
      warning: 'Timezone resolved from stored lead timezone (phone prefix unrecognized).',
    };
  }

  // 6. Safe destination fallback (Europe/Brussels — RM Group HQ, never server or Asia/Karachi)
  return {
    timezone: 'Europe/Brussels',
    countryCode: 'OTHER',
    source: 'fallback_safe',
    isReliable: false,
    warning: explicitTz
      ? `Invalid or unverified timezone "${explicitTz}"; fell back safely to Europe/Brussels.`
      : 'Destination timezone could not be determined from phone or country; defaulted to Europe/Brussels.',
  };
}

/**
 * Backward-compatible wrapper returning only the resolved IANA timezone string.
 */
export function deriveTimezoneFromPhone(
  phoneE164?: string | null,
  options?: { state?: string | null; country?: string | null; explicitTimezone?: string | null }
): string {
  return resolveDestinationTimezone(phoneE164, options).timezone;
}

/**
 * Formats any ISO date/timestamp as "10 Dec 2026, 14:32" in Europe/Brussels time (Section 6).
 */
export function formatBrusselsDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Brussels',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    return `${get('day')} ${get('month')} ${get('year')}, ${get('hour')}:${get('minute')}`;
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/**
 * Formats current or given time in a lead's local timezone (e.g. "09:15 EST").
 */
export function formatLeadLocalTime(tz?: string | null, date: Date = new Date()): string {
  const safeTz = isValidIanaTimezone(tz) ? String(tz).trim() : 'Europe/Brussels';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: safeTz,
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
      hourCycle: 'h23',
    }).format(date);
  } catch {
    return '';
  }
}
