'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { authenticatedFetch } from '@/lib/api/client';
import { Badge } from '@/components/ui/badge';
import { Icon } from '@/lib/ui/icons';
import { MATERIAL_BUCKETS } from '@/services/intelligence/campaign-intelligence.service';

function fmtRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined) return '—';
  return `${rate}%`;
}

export const CampaignIntelligencePanel: React.FC = () => {
  const [report, setReport] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [polymer, setPolymer] = useState('all');
  const [opportunityCategory, setOpportunityCategory] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (polymer !== 'all') params.set('polymer', polymer);
      if (opportunityCategory !== 'all') params.set('opportunityCategory', opportunityCategory);
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);
      const res = await authenticatedFetch(`/api/analytics/campaign-intelligence?${params.toString()}`);
      const json = await res.json();
      if (json.success && json.data) {
        setReport(json.data);
      }
    } finally {
      setLoading(false);
    }
  }, [polymer, opportunityCategory, startDate, endDate]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const summary = report?.summary;
  const campaigns: any[] = Array.isArray(report?.campaigns) ? report.campaigns : [];
  const materials: any[] = Array.isArray(report?.materialIntelligence) ? report.materialIntelligence : [];
  const recommendations: any[] = Array.isArray(report?.recommendations) ? report.recommendations : [];

  return (
    <div className="flex flex-col gap-4">
      {/* Filters Bar */}
      <div className="rounded-xl border border-border bg-surface-elevated p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="text-sm font-semibold text-on-surface">Campaign &amp; Material Intelligence</h2>
            <p className="text-xs text-on-surface-variant">
              Computed strictly from persisted CRM calls, unique leads, delivered Resend emails, supplier replies, and opportunity scores.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadReport()}
            className="px-3 py-1.5 rounded-lg bg-surface-container-high hover:bg-surface-bright text-xs font-medium text-on-surface border border-border flex items-center gap-1.5"
          >
            <Icon name="refresh" size={14} />
            <span>Refresh Intelligence</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <div>
            <label className="text-[11px] text-on-surface-variant block mb-1">Material / Polymer</label>
            <select
              value={polymer}
              onChange={(e) => setPolymer(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-surface-container border border-border text-on-surface"
            >
              <option value="all">All Materials</option>
              {MATERIAL_BUCKETS.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] text-on-surface-variant block mb-1">Opportunity Category</label>
            <select
              value={opportunityCategory}
              onChange={(e) => setOpportunityCategory(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-surface-container border border-border text-on-surface"
            >
              <option value="all">All Categories</option>
              <option value="HIGH_PRIORITY">HIGH PRIORITY (85–100)</option>
              <option value="STRONG_OPPORTUNITY">STRONG OPPORTUNITY (65–84)</option>
              <option value="NEEDS_EVALUATION">NEEDS EVALUATION (40–64)</option>
              <option value="LOW_INFORMATION">LOW INFORMATION (0–39)</option>
            </select>
          </div>
          <div>
            <label className="text-[11px] text-on-surface-variant block mb-1">From Date</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-surface-container border border-border text-on-surface"
            />
          </div>
          <div>
            <label className="text-[11px] text-on-surface-variant block mb-1">To Date</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-surface-container border border-border text-on-surface"
            />
          </div>
        </div>
      </div>

      {/* 6 Conversion Rate KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {[
          { label: 'Answer Rate', value: fmtRate(summary?.answerRate), sub: `${summary?.totalAnsweredCalls ?? 0} / ${summary?.totalCallsAttempted ?? 0} calls` },
          { label: 'Qualification Rate', value: fmtRate(summary?.qualificationRate), sub: `${summary?.totalQualifiedSuppliers ?? 0} qualified` },
          { label: 'Supplier Response', value: fmtRate(summary?.supplierResponseRate), sub: `${summary?.uniqueSupplierReplies ?? 0} / ${summary?.totalEmailsDelivered ?? 0} delivered` },
          { label: 'Stocklist Rate', value: fmtRate(summary?.stocklistConversionRate), sub: `${summary?.totalStocklistsReceived ?? 0} stocklists` },
          { label: 'Offer Rate', value: fmtRate(summary?.offerConversionRate), sub: `${summary?.totalOffersReceived ?? 0} offers` },
          { label: 'High-Priority Rate', value: fmtRate(summary?.highPriorityOpportunityRate), sub: `${summary?.totalHighPriorityOpportunities ?? 0} / ${summary?.uniqueLeadsContacted ?? 0} leads` },
        ].map((card) => (
          <div key={card.label} className="rounded-xl border border-border bg-surface-elevated p-3.5 min-w-0">
            <div className="text-[11px] text-on-surface-variant truncate">{card.label}</div>
            <div className="text-xl font-bold text-on-surface tabular-nums mt-1">
              {loading ? '—' : card.value}
            </div>
            <div className="text-[11px] text-on-surface-variant truncate mt-0.5">{card.sub}</div>
          </div>
        ))}
      </div>

      {/* Campaign Performance Comparison Table */}
      <div className="rounded-xl border border-border bg-surface-elevated p-4 overflow-x-auto">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-on-surface">Campaign Performance Comparison</h3>
          <p className="text-xs text-on-surface-variant">
            Ranked by strongest material acquisition outcomes (High-Priority Opportunities, Offers, Stocklists, Qualified Suppliers).
          </p>
        </div>
        <table className="enterprise-table w-full text-xs">
          <thead>
            <tr>
              <th>Campaign</th>
              <th>Status</th>
              <th>Leads</th>
              <th>Calls / Unique</th>
              <th>Answered</th>
              <th>Qualified</th>
              <th>Tech / Comm</th>
              <th>Emails Deliv.</th>
              <th>Replies</th>
              <th>Stocklists</th>
              <th>Offers</th>
              <th>High Priority</th>
            </tr>
          </thead>
          <tbody>
            {campaigns.length === 0 ? (
              <tr>
                <td colSpan={12} className="text-center py-6 text-on-surface-variant">
                  {loading ? 'Loading campaign intelligence...' : 'No campaigns match the active filters.'}
                </td>
              </tr>
            ) : (
              campaigns.map((c) => (
                <tr key={c.campaignId}>
                  <td className="font-semibold text-on-surface">{c.campaignName}</td>
                  <td><Badge>{c.status}</Badge></td>
                  <td className="tabular-nums">{c.leadsUploaded}</td>
                  <td className="tabular-nums">{c.callsAttempted} / {c.uniqueLeadsContacted}</td>
                  <td className="tabular-nums">{c.answeredCalls} ({fmtRate(c.answerRate)})</td>
                  <td className="tabular-nums">{c.qualifiedSuppliers} ({fmtRate(c.qualificationRate)})</td>
                  <td className="tabular-nums">{c.technicalEvaluations} / {c.commercialDiscussions}</td>
                  <td className="tabular-nums">{c.emailsDelivered} ({fmtRate(c.emailDeliveryRate)})</td>
                  <td className="tabular-nums">{c.uniqueSupplierReplies} ({fmtRate(c.supplierResponseRate)})</td>
                  <td className="tabular-nums">{c.stocklistsReceived}</td>
                  <td className="tabular-nums">{c.offersReceived}</td>
                  <td className="tabular-nums font-semibold text-primary">{c.highPriorityOpportunities}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* 11-Polymer Material Intelligence Table */}
      <div className="rounded-xl border border-border bg-surface-elevated p-4 overflow-x-auto">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-on-surface">Material Intelligence Breakdown</h3>
          <p className="text-xs text-on-surface-variant">
            Quoted prices are averaged strictly within matching currency, unit, and Incoterms (never blending EUR/MT with USD/kg or EXW with FOB).
          </p>
        </div>
        <table className="enterprise-table w-full text-xs">
          <thead>
            <tr>
              <th>Material / Polymer</th>
              <th>Suppliers</th>
              <th>Available Tonnage (MT)</th>
              <th>Offers</th>
              <th>Comparable Avg. Prices</th>
              <th>TDS Available</th>
              <th>High Priority</th>
            </tr>
          </thead>
          <tbody>
            {materials.map((m) => (
              <tr key={m.material}>
                <td className="font-semibold text-on-surface">{m.material}</td>
                <td className="tabular-nums">{m.suppliersIdentified}</td>
                <td className="tabular-nums">{m.availableTonnageMT > 0 ? `${m.availableTonnageMT} MT` : '—'}</td>
                <td className="tabular-nums">{m.offersReceived}</td>
                <td>
                  {m.comparablePrices?.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {m.comparablePrices.map((p: any, idx: number) => (
                        <span key={idx} className="px-1.5 py-0.5 rounded bg-surface-container border border-border font-mono text-[11px]">
                          {p.averagePrice} {p.currency}/{p.unit} {p.incoterms} (n={p.sampleCount})
                        </span>
                      ))}
                    </div>
                  ) : m.nonComparableQuoteCount > 0 ? (
                    <span className="text-on-surface-variant italic">
                      {m.nonComparableQuoteCount} quote(s) missing comparable currency/unit/Incoterm
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="tabular-nums">{m.tdsAvailableCount}</td>
                <td className="tabular-nums font-semibold text-primary">{m.highPriorityOpportunities}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Evidence-Based Recommendations */}
      <div className="rounded-xl border border-border bg-surface-elevated p-4 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-semibold text-on-surface">Evidence-Based Campaign Recommendations</h3>
          <Badge tone="neutral">Advisory Only · Requires Authorization</Badge>
        </div>
        {recommendations.length === 0 ? (
          <p className="text-xs text-on-surface-variant">
            No immediate action flags detected across current campaign records.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {recommendations.map((rec) => (
              <div key={rec.id} className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/15 text-xs flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-semibold text-on-surface">{rec.title}</span>
                  <Badge tone={rec.priority === 'high' ? 'warning' : 'info'}>{rec.priority}</Badge>
                </div>
                <p className="text-on-surface-variant">{rec.description}</p>
                {Array.isArray(rec.evidence) && rec.evidence.length > 0 && (
                  <div className="text-[11px] font-mono text-primary">
                    Evidence: {rec.evidence.join(' | ')}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
