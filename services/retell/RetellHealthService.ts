/**
 * RM DIALER — RETELL AI INTEGRATION HEALTH & VERIFICATION SERVICE
 * Performs live, read-only verification of Retell API authentication,
 * attached agent configuration, and outbound phone number binding.
 * Never exposes API keys or credentials.
 */

import { getServerEnv } from '@/lib/env';

export interface RetellIntegrationStatus {
  connected: boolean;
  checkedAt: string;
  lastSuccessfulCheck: string | null;
  latestError: string | null;
  campaignMode: 'shadow' | 'canary' | 'live';
  apiAuth: {
    status: 'authenticated' | 'invalid' | 'missing' | 'unreachable';
    message: string;
  };
  agent: {
    status: 'configured' | 'mismatch' | 'missing' | 'error';
    agentId: string | null;
    agentName: string | null;
    voiceId: string | null;
    version: number | null;
    message: string;
  };
  phone: {
    status: 'configured' | 'unbound' | 'missing' | 'error';
    phoneNumber: string | null;
    nickname: string | null;
    agentAttached: boolean;
    message: string;
  };
}

let cachedLastSuccess: string | null = null;
let cachedLatestError: string | null = null;

async function fetchWithTimeout(url: string, apiKey: string, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      cache: 'no-store',
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyRetellIntegration(options?: {
  fetchImpl?: typeof fetch;
}): Promise<RetellIntegrationStatus> {
  const env = getServerEnv();
  const checkedAt = new Date().toISOString();
  const apiKey = env.RETELL_API_KEY?.trim() || '';
  const agentId = (env.RETELL_AGENT_ID || env.RETELL_DEFAULT_AGENT_ID || '').trim() || null;
  const phoneNumber = (env.RETELL_PHONE_NUMBER || env.TWILIO_PHONE_NUMBER || '').trim() || null;
  const campaignMode = (env.RETELL_CAMPAIGN_MODE || 'live') as 'shadow' | 'canary' | 'live';

  const status: RetellIntegrationStatus = {
    connected: false,
    checkedAt,
    lastSuccessfulCheck: cachedLastSuccess,
    latestError: null,
    campaignMode,
    apiAuth: {
      status: apiKey ? 'unreachable' : 'missing',
      message: apiKey ? 'Checking Retell API authentication...' : 'RETELL_API_KEY is not configured.',
    },
    agent: {
      status: agentId ? 'error' : 'missing',
      agentId,
      agentName: null,
      voiceId: null,
      version: null,
      message: agentId ? 'Checking Retell agent...' : 'RETELL_AGENT_ID is not configured.',
    },
    phone: {
      status: phoneNumber ? 'error' : 'missing',
      phoneNumber,
      nickname: null,
      agentAttached: false,
      message: phoneNumber ? 'Checking outbound phone number...' : 'RETELL_PHONE_NUMBER is not configured.',
    },
  };

  if (!apiKey || apiKey.includes('mock') || apiKey.includes('your-')) {
    status.apiAuth = { status: 'missing', message: 'Retell API key is missing or placeholder.' };
    status.latestError = 'Retell API key is missing in server configuration.';
    cachedLatestError = status.latestError;
    return status;
  }

  const doFetch = async (url: string) => {
    if (options?.fetchImpl) {
      return options.fetchImpl(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      });
    }
    return fetchWithTimeout(url, apiKey);
  };

  const errors: string[] = [];

  // 1. Verify Retell API auth & Agent configuration
  if (agentId) {
    try {
      const agentRes = await doFetch(`https://api.retellai.com/get-agent/${encodeURIComponent(agentId)}`);
      if (agentRes.status === 401 || agentRes.status === 403) {
        status.apiAuth = { status: 'invalid', message: 'Retell API authentication failed (HTTP 401/403).' };
        status.agent = {
          ...status.agent,
          status: 'error',
          message: 'Cannot verify agent because API authentication failed.',
        };
        errors.push('Retell API authentication failed.');
      } else if (agentRes.ok) {
        const agentJson = (await agentRes.json().catch(() => ({}))) as Record<string, any>;
        status.apiAuth = { status: 'authenticated', message: 'Authenticated with api.retellai.com.' };
        status.agent = {
          status: 'configured',
          agentId,
          agentName: typeof agentJson.agent_name === 'string' ? agentJson.agent_name : null,
          voiceId: typeof agentJson.voice_id === 'string' ? agentJson.voice_id : null,
          version: typeof agentJson.version === 'number' ? agentJson.version : null,
          message: `Agent verified (${agentJson.agent_name || agentId}).`,
        };
      } else {
        status.apiAuth = { status: 'authenticated', message: 'API reachable.' };
        status.agent = {
          ...status.agent,
          status: 'error',
          message: `Retell agent '${agentId}' returned HTTP ${agentRes.status}.`,
        };
        errors.push(`Retell agent '${agentId}' could not be loaded (HTTP ${agentRes.status}).`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Network error reaching Retell API';
      status.apiAuth = { status: 'unreachable', message: msg };
      status.agent = { ...status.agent, status: 'error', message: msg };
      errors.push(`Retell API unreachable: ${msg}`);
    }
  } else {
    errors.push('RETELL_AGENT_ID is missing.');
  }

  // 2. Verify Outbound Phone Number & Agent Attachment
  if (phoneNumber && status.apiAuth.status === 'authenticated') {
    try {
      const phoneRes = await doFetch(`https://api.retellai.com/get-phone-number/${encodeURIComponent(phoneNumber)}`);
      if (phoneRes.ok) {
        const phoneJson = (await phoneRes.json().catch(() => ({}))) as Record<string, any>;
        const outboundAgents: Array<{ agent_id?: string }> = Array.isArray(phoneJson.outbound_agents)
          ? phoneJson.outbound_agents
          : [];
        const attached =
          Boolean(agentId) &&
          (phoneJson.outbound_agent_id === agentId ||
            outboundAgents.some((a) => a?.agent_id === agentId));
        status.phone = {
          status: attached ? 'configured' : 'unbound',
          phoneNumber: phoneJson.phone_number || phoneNumber,
          nickname: typeof phoneJson.nickname === 'string' ? phoneJson.nickname : null,
          agentAttached: attached,
          message: attached
            ? `Outbound number ${phoneJson.phone_number || phoneNumber} verified and linked to agent.`
            : `Outbound number ${phoneJson.phone_number || phoneNumber} is active (explicit per-call agent override used).`,
        };
      } else {
        status.phone = {
          ...status.phone,
          status: 'error',
          message: `Phone number '${phoneNumber}' returned HTTP ${phoneRes.status} from Retell.`,
        };
        errors.push(`Outbound phone number '${phoneNumber}' could not be verified (HTTP ${phoneRes.status}).`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Network error verifying phone number';
      status.phone = { ...status.phone, status: 'error', message: msg };
      errors.push(msg);
    }
  } else if (!phoneNumber) {
    errors.push('RETELL_PHONE_NUMBER is missing.');
  }

  const fullyHealthy =
    status.apiAuth.status === 'authenticated' &&
    status.agent.status === 'configured' &&
    (status.phone.status === 'configured' || status.phone.status === 'unbound');

  status.connected = fullyHealthy;
  if (fullyHealthy) {
    cachedLastSuccess = checkedAt;
    status.lastSuccessfulCheck = checkedAt;
    status.latestError = null;
    cachedLatestError = null;
  } else {
    status.latestError = errors.join(' ') || cachedLatestError || 'Retell integration check failed.';
    cachedLatestError = status.latestError;
  }

  return status;
}
