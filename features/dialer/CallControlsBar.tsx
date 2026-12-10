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
          {/* Mute Button (disabled when idle — fixes B49) */}
          <button
            onClick={onMuteToggle}
            disabled={!isCallActive}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-[13px] font-semibold transition-colors border disabled:opacity-40 disabled:cursor-not-allowed ${isMuted
              ? 'bg-error/15 text-error border-error/40'
              : 'bg-surface text-on-surface hover:bg-surface-secondary border-border'
              }`}
            type="button"
            title={!isCallActive ? 'Available during a live call' : isMuted ? 'Unmute microphone' : 'Mute microphone'}
          >
            <Icon name={isMuted ? 'mic_off' : 'mic'} size={17} />
            <span>{isMuted ? 'Muted' : 'Mute'}</span>
          </button>

          {/* Keypad Toggle Button (disabled when idle — fixes B49) */}
          <button
            onClick={() => setShowKeypad(!showKeypad)}
            disabled={!isCallActive}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-[13px] font-semibold transition-colors border disabled:opacity-40 disabled:cursor-not-allowed ${showKeypad
              ? 'bg-primary/15 text-primary border-primary'
              : 'bg-surface text-on-surface hover:bg-surface-secondary border-border'
              }`}
            type="button"
            title={!isCallActive ? 'Available during a live call' : 'Open phone keypad'}
          >
            <Icon name="dialpad" size={17} />
            <span>Keypad</span>
          </button>

          {/* Pause AI Button (disabled when idle — fixes B49) */}
          <button
            onClick={toggleAi}
            disabled={!isCallActive}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-[13px] font-semibold transition-colors border disabled:opacity-40 disabled:cursor-not-allowed ${isAiPaused
              ? 'bg-warning/15 text-warning border-warning/40'
              : 'bg-surface text-on-surface hover:bg-surface-secondary border-border'
              }`}
            type="button"
            title={!isCallActive ? 'Available during a live call' : isAiPaused ? 'Resume AI Agent' : 'Pause AI Agent'}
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
            <Icon name="psychology" size={15} className="text-primary" />
            <span>Call Outcome:</span>
          </div>

          {isCallActive ? (
            <div className="flex items-center gap-2 px-3 py-1 rounded-md bg-surface text-on-surface-variant text-[12.5px] border border-border">
              <span className="h-2 w-2 rounded-full bg-warning animate-pulse"></span>
              <span>On call · capturing notes automatically</span>
            </div>
          ) : aiOutcome ? (
            <div className={`flex items-center gap-2 px-3 py-1 rounded-md text-[12.5px] font-semibold border ${getOutcomeBadgeStyle(aiOutcome)}`}>
              <span>{aiOutcome}</span>
              {aiConfidence !== null && aiConfidence !== undefined && (
                <span className="text-[11px] opacity-80 tabular-nums">
                  ({Math.round(aiConfidence * 100)}%)
                </span>
              )}
            </div>
          ) : analysisStatus === 'pending' ? (
            <div className="flex items-center gap-2 px-3 py-1 rounded-md bg-surface text-on-surface-variant text-[12.5px] border border-border">
              <span className="h-2 w-2 rounded-full bg-primary animate-spin"></span>
              <span>Preparing call summary...</span>
            </div>
          ) : (
            <div className="px-3 py-1 rounded-md bg-surface text-on-surface-muted text-[12px] border border-border">
              Outcome updates automatically when a call ends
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
              title="Re-run call summary and extraction"
            >
              {isReanalyzing ? 'Analyzing...' : 'Re-run analysis'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowOverrideModal(true)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-medium border border-border bg-surface hover:bg-surface-secondary text-on-surface-variant transition-colors"
            title="Change call outcome with an audit reason"
          >
            <Icon name="tune" size={13} />
            <span>Change outcome</span>
          </button>
        </div>
      </div>

      {/* Change Outcome Modal (matches app theme — fixes B50) */}
      {showOverrideModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[1px]"
          onClick={() => setShowOverrideModal(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-border bg-surface p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <div className="flex items-center gap-2">
                <Icon name="gavel" size={18} className="text-primary" />
                <h3 className="text-[14px] font-semibold text-on-surface">Change Call Outcome</h3>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setShowOverrideModal(false)}
                className="text-on-surface-variant hover:text-on-surface"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleOverrideSubmit} className="mt-4 flex flex-col gap-4">
              <p className="text-[12px] text-on-surface-variant">
                Update the outcome for this call and record your reason in the activity log.
              </p>

              <div>
                <label className="block text-[12px] font-medium text-on-surface mb-1">
                  New Outcome
                </label>
                <select
                  value={overrideOutcome}
                  onChange={(e) => setOverrideOutcome(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[13px] text-on-surface focus:border-primary focus:outline-none"
                >
                  <option value="QUALIFIED">Interested: has material</option>
                  <option value="CALLBACK_REQUESTED">Callback requested</option>
                  <option value="NOT_INTERESTED">Not interested / no material</option>
                  <option value="WRONG_CONTACT">Wrong contact / gatekeeper</option>
                  <option value="HUNG_UP_EARLY">Hung up early</option>
                  <option value="NO_ANSWER">No answer</option>
                  <option value="VOICEMAIL">Voicemail</option>
                  <option value="BUSY">Busy</option>
                  <option value="DO_NOT_CALL">Do Not Call</option>
                </select>
              </div>

              <div>
                <label className="block text-[12px] font-medium text-on-surface mb-1">
                  Reason (required)
                </label>
                <textarea
                  required
                  rows={3}
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="Explain why you are updating this outcome..."
                  className="w-full rounded-lg border border-border bg-surface-secondary p-2.5 text-[12.5px] text-on-surface focus:border-primary focus:outline-none placeholder:text-on-surface-muted"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowOverrideModal(false)}
                  className="px-3.5 py-1.5 rounded-lg text-[12.5px] font-medium text-on-surface-variant hover:text-on-surface"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingOverride || overrideReason.trim().length < 3}
                  className="px-4 py-1.5 rounded-lg text-[12.5px] font-semibold bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary transition-colors"
                >
                  {isSubmittingOverride ? 'Saving...' : 'Save Outcome'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
