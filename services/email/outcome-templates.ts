export type OutcomeTemplateKey = 'no_answer' | 'qualified' | 'rejected';

export interface OutcomeEmailTemplate {
  enabled: boolean;
  subject: string;
  body: string;
  signature?: string | null;
  attachments?: string[];
}

export type OutcomeEmailTemplates = Record<OutcomeTemplateKey, OutcomeEmailTemplate>;

export const DEFAULT_OUTCOME_EMAIL_TEMPLATES: OutcomeEmailTemplates = {
  no_answer: {
    enabled: false,
    subject: 'Sorry we missed you — {{company_name}}',
    body: [
      'Hi {{first_name}},',
      '',
      'We tried reaching you today regarding {{company_name}} and wanted to share a quick note so you have our details.',
      '',
      'If you would like to connect at a better time, simply reply to this email with a window that works for you.',
    ].join('\n'),
    signature: '',
    attachments: [],
  },
  qualified: {
    enabled: true,
    subject: 'Following up on our call — {{company_name}}',
    body: [
      'Hi {{first_name}},',
      '',
      'Thank you for speaking with us today about {{company_name}}.',
      '',
      'As discussed, we have noted your requirements ({{material_interest}}) and are preparing the next steps: {{next_steps}}.',
      '',
      'Please reply if you have any additional details or preferred timing.',
    ].join('\n'),
    signature: '',
    attachments: [],
  },
  rejected: {
    enabled: false,
    subject: 'Thank you for your time — {{company_name}}',
    body: [
      'Hi {{first_name}},',
      '',
      'Thank you for taking a moment to speak with us today. We completely understand that now is not the right time for {{company_name}}.',
      '',
      'We appreciate your time and wish you and your team continued success. Feel free to reach out if your priorities change in the future.',
    ].join('\n'),
    signature: '',
    attachments: [],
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
    return {
      enabled: override?.enabled !== undefined ? Boolean(override.enabled) : def.enabled,
      subject: override?.subject ? String(override.subject) : fallbackSubject,
      body: override?.body ? String(override.body) : fallbackBody,
      signature: override?.signature !== undefined ? override.signature : sig,
      attachments: Array.isArray(override?.attachments) ? override.attachments : atts,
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
  if (norm === 'QUALIFIED' || norm === 'MEETING_BOOKED' || norm === 'CONVERTED') return 'qualified';
  if (norm === 'NO_ANSWER' || norm === 'BUSY' || norm === 'UNREACHABLE' || norm === 'VOICEMAIL') return 'no_answer';
  if (norm === 'REJECTED' || norm === 'NOT_INTERESTED' || norm === 'UNQUALIFIED') return 'rejected';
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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderOutcomeEmailTemplate(
  template: OutcomeEmailTemplate,
  lead: TemplateLeadContext,
  fallbackSignature?: string | null
): { subject: string; textBody: string; htmlBody: string } {
  const firstName = (lead.firstName || '').trim() || (lead.fullName || '').trim().split(/\s+/)[0] || 'there';
  const lastName = (lead.lastName || '').trim() || (lead.fullName || '').trim().split(/\s+/).slice(1).join(' ') || '';
  const contactName = (lead.fullName || `${firstName} ${lastName}`).trim() || 'there';
  const companyName = (lead.companyName || '').trim() || 'your team';
  const city = (lead.city || '').trim();
  const state = (lead.state || '').trim();
  const location = [city, state].filter(Boolean).join(', ') || 'your area';
  const material = (lead.materialInterest || '').trim() || 'our commercial solutions';
  const volume = (lead.estimatedVolume || '').trim() || 'discussed requirements';
  const nextSteps = (lead.nextSteps || '').trim() || 'sharing details and scheduling a follow-up';

  const replaceVars = (input: string) =>
    input
      .replace(/\{\{\s*first_name\s*\}\}/gi, firstName)
      .replace(/\{\{\s*last_name\s*\}\}/gi, lastName)
      .replace(/\{\{\s*contact_name\s*\}\}/gi, contactName)
      .replace(/\{\{\s*name\s*\}\}/gi, contactName)
      .replace(/\{\{\s*title\s*\}\}/gi, (lead.title || '').trim())
      .replace(/\{\{\s*job_title\s*\}\}/gi, (lead.title || '').trim())
      .replace(/\{\{\s*company_name\s*\}\}/gi, companyName)
      .replace(/\{\{\s*company\s*\}\}/gi, companyName)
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

  const subject = replaceVars(template.subject).trim();
  const bodyCore = replaceVars(template.body).trim();
  const sig = (template.signature ?? fallbackSignature ?? '').trim();
  const textBody = sig ? `${bodyCore}\n\n${replaceVars(sig)}` : bodyCore;

  const htmlBody = textBody
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br />')}</p>`)
    .join('\n');

  return { subject, textBody, htmlBody };
}
