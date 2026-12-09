import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { CampaignIntelligenceService } from '@/services/intelligence/campaign-intelligence.service';
import { sanitizeError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const { searchParams } = new URL(req.url);
    const filters = {
      startDate: searchParams.get('startDate'),
      endDate: searchParams.get('endDate'),
      material: searchParams.get('material'),
      polymer: searchParams.get('polymer'),
      country: searchParams.get('country'),
      outcome: searchParams.get('outcome'),
      opportunityCategory: searchParams.get('opportunityCategory'),
      templateVersion: searchParams.get('templateVersion'),
      campaignId: searchParams.get('campaignId'),
    };

    const supabase = await createServerClient(req);
    const service = new CampaignIntelligenceService(supabase);
    const report = await service.getReport(auth.organizationId, filters);

    return NextResponse.json({
      success: true,
      data: report,
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
