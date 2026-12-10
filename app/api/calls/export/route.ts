import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { CallsService } from '@/services/calls/calls.service';
import { escapeCsvExportValue } from '@/lib/csv/sanitization';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { getCanonicalOutcomeMeta } from '@/lib/telephony/canonical-outcomes';
import { formatBrusselsDateTime } from '@/lib/telephony/timezone';

export const dynamic = 'force-dynamic';

/**
 * GET /api/calls/export — Exports Call History with all captured fields + UTF-8 BOM (Section 5.5)
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const supabase = await createServerClient(req);
    const service = new CallsService(supabase);
    const sp = req.nextUrl.searchParams;

    const rawType = sp.get('callType') || 'all';
    const callType = rawType === 'manual_outbound' || rawType === 'campaign' ? rawType : 'all';

    const { calls } = await service.getHydratedCalls(auth.organizationId, {
      callType,
      search: sp.get('search') || undefined,
      status: sp.get('status') || undefined,
      outcome: sp.get('outcome') || undefined,
      dateFrom: sp.get('dateFrom') || undefined,
      dateTo: sp.get('dateTo') || undefined,
      limit: 5000,
    });

    const headers = [
      'date_brussels',
      'type',
      'campaign',
      'lead_name',
      'company',
      'phone',
      'outcome',
      'answered_by_human',
      'duration_seconds',
      'ring_seconds',
      'spoke_to_name',
      'spoke_to_role',
      'materials',
      'volume_estimate',
      'location',
      'price',
      'incoterm',
      'confirmed_email',
      'callback_datetime',
      'summary',
      'next_action',
      'recording_url',
    ];

    const lines = [headers.join(',')];
    for (const c of calls) {
      const meta = getCanonicalOutcomeMeta((c as any).canonical_outcome || c.outcome, {
        status: c.status,
        disconnectionReason: c.disconnection_reason,
        durationSeconds: c.duration_seconds,
      });
      const ext = (c.extracted_data || {}) as Record<string, any>;
      const row = [
        formatBrusselsDateTime(c.started_at || c.created_at),
        c.call_type === 'manual_outbound' ? 'Manual' : 'Campaign',
        c.campaign_name || (c.call_type === 'manual_outbound' ? 'Manual' : ''),
        c.lead?.name || c.to_number || '',
        c.lead?.company || '',
        c.to_number || c.lead?.phone || '',
        meta.label,
        meta.answeredByHuman ? 'yes' : 'no',
        String(c.duration_seconds ?? 0),
        c.ringing_duration_seconds != null ? String(c.ringing_duration_seconds) : '',
        ext.contact_name || ext.spoke_to_name || '',
        ext.job_title || ext.spoke_to_role || '',
        [ext.material_or_product, ext.polymer, ext.material_grade].filter(Boolean).join(' · '),
        ext.estimated_volume || ext.volume_estimate || '',
        ext.location || ext.location_of_material || '',
        ext.price || ext.price_mentioned || '',
        ext.price_terms || ext.incoterm || '',
        ext.email || ext.confirmed_email || '',
        ext.callback_time || ext.callback_datetime || '',
        (c as any).summary || c.outcome_notes || ext.summary || '',
        ext.next_action || '',
        c.recording_url || '',
      ].map((v) => escapeCsvExportValue(v));
      lines.push(row.join(','));
    }

    return new NextResponse('\uFEFF' + lines.join('\r\n'), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="rm_calls_export_${new Date().toISOString().split('T')[0]}.csv"`,
      },
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Export failed' },
      { status: 500 }
    );
  }
}
