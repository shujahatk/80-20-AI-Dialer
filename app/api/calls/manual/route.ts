import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { CallsService } from '@/services/calls/calls.service';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { checkRateLimit, rateLimitExceededResponse } from '@/lib/security/rate-limit';
import { AppError } from '@/lib/errors';
import { sanitizeUserError } from '@/lib/telephony/canonical-outcomes';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/calls/manual — Permanent Manual Call History with search & filters
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateRequest(request);
    if (!isAuthContext(auth)) return auth;

    const supabase = await createServerClient(request);
    const callsService = new CallsService(supabase);

    const sp = request.nextUrl.searchParams;
    const limit = Math.min(Math.max(parseInt(sp.get('limit') || '50', 10) || 50, 1), 200);
    const page = Math.max(parseInt(sp.get('page') || '1', 10) || 1, 1);
    const offset = (page - 1) * limit;

    const result = await callsService.getHydratedCalls(auth.organizationId, {
      callType: 'manual_outbound',
      search: sp.get('search') || undefined,
      status: sp.get('status') || undefined,
      outcome: sp.get('outcome') || undefined,
      userId: sp.get('userId') || undefined,
      leadId: sp.get('leadId') || undefined,
      dateFrom: sp.get('dateFrom') || undefined,
      dateTo: sp.get('dateTo') || undefined,
      unlinkedOnly: sp.get('unlinkedOnly') === 'true',
      limit,
      offset,
    });

    return NextResponse.json(
      {
        success: true,
        data: result.calls,
        totalCount: result.totalCount,
        users: result.users,
        pagination: {
          page,
          limit,
          totalCount: result.totalCount,
          totalPages: Math.max(1, Math.ceil(result.totalCount / limit)),
        },
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      }
    );
  } catch (err: unknown) {
    console.error('[API /api/calls/manual GET] Error:', err);
    return NextResponse.json(
      { success: false, error: { message: err instanceof Error ? err.message : 'Failed to fetch manual call history' } },
      { status: 500 }
    );
  }
}

/**
 * POST /api/calls/manual — Initiate a genuine Manual Outbound Call via Retell/Twilio
 */
export async function POST(request: NextRequest) {
  try {
    const rate = await checkRateLimit(request, { limit: 30, windowMs: 60 * 1000, prefix: 'calls_manual_initiate' });
    if (!rate.allowed) return rateLimitExceededResponse(rate);

    const auth = await authenticateRequest(request, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const body = await request.json();
    const {
      phoneNumber,
      leadId,
      callerId,
      idempotencyKey,
      aiAgentId,
      recordCall,
      country,
      autoLinkLead,
    } = body;

    const supabase = await createServerClient(request);
    const callsService = new CallsService(supabase);

    const result = await callsService.initiateManualCall({
      phoneNumber,
      leadId: leadId || null,
      callerId: callerId || null,
      idempotencyKey: idempotencyKey || request.headers.get('x-idempotency-key') || null,
      aiAgentId,
      recordCall: recordCall !== false,
      country,
      autoLinkLead: autoLinkLead !== false,
      operatorId: auth.user.id,
      organizationId: auth.organizationId,
    });

    return NextResponse.json({ success: true, data: result }, { status: 201 });
  } catch (err: unknown) {
    const correlationId = `corr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const rawMessage = err instanceof Error ? err.message : 'Failed to initiate manual call';
    const message = sanitizeUserError(rawMessage) || 'Could not place the call right now.';
    const match = message.match(/Call ID:\s*([0-9a-f-]{36})/i);
    const activeCallId = match ? match[1] : undefined;

    const isActiveConflict =
      message.includes('active call is already in progress') ||
      message.includes('already has an active call in progress');

    const errorCode = isActiveConflict
      ? 'ACTIVE_CALL_EXISTS'
      : message.includes('Do Not Call')
        ? 'DNC_RESTRICTED'
        : message.includes('Calling-hours')
          ? 'OUTSIDE_CALLING_HOURS'
          : message.includes('Caller ID')
            ? 'UNAUTHORIZED_CALLER_ID'
            : message.toLowerCase().includes('invalid') || message.includes('required')
              ? 'INVALID_INPUT'
              : 'DISPATCH_FAILED';

    const statusCode = err instanceof AppError ? err.statusCode : isActiveConflict ? 409 : 500;

    return NextResponse.json(
      {
        success: false,
        error: {
          code: errorCode,
          message,
          activeCallId,
          canReconcile: Boolean(isActiveConflict && activeCallId),
          correlationId,
        },
      },
      { status: statusCode }
    );
  }
}
