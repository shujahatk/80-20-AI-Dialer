/**
 * RM AI DIALER - CALLING WINDOWS & TIMEZONE SAFETY ENGINE
 * Backward-compatible wrapper delegating cleanly to the centralized CallingEligibilityService.
 */

import {
  getLocalTimeParts,
  normalizeCallingDays,
  normalizeTimeHHMM,
} from './calling-eligibility';
import { isValidIanaTimezone } from './timezone';

export interface CallingWindowCheckOptions {
  campaignTimezone: string;
  leadTimezone?: string | null;
  callingDays?: number[]; // 1=Mon..7=Sun (0 normalized to 7)
  callingWindowStart?: string; // HH:MM (e.g. "09:00")
  callingWindowEnd?: string; // HH:MM (e.g. "17:00")
  referenceTime?: Date;
}

export interface CallingWindowResult {
  isWithinWindow: boolean;
  effectiveTimezone: string;
  localTime: string; // HH:MM
  localDay: number; // 1-7 (Mon-Sun)
  localDayName: string;
  reasonBlocked?: string;
  nextEligibleTime?: string;
}

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/**
 * Validates whether dialing is permissible right now under explicit timezone and schedule rules.
 */
export function isWithinCallingWindow(options: CallingWindowCheckOptions): CallingWindowResult {
  const {
    campaignTimezone,
    leadTimezone,
    callingDays = [1, 2, 3, 4, 5],
    callingWindowStart = '09:00',
    callingWindowEnd = '17:00',
    referenceTime = new Date(),
  } = options;

  const effectiveTimezone =
    leadTimezone && isValidIanaTimezone(leadTimezone)
      ? leadTimezone.trim()
      : campaignTimezone && isValidIanaTimezone(campaignTimezone)
        ? campaignTimezone.trim()
        : 'America/New_York';

  const start = normalizeTimeHHMM(callingWindowStart, '09:00');
  const end = normalizeTimeHHMM(callingWindowEnd, '17:00');
  const parts = getLocalTimeParts(effectiveTimezone, referenceTime);
  const normalizedCallingDays = normalizeCallingDays(callingDays, false);

  if (!normalizedCallingDays.includes(parts.localDay)) {
    return {
      isWithinWindow: false,
      effectiveTimezone,
      localTime: parts.localTime,
      localDay: parts.localDay,
      localDayName: parts.localDayName,
      reasonBlocked: `Today (${parts.localDayName}) is outside permitted calling days (${normalizedCallingDays.map((d) => DAY_NAMES[d - 1] || String(d)).join(', ')})`,
    };
  }

  // Unrestricted 24-hour window support ("00:00" to "23:59" or "24:00")
  if (start === '00:00' && (end === '23:59' || end === '24:00')) {
    return {
      isWithinWindow: true,
      effectiveTimezone,
      localTime: parts.localTime,
      localDay: parts.localDay,
      localDayName: parts.localDayName,
    };
  }

  if (parts.localTime < start) {
    return {
      isWithinWindow: false,
      effectiveTimezone,
      localTime: parts.localTime,
      localDay: parts.localDay,
      localDayName: parts.localDayName,
      reasonBlocked: `Before calling hours (local time is ${parts.localTime} in ${effectiveTimezone}; opens at ${start})`,
    };
  }

  if (parts.localTime >= end) {
    return {
      isWithinWindow: false,
      effectiveTimezone,
      localTime: parts.localTime,
      localDay: parts.localDay,
      localDayName: parts.localDayName,
      reasonBlocked: `After calling hours (local time is ${parts.localTime} in ${effectiveTimezone}; closed at ${end})`,
    };
  }

  return {
    isWithinWindow: true,
    effectiveTimezone,
    localTime: parts.localTime,
    localDay: parts.localDay,
    localDayName: parts.localDayName,
  };
}
