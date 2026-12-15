import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { CampaignsService } from '@/services/campaigns/campaigns.service';
import { EmailCampaignService } from '@/services/email/email-campaign.service';
import { campaignLeadEnrollSchema } from '@/lib/validation';
import { sanitizeError } from '@/lib/errors';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const { id } = await params;
    const supabase = await createServerClient(req);
    const service = new CampaignsService(supabase);
    const emailService = new EmailCampaignService(supabase as any);

    const { searchParams } = new URL(req.url);
    const state = searchParams.get('state') || undefined;
    const emailStatus = searchParams.get('emailStatus') || undefined;
    const search = searchParams.get('search') || undefined;
    const limit = Math.min(Math.max(searchParams.get('limit') ? parseInt(searchParams.get('limit')!, 10) : 50, 1), 200);
    const pageParam = searchParams.get('page') ? parseInt(searchParams.get('page')!, 10) : null;
    const offset =
      pageParam && pageParam >= 1
        ? (pageParam - 1) * limit
        : Math.max(searchParams.get('offset') ? parseInt(searchParams.get('offset')!, 10) : 0, 0);
    const page = Math.floor(offset / limit) + 1;

    const [result, emailDeliveryStats] = await Promise.all([
      service.getEnrolledLeads(id, { state, emailStatus, search, orgId: auth.organizationId, limit, offset }),
      emailService.getCampaignEmailDeliveryStats(id, auth.organizationId),
    ]);

    return NextResponse.json({
      success: true,
      data: result.memberships,
      totalCount: result.totalCount,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(result.totalCount / limit)),
      emailDeliveryStats,
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const { id } = await params;
    const supabase = await createServerClient(req);
    const service = new CampaignsService(supabase);

    const body = await req.json();
    const { leadIds } = campaignLeadEnrollSchema.parse(body);

    const result = await service.enrollLeads(id, leadIds, auth.organizationId, auth.user.id);

    return NextResponse.json({
      success: true,
      message: `Enrolled ${result.added} leads into campaign`,
      data: result,
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
