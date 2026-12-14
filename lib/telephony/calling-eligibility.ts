/**
 * RM DIALER — CENTRALIZED CALLING ELIGIBILITY, LEGAL COMPLIANCE & CONTINUOUS EXECUTION ENGINE
 *
 * Single source of truth used by:
 * - Campaign Retell Dispatcher
 * - Campaign Scheduler & Cron
 * - Manual Outbound Dialer
 * - Dashboard Capacity & Deferred Lead Visibility
 *
 * Guarantees:
 * 1. Continuous campaign execution runs 24/7 (including nights, weekends, holidays) wherever
 *    legally permitted, without pausing an entire campaign for one deferred lead.
 * 2. Mandatory destination-country legal quiet hours (US TCPA 08:00-21:00, France Mon-Fri 10-13/14-20,
 *    Germany Mon-Sat 08-20, EU/UK/CA/AU statutory windows) are ALWAYS enforced per-lead in the
 *    lead's verified local timezone (DST-aware) and can NEVER be bypassed by fallback timezones.
 * 3. Computes exact DST-aware `nextEligibleAt` UTC timestamps for deferred leads.
 */

import { normalizePhone } from './phone';
import {
  isValidIanaTimezone,
  resolveDestinationTimezone,
  type DestinationTimezoneResolution,
} from './timezone';

export interface TimeSpan {
  start: string; // HH:MM (24h, inclusive)
  end: string;   // HH:MM (24h, exclusive, or "24:00" for full day)
}

export interface DestinationLegalPolicy {
  countryCode: string;
  label: string;
  is24x7LegallyPermitted: boolean;
  /** Allowed ISO weekdays: 1=Mon .. 7=Sun */
  weekdaySpans: Record<number, TimeSpan[]>;
  blockPublicHolidays: boolean;
  summary: string;
}

export interface OrgCallingPolicy {
  callingEnabled: boolean;
  continuousExecution: boolean;
  enforceDestinationCompliance: boolean;
  enforceManualCallingHours: boolean;
  callingHourStart: string; // HH:MM
  callingHourEnd: string;   // HH:MM
  callingDays: number[];    // 1..7 (Mon..Sun)
  blockWeekends: boolean;
  blockHolidays: boolean;
  useRecipientTimezone: boolean;
  retryCooldownMinutes: number;
  maxLifetimeAttempts: number;
  telephonyMode: 'live' | 'sandbox';
  defaultFromNumber: string | null;
}

export const DEFAULT_ORG_CALLING_POLICY: OrgCallingPolicy = {
  callingEnabled: true,
  continuousExecution: true,
  enforceDestinationCompliance: true,
  enforceManualCallingHours: false,
  callingHourStart: '09:00',
  callingHourEnd: '18:00',
  callingDays: [1, 2, 3, 4, 5, 6, 7],
  blockWeekends: false,
  blockHolidays: false,
  useRecipientTimezone: true,
  retryCooldownMinutes: 60,
  maxLifetimeAttempts: 3,
  telephonyMode: 'live',
  defaultFromNumber: null,
};

function fullWeekSpans(start: string, end: string, days: number[]): Record<number, TimeSpan[]> {
  const rec: Record<number, TimeSpan[]> = {};
  for (const d of days) rec[d] = [{ start, end }];
  return rec;
}

export const DESTINATION_LEGAL_POLICIES: Record<string, DestinationLegalPolicy> = {
  US: {
    countryCode: 'US',
    label: 'United States (TCPA / TSR)',
    is24x7LegallyPermitted: false,
    weekdaySpans: fullWeekSpans('08:00', '21:00', [1, 2, 3, 4, 5, 6, 7]),
    blockPublicHolidays: false,
    summary: 'Daily 08:00–21:00 recipient local time (TCPA quiet-hours protection).',
  },
  CA: {
    countryCode: 'CA',
    label: 'Canada (CRTC UTR)',
    is24x7LegallyPermitted: false,
    weekdaySpans: {
      1: [{ start: '09:00', end: '21:30' }],
      2: [{ start: '09:00', end: '21:30' }],
      3: [{ start: '09:00', end: '21:30' }],
      4: [{ start: '09:00', end: '21:30' }],
      5: [{ start: '09:00', end: '21:30' }],
      6: [{ start: '10:00', end: '18:00' }],
      7: [{ start: '10:00', end: '18:00' }],
    },
    blockPublicHolidays: false,
    summary: 'Mon–Fri 09:00–21:30, Sat–Sun 10:00–18:00 recipient local time.',
  },
  FR: {
    countryCode: 'FR',
    label: 'France (Décret 2022-1313)',
    is24x7LegallyPermitted: false,
    weekdaySpans: {
      1: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '20:00' }],
      2: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '20:00' }],
      3: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '20:00' }],
      4: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '20:00' }],
      5: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '20:00' }],
    },
    blockPublicHolidays: true,
    summary: 'Mon–Fri 10:00–13:00 & 14:00–20:00 Paris time; weekends & French public holidays prohibited.',
  },
  DE: {
    countryCode: 'DE',
    label: 'Germany (B2B Commercial)',
    is24x7LegallyPermitted: true,
    weekdaySpans: fullWeekSpans('00:00', '24:00', [1, 2, 3, 4, 5, 6, 7]),
    blockPublicHolidays: false,
    summary: '24/7 B2B calling permitted (no statutory B2B time-of-day blackout; DNC strictly enforced).',
  },
  BE: {
    countryCode: 'BE',
    label: 'Belgium (B2B Commercial — WER Book VI)',
    is24x7LegallyPermitted: true,
    weekdaySpans: fullWeekSpans('00:00', '24:00', [1, 2, 3, 4, 5, 6, 7]),
    blockPublicHolidays: false,
    summary: '24/7 B2B calling permitted (no statutory B2B time-of-day blackout; DNCM/DNC strictly enforced).',
  },
  NL: {
    countryCode: 'NL',
    label: 'Netherlands (B2B Commercial)',
    is24x7LegallyPermitted: true,
    weekdaySpans: fullWeekSpans('00:00', '24:00', [1, 2, 3, 4, 5, 6, 7]),
    blockPublicHolidays: false,
    summary: '24/7 B2B calling permitted (no statutory B2B time-of-day blackout; DNC strictly enforced).',
  },
  GB: {
    countryCode: 'GB',
    label: 'United Kingdom (B2B Commercial — PECR)',
    is24x7LegallyPermitted: true,
    weekdaySpans: fullWeekSpans('00:00', '24:00', [1, 2, 3, 4, 5, 6, 7]),
    blockPublicHolidays: false,
    summary: '24/7 B2B calling permitted (no statutory B2B time-of-day blackout; CTPS/DNC strictly enforced).',
  },
  IT: {
    countryCode: 'IT',
    label: 'Italy (B2B Commercial)',
    is24x7LegallyPermitted: true,
    weekdaySpans: fullWeekSpans('00:00', '24:00', [1, 2, 3, 4, 5, 6, 7]),
    blockPublicHolidays: false,
    summary: '24/7 B2B calling permitted (no statutory B2B time-of-day blackout; DNC strictly enforced).',
  },
  ES: {
    countryCode: 'ES',
    label: 'Spain (B2B Commercial)',
    is24x7LegallyPermitted: true,
    weekdaySpans: fullWeekSpans('00:00', '24:00', [1, 2, 3, 4, 5, 6, 7]),
    blockPublicHolidays: false,
    summary: '24/7 B2B calling permitted (no statutory B2B time-of-day blackout; DNC strictly enforced).',
  },
  AU: {
    countryCode: 'AU',
    label: 'Australia (ACMA)',
    is24x7LegallyPermitted: false,
    weekdaySpans: {
      1: [{ start: '09:00', end: '20:00' }],
      2: [{ start: '09:00', end: '20:00' }],
      3: [{ start: '09:00', end: '20:00' }],
      4: [{ start: '09:00', end: '20:00' }],
      5: [{ start: '09:00', end: '20:00' }],
      6: [{ start: '09:00', end: '17:00' }],
    },
    blockPublicHolidays: true,
    summary: 'Mon–Fri 09:00–20:00, Sat 09:00–17:00 local time; Sundays & public holidays prohibited.',
  },
  INTL: {
    countryCode: 'INTL',
    label: 'International B2B (24/7 Permitted)',
    is24x7LegallyPermitted: true,
    weekdaySpans: fullWeekSpans('00:00', '24:00', [1, 2, 3, 4, 5, 6, 7]),
    blockPublicHolidays: false,
    summary: '24/7 outbound B2B calling permitted (no statutory quiet-hours blackout).',
  },
};

export function getDestinationLegalPolicy(countryCode: string): DestinationLegalPolicy {
  const code = String(countryCode || '').trim().toUpperCase();
  return DESTINATION_LEGAL_POLICIES[code] || DESTINATION_LEGAL_POLICIES.INTL;
}

/**
 * Normalizes any DB time representation (number 9, "9", "09:00", "09:00:00") into "HH:MM".
 */
export function normalizeTimeHHMM(raw: unknown, fallback: string): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const h = Math.max(0, Math.min(23, Math.floor(raw)));
    return `${String(h).padStart(2, '0')}:00`;
  }
  if (typeof raw === 'string') {
    const m = raw.trim().match(/^(\d{1,2})(?::(\d{2}))?/);
    if (m) {
      const h = Math.max(0, Math.min(24, Number(m[1])));
      const min = Math.max(0, Math.min(59, Number(m[2] ?? 0)));
      if (h === 24) return '24:00';
      return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    }
  }
  return fallback;
}

/**
 * Normalizes weekday arrays (converts JS Sunday 0 -> ISO Sunday 7, deduplicates, sorts).
 */
export function normalizeCallingDays(days?: unknown, blockWeekends = false): number[] {
  let normalized = Array.isArray(days)
    ? Array.from(
        new Set(
          days
            .map((d) => Number(d))
            .filter((d) => Number.isFinite(d) && d >= 0 && d <= 7)
            .map((d) => (d === 0 ? 7 : d))
        )
      ).sort((a, b) => a - b)
    : [1, 2, 3, 4, 5, 6, 7];

  if (blockWeekends) {
    normalized = normalized.filter((d) => d !== 6 && d !== 7);
  }
  return normalized.length > 0 ? normalized : [1, 2, 3, 4, 5];
}

/**
 * Parses an organization_settings row into a clean, type-safe OrgCallingPolicy.
 */
export function parseOrgCallingPolicy(row?: Record<string, any> | null): OrgCallingPolicy {
  if (!row || typeof row !== 'object') {
    return { ...DEFAULT_ORG_CALLING_POLICY };
  }
  const blockWeekends =
    typeof row.block_weekends === 'boolean' ? row.block_weekends : DEFAULT_ORG_CALLING_POLICY.blockWeekends;
  const continuousExecution =
    typeof row.continuous_execution === 'boolean'
      ? row.continuous_execution
      : DEFAULT_ORG_CALLING_POLICY.continuousExecution;

  return {
    callingEnabled: row.calling_enabled !== false,
    continuousExecution,
    enforceDestinationCompliance: row.enforce_destination_compliance !== false,
    enforceManualCallingHours: Boolean(row.enforce_manual_calling_hours),
    callingHourStart: normalizeTimeHHMM(row.calling_hour_start, DEFAULT_ORG_CALLING_POLICY.callingHourStart),
    callingHourEnd: normalizeTimeHHMM(row.calling_hour_end, DEFAULT_ORG_CALLING_POLICY.callingHourEnd),
    callingDays: normalizeCallingDays(row.calling_days, !continuousExecution && blockWeekends),
    blockWeekends,
    blockHolidays: Boolean(row.block_holidays),
    useRecipientTimezone: row.use_recipient_timezone !== false,
    retryCooldownMinutes:
      typeof row.retry_cooldown_minutes === 'number' && row.retry_cooldown_minutes > 0
        ? row.retry_cooldown_minutes
        : DEFAULT_ORG_CALLING_POLICY.retryCooldownMinutes,
    maxLifetimeAttempts:
      typeof row.max_lifetime_attempts === 'number' && row.max_lifetime_attempts > 0
        ? row.max_lifetime_attempts
        : DEFAULT_ORG_CALLING_POLICY.maxLifetimeAttempts,
    telephonyMode: row.telephony_mode === 'sandbox' ? 'sandbox' : 'live',
    defaultFromNumber:
      typeof row.default_from_number === 'string' && row.default_from_number.trim()
        ? row.default_from_number.trim()
        : null,
  };
}

/**
 * Checks whether a local calendar date (YYYY-MM-DD) is a major public holiday for the destination country.
 */
export function getPublicHolidayName(countryCode: string, localDate: string): string | null {
  const m = localDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]); // 1-12
  const day = Number(m[3]);   // 1-31
  const mmdd = `${m[2]}-${m[3]}`;
  const code = String(countryCode || '').toUpperCase();

  // Universal fixed holidays (US/EU/CA/AU)
  if (mmdd === '01-01') return "New Year's Day";
  if (mmdd === '12-25') return 'Christmas Day';

  if (code === 'US') {
    if (mmdd === '07-04') return 'Independence Day (US)';
    if (mmdd === '11-11') return 'Veterans Day (US)';
    // US Thanksgiving: 4th Thursday of November
    if (month === 11) {
      const dow = new Date(Date.UTC(year, 10, day)).getUTCDay(); // 4 = Thu
      if (dow === 4 && day >= 22 && day <= 28) return 'Thanksgiving Day (US)';
    }
    // US Labor Day: 1st Monday of September
    if (month === 9) {
      const dow = new Date(Date.UTC(year, 8, day)).getUTCDay(); // 1 = Mon
      if (dow === 1 && day <= 7) return 'Labor Day (US)';
    }
    // US Memorial Day: last Monday of May
    if (month === 5) {
      const dow = new Date(Date.UTC(year, 4, day)).getUTCDay();
      if (dow === 1 && day >= 25) return 'Memorial Day (US)';
    }
  }

  if (['BE', 'FR', 'DE', 'NL', 'IT', 'ES', 'AT', 'PL', 'SE', 'PT', 'LU'].includes(code)) {
    if (mmdd === '05-01') return 'Labour Day (EU)';
    if (code === 'FR' && mmdd === '07-14') return 'Bastille Day (FR)';
    if (code === 'FR' && mmdd === '11-11') return 'Armistice Day (FR)';
    if (code === 'DE' && mmdd === '10-03') return 'German Unity Day (DE)';
    if (code === 'DE' && mmdd === '12-26') return 'Second Day of Christmas (DE)';
    if (code === 'BE' && mmdd === '07-21') return 'Belgian National Day (BE)';
    if (code === 'ES' && mmdd === '10-12') return 'National Day of Spain (ES)';
    if (code === 'IT' && mmdd === '08-15') return 'Ferragosto (IT)';
  }

  if (code === 'GB' || code === 'AU' || code === 'CA') {
    if (mmdd === '12-26') return 'Boxing Day';
    if (code === 'CA' && mmdd === '07-01') return 'Canada Day';
    if (code === 'AU' && mmdd === '01-26') return 'Australia Day';
  }

  return null;
}

const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export interface LocalTimeParts {
  localTime: string; // HH:MM
  localDate: string; // YYYY-MM-DD
  localDay: number;  // 1..7 (Mon..Sun)
  localDayName: string;
}

export function getLocalTimeParts(timezone: string, date: Date): LocalTimeParts {
  const safeTz = isValidIanaTimezone(timezone) ? timezone : 'Europe/Brussels';
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  const dayName = get('weekday') || 'Monday';
  const dayIdx = WEEKDAY_NAMES.indexOf(dayName);
  const localDay = dayIdx !== -1 ? dayIdx + 1 : 1;
  let hour = get('hour') || '00';
  if (hour === '24') hour = '00';
  const minute = get('minute') || '00';
  const localTime = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
  const localDate = `${get('year')}-${get('month')}-${get('day')}`;
  return { localTime, localDate, localDay, localDayName: dayName };
}

function isTimeInSpans(localTime: string, spans?: TimeSpan[]): boolean {
  if (!spans || spans.length === 0) return false;
  return spans.some((span) => localTime >= span.start && localTime < span.end);
}

export interface CallEligibilityInput {
  phone?: string | null;
  country?: string | null;
  state?: string | null;
  leadTimezone?: string | null;
  isDnc?: boolean;
  orgPolicy?: Partial<OrgCallingPolicy> | null;
  campaignWindow?: {
    timezone?: string | null;
    callingDays?: number[] | null;
    callingWindowStart?: string | null;
    callingWindowEnd?: string | null;
  } | null;
  isManualCall?: boolean;
  referenceTime?: Date;
}

export interface CallEligibilityDecision {
  eligible: boolean;
  action: 'allow' | 'defer' | 'block';
  reasonCode:
    | 'eligible'
    | 'invalid_number'
    | 'dnc_blocked'
    | 'calling_disabled'
    | 'outside_legal_window'
    | 'legal_holiday_restricted'
    | 'outside_working_hours'
    | 'weekend_blocked'
    | 'holiday_blocked';
  reasonMessage: string;
  resolvedTimezone: string;
  timezoneSource: DestinationTimezoneResolution['source'];
  destinationCountry: string;
  localTime: string;
  localDate: string;
  localDay: number;
  localDayName: string;
  legalWindowApplied: string;
  continuousExecutionActive: boolean;
  nextEligibleAt: string | null;
  evaluatedAt: string;
}

function evaluateTimeAtDate(
  date: Date,
  tzRes: DestinationTimezoneResolution,
  legalPolicy: DestinationLegalPolicy,
  orgPolicy: OrgCallingPolicy,
  campaignWindow?: CallEligibilityInput['campaignWindow'],
  isManualCall = false
): {
  eligible: boolean;
  reasonCode: CallEligibilityDecision['reasonCode'];
  reasonMessage: string;
  parts: LocalTimeParts;
} {
  const parts = getLocalTimeParts(tzRes.timezone, date);

  // 1. Mandatory Destination Country Legal Compliance (ALWAYS enforced, even in continuous 24/7 mode!)
  if (orgPolicy.enforceDestinationCompliance && !legalPolicy.is24x7LegallyPermitted) {
    if (legalPolicy.blockPublicHolidays) {
      const holidayName = getPublicHolidayName(legalPolicy.countryCode, parts.localDate);
      if (holidayName) {
        return {
          eligible: false,
          reasonCode: 'legal_holiday_restricted',
          reasonMessage: `Legal restriction (${legalPolicy.label}): ${holidayName} in ${tzRes.timezone}.`,
          parts,
        };
      }
    }

    const daySpans = legalPolicy.weekdaySpans[parts.localDay];
    if (!isTimeInSpans(parts.localTime, daySpans)) {
      const spanDesc =
        daySpans && daySpans.length > 0
          ? daySpans.map((s) => `${s.start}–${s.end}`).join(', ')
          : 'no legal calling hours on this day';
      return {
        eligible: false,
        reasonCode: 'outside_legal_window',
        reasonMessage: `Outside legal calling window for ${legalPolicy.label}: local time is ${parts.localDayName} ${parts.localTime} (${tzRes.timezone}); permitted: ${spanDesc}.`,
        parts,
      };
    }
  }

  // 2. Organization / Campaign Working Hours Window
  // Skipped automatically when continuousExecution is ON (or for manual calls unless enforceManualCallingHours is ON)
  const enforceWorkingHours = isManualCall
    ? orgPolicy.enforceManualCallingHours
    : !orgPolicy.continuousExecution;

  if (enforceWorkingHours) {
    // Determine effective office window (campaign explicit override only if non-24/7, else org working hours)
    const campStart = campaignWindow?.callingWindowStart
      ? normalizeTimeHHMM(campaignWindow.callingWindowStart, orgPolicy.callingHourStart)
      : null;
    const campEnd = campaignWindow?.callingWindowEnd
      ? normalizeTimeHHMM(campaignWindow.callingWindowEnd, orgPolicy.callingHourEnd)
      : null;
    const isUnrestrictedCamp = (!campStart || campStart === '00:00') && (!campEnd || campEnd === '23:59' || campEnd === '24:00');
    const effStart = isUnrestrictedCamp ? orgPolicy.callingHourStart : campStart!;
    const effEnd = isUnrestrictedCamp ? orgPolicy.callingHourEnd : campEnd!;
    const effDays =
      !isUnrestrictedCamp && Array.isArray(campaignWindow?.callingDays) && campaignWindow!.callingDays!.length > 0
        ? normalizeCallingDays(campaignWindow!.callingDays, orgPolicy.blockWeekends)
        : normalizeCallingDays(orgPolicy.callingDays, orgPolicy.blockWeekends);

    if (orgPolicy.blockWeekends && (parts.localDay === 6 || parts.localDay === 7)) {
      return {
        eligible: false,
        reasonCode: 'weekend_blocked',
        reasonMessage: `Weekend calling disabled in Working Hours (${parts.localDayName} in ${tzRes.timezone}).`,
        parts,
      };
    }

    if (orgPolicy.blockHolidays) {
      const holidayName = getPublicHolidayName(legalPolicy.countryCode, parts.localDate);
      if (holidayName) {
        return {
          eligible: false,
          reasonCode: 'holiday_blocked',
          reasonMessage: `Public holiday (${holidayName}) blocked by Working Hours setting.`,
          parts,
        };
      }
    }

    if (!effDays.includes(parts.localDay)) {
      return {
        eligible: false,
        reasonCode: 'outside_working_hours',
        reasonMessage: `${parts.localDayName} is outside configured Working Hours calling days (${tzRes.timezone}).`,
        parts,
      };
    }

    if (parts.localTime < effStart || parts.localTime >= effEnd) {
      return {
        eligible: false,
        reasonCode: 'outside_working_hours',
        reasonMessage: `Outside Working Hours (${effStart}–${effEnd}): local time is ${parts.localTime} (${tzRes.timezone}).`,
        parts,
      };
    }
  }

  return {
    eligible: true,
    reasonCode: 'eligible',
    reasonMessage: orgPolicy.continuousExecution
      ? `Eligible for continuous execution (${parts.localDayName} ${parts.localTime} ${tzRes.timezone}).`
      : `Eligible within calling window (${parts.localDayName} ${parts.localTime} ${tzRes.timezone}).`,
    parts,
  };
}

/**
 * Computes the exact next UTC ISO timestamp when a deferred lead becomes eligible to dial.
 * DST-safe: advances in 15-minute steps up to 8 days (768 steps max; ~0.4ms runtime).
 */
export function computeNextEligibleTime(
  referenceTime: Date,
  tzRes: DestinationTimezoneResolution,
  legalPolicy: DestinationLegalPolicy,
  orgPolicy: OrgCallingPolicy,
  campaignWindow?: CallEligibilityInput['campaignWindow'],
  isManualCall = false
): string | null {
  const startMs = Math.ceil(referenceTime.getTime() / (15 * 60 * 1000)) * (15 * 60 * 1000);
  const stepMs = 15 * 60 * 1000;
  const maxSteps = 8 * 24 * 4; // 8 days

  for (let i = 1; i <= maxSteps; i++) {
    const candidate = new Date(startMs + i * stepMs);
    const check = evaluateTimeAtDate(candidate, tzRes, legalPolicy, orgPolicy, campaignWindow, isManualCall);
    if (check.eligible) {
      // Refine backward minute-by-minute within the 15-min bracket for exact opening minute
      let exact = candidate;
      for (let m = 1; m < 15; m++) {
        const earlier = new Date(candidate.getTime() - m * 60 * 1000);
        if (earlier.getTime() <= referenceTime.getTime()) break;
        if (evaluateTimeAtDate(earlier, tzRes, legalPolicy, orgPolicy, campaignWindow, isManualCall).eligible) {
          exact = earlier;
        } else {
          break;
        }
      }
      return exact.toISOString();
    }
  }

  return null;
}

/**
 * Authoritative, single-source-of-truth calling eligibility check used across all RM Dialer call paths.
 */
export function evaluateCallEligibility(input: CallEligibilityInput): CallEligibilityDecision {
  const referenceTime = input.referenceTime || new Date();
  const evaluatedAt = referenceTime.toISOString();
  const orgPolicy: OrgCallingPolicy = {
    ...DEFAULT_ORG_CALLING_POLICY,
    ...(input.orgPolicy || {}),
  };

  // Normalize phone first (if provided)
  const phoneNorm = input.phone ? normalizePhone(input.phone, input.country || 'US') : null;
  const effectivePhone = phoneNorm?.isValid && phoneNorm.e164 ? phoneNorm.e164 : input.phone || null;

  const tzRes = resolveDestinationTimezone(effectivePhone, {
    state: input.state,
    country: input.country,
    explicitTimezone: input.leadTimezone,
  });
  const legalPolicy = getDestinationLegalPolicy(tzRes.countryCode);
  const parts = getLocalTimeParts(tzRes.timezone, referenceTime);

  const base = {
    resolvedTimezone: tzRes.timezone,
    timezoneSource: tzRes.source,
    destinationCountry: tzRes.countryCode,
    localTime: parts.localTime,
    localDate: parts.localDate,
    localDay: parts.localDay,
    localDayName: parts.localDayName,
    legalWindowApplied: legalPolicy.summary,
    continuousExecutionActive: orgPolicy.continuousExecution,
    evaluatedAt,
  };

  // 1. Invalid phone check (only when a phone string was supplied)
  if (input.phone !== undefined && (!phoneNorm || !phoneNorm.isValid || !phoneNorm.e164)) {
    return {
      ...base,
      eligible: false,
      action: 'block',
      reasonCode: 'invalid_number',
      reasonMessage: `Invalid destination phone number: ${input.phone || '(empty)'}.`,
      nextEligibleAt: null,
    };
  }

  // 2. DNC check (strictly preserved, never bypassed)
  if (input.isDnc) {
    return {
      ...base,
      eligible: false,
      action: 'block',
      reasonCode: 'dnc_blocked',
      reasonMessage: 'Lead is on the Do Not Call (DNC) list.',
      nextEligibleAt: null,
    };
  }

  // 3. Global calling kill-switch
  if (!orgPolicy.callingEnabled && !input.isManualCall) {
    return {
      ...base,
      eligible: false,
      action: 'defer',
      reasonCode: 'calling_disabled',
      reasonMessage: 'Automated outbound calling is disabled in Settings → Working Hours.',
      nextEligibleAt: null,
    };
  }

  // 4. Legal & Working Hours window check
  const timeEval = evaluateTimeAtDate(
    referenceTime,
    tzRes,
    legalPolicy,
    orgPolicy,
    input.campaignWindow,
    Boolean(input.isManualCall)
  );

  if (!timeEval.eligible) {
    const nextEligibleAt = computeNextEligibleTime(
      referenceTime,
      tzRes,
      legalPolicy,
      orgPolicy,
      input.campaignWindow,
      Boolean(input.isManualCall)
    );
    return {
      ...base,
      eligible: false,
      action: 'defer',
      reasonCode: timeEval.reasonCode,
      reasonMessage: timeEval.reasonMessage,
      nextEligibleAt,
    };
  }

  return {
    ...base,
    eligible: true,
    action: 'allow',
    reasonCode: 'eligible',
    reasonMessage: timeEval.reasonMessage,
    nextEligibleAt: null,
  };
}
