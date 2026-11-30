'use client';

import React, { useState } from 'react';
import { AlertTriangle, Trash2, X, Loader2, ShieldAlert } from 'lucide-react';
import type { Campaign } from '@/types';

interface DeleteCampaignModalProps {
  isOpen: boolean;
  campaign: Campaign | null;
  onClose: () => void;
  onDeleted: () => void;
}

export const DeleteCampaignModal: React.FC<DeleteCampaignModalProps> = ({
  isOpen,
  campaign,
  onClose,
  onDeleted,
}) => {
  const [confirmationInput, setConfirmationInput] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!isOpen || !campaign) return null;

  const isConfirmed = confirmationInput.trim().toLowerCase() === campaign.name.trim().toLowerCase();

  const handleDelete = async () => {
    if (!isConfirmed) return;

    try {
      setIsDeleting(true);
      setErrorMessage(null);

      const res = await fetch(`/api/campaigns/${campaign.id}?permanent=true`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        setErrorMessage(data.error || 'Failed to delete campaign');
        return;
      }

      onDeleted();
      onClose();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Deletion failed';
      setErrorMessage(message);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150">
      <div
        className="w-full max-w-lg rounded-xl border border-[#283B32] bg-[#0E1412] text-[#F2F5F3] shadow-2xl overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-campaign-title"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#1E2B25] px-6 py-4 bg-[#13241D]/40">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-red-950/60 border border-red-800/40 text-red-400">
              <Trash2 className="h-5 w-5" />
            </div>
            <div>
              <h2 id="delete-campaign-title" className="text-base font-semibold text-[#F2F5F3]">
                Delete Campaign
              </h2>
              <p className="text-xs text-[#9BA7A1]">Admin-only irreversible action</p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isDeleting}
            className="rounded-lg p-1 text-[#9BA7A1] hover:bg-[#192E25] hover:text-[#F2F5F3] transition-colors"
            type="button"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 flex flex-col gap-4 text-xs">
          {/* Warning Banner */}
          <div className="rounded-lg border border-red-900/50 bg-red-950/20 p-3.5 text-red-300 flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-red-400 shrink-0 mt-0.5" />
            <div className="flex flex-col gap-1">
              <span className="font-semibold text-red-200 text-[13px]">
                Warning: Permanent Action
              </span>
              <p className="text-[12px] text-red-300/90 leading-relaxed">
                You are about to permanently delete <strong className="text-white font-semibold">"{campaign.name}"</strong>.
                All pending queue dispatches, scheduled retries, and unsent queued emails will be cancelled immediately.
              </p>
            </div>
          </div>

          {/* Audit & Compliance Retention Safeguards */}
          <div className="rounded-lg border border-[#1E2B25] bg-[#0B0F10] p-3.5 flex flex-col gap-2">
            <div className="flex items-center gap-2 text-[#5FA788] font-semibold text-[12px]">
              <ShieldAlert className="h-4 w-4" />
              <span>Compliance & Data Preservation Guarantees</span>
            </div>
            <ul className="list-disc list-inside space-y-1 text-[#9BA7A1] text-[11.5px] leading-relaxed">
              <li><strong className="text-[#F2F5F3]">Customer Leads:</strong> Shared leads are never deleted.</li>
              <li><strong className="text-[#F2F5F3]">Transcripts & Recordings:</strong> All Retell audio recordings, durations, and commercial facts are safely preserved.</li>
              <li><strong className="text-[#F2F5F3]">Accepted Emails:</strong> Any emails already accepted by Resend remain permanently on record.</li>
              <li><strong className="text-[#F2F5F3]">Active Call Safeguard:</strong> Deletion will be strictly blocked if a live call is currently in progress.</li>
            </ul>
          </div>

          {/* Error Message */}
          {errorMessage && (
            <div className="rounded-lg border border-red-800/60 bg-red-950/40 p-3 text-red-300 text-[12px] flex items-center justify-between">
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Explicit Confirmation Input */}
          <div className="flex flex-col gap-2 pt-2">
            <label className="text-[12px] font-medium text-[#F2F5F3]">
              To confirm, type <span className="font-mono font-bold text-red-400 select-all">{campaign.name}</span> below:
            </label>
            <input
              type="text"
              value={confirmationInput}
              onChange={(e) => setConfirmationInput(e.target.value)}
              placeholder={campaign.name}
              disabled={isDeleting}
              className="w-full rounded-lg border border-[#1E2B25] bg-[#0B0F10] px-3.5 py-2 text-xs text-[#F2F5F3] placeholder-[#9BA7A1]/40 focus:border-red-500/60 focus:outline-none focus:ring-1 focus:ring-red-500/60 font-mono"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 border-t border-[#1E2B25] px-6 py-4 bg-[#13241D]/20">
          <button
            onClick={onClose}
            disabled={isDeleting}
            type="button"
            className="rounded-lg border border-[#1E2B25] bg-[#0B0F10] px-4 py-2 text-xs font-medium text-[#9BA7A1] hover:bg-[#192E25] hover:text-[#F2F5F3] transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleDelete}
            disabled={!isConfirmed || isDeleting}
            type="button"
            className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-red-500 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
          >
            {isDeleting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Deleting Safely...</span>
              </>
            ) : (
              <>
                <Trash2 className="h-4 w-4" />
                <span>Permanently Delete</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
