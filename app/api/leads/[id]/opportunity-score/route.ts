import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { isValidUuid } from '@/lib/validation/uuid';
import { MaterialOpportunityScoringService } from '@/services/intelligence/opportunity-scoring.service';
import { sanitizeError } from '@/lib/errors';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: 'Invalid lead ID.' }, { status: 400 });
    }

    const supabase = await createServerClient(req);
    const svc = new MaterialOpportunityScoringService(supabase);
    const [scoreData, weights] = await Promise.all([
      svc.getLeadScoreAndHistory(auth.organizationId, id),
      svc.getScoringWeights(auth.organizationId),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        current: scoreData.current,
        history: scoreData.history,
        weights,
      },
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: 'Invalid lead ID.' }, { status: 400 });
    }

    const supabase = await createServerClient(req);
    const svc = new MaterialOpportunityScoringService(supabase);
    const result = await svc.recalculateAndPersistForLead({
      organizationId: auth.organizationId,
      leadId: id,
      triggerSource: 'manual_recalculate',
    });

    return NextResponse.json({ success: true, data: result });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager'] });
    if (!isAuthContext(auth)) return auth;

    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: 'Invalid lead ID.' }, { status: 400 });
    }

    const body = await req.json();
    const supabase = await createServerClient(req);
    const svc = new MaterialOpportunityScoringService(supabase);
    const result = await svc.applyManualOverride({
      organizationId: auth.organizationId,
      leadId: id,
      newScore: Number(body.score),
      reason: String(body.reason || ''),
      actorId: auth.user.id,
    });

    return NextResponse.json({ success: true, data: result });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
