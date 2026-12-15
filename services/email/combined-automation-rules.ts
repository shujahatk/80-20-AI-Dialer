/**
 * Client-safe types, metadata, and defaults for Combined Calling + Email Automation Rules.
 * Contains zero Node.js / server-only imports so UI modals and server services can share them cleanly.
 */

export type AutomationOutcomeKey =
  | 'no_answer'
  | 'busy'
  | 'rejected'
  | 'failed'
  | 'answered_no_details'
  | 'no_useful_info'
  | 'qualified'
  | 'interested'
  | 'callback_requested'
  | 'not_interested'
  | 'do_not_call';

export type AutomationActionType = 'send_template' | 'none' | 'suppress';

export interface OutcomeAutomationRule {
  enabled: boolean;
  action: AutomationActionType;
  templateId?: string | null;
  subjectOverride?: string | null;
}

export type CampaignAutomationRules = Partial<Record<AutomationOutcomeKey, OutcomeAutomationRule>>;

export const AUTOMATION_OUTCOME_META: Array<{
  key: AutomationOutcomeKey;
  label: string;
  description: string;
  defaultAction: AutomationActionType;
  defaultEnabled: boolean;
}> = [
  {
    key: 'no_answer',
    label: 'No Answer / Voicemail',
    description: 'Call rang out or reached voicemail without human pickup.',
    defaultAction: 'send_template',
    defaultEnabled: true,
  },
  {
    key: 'busy',
    label: 'Busy',
    description: 'Recipient line was busy — send immediate follow-up email.',
    defaultAction: 'send_template',
    defaultEnabled: true,
  },
  {
    key: 'answered_no_details',
    label: 'Answered — No Details',
    description: 'Lead answered or disconnected before sharing sourcing details — send immediate follow-up email.',
    defaultAction: 'send_template',
    defaultEnabled: true,
  },
  {
    key: 'qualified',
    label: 'Qualified',
    description: 'Supplier confirmed relevant plastic stock or commercial opportunity (uses separate qualified-lead workflow).',
    defaultAction: 'none',
    defaultEnabled: false,
  },
  {
    key: 'interested',
    label: 'Interested',
    description: 'Contact expressed interest and requested more details.',
    defaultAction: 'send_template',
    defaultEnabled: false,
  },
  {
    key: 'callback_requested',
    label: 'Callback Requested',
    description: 'Contact asked to be called back at another time.',
    defaultAction: 'send_template',
    defaultEnabled: false,
  },
  {
    key: 'rejected',
    label: 'Rejected / Declined',
    description: 'Call was rejected or declined on the line — send immediate follow-up email.',
    defaultAction: 'send_template',
    defaultEnabled: true,
  },
  {
    key: 'failed',
    label: 'Temporary Call Failure',
    description: 'Call failed due to an eligible temporary telephony error — send immediate follow-up email.',
    defaultAction: 'send_template',
    defaultEnabled: true,
  },
  {
    key: 'not_interested',
    label: 'Not Interested',
    description: 'Contact explicitly stated no interest (never sends marketing email).',
    defaultAction: 'none',
    defaultEnabled: false,
  },
  {
    key: 'do_not_call',
    label: 'Do Not Call / Opt-Out',
    description: 'Contact requested no further contact (suppresses email immediately).',
    defaultAction: 'suppress',
    defaultEnabled: true,
  },
];

export const DEFAULT_COMBINED_AUTOMATION_RULES: Record<AutomationOutcomeKey, OutcomeAutomationRule> =
  AUTOMATION_OUTCOME_META.reduce(
    (acc, item) => {
      acc[item.key] = {
        enabled: item.defaultEnabled,
        action: item.defaultAction,
        templateId: null,
      };
      return acc;
    },
    {} as Record<AutomationOutcomeKey, OutcomeAutomationRule>
  );

export function mergeAutomationRules(
  custom?: Record<string, any> | null
): Record<AutomationOutcomeKey, OutcomeAutomationRule> {
  const merged: Record<AutomationOutcomeKey, OutcomeAutomationRule> = {
    ...DEFAULT_COMBINED_AUTOMATION_RULES,
  };
  if (custom && typeof custom === 'object') {
    // Backward compatibility: map legacy no_useful_info key into answered_no_details if answered_no_details wasn't set
    const normalizedCustom: Record<string, any> = { ...custom };
    if (normalizedCustom.no_useful_info && !normalizedCustom.answered_no_details) {
      normalizedCustom.answered_no_details = normalizedCustom.no_useful_info;
    }
    for (const key of Object.keys(DEFAULT_COMBINED_AUTOMATION_RULES) as AutomationOutcomeKey[]) {
      const override = normalizedCustom[key];
      if (override && typeof override === 'object') {
        merged[key] = {
          enabled: override.enabled !== undefined ? Boolean(override.enabled) : merged[key].enabled,
          action:
            override.action === 'send_template' || override.action === 'none' || override.action === 'suppress'
              ? override.action
              : merged[key].action,
          templateId: override.templateId || null,
          subjectOverride: override.subjectOverride || null,
        };
      }
    }
  }
  merged.do_not_call = { enabled: true, action: 'suppress', templateId: null };
  return merged;
}

export function normalizeOutcomeToAutomationKey(rawOutcome: string | null | undefined): AutomationOutcomeKey | null {
  const u = String(rawOutcome || '').trim().toUpperCase();
  if (!u) return null;
  if (u === 'DO_NOT_CALL' || u === 'DO_NOT_CONTACT' || u === 'DNC') return 'do_not_call';
  if (u === 'NOT_INTERESTED' || u === 'NOT_QUALIFIED') return 'not_interested';
  if (u === 'REJECTED' || u === 'CALL_REJECTED' || u === 'DIAL_REJECTED') return 'rejected';
  if (u === 'FAILED' || u === 'FAILED_CALL' || u === 'TEMPORARY_FAILURE' || u === 'TELEPHONY_FAILED' || u === 'DIAL_FAILED') return 'failed';
  if (u === 'NO_ANSWER' || u === 'DIAL_NO_ANSWER' || u === 'VOICEMAIL' || u === 'UNREACHABLE') return 'no_answer';
  if (u === 'BUSY' || u === 'DIAL_BUSY') return 'busy';
  if (
    u === 'ANSWERED_NO_DETAILS' ||
    u === 'DISCONNECTED_NO_DETAILS' ||
    u === 'ANSWERED_INCOMPLETE' ||
    u === 'HUNG_UP_EARLY' ||
    u === 'NEEDS_REVIEW' ||
    u === 'NO_USEFUL_INFO'
  ) {
    return 'answered_no_details';
  }
  if (u === 'QUALIFIED' || u === 'TECHNICAL_EVALUATION' || u === 'COMMERCIAL_DISCUSSION') return 'qualified';
  if (u === 'INTERESTED' || u === 'FOLLOW_UP_REQUIRED') return 'interested';
  if (u === 'CALLBACK_REQUESTED' || u === 'CALLBACK') return 'callback_requested';
  return null;
}
