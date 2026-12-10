export type OutcomeTemplateKey = 'no_answer' | 'qualified' | 'rejected';

export const RM_GROUP_FOLLOWUP_TEMPLATE_VERSION = 'rm-group-sourcing-v1';
export const RM_GROUP_FOLLOWUP_SUBJECT = 'Material Sourcing Inquiry — RM Group';

export const RM_GROUP_FOLLOWUP_BODY = [
  'Dear {{first_name}},',
  '',
  'Greetings from RM Group (Raw Materials Recycling BVBA), Belgium.',
  '',
  'We are actively sourcing and purchasing container-load quantities of surplus, off-grade and post-industrial plastic materials worldwide, including:',
  '',
  '- **Plastic film rolls:** BOPP, CPP, PET, PETG, PE, PA, metallized and laminated films.',
  '- **Off-grade polymers, resins and regranulates:** PE, PP, PET, PA, POM and PVC.',
  '- **Other recyclable plastic materials:** Production waste, offcuts, rejected materials, excess inventory and surplus stock.',
  '',
  'We are interested in both regular material streams and one-off stock clearance opportunities.',
  '',
  'If you have any suitable materials available, we would be pleased to receive your latest stocklist, including available tonnage, packaging details, technical specifications (TDS), warehouse photos and your best EXW, FAS or FOB prices, where available.',
  '',
  'Should another department handle the sale of these materials, we would appreciate being directed to the appropriate contact.',
  '',
  'We welcome all suitable offers and look forward to establishing a reliable, mutually beneficial and long-term business relationship.',
  '',
  'Kind regards,',
  '',
  'RM Group',
].join('\n');

export interface OutcomeEmailTemplate {
  enabled: boolean;
  subject: string;
  body: string;
  signature?: string | null;
  attachments?: string[];
  templateVersion?: string;
}

export type OutcomeEmailTemplates = Record<OutcomeTemplateKey, OutcomeEmailTemplate>;

export interface RmFollowUpPolicy {
  allowVoicemail?: boolean;
  allowInvalidNumber?: boolean;
}

/**
 * Authoritative RM Group Automated Follow-Up Email Trigger Rule:
 * - TRIGGER ONLY for: NO_ANSWER, ANSWERED_INCOMPLETE, HUNG_UP_EARLY
 *   (and optionally VOICEMAIL / INVALID_NUMBER when explicitly enabled by policy).
 * - DO NOT SEND for: QUALIFIED, TECHNICAL_EVALUATION, COMMERCIAL_DISCUSSION,
 *   REJECTED, NOT_INTERESTED, NOT_QUALIFIED, DO_NOT_CALL, DO_NOT_CONTACT,
 *   CALLBACK_REQUESTED, BUSY.
 */
export function shouldTriggerRmGroupFollowUp(
  disposition?: string | null,
  policy: RmFollowUpPolicy = {}
): { allowed: boolean; reason: string } {
  const norm = (disposition || '').trim().toUpperCase();

  if (norm === 'NO_ANSWER' || norm === 'ANSWERED_INCOMPLETE' || norm === 'HUNG_UP_EARLY') {
    return { allowed: true, reason: `Eligible RM Group follow-up outcome: ${norm}` };
  }
  if (norm === 'VOICEMAIL') {
    return policy.allowVoicemail
      ? { allowed: true, reason: 'Eligible RM Group follow-up outcome: VOICEMAIL (enabled by policy)' }
      : { allowed: false, reason: 'VOICEMAIL follow-up email is disabled by policy.' };
  }
  if (norm === 'INVALID_NUMBER') {
    return policy.allowInvalidNumber
      ? { allowed: true, reason: 'Eligible RM Group follow-up outcome: INVALID_NUMBER (enabled by policy)' }
      : { allowed: false, reason: 'INVALID_NUMBER follow-up email is disabled by policy.' };
  }

  return {
    allowed: false,
    reason: `Outcome "${norm || 'UNKNOWN'}" is excluded from automatic RM Group generic follow-up email.`,
  };
}

export const DEFAULT_OUTCOME_EMAIL_TEMPLATES: OutcomeEmailTemplates = {
  no_answer: {
    enabled: true,
    subject: RM_GROUP_FOLLOWUP_SUBJECT,
    body: RM_GROUP_FOLLOWUP_BODY,
    signature: '',
    attachments: [],
    templateVersion: RM_GROUP_FOLLOWUP_TEMPLATE_VERSION,
  },
  qualified: {
    enabled: false,
    subject: 'Following up on our call — {{company}}',
    body: [
      'Hi {{first_name}},',
      '',
      'Thank you for speaking with us today about {{company}}.',
      '',
      'As discussed, we have noted your requirements ({{material_interest}}) and are preparing the next steps: {{next_steps}}.',
      '',
      'Please reply if you have any additional details or preferred timing.',
      '',
      'Kind regards,',
      '{{sender_name}}',
    ].join('\n'),
    signature: '',
    attachments: [],
    templateVersion: 'qualified-manual-v1',
  },
  rejected: {
    enabled: false,
    subject: 'Thank you for your time — {{company}}',
    body: [
      'Hi {{first_name}},',
      '',
      'Thank you for taking a moment to speak with us today. We completely understand that now is not the right time for {{company}}.',
      '',
      'We appreciate your time and wish you and your team continued success. Feel free to reach out if your priorities change in the future.',
      '',
      'Kind regards,',
      '{{sender_name}}',
    ].join('\n'),
    signature: '',
    attachments: [],
    templateVersion: 'rejected-manual-v1',
  },
};

export function mergeOutcomeTemplates(
  raw?: Partial<Record<OutcomeTemplateKey, Partial<OutcomeEmailTemplate>>> | null,
  legacy?: {
    emailSubject?: string | null;
    emailBody?: string | null;
    companySignature?: string | null;
    attachments?: string[] | null;
  }
): OutcomeEmailTemplates {
  const sig = legacy?.companySignature || '';
  const atts = Array.isArray(legacy?.attachments) ? legacy.attachments : [];

  const build = (key: OutcomeTemplateKey): OutcomeEmailTemplate => {
    const def = DEFAULT_OUTCOME_EMAIL_TEMPLATES[key];
    const override = raw?.[key];
    const fallbackSubject = key === 'qualified' && legacy?.emailSubject ? legacy.emailSubject : def.subject;
    const fallbackBody = key === 'qualified' && legacy?.emailBody ? legacy.emailBody : def.body;
    const legacyQualifiedEnabled = key === 'qualified' && Boolean(legacy?.emailSubject && legacy?.emailBody);
    return {
      enabled: override?.enabled !== undefined ? Boolean(override.enabled) : (legacyQualifiedEnabled || def.enabled),
      subject: override?.subject ? String(override.subject) : fallbackSubject,
      body: override?.body ? String(override.body) : fallbackBody,
      signature: override?.signature !== undefined ? override.signature : (key === 'no_answer' ? '' : sig),
      attachments: Array.isArray(override?.attachments) ? override.attachments : atts,
      templateVersion: override?.templateVersion || def.templateVersion,
    };
  };

  return {
    no_answer: build('no_answer'),
    qualified: build('qualified'),
    rejected: build('rejected'),
  };
}

export function resolveOutcomeTemplateKey(disposition?: string | null): OutcomeTemplateKey | null {
  const norm = (disposition || '').trim().toUpperCase();
  if (
    norm === 'NO_ANSWER' ||
    norm === 'BUSY' ||
    norm === 'ANSWERED_INCOMPLETE' ||
    norm === 'HUNG_UP_EARLY' ||
    norm === 'HUNG_UP' ||
    norm === 'VOICEMAIL' ||
    norm === 'INVALID_NUMBER'
  ) {
    return 'no_answer';
  }
  if (
    norm === 'QUALIFIED' ||
    norm === 'INTERESTED' ||
    norm === 'TECHNICAL_EVALUATION' ||
    norm === 'COMMERCIAL_DISCUSSION' ||
    norm === 'MEETING_BOOKED' ||
    norm === 'CONVERTED'
  ) {
    return 'qualified';
  }
  if (norm === 'REJECTED' || norm === 'NOT_INTERESTED' || norm === 'NOT_QUALIFIED' || norm === 'UNQUALIFIED') {
    return 'rejected';
  }
  return null;
}

export interface TemplateLeadContext {
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
  title?: string | null;
  companyName?: string | null;
  website?: string | null;
  city?: string | null;
  state?: string | null;
  email?: string | null;
  materialInterest?: string | null;
  estimatedVolume?: string | null;
  nextSteps?: string | null;
}

const INVALID_FIRST_NAMES = new Set([
  '',
  'unnamed',
  'unknown',
  'direct',
  'n/a',
  'na',
  'none',
  'null',
  'contact',
  'lead',
  'mr',
  'mr.',
  'mrs',
  'mrs.',
  'ms',
  'ms.',
  'miss',
  'dr',
  'dr.',
  'prof',
  'prof.',
  'sir',
  'madam',
  'info',
  'sales',
  'admin',
  'office',
  'support',
  'hello',
  'team',
  'purchasing',
  'procurement',
]);

export function resolveLeadFirstName(lead: TemplateLeadContext): string | null {
  const isUsable = (val: string) => {
    const clean = val.trim();
    const lower = clean.toLowerCase().replace(/\.$/, '');
    return clean.length > 1 && !INVALID_FIRST_NAMES.has(clean.toLowerCase()) && !INVALID_FIRST_NAMES.has(lower);
  };
  const explicit = (lead.firstName || '').trim();
  if (explicit && isUsable(explicit)) {
    return explicit;
  }
  const fromFull = (lead.fullName || '').trim().split(/\s+/)[0] || '';
  if (fromFull && isUsable(fromFull) && !fromFull.toLowerCase().startsWith('direct')) {
    return fromFull;
  }
  return null;
}

/**
 * Returns true if any unrendered merge placeholder (e.g. {{first_name}} or {{...}}) remains (B36).
 */
export function hasUnrenderedMergeTags(text?: string | null): boolean {
  if (!text) return false;
  return /\{\{[^}]*\}\}/.test(text);
}

export function validateRenderedEmail(subject: string, textBody: string): { valid: boolean; reason?: string } {
  if (!subject.trim()) return { valid: false, reason: 'Email subject is empty.' };
  if (hasUnrenderedMergeTags(subject)) {
    return { valid: false, reason: 'Email subject contains an unrendered merge field.' };
  }
  if (hasUnrenderedMergeTags(textBody)) {
    return { valid: false, reason: 'Email body contains an unrendered merge field.' };
  }
  if (/material_type,\s*volume/i.test(subject)) {
    return { valid: false, reason: 'Email subject contains placeholder variable names.' };
  }
  return { valid: true };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineMarkdownToHtml(text: string): string {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

function stripInlineMarkdown(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, '$1');
}

export function renderOutcomeEmailTemplate(
  template: OutcomeEmailTemplate,
  lead: TemplateLeadContext,
  fallbackSignature?: string | null
): { subject: string; textBody: string; htmlBody: string; templateVersion: string } {
  const resolvedFirstName = resolveLeadFirstName(lead);
  const firstName = resolvedFirstName || 'Sir or Madam';
  const lastName = (lead.lastName || '').trim() || (lead.fullName || '').trim().split(/\s+/).slice(1).join(' ') || '';
  const contactName = resolvedFirstName
    ? `${resolvedFirstName}${lastName ? ` ${lastName}` : ''}`.trim()
    : 'Sir or Madam';
  const companyName = (lead.companyName || '').trim() || 'your company';
  const senderName = (fallbackSignature || 'RM Group').trim() || 'RM Group';
  const city = (lead.city || '').trim();
  const state = (lead.state || '').trim();
  const location = [city, state].filter(Boolean).join(', ') || 'your area';
  const material = (lead.materialInterest || '').trim() || 'our commercial solutions';
  const volume = (lead.estimatedVolume || '').trim() || 'discussed requirements';
  const nextSteps = (lead.nextSteps || '').trim() || 'sharing details and scheduling a follow-up';

  const replaceVars = (input: string) => {
    let out = input;
    // If first name is missing or a title (Mr./Mrs./Info), ensure neutral greeting (B37)
    if (!resolvedFirstName) {
      out = out
        .replace(/Dear\s+\{\{\s*(?:lead_first_name|first_name)\s*\}\}\s*,/gi, 'Dear Sir or Madam,')
        .replace(/Hi\s+\{\{\s*(?:lead_first_name|first_name)\s*\}\}\s*,/gi, 'Hello,');
    }
    return out
      .replace(/\{\{\s*lead_first_name\s*\}\}/gi, firstName)
      .replace(/\{\{\s*first_name\s*\}\}/gi, firstName)
      .replace(/\{\{\s*last_name\s*\}\}/gi, lastName)
      .replace(/\{\{\s*contact_name\s*\}\}/gi, contactName)
      .replace(/\{\{\s*name\s*\}\}/gi, contactName)
      .replace(/\{\{\s*title\s*\}\}/gi, (lead.title || '').trim())
      .replace(/\{\{\s*job_title\s*\}\}/gi, (lead.title || '').trim())
      .replace(/\{\{\s*company_name\s*\}\}/gi, companyName)
      .replace(/\{\{\s*company\s*\}\}/gi, companyName)
      .replace(/\{\{\s*sender_name\s*\}\}/gi, senderName)
      .replace(/\{\{\s*website\s*\}\}/gi, (lead.website || '').trim())
      .replace(/\{\{\s*city\s*\}\}/gi, city)
      .replace(/\{\{\s*state\s*\}\}/gi, state)
      .replace(/\{\{\s*location\s*\}\}/gi, location)
      .replace(/\{\{\s*email\s*\}\}/gi, (lead.email || '').trim())
      .replace(/\{\{\s*material_interest\s*\}\}/gi, material)
      .replace(/\{\{\s*product_interest\s*\}\}/gi, material)
      .replace(/\{\{\s*estimated_volume\s*\}\}/gi, volume)
      .replace(/\{\{\s*volume\s*\}\}/gi, volume)
      .replace(/\{\{\s*next_steps\s*\}\}/gi, nextSteps);
  };

  const subject = replaceVars(template.subject).trim();
  const bodyWithVars = replaceVars(template.body).trim();
  const sig = (template.signature ?? fallbackSignature ?? '').trim();
  const rawCombined = sig && !bodyWithVars.endsWith(sig) ? `${bodyWithVars}\n\n${replaceVars(sig)}` : bodyWithVars;

  const textBody = stripInlineMarkdown(rawCombined);

  const htmlBlocks = rawCombined.split(/\n{2,}/).map((block) => {
    const lines = block.split('\n');
    const isBulletList = lines.every((l) => l.trim().startsWith('- '));
    if (isBulletList) {
      const items = lines
        .map((l) => `<li>${formatInlineMarkdownToHtml(l.trim().slice(2))}</li>`)
        .join('');
      return `<ul>${items}</ul>`;
    }
    return `<p>${lines.map((l) => formatInlineMarkdownToHtml(l)).join('<br />')}</p>`;
  });

  const htmlBody = htmlBlocks.join('\n');

  return {
    subject,
    textBody,
    htmlBody,
    templateVersion: template.templateVersion || RM_GROUP_FOLLOWUP_TEMPLATE_VERSION,
  };
}
