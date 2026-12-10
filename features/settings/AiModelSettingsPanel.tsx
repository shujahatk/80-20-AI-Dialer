'use client';

import React, { useEffect, useState } from 'react';
import { Icon } from '@/lib/ui/icons';
import { authenticatedFetch } from '@/lib/api/client';
import { Badge } from '@/components/ui/badge';

const CAPTURED_FIELDS = [
  'Supplier has material to sell',
  'Polymer / material type (BOPP, PET, PE, PP, PA, POM, PVC, etc.)',
  'Material form (film, regrind, resin, scrap, lumps)',
  'Quantity & frequency (tonnes, one-off vs recurring)',
  'Warehouse location & origin',
  'Indicative price & Incoterm (EXW / FOB / CIF)',
  'Stocklist / TDS / photo availability',
  'Decision maker name, role, email & direct phone',
  'Requested callback date & time',
];

export function AiModelSettingsPanel() {
  const [aiModel, setAiModel] = useState('claude-sonnet-4-6');
  const [aiConfigured, setAiConfigured] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    authenticatedFetch('/api/settings')
      .then((res) => res.json())
      .then((json) => {
        if (json?.success && json?.data?.connections) {
          setAiConfigured(Boolean(json.data.connections.aiAnalysisConfigured));
          if (json.data.connections.aiModel) setAiModel(json.data.connections.aiModel);
        }
      })
      .finally(() => setIsLoading(false));
  }, []);

  if (isLoading) {
    return <div className="rounded-xl border border-border bg-surface p-8 text-sm text-on-surface-variant">Loading AI analysis settings...</div>;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name="psychology" size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">Post-Call Analysis &amp; Extraction</h2>
              <p className="text-xs text-on-surface-variant">
                Automatically reads every completed call transcript, classifies the outcome, and extracts verified commercial facts.
              </p>
            </div>
          </div>
          <Badge tone={aiConfigured ? 'success' : 'error'}>
            {aiConfigured ? 'Connected' : 'Not configured'}
          </Badge>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-border bg-surface-elevated p-4">
            <div className="text-xs font-semibold text-on-surface-variant">Active Analysis Model</div>
            <div className="mt-1 font-mono text-sm font-bold text-on-surface">{aiModel}</div>
            <p className="mt-1 text-xs text-on-surface-muted">
              Configured via environment settings. Never invents facts absent from the call transcript.
            </p>
          </div>

          <div className="rounded-xl border border-border bg-surface-elevated p-4">
            <div className="text-xs font-semibold text-on-surface-variant">Opportunity Scoring Model</div>
            <div className="mt-1 text-sm font-bold text-on-surface">100-Point Evidence-Based Score</div>
            <p className="mt-1 text-xs text-on-surface-muted">
              Combines material fit, volume, decision-maker authority, stocklist/TDS availability, and engagement signals.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-surface-elevated p-4">
          <div className="mb-2 text-xs font-semibold text-on-surface">
            Structured Fields Captured From Every Call
          </div>
          <ul className="grid grid-cols-1 gap-1.5 text-xs text-on-surface-variant sm:grid-cols-2">
            {CAPTURED_FIELDS.map((field) => (
              <li key={field} className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                <span>{field}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
