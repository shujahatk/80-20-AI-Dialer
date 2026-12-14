'use client';

import React, { useState, useEffect } from 'react';
import type { Campaign } from '@/types';
import { Icon } from '@/lib/ui/icons';
import { authenticatedFetch } from '@/lib/api/client';

interface EditCampaignModalProps {
  isOpen: boolean;
  campaign: Campaign | null;
  onClose: () => void;
  onUpdated?: () => void;
}

export const EditCampaignModal: React.FC<EditCampaignModalProps> = ({
  isOpen,
  campaign,
  onClose,
  onUpdated,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [callingWindowStart, setCallingWindowStart] = useState('00:00');
  const [callingWindowEnd, setCallingWindowEnd] = useState('23:59');
  const [autoRetryEnabled, setAutoRetryEnabled] = useState(true);
  const [maxRetries, setMaxRetries] = useState('2');
  const [retryDelayMinutes, setRetryDelayMinutes] = useState('60');
  const [concurrencyLimit, setConcurrencyLimit] = useState('10');
  const [answeredNoDetailsEmailEnabled, setAnsweredNoDetailsEmailEnabled] = useState(true);
  const [answeredNoDetailsTemplateId, setAnsweredNoDetailsTemplateId] = useState('');
  const [answeredNoDetailsSubject, setAnsweredNoDetailsSubject] = useState('');
  const [emailSenderName, setEmailSenderName] = useState('');
  const [emailSenderAddress, setEmailSenderAddress] = useState('');
  const [emailReplyTo, setEmailReplyTo] = useState('');
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; is_default: boolean }>>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (campaign) {
      setName(campaign.name);
      setDescription(campaign.description || '');
      setCallingWindowStart(campaign.callingWindowStart || '00:00');
      setCallingWindowEnd(campaign.callingWindowEnd || '23:59');
      setAutoRetryEnabled(campaign.autoRetryEnabled !== false);
      const derivedRetries =
        typeof campaign.maxRetries === 'number'
          ? campaign.maxRetries
          : Math.max(0, (campaign.maxAttempts ?? 3) - 1);
      setMaxRetries(String(derivedRetries));
      setRetryDelayMinutes(String(campaign.retryDelayMinutes || 60));
      setConcurrencyLimit(String(campaign.concurrentLines || 10));
      setAnsweredNoDetailsEmailEnabled(campaign.answeredNoDetailsEmailEnabled !== false);
      setAnsweredNoDetailsTemplateId(campaign.answeredNoDetailsTemplateId || campaign.emailTemplateId || '');
      setAnsweredNoDetailsSubject(campaign.answeredNoDetailsSubject || '');
      setEmailSenderName(campaign.emailSenderName || '');
      setEmailSenderAddress(campaign.emailSenderAddress || '');
      setEmailReplyTo(campaign.emailReplyTo || '');
      setErrorMessage(null);
    }
  }, [campaign]);

  useEffect(() => {
    if (!isOpen) return;
    authenticatedFetch('/api/email/templates')
      .then((res) => res.json())
      .then((json) => {
        if (json.success && Array.isArray(json.data)) {
          setTemplates(json.data);
        }
      })
      .catch(() => {});
  }, [isOpen]);

  if (!isOpen || !campaign) return null;

  const isRunning = campaign.status === 'running' || campaign.status === 'live';
  const isTerminal = campaign.status === 'completed' || campaign.status === 'cancelled';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErrorMessage('Please enter a campaign name');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const parsedRetries = Math.max(0, Math.min(5, parseInt(maxRetries, 10) || 0));
      const payload: Record<string, any> = {
        name: name.trim(),
        description: description.trim(),
        callingWindowStart,
        callingWindowEnd,
        autoRetryEnabled,
        retryDelayMinutes: parseInt(retryDelayMinutes, 10) || 60,
        concurrencyLimit: parseInt(concurrencyLimit, 10) || 10,
        answeredNoDetailsEmailEnabled,
        answeredNoDetailsTemplateId: answeredNoDetailsTemplateId || null,
        answeredNoDetailsSubject: answeredNoDetailsSubject.trim() || null,
        emailSenderName: emailSenderName.trim() || null,
        emailSenderAddress: emailSenderAddress.trim() || null,
        emailReplyTo: emailReplyTo.trim() || null,
      };

      // Only allow modifying retry count if NOT running
      if (!isRunning) {
        payload.maxRetries = autoRetryEnabled ? parsedRetries : 0;
        payload.maxAttemptsPerLead = autoRetryEnabled ? 1 + parsedRetries : 1;
      }

      const res = await fetch(`/api/campaigns/${campaign.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!data.success) {
        throw new Error(data.error || 'Failed to update campaign');
      }

      onUpdated?.();
      onClose();
    } catch (err: any) {
      setErrorMessage(err.message || 'An error occurred while updating the campaign.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-surface-container-lowest/80 backdrop-blur-sm animate-in fade-in">
      <div className="w-full max-w-lg bg-surface-container-low rounded-2xl p-6 shadow-2xl border border-outline-variant/20 flex flex-col gap-4">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-outline-variant/10">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center font-bold">
              <Icon name="edit" size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">Edit Campaign</h2>
              <p className="text-xs text-on-surface-variant">
                Status: <strong className="capitalize">{campaign.status}</strong>
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-colors"
            type="button"
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        {isRunning && (
          <div className="p-2.5 rounded-lg bg-secondary-container/20 border border-secondary/20 text-secondary text-xs flex items-center gap-2">
            <Icon name="info" size={16} />
            <span>
              This campaign is currently running. Core structural rules (max attempts, assigned agent) are locked. Pause campaign first to modify them.
            </span>
          </div>
        )}

        {isTerminal && (
          <div className="p-2.5 rounded-lg bg-error-container/20 border border-error/20 text-error text-xs flex items-center gap-2">
            <Icon name="lock" size={16} />
            <span>
              This campaign has ended and is read-only.
            </span>
          </div>
        )}

        {errorMessage && (
          <div className="p-2.5 rounded-lg bg-error-container/30 border border-error/20 text-error text-xs flex items-center gap-2">
            <Icon name="error" size={16} />
            <span>{errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-3 text-xs">
          <div className="flex flex-col gap-1">
            <label className="font-semibold text-on-surface">Campaign Name *</label>
            <input
              type="text"
              required
              disabled={isTerminal}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="bg-surface-container text-on-surface rounded-lg px-3 py-2 border border-outline-variant/10 text-xs focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-60"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="font-semibold text-on-surface">Description</label>
            <textarea
              rows={2}
              disabled={isTerminal}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="bg-surface-container text-on-surface rounded-lg px-3 py-2 border border-outline-variant/10 text-xs focus:outline-none focus:ring-1 focus:ring-primary resize-none disabled:opacity-60"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label className="font-semibold text-on-surface">Calling Window Start</label>
              <input
                type="time"
                disabled={isTerminal}
                value={callingWindowStart}
                onChange={(e) => setCallingWindowStart(e.target.value)}
                className="bg-surface-container text-on-surface rounded-lg px-2.5 py-1.5 border border-outline-variant/10 text-xs disabled:opacity-60"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="font-semibold text-on-surface">Calling Window End</label>
              <input
                type="time"
                disabled={isTerminal}
                value={callingWindowEnd}
                onChange={(e) => setCallingWindowEnd(e.target.value)}
                className="bg-surface-container text-on-surface rounded-lg px-2.5 py-1.5 border border-outline-variant/10 text-xs disabled:opacity-60"
              />
            </div>
          </div>

          <div className="rounded-lg border border-outline-variant/15 bg-surface-container/40 p-3 flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-on-surface">Call Retry Policy</span>
              <label className="inline-flex items-center gap-1.5 text-on-surface cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isTerminal}
                  checked={autoRetryEnabled}
                  onChange={(e) => setAutoRetryEnabled(e.target.checked)}
                  className="h-3.5 w-3.5 accent-primary"
                />
                <span>Enable automatic retries</span>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label className="font-semibold text-on-surface">
                  Max Retries (Total: {autoRetryEnabled ? 1 + (parseInt(maxRetries, 10) || 0) : 1}) {isRunning && '(Locked)'}
                </label>
                <input
                  type="number"
                  min={0}
                  max={5}
                  disabled={isRunning || isTerminal || !autoRetryEnabled}
                  value={maxRetries}
                  onChange={(e) => setMaxRetries(e.target.value)}
                  className="bg-surface-container text-on-surface rounded-lg px-2.5 py-1.5 border border-outline-variant/10 text-xs disabled:opacity-50"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="font-semibold text-on-surface">Retry Interval (Minutes)</label>
                <input
                  type="number"
                  min={5}
                  max={1440}
                  disabled={isTerminal || !autoRetryEnabled}
                  value={retryDelayMinutes}
                  onChange={(e) => setRetryDelayMinutes(e.target.value)}
                  className="bg-surface-container text-on-surface rounded-lg px-2.5 py-1.5 border border-outline-variant/10 text-xs disabled:opacity-60"
                />
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-outline-variant/15 bg-surface-container/40 p-3 flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-on-surface">Answered (No Details) Auto-Email</span>
              <label className="inline-flex items-center gap-1.5 text-on-surface cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isTerminal}
                  checked={answeredNoDetailsEmailEnabled}
                  onChange={(e) => setAnsweredNoDetailsEmailEnabled(e.target.checked)}
                  className="h-3.5 w-3.5 accent-primary"
                />
                <span>Enabled</span>
              </label>
            </div>
            {answeredNoDetailsEmailEnabled && (
              <>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="flex flex-col gap-1">
                    <label className="text-[11px] text-on-surface-variant">Email Template</label>
                    <select
                      disabled={isTerminal}
                      value={answeredNoDetailsTemplateId}
                      onChange={(e) => setAnsweredNoDetailsTemplateId(e.target.value)}
                      className="bg-surface-container text-on-surface rounded-lg px-2 py-1.5 border border-outline-variant/10 text-xs"
                    >
                      <option value="">Use Default Template</option>
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} {t.is_default ? '(Default)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-[11px] text-on-surface-variant">Subject Override</label>
                    <input
                      type="text"
                      disabled={isTerminal}
                      value={answeredNoDetailsSubject}
                      onChange={(e) => setAnsweredNoDetailsSubject(e.target.value)}
                      placeholder="Template default"
                      className="bg-surface-container text-on-surface rounded-lg px-2.5 py-1.5 border border-outline-variant/10 text-xs"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    disabled={isTerminal}
                    value={emailSenderName}
                    onChange={(e) => setEmailSenderName(e.target.value)}
                    placeholder="Sender name"
                    className="bg-surface-container text-on-surface rounded-lg px-2 py-1.5 border border-outline-variant/10 text-[11px]"
                  />
                  <input
                    type="email"
                    disabled={isTerminal}
                    value={emailSenderAddress}
                    onChange={(e) => setEmailSenderAddress(e.target.value)}
                    placeholder="Verified sender"
                    className="bg-surface-container text-on-surface rounded-lg px-2 py-1.5 border border-outline-variant/10 text-[11px]"
                  />
                  <input
                    type="email"
                    disabled={isTerminal}
                    value={emailReplyTo}
                    onChange={(e) => setEmailReplyTo(e.target.value)}
                    placeholder="Reply-to"
                    className="bg-surface-container text-on-surface rounded-lg px-2 py-1.5 border border-outline-variant/10 text-[11px]"
                  />
                </div>
              </>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-outline-variant/10">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg bg-surface-container hover:bg-surface-container-high text-xs font-semibold text-on-surface transition-colors"
            >
              Cancel
            </button>
            {!isTerminal && (
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-5 py-2 rounded-lg bg-primary-container text-on-primary-container hover:bg-primary text-xs font-bold shadow-sm transition-all"
              >
                {isSubmitting ? 'Saving...' : 'Save Changes'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
