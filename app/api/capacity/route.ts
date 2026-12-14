import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  CallConcurrencyLockManager,
  getLiveCapacitySnapshot,
} from '@/services/telephony/capacity.service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

/**
 * GET /api/capacity
 * Returns live Retell simultaneous call capacity, active/ringing/connected/queued breakdown,
 * per-campaign shared concurrency allocation, and Dashboard capacity metrics.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator', 'agent', 'viewer'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const { searchParams } = new URL(request.url);
    const forceRefreshRetell = searchParams.get('refresh') === '1' || searchParams.get('fresh') === 'true';

    const db = createAdminClient();
    const snapshot = await getLiveCapacitySnapshot(db, auth.organizationId, {
      forceRefreshRetell,
    });

    return NextResponse.json(
      { success: true, data: snapshot },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (err: unknown) {
    console.error('[API /api/capacity GET] Error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to fetch live call capacity.',
      },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

/**
 * POST /api/capacity
 * Admin/Manager action to safely reclaim any stale concurrency locks and return refreshed capacity.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const db = createAdminClient();
    const lockManager = new CallConcurrencyLockManager(db);
    const reclaimed = await lockManager.reclaimStaleSlots(auth.organizationId);
    const snapshot = await getLiveCapacitySnapshot(db, auth.organizationId, {
      forceRefreshRetell: true,
    });

    return NextResponse.json(
      {
        success: true,
        reclaimed,
        data: snapshot,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (err: unknown) {
    console.error('[API /api/capacity POST] Error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to reclaim stale concurrency locks.',
      },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
