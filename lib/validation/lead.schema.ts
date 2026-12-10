import { z } from 'zod';

export const leadStatusSchema = z.enum([
  'NEW',
  'CONTACTED',
  'ENGAGED',
  'TECHNICAL_EVALUATION',
  'COMMERCIAL_DISCUSSION',
  'new',
  'queued',
  'in_progress',
  'contacted',
  'qualified',
  'converted',
  'unqualified',
  'dnc',
]);

export const leadPrioritySchema = z.enum(['urgent', 'high', 'medium', 'low']);

const optionalNormalizedEmailSchema = z.preprocess(
  (val) => {
    if (val === undefined || val === null) return null;
    const trimmed = String(val).trim().toLowerCase();
    return trimmed === '' ? null : trimmed;
  },
  z.string().email('Invalid email address').max(254).nullable()
);

const stringArrayOrCsvSchema = z.preprocess((val) => {
  if (val === undefined || val === null || val === '') return [];
  if (Array.isArray(val)) {
    return val.map((v) => String(v).trim()).filter(Boolean);
  }
  return String(val)
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}, z.array(z.string().max(100)).default([]));

export const leadCreateSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required').max(100),
  lastName: z.string().trim().max(100).default(''),
  companyName: z.string().trim().min(1, 'Company name is required').max(150),
  jobTitle: z.string().trim().max(150).optional().default(''),
  phone: z.string().trim().min(7, 'Invalid phone number'),
  phoneE164: z
    .string()
    .regex(/^\+[1-9]\d{6,14}$/, 'Phone must be in standard E.164 format (+1XXXXXXXXXX)')
    .optional(),
  email: optionalNormalizedEmailSchema.optional(),
  website: z.string().trim().max(300).optional().nullable().default(''),
  country: z.string().trim().max(100).default('United States'),
  region: z.string().trim().max(100).default(''),
  city: z.string().trim().max(100).default(''),
  state: z.string().trim().max(100).optional().default(''),
  timezone: z.string().trim().max(80).default('America/New_York'),
  source: z.string().trim().max(80).default('manual_entry'),
  materialCategories: stringArrayOrCsvSchema.optional(),
  polymerTypes: stringArrayOrCsvSchema.optional(),
  status: leadStatusSchema.default('new'),
  priority: leadPrioritySchema.default('medium'),
  isDnc: z.boolean().default(false),
  dncReason: z.string().optional().nullable(),
  customFields: z.record(z.string(), z.unknown()).default({}),
  tags: z.array(z.string()).default([]),
  note: z.string().optional().nullable(),
  initialNote: z.string().optional().nullable(),
});

export type LeadCreateInput = z.input<typeof leadCreateSchema>;

export const leadUpdateSchema = leadCreateSchema
  .extend({
    is_dnc: z.boolean().optional(),
    do_not_call: z.boolean().optional(),
    pipelineStage: z.string().trim().max(80).optional().nullable(),
    qualification: z.string().trim().max(80).optional().nullable(),
    unsubscribed: z.boolean().optional(),
  })
  .partial();
export type LeadUpdateInput = z.input<typeof leadUpdateSchema>;

export const leadBulkFiltersSchema = z.object({
  search: z.string().optional(),
  status: z.string().optional(),
  isDnc: z.boolean().optional(),
  campaignId: z.string().optional(),
  isArchived: z.boolean().optional(),
});

export const leadBulkActionSchema = z.object({
  action: z.enum(['dnc', 'status', 'priority', 'archive', 'delete', 'permanent_delete', 'tag']),
  leadIds: z.array(z.string()).default([]),
  selectAllFiltered: z.boolean().optional(),
  filters: leadBulkFiltersSchema.optional(),
  status: leadStatusSchema.optional(),
  priority: leadPrioritySchema.optional(),
  dncReason: z.string().optional(),
  tagName: z.string().optional(),
}).refine(
  (val) => val.leadIds.length > 0 || val.selectAllFiltered === true,
  { message: 'At least one lead or selectAllFiltered is required' }
);
export type LeadBulkActionInput = z.infer<typeof leadBulkActionSchema>;

export const leadCsvColumnMappingSchema = z.object({
  fullNameField: z.string().optional(),
  firstNameField: z.string().optional(),
  lastNameField: z.string().optional(),
  companyField: z.string(),
  phoneField: z.string(),
  emailField: z.string().optional(),
  websiteField: z.string().optional(),
  titleField: z.string().optional(),
  cityField: z.string().optional(),
  stateField: z.string().optional(),
  timezoneField: z.string().optional(),
});

export type LeadCsvColumnMapping = z.infer<typeof leadCsvColumnMappingSchema>;
