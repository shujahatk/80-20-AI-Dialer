import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import {
  MaterialOpportunityScoringService,
  type OpportunityScoringWeights,
} from '@/services/intelligence/opportunity-scoring.service';
import { sanitizeError } from '@/lib/errors';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const supabase = await createServerClient(req);
    const svc = new MaterialOpportunityScoringService(supabase);
    const weights = await svc.getScoringWeights(auth.organizationId);
    return NextResponse.json({ success: true, data: { weights } });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin'] });
    if (!isAuthContext(auth)) return auth;

    const body = await req.json();
    const weights = body.weights as OpportunityScoringWeights;
    const supabase = await createServerClient(req);
    const svc = new MaterialOpportunityScoringService(supabase);
    const saved = await svc.saveScoringWeights(auth.organizationId, weights, auth.user.id);
    return NextResponse.json({ success: true, data: { weights: saved } });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
