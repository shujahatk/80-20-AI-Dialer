import { NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';

export async function requireEmailAdmin(): Promise<{ organizationId: string; userId: string } | NextResponse> {
  const auth = await authenticateRequest(undefined, { allowedRoles: ['admin', 'manager'] });
  if (!isAuthContext(auth)) {
    return auth;
  }
  return { organizationId: auth.organizationId, userId: auth.user.id };
}

export function isEmailAdmin(
  value: { organizationId: string; userId: string } | NextResponse
): value is { organizationId: string; userId: string } {
  return !(value instanceof NextResponse);
}
