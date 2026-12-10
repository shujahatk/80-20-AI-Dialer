import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { LeadsService, DuplicateLeadError } from '@/services/leads/leads.service';
import { ZodError } from 'zod';
import { sanitizeError } from '@/lib/errors';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { checkRateLimit, rateLimitExceededResponse } from '@/lib/security/rate-limit';
import { leadCreateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  'Pragma': 'no-cache',
  'Expires': '0',
};

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const supabase = await createServerClient(req);
    const service = new LeadsService(supabase);

    const { searchParams } = new URL(req.url);
    const search = searchParams.get('search')?.trim() || undefined;
    const rawStatus = searchParams.get('status')?.trim();
    const status = rawStatus && rawStatus.toLowerCase() !== 'all' ? rawStatus : undefined;
    const rawPriority = searchParams.get('priority')?.trim();
    const priority = rawPriority && rawPriority.toLowerCase() !== 'all' ? rawPriority : undefined;
    const isDncParam = searchParams.get('isDnc');
    const isDnc = isDncParam !== null ? isDncParam === 'true' : undefined;
    const country = searchParams.get('country') || undefined;
    const region = searchParams.get('region') || undefined;
    const rawSource = searchParams.get('source')?.trim();
    const source = rawSource && rawSource.toLowerCase() !== 'all' ? rawSource : undefined;
    const rawCampaignId = searchParams.get('campaignId')?.trim();
    const campaignId = rawCampaignId && rawCampaignId.toLowerCase() !== 'all' ? rawCampaignId : undefined;
    const isArchived = searchParams.get('isArchived') === 'true' ? true : undefined;
    const hasEmailParam = searchParams.get('hasEmail');
    const hasEmail = hasEmailParam === 'true' ? true : hasEmailParam === 'false' ? false : undefined;
    const neverCalled = searchParams.get('neverCalled') === 'true' ? true : undefined;
    const importBatchId = searchParams.get('importBatchId')?.trim() || undefined;
    const rawSortBy = searchParams.get('sortBy')?.trim();
    const sortBy = ['created_at', 'name', 'company', 'status', 'updated_at'].includes(rawSortBy || '')
      ? (rawSortBy as any)
      : undefined;
    const sortOrder = searchParams.get('sortOrder')?.toLowerCase() === 'asc' ? 'asc' : 'desc';
    const limit = searchParams.get('limit') ? parseInt(searchParams.get('limit')!, 10) : 25;
    const page = searchParams.get('page') ? parseInt(searchParams.get('page')!, 10) : 1;
    const offset = (page - 1) * limit;

    const result = await service.getLeads(auth.organizationId, {
      search,
      status,
      priority,
      isDnc,
      isArchived,
      campaignId,
      country,
      region,
      source,
      hasEmail,
      neverCalled,
      importBatchId,
      sortBy,
      sortOrder,
      limit,
      offset,
    });

    const totalPages = Math.ceil(result.totalCount / limit) || 1;

    return NextResponse.json({
      success: true,
      data: result.leads,
      pagination: {
        page,
        limit,
        totalCount: result.totalCount,
        totalPages,
      },
      totalCount: result.totalCount,
      metrics: result.metrics,
      userRole: auth.role,
      page,
      limit,
      totalPages,
    }, {
      headers: NO_CACHE_HEADERS,
    });
  } catch (error: unknown) {
    if (error instanceof DuplicateLeadError) {
      return NextResponse.json(
        {
          success: false,
          code: error.code,
          error: error.message,
          existingLead: error.existingLead,
        },
        { status: 409 }
      );
    }
    if (error instanceof ZodError) {
      const firstIssue = error.issues[0];
      return NextResponse.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          error: firstIssue ? `${firstIssue.path.join('.') || 'Input'}: ${firstIssue.message}` : 'Invalid lead input',
          issues: error.issues,
        },
        { status: 400 }
      );
    }
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}

export async function POST(req: NextRequest) {
  try {
    const rate = await checkRateLimit(req, { limit: 60, windowMs: 60 * 1000, prefix: 'leads_create' });
    if (!rate.allowed) return rateLimitExceededResponse(rate);

    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const body = await req.json();
    const validated = leadCreateSchema.parse(body);

    const supabase = await createServerClient(req);
    const service = new LeadsService(supabase);

    const createdLead = await service.createLead(validated, auth.organizationId, auth.user.id);

    return NextResponse.json(
      {
        success: true,
        data: createdLead,
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    if (error instanceof DuplicateLeadError) {
      return NextResponse.json(
        {
          success: false,
          code: error.code,
          error: error.message,
          existingLead: error.existingLead,
        },
        { status: 409 }
      );
    }
    if (error instanceof ZodError) {
      const firstIssue = error.issues[0];
      return NextResponse.json(
        {
          success: false,
          code: 'VALIDATION_ERROR',
          error: firstIssue ? `${firstIssue.path.join('.') || 'Input'}: ${firstIssue.message}` : 'Invalid lead input',
          issues: error.issues,
        },
        { status: 400 }
      );
    }
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
