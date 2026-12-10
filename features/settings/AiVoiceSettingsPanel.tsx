'use client';

import React, { useEffect, useState } from 'react';
import { Icon } from '@/lib/ui/icons';
import { authenticatedFetch } from '@/lib/api/client';
import { Badge } from '@/components/ui/badge';

interface RealAgent {
  id: string;
  name: string;
  status: string;
  voice: string | null;
  retellAgentId: string | null;
}

export function AiVoiceSettingsPanel() {
  const [agents, setAgents] = useState<RealAgent[]>([]);
  const [callingConfigured, setCallingConfigured] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    authenticatedFetch('/api/settings')
      .then((res) => res.json())
      .then((json) => {
        if (json?.success && json?.data) {
          setAgents(Array.isArray(json.data.agents) ? json.data.agents : []);
          setCallingConfigured(Boolean(json.data.connections?.callingConfigured));
        }
      })
      .finally(() => setIsLoading(false));
  }, []);

  if (isLoading) {
    return <div className="rounded-xl border border-border bg-surface p-8 text-sm text-on-surface-variant">Loading voice agent settings...</div>;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name="record_voice_over" size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">Voice Agents</h2>
              <p className="text-xs text-on-surface-variant">
                Published AI voice agents configured for outbound supplier calling.
              </p>
            </div>
          </div>
          <Badge tone={callingConfigured ? 'success' : 'warning'}>
            {callingConfigured ? 'Voice service connected' : 'Setup required'}
          </Badge>
        </div>

        {agents.length === 0 ? (
          <div className="rounded-lg border border-border bg-surface-elevated p-5 text-xs text-on-surface-variant">
            No voice agents found in this workspace yet.
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {agents.map((agent) => (
              <div
                key={agent.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-surface-elevated p-4"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-on-surface">{agent.name}</span>
                    <Badge tone={agent.status === 'ready' || agent.status === 'published' ? 'success' : 'neutral'}>
                      {agent.status}
                    </Badge>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-3 text-xs text-on-surface-variant">
                    {agent.voice && <span>Voice: {agent.voice}</span>}
                    {agent.retellAgentId && <span className="font-mono">ID: {agent.retellAgentId}</span>}
                  </div>
                </div>
                <span className="text-xs text-on-surface-muted">Managed in Voice Provider</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
