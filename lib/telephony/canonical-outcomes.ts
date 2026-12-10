/**
 * RM AI DIALER — SINGLE CANONICAL CALL OUTCOME MODEL (Section 2.2)
 * Replaces all 17+ fragmented outcome variants with 10 human-readable canonical outcomes.
 */

import type { BadgeTone } from '@/lib/ui/status';

export type CanonicalOutcomeCode =
  | 'interested'
  | 'callback'
  | 'not_interested'
  | 'wrong_contact'
  | 'hung_up'
  | 'no_answer'
  | 'voicemail'
  | 'busy'
  | 'failed'
  | 'do_not_call';

export interface CanonicalOutcomeMeta {
  code: CanonicalOutcomeCode;
  label: string;
  shortLabel: string;
  answeredByHuman: boolean;
  triggersNoAnswerEmail: boolean;
  triggersPickupNotification: boolean;
  isHot: boolean;
  tone: BadgeTone;
}

export const CANONICAL_OUTCOMES: Record<CanonicalOutcomeCode, CanonicalOutcomeMeta> = {
  interested: {
    code: 'interested',
    label: 'Interested: has material',
    shortLabel: 'Interested',
    answeredByHuman: true,
    triggersNoAnswerEmail: false,
    triggersPickupNotification: true,
    isHot: true,
    tone: 'success',
  },
  callback: {
    code: 'callback',
    label: 'Callback requested',
    shortLabel: 'Callback requested',
    answeredByHuman: true,
    triggersNoAnswerEmail: false,
    triggersPickupNotification: true,
    isHot: true,
    tone: 'warning',
  },
  not_interested: {
    code: 'not_interested',
    label: 'Not interested / no material',
    shortLabel: 'Not interested',
    answeredByHuman: true,
    triggersNoAnswerEmail: false,
    triggersPickupNotification: true,
    isHot: false,
    tone: 'neutral',
  },
  wrong_contact: {
    code: 'wrong_contact',
    label: 'Wrong person / referred',
    shortLabel: 'Wrong contact',
    answeredByHuman: true,
    triggersNoAnswerEmail: false,
    triggersPickupNotification: true,
    isHot: false,
    tone: 'info',
  },
  hung_up: {
    code: 'hung_up',
    label: 'Hung up early',
    shortLabel: 'Hung up early',
    answeredByHuman: true,
    triggersNoAnswerEmail: false,
    triggersPickupNotification: true,
    isHot: false,
    tone: 'neutral',
  },
  no_answer: {
    code: 'no_answer',
    label: 'No answer',
    shortLabel: 'No answer',
    answeredByHuman: false,
    triggersNoAnswerEmail: true,
    triggersPickupNotification: false,
    isHot: false,
    tone: 'neutral',
  },
  voicemail: {
    code: 'voicemail',
    label: 'Voicemail',
    shortLabel: 'Voicemail',
    answeredByHuman: false,
    triggersNoAnswerEmail: true,
    triggersPickupNotification: false,
    isHot: false,
    tone: 'neutral',
  },
  busy: {
    code: 'busy',
    label: 'Busy',
    shortLabel: 'Busy',
    answeredByHuman: false,
    triggersNoAnswerEmail: true,
    triggersPickupNotification: false,
    isHot: false,
    tone: 'warning',
  },
  failed: {
    code: 'failed',
    label: 'Call failed (technical)',
    shortLabel: 'Call failed',
    answeredByHuman: false,
    triggersNoAnswerEmail: false,
    triggersPickupNotification: false,
    isHot: false,
    tone: 'error',
  },
  do_not_call: {
    code: 'do_not_call',
    label: 'Asked not to be called',
    shortLabel: 'Do not call',
    answeredByHuman: true,
    triggersNoAnswerEmail: false,
    triggersPickupNotification: true,
    isHot: false,
    tone: 'error',
  },
};

export const CANONICAL_OUTCOME_LIST: CanonicalOutcomeMeta[] = [
  CANONICAL_OUTCOMES.interested,
  CANONICAL_OUTCOMES.callback,
  CANONICAL_OUTCOMES.not_interested,
  CANONICAL_OUTCOMES.wrong_contact,
  CANONICAL_OUTCOMES.hung_up,
  CANONICAL_OUTCOMES.no_answer,
  CANONICAL_OUTCOMES.voicemail,
  CANONICAL_OUTCOMES.busy,
  CANONICAL_OUTCOMES.failed,
  CANONICAL_OUTCOMES.do_not_call,
];

/**
 * Maps any raw legacy outcome, status, or disconnection reason into one of the 10 canonical codes.
 */
export function toCanonicalOutcome(input: {
  canonicalOutcome?: string | null;
  outcome?: string | null;
  status?: string | null;
  disconnectionReason?: string | null;
  durationSeconds?: number | null;
}): CanonicalOutcomeCode {
  if (input.canonicalOutcome && input.canonicalOutcome in CANONICAL_OUTCOMES) {
    return input.canonicalOutcome as CanonicalOutcomeCode;
  }

  const raw = String(input.outcome || '').trim().toUpperCase();
  const status = String(input.status || '').trim().toLowerCase();
  const reason = String(input.disconnectionReason || '').trim().toLowerCase();
  const dur = Number(input.durationSeconds ?? 0);

  if (['DO_NOT_CALL', 'DNC', 'OPT_OUT'].includes(raw)) return 'do_not_call';
  if (
    ['QUALIFIED', 'INTERESTED', 'TECHNICAL_EVALUATION', 'COMMERCIAL_DISCUSSION', 'QUALIFIED_FOLLOWUP', 'BOOKED_MEETING', 'APPOINTMENT'].includes(
      raw
    )
  ) {
    return 'interested';
  }
  if (
    [
      'CALLBACK_REQUESTED',
      'CALLBACK_SCHEDULED',
      'CALLBACK',
      'FOLLOW_UP_REQUIRED',
      'FOLLOW_UP',
      'FOLLOWUP',
      'DECISION_MAKER_FOLLOW_UP_ACCEPTED',
    ].includes(raw)
  ) {
    return 'callback';
  }
  if (['WRONG_CONTACT', 'WRONG_PERSON', 'REFERRED', 'REFERRED_TO_ANOTHER_CONTACT'].includes(raw)) {
    return 'wrong_contact';
  }
  if (['NOT_INTERESTED', 'NOT_QUALIFIED', 'UNQUALIFIED', 'REJECTED'].includes(raw)) {
    return 'not_interested';
  }
  if (['ANSWERED_INCOMPLETE', 'HUNG_UP_EARLY', 'HUNG_UP'].includes(raw)) {
    return 'hung_up';
  }
  if (['VOICEMAIL', 'VOICEMAIL_DROPPED', 'VOICEMAIL_REACHED'].includes(raw) || reason.includes('voicemail') || reason.includes('machine')) {
    return 'voicemail';
  }
  if (['BUSY', 'DIAL_BUSY'].includes(raw) || status === 'busy' || reason.includes('busy')) {
    return 'busy';
  }
  if (['NO_ANSWER', 'DIAL_NO_ANSWER'].includes(raw) || status === 'no_answer' || reason.includes('no_answer')) {
    return 'no_answer';
  }
  if (['FAILED', 'FAILED_CALL', 'INVALID_NUMBER', 'TEMPORARY_FAILURE'].includes(raw) || status === 'failed' || reason.includes('fail') || reason.includes('error') || reason.includes('invalid')) {
    return 'failed';
  }
  if (['NEEDS_REVIEW', 'NEEDS-REVIEW', 'COMPLETED', 'CONNECTED', 'ANSWERED'].includes(raw)) {
    return dur >= 15 ? 'callback' : 'hung_up';
  }

  if (dur > 0) return 'hung_up';
  return 'no_answer';
}

export function getCanonicalOutcomeMeta(codeOrRaw: string | null | undefined, fallbackInput?: {
  status?: string | null;
  disconnectionReason?: string | null;
  durationSeconds?: number | null;
}): CanonicalOutcomeMeta {
  const code = toCanonicalOutcome({
    outcome: codeOrRaw,
    status: fallbackInput?.status,
    disconnectionReason: fallbackInput?.disconnectionReason,
    durationSeconds: fallbackInput?.durationSeconds,
  });
  return CANONICAL_OUTCOMES[code];
}

/**
 * Strips vendor / service-class prefixes from error messages shown to end users (Section 6 & B6).
 */
export function sanitizeUserError(raw: string | null | undefined): string {
  if (!raw) return '';
  let msg = String(raw).trim();
  // Strip bracketed internal class prefixes like [RetellCallService], [RetellClient], [CallsService]
  msg = msg.replace(/^\[[A-Za-z0-9_:\-\s]+\]\s*/g, '');
  // Replace raw vendor names / jargon in user-facing error text
  msg = msg
    .replace(/\bRetell(?:\s+AI)?\b/gi, 'calling service')
    .replace(/\bTwilio\b/gi, 'phone line')
    .replace(/\bResend\b/gi, 'email service')
    .replace(/\bClaude(?:\s+Sonnet)?\b/gi, 'AI analysis')
    .replace(/\bAnthropic\b/gi, 'AI analysis')
    .replace(/\bSupabase\b/gi, 'database')
    .replace(/\bMetadata must include organizationId and leadId[^\n]*/i, "Call couldn't start because the contact record wasn't linked yet. Please try again.")
    .replace(/\bdial_no_answer\b/gi, 'No answer')
    .replace(/\bdial_busy\b/gi, 'Busy')
    .replace(/\bdial_failed\b/gi, 'Call failed')
    .replace(/\buser_hangup\b/gi, 'Prospect ended call')
    .replace(/\bagent_hangup\b/gi, 'Agent ended call')
    .replace(/\bvoicemail_reached\b/gi, 'Voicemail');
  return msg;
}
