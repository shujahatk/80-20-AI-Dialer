import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { CampaignsService } from '@/services/campaigns/campaigns.service';
import { sanitizeError } from '@/lib/errors';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { checkRateLimit, rateLimitExceededResponse } from '@/lib/security/rate-limit';
import { campaignBulkActionSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const rate = await checkRateLimit(req, { limit: 15, windowMs: 60 * 1000, prefix: 'campaigns_bulk' });
    if (!rate.allowed) return rateLimitExceededResponse(rate);

    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager'] });
    if (!isAuthContext(auth)) return auth;

    const body = await req.json();
    const validated = campaignBulkActionSchema.parse(body);

    const isPermanentDelete = validated.action === 'delete' && validated.permanent !== false;
    if (isPermanentDelete && auth.role !== 'admin') {
      return NextResponse.json(
        {
          success: false,
          error: 'Forbidden: Only administrators can permanently delete campaigns.',
        },
        { status: 403 }
      );
    }

    const supabase = await createServerClient(req);
    const service = new CampaignsService(supabase);

    const result = await service.bulkCampaignAction(
      {
        action: validated.action,
        campaignIds: validated.campaignIds,
        permanent: isPermanentDelete,
      },
      auth.organizationId,
      auth.user.id
    );

    if (result.summary.succeededCount === 0 && result.summary.blockedCount > 0) {
      return NextResponse.json(
        {
          success: false,
          error: result.blocked[0].reason || 'All selected campaigns were blocked from deletion.',
          data: result,
        },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      message:
        result.summary.blockedCount > 0
          ? `${result.summary.succeededCount} campaign(s) processed; ${result.summary.blockedCount} blocked.`
          : `Successfully processed ${result.summary.succeededCount} campaign(s).`,
      data: result,
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    const status = (error as any)?.statusCode || err.statusCode || 500;
    return NextResponse.json({ success: false, error: err.message }, { status });
  }
}
