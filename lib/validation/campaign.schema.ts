import { z } from 'zod';

export const campaignTypeSchema = z.enum(['calling', 'email', 'combined']);
export type CampaignType = z.infer<typeof campaignTypeSchema>;

export const campaignAutomationRuleSchema = z.object({
  enabled: z.boolean().optional(),
  action: z.enum(['send_template', 'suppress', 'none']).default('none'),
  templateId: z.string().optional().nullable(),
  templateKey: z.enum(['no_answer', 'qualified', 'rejected', 'answered_no_details']).optional().nullable(),
  subjectOverride: z.string().max(200).optional().nullable(),
});

export const campaignStatusSchema = z.enum([
  'draft',
  'ready',
  'paused',
  'archived',
  'scheduled',
  'running',
  'completed',
  'cancelled',
  'failed',
]);
export type CampaignStatusType = z.infer<typeof campaignStatusSchema>;

export const campaignCreateSchema = z.object({
  name: z.string().min(2, 'Campaign name must be at least 2 characters').max(150),
  description: z.string().max(500).optional().default(''),
  campaignType: campaignTypeSchema.optional().default('calling'),
  status: campaignStatusSchema.default('draft'),
  aiAgentId: z.string().optional().nullable(),
  emailTemplateId: z.string().optional().nullable(),
  emailSenderName: z.string().max(120).optional().nullable(),
  emailSenderAddress: z.string().max(254).optional().nullable(),
  emailReplyTo: z.string().max(254).optional().nullable(),
  automationRules: z.record(z.string(), campaignAutomationRuleSchema).optional().nullable(),
  timezone: z.string().default('UTC'),
  callingDays: z.array(z.number().int().min(0).max(7)).default([0, 1, 2, 3, 4, 5, 6]),
  startDate: z.string().optional().nullable(),
  endDate: z.string().optional().nullable(),
  scheduledAt: z.string().optional().nullable(),
  desiredOutcome: z.string().max(1000).optional().nullable(),
  callingWindowStart: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Format HH:MM (e.g. 09:00)')
    .default('00:00'),
  callingWindowEnd: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Format HH:MM (e.g. 17:00)')
    .default('23:59'),
  maxAttemptsPerLead: z.number().int().min(1).max(10).default(3),
  maxRetries: z.number().int().min(0).max(5).optional().default(2),
  autoRetryEnabled: z.boolean().optional().default(true),
  retryDelayMinutes: z.number().int().min(5).max(1440).default(60),
  concurrencyLimit: z.number().int().min(1).max(50).default(10),
  dailyAttemptLimit: z.number().int().min(1).max(10000).default(500),
  answeredNoDetailsEmailEnabled: z.boolean().optional().default(true),
  answeredNoDetailsTemplateId: z.string().optional().nullable(),
  answeredNoDetailsSubject: z.string().max(200).optional().nullable(),
  emailFollowupEnabled: z.boolean().default(false),
  emailSubject: z.string().optional().nullable(),
  emailBody: z.string().optional().nullable(),
  companySignature: z.string().optional().nullable(),
  attachments: z.array(z.string()).optional().default([]),
  qualificationCriteria: z.record(z.string(), z.any()).optional().nullable(),
  requiredCommercialInfo: z.array(z.string()).optional().default([]),
  emailInstructions: z.string().optional().nullable(),
  emailLawfulBasis: z.string().optional().nullable(),
  emailLawfulBasisNote: z.string().optional().nullable(),
  outcomeTemplates: z
    .record(
      z.enum(['no_answer', 'qualified', 'rejected']),
      z.object({
        enabled: z.boolean().default(false),
        subject: z.string().default(''),
        body: z.string().default(''),
        signature: z.string().optional().nullable(),
        attachments: z.array(z.string()).optional().default([]),
      })
    )
    .optional()
    .nullable(),
});

export type CampaignCreateInput = z.input<typeof campaignCreateSchema>;
export type CampaignCreateOutput = z.output<typeof campaignCreateSchema>;

export const campaignUpdateSchema = campaignCreateSchema.partial();
export type CampaignUpdateInput = z.input<typeof campaignUpdateSchema>;

export const campaignLeadEnrollSchema = z.object({
  leadIds: z.array(z.string().min(1)).min(1, 'At least one lead is required'),
});
export type CampaignLeadEnrollInput = z.infer<typeof campaignLeadEnrollSchema>;

export const campaignActionSchema = z.object({
  action: z.enum(['start', 'pause', 'resume', 'complete', 'cancel', 'schedule', 'archive', 'restore']),
  scheduledAt: z.string().optional().nullable(),
});
export type CampaignActionInput = z.infer<typeof campaignActionSchema>;

export const campaignBulkActionSchema = z.object({
  action: z.enum(['archive', 'restore', 'delete']),
  campaignIds: z.array(z.string().min(1)).min(1, 'At least one campaign is required'),
  permanent: z.boolean().optional().default(false),
});
export type CampaignBulkActionInput = z.infer<typeof campaignBulkActionSchema>;
