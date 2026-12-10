import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { NotificationsService } from '@/services/notifications/notifications.service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const supabase = await createServerClient(req);
    const service = new NotificationsService(supabase);
    const limit = Math.min(Math.max(parseInt(req.nextUrl.searchParams.get('limit') || '30', 10) || 30, 1), 100);
    const result = await service.list(auth.organizationId, limit);

    return NextResponse.json(
      {
        success: true,
        data: result.notifications,
        unreadCount: result.unreadCount,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load notifications' },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!isAuthContext(auth)) return auth;

    const body = await req.json().catch(() => ({}));
    const supabase = await createServerClient(req);
    const service = new NotificationsService(supabase);

    await service.markRead(auth.organizationId, body.markAllRead ? undefined : body.id);
    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to update notifications' },
      { status: 500 }
    );
  }
}
