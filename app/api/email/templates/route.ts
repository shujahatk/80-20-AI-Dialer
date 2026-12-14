import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  EmailTemplatesService,
  SUPPORTED_TEMPLATE_VARIABLES,
  renderTemplateWithVariables,
} from '@/services/email/email-templates.service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator', 'agent', 'viewer'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const sp = request.nextUrl.searchParams;
    const activeOnly = sp.get('activeOnly') === 'true';
    const category = sp.get('category') || undefined;

    const db = createAdminClient();
    const service = new EmailTemplatesService(db);
    const templates = await service.list(auth.organizationId, { activeOnly, category });

    return NextResponse.json(
      {
        success: true,
        data: templates,
        variables: SUPPORTED_TEMPLATE_VARIABLES,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    console.error('[API /api/email/templates GET] Error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load templates.' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const body = (await request.json().catch(() => null)) as Record<string, any> | null;
    if (!body) {
      return NextResponse.json({ success: false, error: 'Invalid JSON payload.' }, { status: 400 });
    }

    // Optional preview mode without saving
    if (body.action === 'preview') {
      const rendered = renderTemplateWithVariables(
        String(body.subject || ''),
        String(body.bodyText || body.body || ''),
        {
          firstName: body.lead?.firstName ?? body.lead?.first_name,
          lastName: body.lead?.lastName ?? body.lead?.last_name,
          fullName: body.lead?.fullName ?? body.lead?.name,
          companyName: body.lead?.companyName ?? body.lead?.company,
          email: body.lead?.email,
          phone: body.lead?.phone,
          senderName: body.senderName || 'RM GROUP',
        },
        body.signature
      );
      return NextResponse.json({ success: true, data: rendered });
    }

    const db = createAdminClient();
    const service = new EmailTemplatesService(db);
    const created = await service.create(auth.organizationId, {
      name: String(body.name || ''),
      description: String(body.description || ''),
      category: String(body.category || 'general'),
      subject: String(body.subject || ''),
      bodyText: String(body.bodyText ?? body.body_text ?? body.body ?? ''),
      isDefault: Boolean(body.isDefault ?? body.is_default),
      isActive: body.isActive !== false && body.is_active !== false,
      campaignId: body.campaignId || null,
      createdBy: auth.user.id,
    });

    return NextResponse.json({ success: true, data: created }, { status: 201 });
  } catch (err: unknown) {
    console.error('[API /api/email/templates POST] Error:', err);
    const msg = err instanceof Error ? err.message : 'Could not create template.';
    const status = msg.includes('duplicate') || msg.includes('unique') ? 409 : msg.includes('required') ? 400 : 500;
    return NextResponse.json({ success: false, error: msg }, { status });
  }
}
