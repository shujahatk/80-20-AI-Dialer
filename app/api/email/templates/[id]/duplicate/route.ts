import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { EmailTemplatesService } from '@/services/email/email-templates.service';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const { id } = await context.params;
    const service = new EmailTemplatesService(createAdminClient());
    const copy = await service.duplicate(id, auth.organizationId, auth.user.id);
    return NextResponse.json({ success: true, data: copy }, { status: 201 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Could not duplicate template.';
    const status = msg.includes('not found') ? 404 : 500;
    return NextResponse.json({ success: false, error: msg }, { status });
  }
}
