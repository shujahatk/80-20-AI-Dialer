import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { LeadsService } from '@/services/leads/leads.service';
import { escapeCsvExportValue } from '@/lib/csv/sanitization';
import { sanitizeError } from '@/lib/errors';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { checkRateLimit, rateLimitExceededResponse } from '@/lib/security/rate-limit';
import { getCanonicalOutcomeMeta } from '@/lib/telephony/canonical-outcomes';

export const dynamic = 'force-dynamic';

/**
 * GET /api/leads/export — Exports ALL filtered leads with all 38 commercial & captured call columns + UTF-8 BOM (Section 5.2)
 */
export async function GET(req: NextRequest) {
  try {
    const rate = await checkRateLimit(req, { limit: 15, windowMs: 60 * 1000, prefix: 'leads_export' });
    if (!rate.allowed) return rateLimitExceededResponse(rate);

    const auth = await authenticateRequest(req, { allowedRoles: ['admin', 'manager', 'operator'] });
    if (!isAuthContext(auth)) return auth;

    const supabase = await createServerClient(req);
    const service = new LeadsService(supabase);

    const { searchParams } = new URL(req.url);
    const search = searchParams.get('search')?.trim() || undefined;
    const rawStatus = searchParams.get('status')?.trim();
    const status = rawStatus && rawStatus.toLowerCase() !== 'all' ? rawStatus : undefined;
    const rawCampaignId = searchParams.get('campaignId')?.trim();
    const campaignId = rawCampaignId && rawCampaignId.toLowerCase() !== 'all' ? rawCampaignId : undefined;
    const isDncParam = searchParams.get('isDnc');
    const isDnc = isDncParam !== null ? isDncParam === 'true' : undefined;
    const idsParam = searchParams.get('ids')?.trim();
    const selectedIds = idsParam ? new Set(idsParam.split(',').map((s) => s.trim()).filter(Boolean)) : null;

    const { leads } = await service.getLeads(auth.organizationId, {
      search,
      status,
      campaignId,
      isDnc,
      limit: 5000,
    });

    const filteredLeads = selectedIds ? leads.filter((l) => selectedIds.has(l.id)) : leads;
    const leadIds = filteredLeads.map((l) => l.id);

    // Batch-fetch extra lead columns (captured_data, qualification, last_outcome, last_call_at, attempts_count, email_sent_at) + latest recording + email status
    const rawLeadMap = new Map<string, any>();
    const latestRecordingByLead = new Map<string, string>();
    const pickedUpByLead = new Map<string, boolean>();
    const latestEmailByLead = new Map<string, { sent_at: string | null; status: string | null }>();

    if (leadIds.length > 0) {
      const [rawLeadsRes, callsRes, emailsRes] = await Promise.all([
        supabase
          .from('leads')
          .select('id, first_name, last_name, country, timezone, qualification, attempts_count, last_call_at, last_outcome, captured_data, email_sent_at')
          .eq('organization_id', auth.organizationId)
          .in('id', leadIds),
        supabase
          .from('call_sessions')
          .select('id, lead_id, answered_by_human, canonical_outcome, extracted_data, summary, started_at, created_at')
          .eq('organization_id', auth.organizationId)
          .in('lead_id', leadIds)
          .order('created_at', { ascending: false }),
        supabase
          .from('email_messages')
          .select('lead_id, status, accepted_at, created_at')
          .eq('organization_id', auth.organizationId)
          .in('lead_id', leadIds)
          .order('created_at', { ascending: false }),
      ]);

      for (const rl of (rawLeadsRes.data || []) as any[]) rawLeadMap.set(rl.id, rl);

      const calls = (callsRes.data || []) as any[];
      const callIds = calls.map((c) => c.id);
      const recByCall = new Map<string, string>();
      if (callIds.length > 0) {
        const { data: recs } = await supabase
          .from('call_recordings')
          .select('call_session_id, external_url, storage_path')
          .in('call_session_id', callIds);
        for (const r of (recs || []) as any[]) {
          if (!recByCall.has(r.call_session_id)) {
            recByCall.set(r.call_session_id, r.external_url || r.storage_path || '');
          }
        }
      }

      for (const c of calls) {
        if (!c.lead_id) continue;
        if (c.answered_by_human) pickedUpByLead.set(c.lead_id, true);
        if (!latestRecordingByLead.has(c.lead_id) && recByCall.get(c.id)) {
          latestRecordingByLead.set(c.lead_id, recByCall.get(c.id)!);
        }
        // Fallback captured_data from latest call's extracted_data if lead.captured_data is empty
        const rl = rawLeadMap.get(c.lead_id);
        if (rl && (!rl.captured_data || Object.keys(rl.captured_data).length === 0) && c.extracted_data) {
          rl.captured_data = c.extracted_data;
        }
        if (rl && !rl.summary && c.summary) {
          rl.summary = c.summary;
        }
      }

      for (const m of (emailsRes.data || []) as any[]) {
        if (!m.lead_id || latestEmailByLead.has(m.lead_id)) continue;
        latestEmailByLead.set(m.lead_id, {
          sent_at: m.accepted_at || m.created_at || null,
          status: m.status || null,
        });
      }
    }

    const headers = [
      'first_name',
      'last_name',
      'title',
      'company',
      'phone',
      'email',
      'website',
      'city',
      'state',
      'country',
      'timezone',
      'status',
      'do_not_call',
      'campaign',
      'attempts',
      'last_call_at',
      'last_outcome',
      'picked_up_ever',
      'qualification',
      'spoke_to_name',
      'spoke_to_role',
      'is_decision_maker',
      'materials',
      'material_form',
      'volume_estimate',
      'volume_unit',
      'location_of_material',
      'price_mentioned',
      'currency',
      'incoterm',
      'will_send_stocklist',
      'confirmed_email',
      'callback_datetime',
      'summary',
      'next_action',
      'last_recording_url',
      'email_sent_at',
      'email_status',
    ];

    const csvLines = [headers.join(',')];

    for (const lead of filteredLeads) {
      const rl = rawLeadMap.get(lead.id) || {};
      const cap = (rl.captured_data || {}) as Record<string, any>;
      const nameParts = String(lead.name || '').trim().split(/\s+/);
      const firstName = lead.firstName || rl.first_name || nameParts[0] || '';
      const lastName = lead.lastName || rl.last_name || nameParts.slice(1).join(' ') || '';
      const outcomeMeta = rl.last_outcome || lead.lastOutcome
        ? getCanonicalOutcomeMeta(rl.last_outcome || lead.lastOutcome)
        : null;
      const emailInfo = latestEmailByLead.get(lead.id);

      const materialsVal = Array.isArray(cap.materials)
        ? cap.materials.join('; ')
        : [cap.material_or_product, cap.polymer, ...(lead.materialCategories || []), ...(lead.polymerTypes || [])]
          .filter(Boolean)
          .join('; ');

      const row = [
        firstName,
        lastName,
        lead.title || '',
        lead.company === '—' ? '' : lead.company || '',
        lead.phone || '',
        lead.email || '',
        lead.website || '',
        lead.city || '',
        lead.state || '',
        lead.country || rl.country || '',
        rl.timezone || lead.timezone || '',
        lead.status,
        lead.isDnc || lead.status === 'dnc' ? 'yes' : 'no',
        lead.campaignName || '',
        String(rl.attempts_count ?? lead.attempts ?? 0),
        rl.last_call_at || lead.lastCallDate || '',
        outcomeMeta ? outcomeMeta.label : '',
        pickedUpByLead.get(lead.id) ? 'yes' : 'no',
        rl.qualification || (lead.status === 'qualified' || lead.status === 'meeting-booked' ? 'qualified' : 'unknown'),
        cap.spoke_to_name || cap.contact_name || '',
        cap.spoke_to_role || cap.job_title || '',
        cap.is_decision_maker === true ? 'yes' : cap.is_decision_maker === false ? 'no' : 'unknown',
        materialsVal,
        cap.material_form || cap.packaging || '',
        cap.volume_estimate || cap.estimated_volume || '',
        cap.volume_unit || '',
        cap.location_of_material || cap.location || '',
        cap.price_mentioned || cap.price || '',
        cap.currency || '',
        cap.incoterm || cap.price_terms || '',
        cap.will_send_stocklist === true || cap.photos_available === true ? 'yes' : cap.will_send_stocklist === false ? 'no' : '',
        cap.confirmed_email || cap.email || '',
        cap.callback_datetime || cap.callback_time || '',
        cap.summary || rl.summary || '',
        cap.next_action || lead.nextAction?.description || '',
        latestRecordingByLead.get(lead.id) || '',
        emailInfo?.sent_at || rl.email_sent_at || lead.lastEmailSentAt || '',
        emailInfo?.status || lead.emailDeliveryStatus || '',
      ].map((val) => escapeCsvExportValue(val));

      csvLines.push(row.join(','));
    }

    // UTF-8 BOM so Microsoft Excel opens accents and symbols cleanly
    const csvOutput = '\uFEFF' + csvLines.join('\r\n');

    return new NextResponse(csvOutput, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="rm_leads_export_${new Date().toISOString().split('T')[0]}.csv"`,
      },
    });
  } catch (error: unknown) {
    const err = sanitizeError(error);
    return NextResponse.json({ success: false, error: err.message }, { status: err.statusCode });
  }
}
