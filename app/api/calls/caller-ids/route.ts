import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { getAuthorizedCallerIds } from '@/lib/telephony/caller-ids';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!isAuthContext(auth)) return auth;

  const callerIds = getAuthorizedCallerIds();
  return NextResponse.json({
    success: true,
    data: {
      callerIds,
      defaultCallerId: callerIds[0]?.e164 || null,
    },
  });
}
