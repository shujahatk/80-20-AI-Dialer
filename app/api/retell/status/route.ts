import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { verifyRetellIntegration } from '@/services/retell/RetellHealthService';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/retell/status — Live read-only verification of Retell API auth,
 * attached agent configuration, and outbound phone number binding.
 * Never exposes API keys or secrets.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator', 'agent', 'viewer'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const status = await verifyRetellIntegration();
    return NextResponse.json(
      { success: true, data: status },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    console.error('[API /api/retell/status] Error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Could not verify Retell integration.',
      },
      { status: 500 }
    );
  }
}
