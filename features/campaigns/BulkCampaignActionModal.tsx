'use client';

import React, { useState, useEffect } from 'react';
import { AlertTriangle, Archive, Trash2, X, Loader2, ShieldAlert, CheckCircle2 } from 'lucide-react';
import type { Campaign } from '@/types';

export interface BlockedCampaignInfo {
  id: string;
  name: string;
  reason: string;
  callId?: string;
}

interface BulkCampaignActionModalProps {
  isOpen: boolean;
  mode: 'archive' | 'delete';
  campaigns: Campaign[];
  isAdmin: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

export const BulkCampaignActionModal: React.FC<BulkCampaignActionModalProps> = ({
  isOpen,
  mode,
  campaigns,
  isAdmin,
  onClose,
  onCompleted,
}) => {
  const [confirmText, setConfirmText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [blockedList, setBlockedList] = useState<BlockedCampaignInfo[]>([]);
  const [succeededCount, setSucceededCount] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setConfirmText('');
      setErrorMessage(null);
      setBlockedList([]);
      setSucceededCount(null);
    }
  }, [isOpen]);

  if (!isOpen || campaigns.length === 0) return null;

  const isPermanent = mode === 'delete';
  const activeRunningCampaigns = campaigns.filter(
    (c) => c.status === 'running' || c.status === 'live'
  );
  const requiresTypedConfirm = isPermanent;
  const isConfirmed = !requiresTypedConfirm || confirmText.trim().toUpperCase() === 'DELETE';

  const handleConfirm = async () => {
    if (!isConfirmed || isSubmitting) return;

    try {
      setIsSubmitting(true);
      setErrorMessage(null);
      setBlockedList([]);

      const res = await fetch('/api/campaigns/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: isPermanent ? 'delete' : 'archive',
          campaignIds: campaigns.map((c) => c.id),
          permanent: isPermanent,
        }),
      });

      const json = await res.json();
      const data = json.data;
      const blocked: BlockedCampaignInfo[] = Array.isArray(data?.blocked) ? data.blocked : [];
      const okCount: number = data?.summary?.succeededCount ?? 0;

      if (blocked.length > 0) {
        setBlockedList(blocked);
        setSucceededCount(okCount);
        if (okCount > 0) {
          onCompleted();
        }
        if (!res.ok) {
          setErrorMessage(json.error || 'Some campaigns could not be processed.');
        }
        return;
      }

      if (!res.ok || !json.success) {
        setErrorMessage(json.error || `Failed to ${mode} selected campaigns.`);
        return;
      }

      onCompleted();
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Bulk campaign action failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150">
      <div
        className="w-full max-w-lg rounded-xl border border-[#283B32] bg-[#0E1412] text-[#F2F5F3] shadow-2xl overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-campaign-modal-title"
      >
        <div className="flex items-center justify-between border-b border-[#1E2B25] px-6 py-4 bg-[#13241D]/40">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-9 w-9 items-center justify-center rounded-lg border ${
                isPermanent
                  ? 'bg-red-950/60 border-red-800/40 text-red-400'
                  : 'bg-amber-950/50 border-amber-800/40 text-amber-400'
              }`}
            >
              {isPermanent ? <Trash2 className="h-5 w-5" /> : <Archive className="h-5 w-5" />}
            </div>
            <div>
              <h2 id="bulk-campaign-modal-title" className="text-base font-semibold text-[#F2F5F3]">
                {isPermanent
                  ? `Permanently Delete ${campaigns.length} ${campaigns.length === 1 ? 'Campaign' : 'Campaigns'}`
                  : `Archive ${campaigns.length} ${campaigns.length === 1 ? 'Campaign' : 'Campaigns'}`}
              </h2>
              <p className="text-xs text-[#9BA7A1]">
                {isPermanent ? 'Admin-only irreversible bulk deletion' : 'Hide from active dialer & preserve history'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isSubmitting}
            className="rounded-lg p-1 text-[#9BA7A1] hover:bg-[#192E25] hover:text-[#F2F5F3]"
            type="button"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 flex flex-col gap-4 text-xs max-h-[75vh] overflow-y-auto">
          <div
            className={`rounded-lg border p-3.5 flex items-start gap-3 ${
              isPermanent
                ? 'border-red-900/50 bg-red-950/20 text-red-300'
                : 'border-amber-900/40 bg-amber-950/20 text-amber-200'
            }`}
          >
            <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
            <div className="flex flex-col gap-1">
              <span className="font-semibold text-[13px]">
                {campaigns.length} {campaigns.length === 1 ? 'campaign' : 'campaigns'} selected
              </span>
              <p className="leading-relaxed opacity-90">
                {isPermanent
                  ? 'Pending queue dispatches, scheduled retries, callbacks, and unsent queued emails for eligible campaigns will be cancelled safely, and the campaign records will be removed.'
                  : 'Pending queue dispatches, scheduled retries, callbacks, and unsent queued emails will be cancelled safely. Archived campaigns can be restored later.'}
              </p>
            </div>
          </div>

          {activeRunningCampaigns.length > 0 && (
            <div className="rounded-lg border border-amber-700/50 bg-amber-950/30 p-3 text-amber-200">
              <div className="font-semibold mb-1">
                Notice: {activeRunningCampaigns.length} selected campaign(s) are currently running
              </div>
              <p className="text-[11.5px] opacity-90">
                Any campaign with an active live call in progress will be strictly protected and skipped automatically.
              </p>
            </div>
          )}

          <div className="rounded-lg border border-[#1E2B25] bg-[#0B0F10] p-3.5 flex flex-col gap-2">
            <div className="flex items-center gap-2 text-[#5FA788] font-semibold text-[12px]">
              <ShieldAlert className="h-4 w-4" />
              <span>Data Preservation Guarantees</span>
            </div>
            <ul className="list-disc list-inside space-y-1 text-[#9BA7A1] text-[11.5px] leading-relaxed">
              <li>Shared customer leads are never deleted.</li>
              <li>Call records, Retell recordings, transcripts, and audit logs remain intact.</li>
              <li>Emails already accepted/delivered by Resend remain unchanged.</li>
            </ul>
          </div>

          {succeededCount !== null && succeededCount > 0 && (
            <div className="rounded-lg border border-emerald-800/60 bg-emerald-950/30 p-3 text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{succeededCount} eligible campaign(s) processed successfully.</span>
            </div>
          )}

          {blockedList.length > 0 && (
            <div className="rounded-lg border border-red-800/60 bg-red-950/40 p-3 text-red-200 flex flex-col gap-1.5">
              <div className="font-semibold">
                {blockedList.length} campaign(s) could not be {isPermanent ? 'deleted' : 'archived'}:
              </div>
              <ul className="space-y-1 text-[11.5px]">
                {blockedList.map((b) => (
                  <li key={b.id} className="border-t border-red-900/40 pt-1">
                    <strong className="text-white">{b.name}:</strong> {b.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {errorMessage && blockedList.length === 0 && (
            <div className="rounded-lg border border-red-800/60 bg-red-950/40 p-3 text-red-300">
              {errorMessage}
            </div>
          )}

          {requiresTypedConfirm && isAdmin && blockedList.length === 0 && (
            <div className="flex flex-col gap-2 pt-1">
              <label className="text-[12px] font-medium text-[#F2F5F3]">
                To confirm permanent bulk deletion, type{' '}
                <span className="font-mono font-bold text-red-400">DELETE</span> below:
              </label>
              <input
                type="text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="DELETE"
                disabled={isSubmitting}
                className="w-full rounded-lg border border-[#1E2B25] bg-[#0B0F10] px-3.5 py-2 text-xs text-[#F2F5F3] placeholder-[#9BA7A1]/40 focus:border-red-500/60 focus:outline-none font-mono"
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-[#1E2B25] px-6 py-4 bg-[#13241D]/20">
          <button
            onClick={onClose}
            disabled={isSubmitting}
            type="button"
            className="rounded-lg border border-[#1E2B25] bg-[#0B0F10] px-4 py-2 text-xs font-medium text-[#9BA7A1] hover:bg-[#192E25] hover:text-[#F2F5F3]"
          >
            {blockedList.length > 0 ? 'Close' : 'Cancel'}
          </button>
          {blockedList.length === 0 && (
            <button
              onClick={handleConfirm}
              disabled={!isConfirmed || isSubmitting}
              type="button"
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-40 disabled:cursor-not-allowed ${
                isPermanent ? 'bg-red-600 hover:bg-red-500' : 'bg-amber-600 hover:bg-amber-500'
              }`}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Processing...</span>
                </>
              ) : isPermanent ? (
                <>
                  <Trash2 className="h-4 w-4" />
                  <span>Permanently Delete ({campaigns.length})</span>
                </>
              ) : (
                <>
                  <Archive className="h-4 w-4" />
                  <span>Archive ({campaigns.length})</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
