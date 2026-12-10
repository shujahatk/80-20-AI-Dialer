/**
 * RM AI DIALER — TIMEZONE DERIVATION & BRUSSELS / LOCAL DATE FORMATTING (B9, Section 6)
 */

const PACIFIC_AREA_CODES = new Set([
  '206','209','213','253','310','323','360','408','415','424','425','442','458','503','509','510','530','541','559','562','619','626','628','650','657','661','669','702','707','714','725','747','760','775','805','818','831','858','909','916','925','949','951','971',
]);

const MOUNTAIN_AREA_CODES = new Set([
  '208','303','307','385','406','435','480','505','520','575','602','623','719','720','801','915','928','970',
]);

const CENTRAL_AREA_CODES = new Set([
  '205','210','214','217','218','224','225','228','251','254','256','262','281','308','309','312','314','316','318','319','320','325','331','334','337','346','361','402','405','409','414','417','430','432','469','479','501','504','507','512','515','531','534','539','563','573','580','601','605','608','612','615','618','620','630','636','641','651','660','662','682','701','708','712','713','715','731','737','763','769','773','779','785','806','815','816','817','830','832','847','850','870','901','903','913','918','920','936','938','940','952','956','972','979','985',
]);

const US_STATE_TIMEZONES: Record<string, string> = {
  CA: 'America/Los_Angeles', WA: 'America/Los_Angeles', OR: 'America/Los_Angeles', NV: 'America/Los_Angeles',
  AZ: 'America/Phoenix', CO: 'America/Denver', UT: 'America/Denver', NM: 'America/Denver', ID: 'America/Denver', MT: 'America/Denver', WY: 'America/Denver',
  TX: 'America/Chicago', IL: 'America/Chicago', WI: 'America/Chicago', MN: 'America/Chicago', MO: 'America/Chicago', IA: 'America/Chicago', KS: 'America/Chicago', NE: 'America/Chicago', OK: 'America/Chicago', AR: 'America/Chicago', LA: 'America/Chicago', MS: 'America/Chicago', AL: 'America/Chicago', TN: 'America/Chicago',
  NY: 'America/New_York', NJ: 'America/New_York', PA: 'America/New_York', MA: 'America/New_York', CT: 'America/New_York', RI: 'America/New_York', NH: 'America/New_York', VT: 'America/New_York', ME: 'America/New_York', MD: 'America/New_York', DE: 'America/New_York', DC: 'America/New_York', VA: 'America/New_York', WV: 'America/New_York', NC: 'America/New_York', SC: 'America/New_York', GA: 'America/New_York', FL: 'America/New_York', OH: 'America/New_York', MI: 'America/New_York', IN: 'America/New_York', KY: 'America/New_York',
};

/**
 * Derives an accurate IANA timezone from phone country/area code with optional state/country override (B9).
 */
export function deriveTimezoneFromPhone(
  phoneE164?: string | null,
  options?: { state?: string | null; country?: string | null; explicitTimezone?: string | null }
): string {
  const clean = String(phoneE164 || '').replace(/[\s\-()]/g, '');

  // Country code prefixes first (prevents +32 Belgium numbers from ever getting America/Chicago!)
  if (clean.startsWith('+32')) return 'Europe/Brussels';
  if (clean.startsWith('+31')) return 'Europe/Amsterdam';
  if (clean.startsWith('+33')) return 'Europe/Paris';
  if (clean.startsWith('+49')) return 'Europe/Berlin';
  if (clean.startsWith('+44')) return 'Europe/London';
  if (clean.startsWith('+39')) return 'Europe/Rome';
  if (clean.startsWith('+34')) return 'Europe/Madrid';
  if (clean.startsWith('+46')) return 'Europe/Stockholm';
  if (clean.startsWith('+48')) return 'Europe/Warsaw';
  if (clean.startsWith('+41')) return 'Europe/Zurich';
  if (clean.startsWith('+43')) return 'Europe/Vienna';
  if (clean.startsWith('+92')) return 'Asia/Karachi';
  if (clean.startsWith('+61')) return 'Australia/Sydney';
  if (clean.startsWith('+81')) return 'Asia/Tokyo';
  if (clean.startsWith('+91')) return 'Asia/Kolkata';

  // US / Canada (+1) area code lookup
  if (clean.startsWith('+1') && clean.length >= 5) {
    const area = clean.slice(2, 5);
    if (PACIFIC_AREA_CODES.has(area)) return 'America/Los_Angeles';
    if (MOUNTAIN_AREA_CODES.has(area)) return 'America/Denver';
    if (CENTRAL_AREA_CODES.has(area)) return 'America/Chicago';
    // State override for toll-free (+1800, +1833, +1844, +1855, +1866, +1877, +1888)
    const st = String(options?.state || '').trim().toUpperCase();
    if (st && US_STATE_TIMEZONES[st]) return US_STATE_TIMEZONES[st];
    return 'America/New_York';
  }

  // Country fallback
  const country = String(options?.country || '').trim().toLowerCase();
  if (country.includes('belgium')) return 'Europe/Brussels';
  if (country.includes('netherlands')) return 'Europe/Amsterdam';
  if (country.includes('germany')) return 'Europe/Berlin';
  if (country.includes('france')) return 'Europe/Paris';
  if (country.includes('united kingdom') || country === 'uk' || country === 'gb') return 'Europe/London';

  const st = String(options?.state || '').trim().toUpperCase();
  if (st && US_STATE_TIMEZONES[st]) return US_STATE_TIMEZONES[st];

  if (options?.explicitTimezone) {
    try {
      Intl.DateTimeFormat(undefined, { timeZone: options.explicitTimezone });
      return options.explicitTimezone;
    } catch {
      // fall through
    }
  }

  return 'Europe/Brussels';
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
  const safeTz = tz && tz.trim() ? tz.trim() : 'Europe/Brussels';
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
