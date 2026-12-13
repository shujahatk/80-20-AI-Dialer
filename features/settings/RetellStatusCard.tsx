'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { RefreshCw, CheckCircle2, AlertTriangle, XCircle, Phone, Bot, KeyRound } from 'lucide-react';
import { authenticatedFetch } from '@/lib/api/client';
import { Badge } from '@/components/ui/badge';
import { formatBrusselsDateTime } from '@/lib/telephony/timezone';
import type { RetellIntegrationStatus } from '@/services/retell/RetellHealthService';

export function RetellStatusCard() {
  const [status, setStatus] = useState<RetellIntegrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);

  const loadStatus = useCallback(async (manual = false) => {
    if (manual) setChecking(true);
    else setLoading(true);
    try {
      const res = await authenticatedFetch('/api/retell/status', { cache: 'no-store' });
      const json = await res.json();
      if (json.success && json.data) {
        setStatus(json.data);
      } else {
        setStatus(null);
      }
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    loadStatus(false);
  }, [loadStatus]);

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-6 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-semibold text-on-surface">Retell AI Voice Integration</h2>
            {loading ? (
              <Badge tone="neutral">Checking...</Badge>
            ) : status?.connected ? (
              <Badge tone="success">Connected</Badge>
            ) : (
              <Badge tone="error">Disconnected</Badge>
            )}
          </div>
          <p className="mt-0.5 text-[13px] text-on-surface-variant">
            Live verification of Retell API authentication, voice agent binding, and outbound phone number. API keys remain server-side.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadStatus(true)}
          disabled={checking || loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-on-surface hover:border-primary/40 hover:text-primary disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
          <span>{checking ? 'Verifying...' : 'Verify Connection'}</span>
        </button>
      </div>

      {loading && !status ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg border border-border bg-surface-elevated" />
          ))}
        </div>
      ) : status ? (
        <>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {/* API Authentication */}
            <div className="rounded-lg border border-border bg-surface-elevated p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-on-surface">
                  <KeyRound className="h-3.5 w-3.5 text-primary" />
                  <span>API Authentication</span>
                </span>
                {status.apiAuth.status === 'authenticated' ? (
                  <CheckCircle2 className="h-4 w-4 text-success" />
                ) : (
                  <XCircle className="h-4 w-4 text-error" />
                )}
              </div>
              <p className="mt-1.5 text-xs text-on-surface-variant">{status.apiAuth.message}</p>
              <div className="mt-2 font-mono text-[11px] text-on-surface-muted">
                Mode: <span className="uppercase">{status.campaignMode}</span>
              </div>
            </div>

            {/* Agent Configuration */}
            <div className="rounded-lg border border-border bg-surface-elevated p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-on-surface">
                  <Bot className="h-3.5 w-3.5 text-primary" />
                  <span>Agent Configuration</span>
                </span>
                {status.agent.status === 'configured' ? (
                  <CheckCircle2 className="h-4 w-4 text-success" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-warning" />
                )}
              </div>
              <p className="mt-1.5 truncate text-xs font-medium text-on-surface" title={status.agent.agentName || ''}>
                {status.agent.agentName || status.agent.message}
              </p>
              <div className="mt-1 font-mono text-[11px] text-on-surface-muted">
                {status.agent.agentId || 'Not set'}
                {status.agent.version !== null ? ` · v${status.agent.version}` : ''}
              </div>
            </div>

            {/* Phone Configuration */}
            <div className="rounded-lg border border-border bg-surface-elevated p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-on-surface">
                  <Phone className="h-3.5 w-3.5 text-primary" />
                  <span>Outbound Phone</span>
                </span>
                {status.phone.status === 'configured' ? (
                  <CheckCircle2 className="h-4 w-4 text-success" />
                ) : status.phone.status === 'unbound' ? (
                  <AlertTriangle className="h-4 w-4 text-warning" />
                ) : (
                  <XCircle className="h-4 w-4 text-error" />
                )}
              </div>
              <p className="mt-1.5 font-mono text-xs font-medium text-on-surface">
                {status.phone.phoneNumber || 'Not configured'}
                {status.phone.nickname ? ` (${status.phone.nickname})` : ''}
              </p>
              <p className="mt-1 text-[11px] text-on-surface-variant">{status.phone.message}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-secondary/50 px-3.5 py-2 text-xs">
            <span className="text-on-surface-variant">
              Last successful check:{' '}
              <strong className="font-mono text-on-surface">
                {status.lastSuccessfulCheck ? formatBrusselsDateTime(status.lastSuccessfulCheck) : 'Never'}
              </strong>
            </span>
            {status.latestError ? (
              <span className="font-medium text-error">Latest error: {status.latestError}</span>
            ) : (
              <span className="font-medium text-success">No integration errors</span>
            )}
          </div>
        </>
      ) : (
        <div className="rounded-lg border border-error/30 bg-error-surface p-3 text-xs text-error">
          Could not reach Retell status endpoint. Click Verify Connection to retry.
        </div>
      )}
    </div>
  );
}
