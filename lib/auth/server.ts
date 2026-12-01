import { NextRequest, NextResponse } from 'next/server';
import { headers } from 'next/headers';
import { createHash } from 'crypto';
import { createServerClient } from '@/lib/supabase/server';
import { getClientEnv, isMockDevMode } from '@/lib/env';
import type { UserRole } from '@/lib/supabase/types';

interface CachedAuthValue {
  user: { id: string; email: string };
  organizationId: string;
  role: UserRole;
  expiresAt: number;
}

const AUTH_CACHE_TTL_MS = 30_000;
const authContextCache = new Map<string, CachedAuthValue>();

function extractAuthCacheKey(request?: NextRequest, authHeader?: string | null): string | null {
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length > 20) {
      return createHash('sha256').update(token).digest('hex');
    }
  }
  const cookieHeader = request?.cookies
    ?.getAll?.()
    .filter((c) => c.name.includes('auth-token'))
    .map((c) => `${c.name}=${c.value}`)
    .join(';');
  if (cookieHeader && cookieHeader.length > 20) {
    return createHash('sha256').update(cookieHeader).digest('hex');
  }
  return null;
}

function enforceAllowedRoles(role: UserRole, allowedRoles?: UserRole[]): NextResponse | null {
  if (!allowedRoles || allowedRoles.length === 0) return null;
  const effectiveAllowed = allowedRoles.flatMap((r) =>
    r === 'operator' ? ['operator', 'agent'] : r === 'agent' ? ['agent', 'operator'] : [r]
  );
  if (!effectiveAllowed.includes(role)) {
    return NextResponse.json(
      {
        success: false,
        error: `Forbidden: Operation requires one of [${allowedRoles.join(', ')}] permissions.`,
      },
      { status: 403 }
    );
  }
  return null;
}

export interface AuthContext {
  user: {
    id: string;
    email: string;
  };
  organizationId: string;
  role: UserRole;
  isDevMock: boolean;
}

export interface AuthOptions {
  allowedRoles?: UserRole[];
}

/**
 * Validates request authentication, retrieves verified organization membership,
 * and enforces role-based access control.
 */
export async function authenticateRequest(
  request?: NextRequest,
  options?: AuthOptions
): Promise<AuthContext | NextResponse> {
  const env = getClientEnv();
  const mockDevMode = isMockDevMode();

  let authHeader = request?.headers.get('authorization');
  if (!authHeader) {
    try {
      const headerStore = await headers();
      authHeader = headerStore.get('authorization');
    } catch {
      authHeader = null;
    }
  }

  // Fast-path: check short-lived token-hash cache to eliminate 3 cross-region RTTs on warm requests
  const cacheKey = !mockDevMode ? extractAuthCacheKey(request, authHeader) : null;
  if (cacheKey) {
    const cached = authContextCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      const roleError = enforceAllowedRoles(cached.role, options?.allowedRoles);
      if (roleError) return roleError;
      return {
        user: cached.user,
        organizationId: cached.organizationId,
        role: cached.role,
        isDevMock: false,
      };
    } else if (cached) {
      authContextCache.delete(cacheKey);
    }
  }

  const supabase = await createServerClient(request);
  let user: any = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const jwt = authHeader.slice(7).trim();
    const { data: jwtData, error: jwtError } = await supabase.auth.getUser(jwt);
    if (!jwtError && jwtData?.user) {
      user = jwtData.user;
    }
  }

  if (!user) {
    const {
      data: { user: cookieUser },
    } = await supabase.auth.getUser();
    user = cookieUser;
  }

  // 1. Check for authenticated user
  if (!user) {
    if (mockDevMode) {
      // In local dev mock mode, check if dev session cookie exists
      const devSession = request?.cookies.get('rm_session')?.value;
      if (devSession) {
        const mockOrgId = env.NEXT_PUBLIC_DEFAULT_ORG_ID;
        const mockRole: UserRole = 'admin';
        if (options?.allowedRoles && !options.allowedRoles.includes(mockRole)) {
          return NextResponse.json(
            { success: false, error: 'Forbidden: Insufficient privileges.' },
            { status: 403 }
          );
        }
        return {
          user: { id: 'usr_dev_operator', email: 'operator@rmlogistics.com' },
          organizationId: mockOrgId,
          role: mockRole,
          isDevMock: true,
        };
      }
    }

    return NextResponse.json(
      { success: false, error: 'Unauthorized: Authentication required.' },
      { status: 401 }
    );
  }

  // 2. Fetch Profile & Active Organization from Supabase in parallel (saves 1 RTT)
  const [profileRes, memberRes] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, email, display_name')
      .eq('id', user.id)
      .maybeSingle(),
    supabase
      .from('organization_memberships')
      .select('organization_id, role')
      .eq('user_id', user.id)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);

  const { data: profile, error: profileError } = profileRes;
  if (profileError || !profile) {
    return NextResponse.json(
      { success: false, error: 'Forbidden: User profile not found.' },
      { status: 403 }
    );
  }

  const { data: membership, error: memberError } = memberRes;
  if (memberError || !membership || !membership.organization_id) {
    return NextResponse.json(
      { success: false, error: 'Forbidden: User is not assigned to an organization.' },
      { status: 403 }
    );
  }

  const organizationId = membership.organization_id;
  const role: UserRole = (membership.role as UserRole) || 'agent';

  if (cacheKey) {
    if (authContextCache.size >= 500) {
      const oldestKey = authContextCache.keys().next().value;
      if (oldestKey) authContextCache.delete(oldestKey);
    }
    authContextCache.set(cacheKey, {
      user: { id: user.id, email: user.email || '' },
      organizationId,
      role,
      expiresAt: Date.now() + AUTH_CACHE_TTL_MS,
    });
  }

  // 3. Enforce Role-Based Access Control
  const roleError = enforceAllowedRoles(role, options?.allowedRoles);
  if (roleError) return roleError;

  return {
    user: { id: user.id, email: user.email || '' },
    organizationId,
    role,
    isDevMock: false,
  };
}

/**
 * Type guard for authenticateRequest return value
 */
export function isAuthContext(value: AuthContext | NextResponse): value is AuthContext {
  return !(value instanceof NextResponse);
}
