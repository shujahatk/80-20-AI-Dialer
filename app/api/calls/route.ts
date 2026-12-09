import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { CallsService } from '@/services/calls/calls.service';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { checkRateLimit, rateLimitExceededResponse } from '@/lib/security/rate-limit';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateRequest(request);
    if (!isAuthContext(auth)) return auth;

    const supabase = await createServerClient(request);
    const callsService = new CallsService(supabase);

    const sp = request.nextUrl.searchParams;
    const limit = Math.min(Math.max(parseInt(sp.get('limit') || '50', 10) || 50, 1), 200);
    const page = Math.max(parseInt(sp.get('page') || '1', 10) || 1, 1);
    const offset = sp.get('offset') !== null ? Math.max(parseInt(sp.get('offset') || '0', 10) || 0, 0) : (page - 1) * limit;
    const leadId = sp.get('leadId') || sp.get('lead_id');
    const rawCallType = sp.get('callType') || sp.get('type') || 'all';
    const callType: 'manual_outbound' | 'campaign' | 'all' =
      rawCallType === 'manual' || rawCallType === 'manual_outbound'
        ? 'manual_outbound'
        : rawCallType === 'campaign'
          ? 'campaign'
          : 'all';

    if (leadId && !sp.get('callType') && !sp.get('search')) {
      const calls = await callsService.getCallsForLead(leadId, auth.organizationId, limit);
      return NextResponse.json({ success: true, data: calls });
    }

    const result = await callsService.getHydratedCalls(auth.organizationId, {
      callType,
      search: sp.get('search') || undefined,
      status: sp.get('status') || undefined,
      outcome: sp.get('outcome') || undefined,
      userId: sp.get('userId') || undefined,
      leadId: leadId || undefined,
      campaignId: sp.get('campaignId') || undefined,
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
    console.error('[API /api/calls GET] Error:', err);
    return NextResponse.json(
      { success: false, error: { message: err instanceof Error ? err.message : 'Failed to fetch calls' } },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const rate = await checkRateLimit(request, { limit: 30, windowMs: 60 * 1000, prefix: 'calls_initiate' });
    if (!rate.allowed) return rateLimitExceededResponse(rate);

    const auth = await authenticateRequest(request, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const body = await request.json();
    const {
      leadId,
      campaignId,
      aiAgentId,
      recordCall,
      phoneNumber,
      callerId,
      idempotencyKey,
      callType,
      country,
    } = body;

    const supabase = await createServerClient(request);
    const callsService = new CallsService(supabase);

    // Manual outbound dialpad calls (either explicit callType === 'manual_outbound' or no leadId + no campaignId)
    if (callType === 'manual_outbound' || (!campaignId && !leadId && phoneNumber)) {
      const result = await callsService.initiateManualCall({
        phoneNumber,
        leadId: leadId || null,
        callerId: callerId || null,
        idempotencyKey: idempotencyKey || request.headers.get('x-idempotency-key') || null,
        aiAgentId,
        recordCall: recordCall !== false,
        country,
        operatorId: auth.user.id,
        organizationId: auth.organizationId,
      });
      return NextResponse.json({ success: true, data: result });
    }

    if (!leadId) {
      return NextResponse.json(
        { success: false, error: { message: 'Either phoneNumber (for manual call) or leadId is required to initiate a call' } },
        { status: 400 }
      );
    }

    const result = await callsService.initiateCall({
      leadId,
      campaignId,
      aiAgentId,
      recordCall: recordCall !== false,
      phoneNumber,
      operatorId: auth.user.id,
      organizationId: auth.organizationId,
    });

    return NextResponse.json({ success: true, data: result });
  } catch (err: unknown) {
    const correlationId = `corr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let message = 'Failed to initiate call';
    if (err instanceof Error) {
      message = err.message;
    } else if (typeof err === 'object' && err !== null && 'message' in err) {
      message = String((err as any).message);
    } else if (typeof err === 'string') {
      message = err;
    }

    console.error(`[API /api/calls POST] [${correlationId}] Call dispatch error:`, err);

    const isActiveCallConflict =
      message.includes('already has an active call in progress') ||
      message.includes('active call is already in progress') ||
      message.includes('uq_call_sessions_active_lead');
    const isReconciliationPending = message.includes('temporarily unreachable') || message.includes('RECONCILIATION_PENDING');

    const match = message.match(/Call ID:\s*([0-9a-f-]{36})/i);
    const activeCallId = match ? match[1] : undefined;

    const errorCode = isActiveCallConflict
      ? 'ACTIVE_CALL_EXISTS'
      : isReconciliationPending
        ? 'RECONCILIATION_PENDING'
        : message.includes('Do Not Call')
          ? 'DNC_RESTRICTED'
          : message.includes('Calling-hours')
            ? 'OUTSIDE_CALLING_HOURS'
            : message.includes('Caller ID')
              ? 'UNAUTHORIZED_CALLER_ID'
              : message.includes('archived')
                ? 'LEAD_ARCHIVED'
                : message.toLowerCase().includes('invalid')
                  ? 'INVALID_PHONE'
                  : 'DISPATCH_FAILED';

    const statusCode =
      err instanceof AppError
        ? err.statusCode
        : isActiveCallConflict
          ? 409
          : message.includes('Do Not Call') ||
              message.includes('archived') ||
              message.includes('Calling-hours') ||
              message.includes('Caller ID') ||
              message.toLowerCase().includes('invalid')
            ? 400
            : isReconciliationPending
              ? 503
              : 500;

    return NextResponse.json(
      {
        success: false,
        error: {
          code: errorCode,
          message,
          activeCallId,
          canReconcile: Boolean(isActiveCallConflict && activeCallId),
          correlationId,
        },
      },
      { status: statusCode }
    );
  }
}
