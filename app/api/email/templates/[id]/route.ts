import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { EmailTemplatesService } from '@/services/email/email-templates.service';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator', 'agent', 'viewer'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const { id } = await context.params;
    const service = new EmailTemplatesService(createAdminClient());
    const tpl = await service.getById(id, auth.organizationId);
    if (!tpl) {
      return NextResponse.json({ success: false, error: 'Template not found.' }, { status: 404 });
    }
    return NextResponse.json({ success: true, data: tpl });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load template.' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const { id } = await context.params;
    const body = (await request.json().catch(() => null)) as Record<string, any> | null;
    if (!body) {
      return NextResponse.json({ success: false, error: 'Invalid JSON payload.' }, { status: 400 });
    }

    const service = new EmailTemplatesService(createAdminClient());
    const updated = await service.update(id, auth.organizationId, {
      name: body.name,
      description: body.description,
      category: body.category,
      subject: body.subject,
      bodyText: body.bodyText ?? body.body_text ?? body.body,
      isDefault: body.isDefault ?? body.is_default,
      isActive: body.isActive ?? body.is_active,
    });

    return NextResponse.json({ success: true, data: updated });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Could not update template.' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const { id } = await context.params;
    const service = new EmailTemplatesService(createAdminClient());
    await service.delete(id, auth.organizationId);
    return NextResponse.json({ success: true, message: 'Template deleted.' });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Could not delete template.';
    const status = msg.includes('in use') ? 409 : msg.includes('not found') ? 404 : 500;
    return NextResponse.json({ success: false, error: msg }, { status });
  }
}
