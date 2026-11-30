'use client';

import React, { useState } from 'react';
import { Icon } from '@/lib/ui/icons';
import { DtmfKeypad } from './DtmfKeypad';

interface CallControlsBarProps {
  onHangup?: () => void;
  onStartCall?: () => void;
  canStartCall?: boolean;
  isStartingCall?: boolean;
  onMuteToggle?: () => void;
  isMuted?: boolean;
  onPauseAiToggle?: (isPaused: boolean) => void;
  onSendDtmf?: (digit: string) => void;
  isCallActive?: boolean;
  isAutonomousCampaign?: boolean;
  embedded?: boolean;
  callId?: string | null;
  aiOutcome?: string | null;
  aiConfidence?: number | null;
  analysisStatus?: 'completed' | 'pending' | 'fallback_completed' | 'operational_non_connected' | string | null;
  commercialSummary?: string | null;
  onOutcomeOverride?: (newOutcome: string, reason: string) => Promise<void> | void;
  onReanalyze?: () => Promise<void> | void;
}

export const CallControlsBar: React.FC<CallControlsBarProps> = ({
  onHangup,
  onStartCall,
  canStartCall = true,
  isStartingCall = false,
  onMuteToggle,
  isMuted = false,
  onPauseAiToggle,
  onSendDtmf,
  isCallActive = false,
  isAutonomousCampaign = false,
  embedded = false,
  callId,
  aiOutcome,
  aiConfidence,
  analysisStatus = 'completed',
  commercialSummary,
  onOutcomeOverride,
  onReanalyze,
}) => {
  const [isAiPaused, setIsAiPaused] = useState(false);
  const [showKeypad, setShowKeypad] = useState(false);
  const [showOverrideModal, setShowOverrideModal] = useState(false);
  const [overrideOutcome, setOverrideOutcome] = useState('QUALIFIED');
  const [overrideReason, setOverrideReason] = useState('');
  const [isSubmittingOverride, setIsSubmittingOverride] = useState(false);
  const [isReanalyzing, setIsReanalyzing] = useState(false);

  const toggleAi = () => {
    const next = !isAiPaused;
    setIsAiPaused(next);
    onPauseAiToggle?.(next);
  };

  const handleOverrideSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideReason.trim() || overrideReason.trim().length < 3) return;
    setIsSubmittingOverride(true);
    try {
      if (onOutcomeOverride) {
        await onOutcomeOverride(overrideOutcome, overrideReason.trim());
      } else if (callId) {
        await fetch(`/api/calls/${callId}/override-outcome`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ disposition: overrideOutcome, reason: overrideReason.trim() }),
        });
      }
      setShowOverrideModal(false);
      setOverrideReason('');
    } catch (err) {
      console.error('Failed to submit outcome override:', err);
    } finally {
      setIsSubmittingOverride(false);
    }
  };

  const handleTriggerReanalyze = async () => {
    if (isReanalyzing) return;
    setIsReanalyzing(true);
    try {
      if (onReanalyze) {
        await onReanalyze();
      } else if (callId) {
        await fetch(`/api/calls/${callId}/analyze`, { method: 'POST' });
      }
    } catch (err) {
      console.error('Failed to trigger re-analysis:', err);
    } finally {
      setIsReanalyzing(false);
    }
  };

  // Outcome badge styling
  const getOutcomeBadgeStyle = (outcome: string) => {
    const o = outcome.toUpperCase();
    if (o === 'QUALIFIED') {
      return 'bg-emerald-950/70 border-emerald-500/40 text-emerald-300';
    }
    if (o === 'COMMERCIAL_DISCUSSION' || o === 'MEETING_BOOKED') {
      return 'bg-teal-950/70 border-teal-500/40 text-teal-300';
    }
    if (o === 'CALLBACK_REQUESTED' || o === 'CALLBACK') {
      return 'bg-amber-950/70 border-amber-500/40 text-amber-300';
    }
    if (o === 'NEEDS_REVIEW' || o === 'ENGAGED' || o === 'INTERESTED') {
      return 'bg-blue-950/70 border-blue-500/40 text-blue-300';
    }
    if (o === 'DO_NOT_CALL' || o === 'DNC') {
      return 'bg-red-950/70 border-red-500/40 text-red-300';
    }
    if (o === 'NO_ANSWER' || o === 'BUSY' || o === 'VOICEMAIL') {
      return 'bg-zinc-900 border-zinc-700 text-zinc-300';
    }
    return 'bg-surface-secondary border-border text-on-surface';
  };

  return (
    <div className={embedded ? 'flex flex-col gap-3.5 border-t border-border bg-surface-elevated/80 p-4' : 'rm-card flex flex-col gap-3.5 p-5'}>
      {/* Primary Action Buttons Row */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          {/* Mute Button */}
          <button
            onClick={onMuteToggle}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-[13px] font-semibold transition-colors border ${isMuted
              ? 'bg-error/15 text-error border-error/40'
              : 'bg-surface text-on-surface hover:bg-surface-secondary border-border'
              }`}
            type="button"
            title={isMuted ? 'Unmute microphone' : 'Mute microphone'}
          >
            <Icon name={isMuted ? 'mic_off' : 'mic'} size={17} />
            <span>{isMuted ? 'Muted' : 'Mute'}</span>
          </button>

          {/* Keypad Toggle Button */}
          <button
            onClick={() => setShowKeypad(!showKeypad)}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-[13px] font-semibold transition-colors border ${showKeypad
              ? 'bg-primary/15 text-primary border-primary'
              : 'bg-surface text-on-surface hover:bg-surface-secondary border-border'
              }`}
            type="button"
            title="Open phone keypad"
          >
            <Icon name="dialpad" size={17} />
            <span>Keypad</span>
          </button>

          {/* Pause AI Button */}
          <button
            onClick={toggleAi}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-[13px] font-semibold transition-colors border ${isAiPaused
              ? 'bg-warning/15 text-warning border-warning/40'
              : 'bg-surface text-on-surface hover:bg-surface-secondary border-border'
              }`}
            type="button"
            title={isAiPaused ? 'Resume AI Agent' : 'Pause AI Agent'}
          >
            <Icon name={isAiPaused ? 'play_arrow' : 'pause'} size={17} />
            <span>{isAiPaused ? 'Resume AI' : 'Pause AI'}</span>
          </button>
        </div>

        {/* Action Button: Start Call, End Call, or Autonomous Runner Indicator */}
        {isCallActive ? (
          <button
            onClick={onHangup}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold text-[13.5px] transition-colors shadow-sm"
            type="button"
          >
            <Icon name="call_end" size={17} />
            <span>End Call</span>
          </button>
        ) : isAutonomousCampaign ? (
          <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-emerald-950/60 border border-emerald-500/30 text-emerald-300 text-[12.5px] font-medium shadow-sm">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
            </span>
            <span>Autonomous Campaign Active</span>
          </div>
        ) : (
          <button
            onClick={onStartCall}
            disabled={!canStartCall || isStartingCall || isCallActive}
            className="flex items-center gap-2 px-5 py-2 rounded-lg bg-[#4E8B72] hover:bg-[#5FA788] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-[13.5px] transition-colors shadow-sm"
            type="button"
          >
            <Icon
              name={isStartingCall ? 'autorenew' : 'phone'}
              size={17}
              className={isStartingCall ? 'animate-spin' : ''}
            />
            <span>{isStartingCall ? 'Connecting Call...' : 'Start Call'}</span>
          </button>
        )}
      </div>

      {/* DTMF Keypad Drawer */}
      {showKeypad && (
        <div className="pt-2 border-t border-border">
          <DtmfKeypad onSendDtmf={(tone: string) => onSendDtmf?.(tone)} />
        </div>
      )}

      {/* Automated AI Post-Call Decision Strip (Replacing Manual Outcome Buttons) */}
      <div className="pt-2.5 border-t border-border flex items-center justify-between flex-wrap gap-2.5">
        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-on-surface-muted uppercase tracking-wider">
            <Icon name="psychology" size={15} className="text-[#4E8B72]" />
            <span>AI Decision Engine:</span>
          </div>

          {isCallActive ? (
            <div className="flex items-center gap-2 px-3 py-1 rounded-md bg-surface text-on-surface-variant text-[12.5px] border border-border">
              <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse"></span>
              <span>Call in progress · Live conversational extraction</span>
            </div>
          ) : aiOutcome ? (
            <div className={`flex items-center gap-2 px-3 py-1 rounded-md text-[12.5px] font-semibold border ${getOutcomeBadgeStyle(aiOutcome)}`}>
              <span>{aiOutcome}</span>
              {aiConfidence !== null && aiConfidence !== undefined && (
                <span className="text-[11px] opacity-80 tabular-nums">
                  ({Math.round(aiConfidence * 100)}% conf)
                </span>
              )}
            </div>
          ) : analysisStatus === 'pending' ? (
            <div className="flex items-center gap-2 px-3 py-1 rounded-md bg-surface text-on-surface-variant text-[12.5px] border border-border">
              <span className="h-2 w-2 rounded-full bg-blue-400 animate-spin"></span>
              <span>Claude post-call analysis pending...</span>
            </div>
          ) : (
            <div className="px-3 py-1 rounded-md bg-surface text-on-surface-muted text-[12px] border border-border">
              No outcome recorded yet (Automatic on call completion)
            </div>
          )}

          {commercialSummary && (
            <span className="hidden xl:inline-block max-w-md truncate text-[11.5px] text-on-surface-muted" title={commercialSummary}>
              {commercialSummary}
            </span>
          )}
        </div>

        {/* Admin Override & Re-analyze Controls */}
        <div className="flex items-center gap-2">
          {callId && (
            <button
              type="button"
              onClick={handleTriggerReanalyze}
              disabled={isReanalyzing || isCallActive}
              className="px-2.5 py-1 rounded-md text-[11.5px] font-medium border border-border bg-surface hover:bg-surface-secondary text-on-surface-variant transition-colors disabled:opacity-50"
              title="Re-run Claude post-call intelligence analysis"
            >
              {isReanalyzing ? 'Analyzing...' : 'Re-analyze'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowOverrideModal(true)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-medium border border-border bg-surface hover:bg-surface-secondary text-on-surface-variant transition-colors"
            title="Admin Override: modify outcome with mandatory audit justification"
          >
            <Icon name="tune" size={13} />
            <span>Admin Override</span>
          </button>
        </div>
      </div>

      {/* Admin Override Dialog Modal */}
      {showOverrideModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-xl border border-border bg-[#131916] p-5 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <div className="flex items-center gap-2">
                <Icon name="gavel" size={18} className="text-[#4E8B72]" />
                <h3 className="text-[14px] font-semibold text-white">Admin Outcome Override</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowOverrideModal(false)}
                className="text-zinc-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleOverrideSubmit} className="mt-4 flex flex-col gap-4">
              <p className="text-[12px] text-zinc-400">
                This will authoritatively override the AI decision in the CRM and record an immutable event in the audit log.
              </p>

              <div>
                <label className="block text-[12px] font-medium text-zinc-300 mb-1">
                  Target Outcome
                </label>
                <select
                  value={overrideOutcome}
                  onChange={(e) => setOverrideOutcome(e.target.value)}
                  className="w-full rounded-lg border border-border bg-[#0B0F10] px-3 py-2 text-[13px] text-white focus:border-[#4E8B72] focus:outline-hidden"
                >
                  <option value="QUALIFIED">QUALIFIED (Technical Evaluation)</option>
                  <option value="COMMERCIAL_DISCUSSION">COMMERCIAL DISCUSSION (Proposal Requested)</option>
                  <option value="NEEDS_REVIEW">NEEDS REVIEW (Engaged / Partial Spec)</option>
                  <option value="CALLBACK_REQUESTED">CALLBACK REQUESTED</option>
                  <option value="NOT_INTERESTED">NOT INTERESTED</option>
                  <option value="DO_NOT_CALL">DO NOT CALL (DNC)</option>
                </select>
              </div>

              <div>
                <label className="block text-[12px] font-medium text-zinc-300 mb-1">
                  Justification / Reason (Mandatory for Audit Trail)
                </label>
                <textarea
                  required
                  rows={3}
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="Explain why human judgment differs from automated analysis..."
                  className="w-full rounded-lg border border-border bg-[#0B0F10] p-2.5 text-[12.5px] text-white focus:border-[#4E8B72] focus:outline-hidden placeholder:text-zinc-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowOverrideModal(false)}
                  className="px-3.5 py-1.5 rounded-lg text-[12.5px] font-medium text-zinc-400 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingOverride || overrideReason.trim().length < 3}
                  className="px-4 py-1.5 rounded-lg text-[12.5px] font-semibold bg-[#4E8B72] hover:bg-[#5FA788] disabled:opacity-50 text-white transition-colors"
                >
                  {isSubmittingOverride ? 'Saving...' : 'Confirm Override'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
