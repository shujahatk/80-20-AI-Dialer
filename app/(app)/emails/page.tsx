'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Mail,
  Sparkles,
  Upload,
  Send,
  Eye,
  CheckCircle2,
  AlertCircle,
  Clock,
  RefreshCw,
  Search,
  Filter,
  Users,
  Megaphone,
  Paperclip,
  Check,
  ChevronRight,
  ChevronLeft,
  X,
  FileText,
  Building2,
  ShieldCheck,
  BadgeAlert,
  ArrowUpRight,
  Sliders,
  Info,
} from 'lucide-react';
import { PageShell } from '@/components/ui/page-shell';
import { Badge } from '@/components/ui/badge';
import { authenticatedFetch } from '@/lib/api/client';
import dynamic from 'next/dynamic';
import { OutcomeTemplatesEditor } from '@/features/emails/OutcomeTemplatesEditor';
import { SupplierRepliesInbox } from '@/features/emails/SupplierRepliesInbox';
import { EmailSenderSettingsPanel } from '@/features/emails/EmailSenderSettingsPanel';
import { EmailTemplatesManager } from '@/features/emails/EmailTemplatesManager';
import { EmailCampaignsTab } from '@/features/emails/EmailCampaignsTab';

const NewCampaignModal = dynamic(
  () => import('@/features/campaigns/NewCampaignModal').then((m) => m.NewCampaignModal),
  { ssr: false }
);

interface LeadItem {
  id: string;
  name: string;
  company: string;
  email: string | null;
  status: string;
  isDnc: boolean;
  product?: string | null;
  city?: string | null;
}

interface CampaignItem {
  id: string;
  name: string;
  status: string;
}

interface EmailPreviewItem {
  leadId: string;
  leadName: string;
  leadCompany: string;
  leadEmail: string;
  leadStatus: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  sourceFactsUsed: string[];
  missingInfoWarnings: string[];
  eligible: boolean;
  eligibilityBlockers: string[];
  confidence?: number;
}

interface EmailHistoryItem {
  id: string;
  toEmail: string;
  fromEmail: string;
  subject: string;
  status: string;
  resendId: string | null;
  acceptedAt: string | null;
  deliveredAt: string | null;
  bouncedAt: string | null;
  lastError: string | null;
  createdAt: string;
  lead?: { id: string; name: string; company: string } | null;
  campaign?: { id: string; name: string } | null;
}

export default function EmailWorkspacePage() {
  const [activeTab, setActiveTab] = useState<
    'email_campaigns' | 'templates' | 'compose' | 'replies' | 'history' | 'settings'
  >('email_campaigns');
  const [templateSubTab, setTemplateSubTab] = useState<'library' | 'outcomes'>('library');
  const [showNewEmailCampaignModal, setShowNewEmailCampaignModal] = useState<boolean>(false);
  const [emailCampaignsRefreshKey, setEmailCampaignsRefreshKey] = useState<number>(0);
  const [mode, setMode] = useState<'mode_a_uploaded' | 'mode_b_generated'>('mode_a_uploaded');

  // Campaigns & Leads Data
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string>('');
  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [isLoadingLeads, setIsLoadingLeads] = useState<boolean>(false);
  const [leadFilterStatus, setLeadFilterStatus] = useState<'all' | 'qualified_only' | 'has_email'>('qualified_only');
  const [leadSearch, setLeadSearch] = useState<string>('');

  // Mode A Fields
  const [modeASubject, setModeASubject] = useState<string>(
    'Commercial Follow-Up for {{company_name}} — {{material_interest}}'
  );
  const [modeABody, setModeABody] = useState<string>(
    'Dear {{contact_name}},\n\nThank you for discussing {{company_name}}\'s requirements for {{material_interest}} with our commercial desk.\n\nWe have noted your interest in {{estimated_volume}} of {{material_grade}} for delivery to {{location}}.\n\nNext steps: {{next_steps}}.\n\nPlease reply with your target delivery timeframe so we can issue your formal commercial quotation.'
  );

  // Mode B Fields
  const [modeBObjective, setModeBObjective] = useState<string>(
    'Re-engage qualified procurement leads for long-term raw materials supply'
  );
  const [modeBAudience, setModeBAudience] = useState<string>(
    'Industrial procurement managers and materials buyers'
  );
  const [modeBPurpose, setModeBPurpose] = useState<string>(
    'Commercial follow-up and technical specification review'
  );
  const [modeBTone, setModeBTone] = useState<'professional' | 'executive' | 'concise' | 'friendly' | 'direct'>(
    'executive'
  );
  const [modeBProductInfo, setModeBProductInfo] = useState<string>(
    'Prime & secondary industrial metals, bulk scrap, and recycled alloy ingots'
  );
  const [modeBCta, setModeBCta] = useState<string>(
    'Please reply with your current monthly specification requirements to receive our indicative CIF/FOB pricing.'
  );

  // Common Settings
  const [senderName, setSenderName] = useState<string>('RM Commercial Desk');
  const [companySignature, setCompanySignature] = useState<string>(
    'Best regards,\nCommercial Trading Team\nRM Resources Global\nsales@rmrg.be'
  );
  const [attachments, setAttachments] = useState<Array<{ filename: string; path?: string }>>([]);
  const [newAttachmentName, setNewAttachmentName] = useState<string>('');

  // Previews & Generation State
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [previews, setPreviews] = useState<EmailPreviewItem[]>([]);
  const [selectedPreviewIndex, setSelectedPreviewIndex] = useState<number>(0);
  const [showPreviewModal, setShowPreviewModal] = useState<boolean>(false);
  const [generationFeedback, setGenerationFeedback] = useState<string | null>(null);

  // Send & Review States
  const [isSending, setIsSending] = useState<boolean>(false);
  const [showConfirmModal, setShowConfirmModal] = useState<boolean>(false);
  const [showTestModal, setShowTestModal] = useState<boolean>(false);
  const [testEmailAddress, setTestEmailAddress] = useState<string>('');
  const [isSendingTest, setIsSendingTest] = useState<boolean>(false);
  const [sendResultNotification, setSendResultNotification] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Sending History States
  const [historyItems, setHistoryItems] = useState<EmailHistoryItem[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState<boolean>(false);
  const [historyFilterStatus, setHistoryFilterStatus] = useState<string>('all');
  const [historySearch, setHistorySearch] = useState<string>('');
  const [historyCounts, setHistoryCounts] = useState({
    total: 0,
    delivered: 0,
    sent: 0,
    bounced: 0,
    failed: 0,
    queued: 0,
  });

  // Load Campaigns
  const loadCampaigns = useCallback(async () => {
    try {
      const res = await authenticatedFetch('/api/campaigns');
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setCampaigns(json.data.map((c: any) => ({ id: c.id, name: c.name, status: c.status })));
      }
    } catch (e) {
      console.error('Failed to load campaigns:', e);
    }
  }, []);

  // Load Leads
  const loadLeads = useCallback(async () => {
    setIsLoadingLeads(true);
    try {
      const res = await authenticatedFetch('/api/leads?limit=100');
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        const formatted: LeadItem[] = json.data.map((l: any) => ({
          id: l.id,
          name: l.name || l.fullName || 'Unnamed prospect',
          company: l.company || l.companyName || '—',
          email: l.email || null,
          status: l.status || 'NEW',
          isDnc: Boolean(l.isDnc || l.is_dnc || l.status === 'DO_NOT_CALL'),
          product: l.product || null,
          city: l.city || null,
        }));
        setLeads(formatted);

        // Default select qualified leads that have emails and not DNC
        const qualifiedCallable = formatted
          .filter((l) => !l.isDnc && l.email && (l.status === 'QUALIFIED' || l.status === 'TECHNICAL_EVALUATION' || l.status === 'COMMERCIAL_DISCUSSION'))
          .map((l) => l.id);

        if (qualifiedCallable.length > 0) {
          setSelectedLeadIds(qualifiedCallable);
        } else {
          // Fall back to any callable leads with email
          setSelectedLeadIds(formatted.filter((l) => !l.isDnc && l.email).slice(0, 20).map((l) => l.id));
        }
      }
    } catch (e) {
      console.error('Failed to load leads:', e);
    } finally {
      setIsLoadingLeads(false);
    }
  }, []);

  // Load History
  const loadHistory = useCallback(async () => {
    setIsLoadingHistory(true);
    try {
      let url = `/api/email/history?status=${encodeURIComponent(historyFilterStatus)}`;
      if (historySearch) url += `&search=${encodeURIComponent(historySearch)}`;
      const res = await authenticatedFetch(url);
      const json = await res.json();
      if (json.success && json.data) {
        setHistoryItems(json.data.items || []);
        if (json.data.counts) {
          setHistoryCounts(json.data.counts);
        }
      }
    } catch (e) {
      console.error('Failed to load email history:', e);
    } finally {
      setIsLoadingHistory(false);
    }
  }, [historyFilterStatus, historySearch]);

  useEffect(() => {
    loadCampaigns();
    loadLeads();
  }, [loadCampaigns, loadLeads]);

  useEffect(() => {
    if (activeTab === 'history') {
      loadHistory();
    }
  }, [activeTab, loadHistory]);

  // Filtered Leads
  const filteredLeads = useMemo(() => {
    return leads.filter((l) => {
      if (leadSearch) {
        const q = leadSearch.toLowerCase();
        const match = l.name.toLowerCase().includes(q) || l.company.toLowerCase().includes(q) || (l.email && l.email.toLowerCase().includes(q));
        if (!match) return false;
      }
      if (leadFilterStatus === 'qualified_only') {
        return l.status === 'QUALIFIED' || l.status === 'TECHNICAL_EVALUATION' || l.status === 'COMMERCIAL_DISCUSSION';
      }
      if (leadFilterStatus === 'has_email') {
        return Boolean(l.email && l.email.includes('@'));
      }
      return true;
    });
  }, [leads, leadSearch, leadFilterStatus]);

  // Handle lead select all toggle
  const handleSelectAllLeads = (checked: boolean) => {
    if (checked) {
      setSelectedLeadIds(Array.from(new Set([...selectedLeadIds, ...filteredLeads.map((l) => l.id)])));
    } else {
      const filteredSet = new Set(filteredLeads.map((l) => l.id));
      setSelectedLeadIds(selectedLeadIds.filter((id) => !filteredSet.has(id)));
    }
  };

  const handleToggleLead = (id: string) => {
    setSelectedLeadIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  // Generate Previews
  const handleGeneratePreviews = async () => {
    if (selectedLeadIds.length === 0) {
      setGenerationFeedback('Please select at least one lead to personalize emails.');
      return;
    }

    setIsGenerating(true);
    setGenerationFeedback(null);
    try {
      const payload = {
        mode,
        campaignId: selectedCampaignId || undefined,
        leadIds: selectedLeadIds,
        originalSubject: modeASubject,
        originalBody: modeABody,
        objective: modeBObjective,
        targetAudience: modeBAudience,
        purpose: modeBPurpose,
        tone: modeBTone,
        productInfo: modeBProductInfo,
        cta: modeBCta,
        senderName,
        companySignature,
        attachments,
      };

      const res = await authenticatedFetch('/api/email/compose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      if (json.success && json.data?.previews) {
        setPreviews(json.data.previews);
        setSelectedPreviewIndex(0);
        setShowPreviewModal(true);
        setGenerationFeedback(`Successfully personalized ${json.data.previews.length} lead emails.`);
      } else {
        setGenerationFeedback(json.error || 'Failed to personalize emails.');
      }
    } catch (err: any) {
      setGenerationFeedback(err.message || 'Error communicating with personalization engine.');
    } finally {
      setIsGenerating(false);
    }
  };

  // Dispatch Approved Emails
  const handleDispatchApprovedEmails = async () => {
    if (previews.length === 0) return;

    setIsSending(true);
    setShowConfirmModal(false);
    setSendResultNotification(null);

    try {
      const emailsToSend = previews
        .filter((p) => p.eligible)
        .map((p) => ({
          leadId: p.leadId,
          toEmail: p.leadEmail,
          subject: p.subject,
          textBody: p.textBody,
          htmlBody: p.htmlBody,
          attachments,
        }));

      const res = await authenticatedFetch('/api/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campaignId: selectedCampaignId || undefined,
          mode,
          emails: emailsToSend,
        }),
      });

      const json = await res.json();
      if (json.success && json.summary) {
        setSendResultNotification({
          type: 'success',
          message: `Dispatched ${json.summary.sent} emails successfully (${json.summary.suppressed} suppressed, ${json.summary.failed} failed).`,
        });
        // Refresh history
        loadHistory();
      } else {
        setSendResultNotification({
          type: 'error',
          message: json.error || 'Failed to dispatch emails.',
        });
      }
    } catch (err: any) {
      setSendResultNotification({
        type: 'error',
        message: err.message || 'Could not send emails. Please check your email connection in Settings.',
      });
    } finally {
      setIsSending(false);
    }
  };

  // Send Test Email
  const handleSendTestEmail = async () => {
    if (!testEmailAddress || !testEmailAddress.includes('@')) {
      alert('Please enter a valid test recipient email address.');
      return;
    }

    setIsSendingTest(true);
    try {
      const samplePreview = previews[0] || {
        subject: mode === 'mode_a_uploaded' ? modeASubject : `${modeBPurpose} — Commercial Materials`,
        textBody: mode === 'mode_a_uploaded' ? modeABody : `${modeBCta}\n\n${companySignature}`,
      };

      const res = await authenticatedFetch('/api/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          isTestSend: true,
          testRecipient: testEmailAddress,
          emails: [samplePreview],
        }),
      });

      const json = await res.json();
      if (json.success) {
        alert(`Test email successfully dispatched to ${testEmailAddress}!`);
        setShowTestModal(false);
      } else {
        alert(`Failed to send test email: ${json.error}`);
      }
    } catch (err: any) {
      alert(`Error sending test email: ${err.message}`);
    } finally {
      setIsSendingTest(false);
    }
  };

  // Add Attachment
  const handleAddAttachment = () => {
    if (!newAttachmentName.trim()) return;
    setAttachments((prev) => [...prev, { filename: newAttachmentName.trim() }]);
    setNewAttachmentName('');
  };

  const handleRemoveAttachment = (idx: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
  };

  const currentPreview = previews[selectedPreviewIndex];

  return (
    <PageShell wide>
      {/* Workspace Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-on-surface">Emails</h1>
            <span className="flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary border border-primary/30">
              <Mail className="h-3 w-3" />
              Automated Outcome Templates
            </span>
          </div>
          <p className="mt-1 text-[12.5px] text-on-surface-variant">
            Manage follow-up email templates, send manual or AI-assisted emails, read supplier replies, and review delivery history.
          </p>
        </div>

        {/* Tab Switcher & Quick Actions */}
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border bg-surface p-1">
            <button
              type="button"
              onClick={() => setActiveTab('email_campaigns')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${
                activeTab === 'email_campaigns' ? 'bg-primary/15 text-primary shadow-xs' : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <Megaphone className="h-3.5 w-3.5" />
              <span>Email Campaigns</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('templates')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${
                activeTab === 'templates' ? 'bg-primary/15 text-primary shadow-xs' : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>Templates</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('compose')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${
                activeTab === 'compose' ? 'bg-primary/15 text-primary shadow-xs' : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <Sliders className="h-3.5 w-3.5" />
              <span>Manual Send</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('replies')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${
                activeTab === 'replies' ? 'bg-primary/15 text-primary shadow-xs' : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <Mail className="h-3.5 w-3.5" />
              <span>Supplier Replies</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${
                activeTab === 'history' ? 'bg-primary/15 text-primary shadow-xs' : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>Email History ({historyCounts.total})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${
                activeTab === 'settings' ? 'bg-primary/15 text-primary shadow-xs' : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Email Settings</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowTestModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-[12px] font-medium text-on-surface hover:bg-primary/10 hover:text-white transition-colors"
          >
            <Send className="h-3.5 w-3.5 text-primary" />
            <span>Send Test</span>
          </button>
        </div>
      </div>

      {/* Notification Banner */}
      {sendResultNotification && (
        <div
          className={`mt-4 flex items-center justify-between rounded-lg p-3 text-[13px] border ${
            sendResultNotification.type === 'success'
              ? 'bg-primary/10 border-primary/30 text-primary'
              : 'bg-error-surface border-error/30 text-error'
          }`}
        >
          <div className="flex items-center gap-2">
            {sendResultNotification.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4" />
            ) : (
              <AlertCircle className="h-4 w-4" />
            )}
            <span>{sendResultNotification.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setSendResultNotification(null)}
            className="text-on-surface-variant hover:text-on-surface"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* TAB: EMAIL CAMPAIGNS */}
      {activeTab === 'email_campaigns' && (
        <div className="mt-6">
          <EmailCampaignsTab
            key={emailCampaignsRefreshKey}
            onCreateEmailCampaign={() => setShowNewEmailCampaignModal(true)}
          />
        </div>
      )}

      {/* TAB: TEMPLATES (Campaign Template Library + Outcome Templates) */}
      {activeTab === 'templates' && (
        <div className="mt-6 space-y-4">
          <div className="flex items-center gap-2 border-b border-border pb-3">
            <button
              type="button"
              onClick={() => setTemplateSubTab('library')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                templateSubTab === 'library'
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface border border-border text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Campaign Email Templates
            </button>
            <button
              type="button"
              onClick={() => setTemplateSubTab('outcomes')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                templateSubTab === 'outcomes'
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface border border-border text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Automated Outcome Templates
            </button>
          </div>
          {templateSubTab === 'library' ? (
            <EmailTemplatesManager
              sampleLeads={leads.map((l) => ({
                id: l.id,
                name: l.name,
                company: l.company,
                email: l.email,
              }))}
            />
          ) : (
            <OutcomeTemplatesEditor />
          )}
        </div>
      )}

      {/* TAB: EMAIL SETTINGS */}
      {activeTab === 'settings' && (
        <div className="mt-6">
          <EmailSenderSettingsPanel />
        </div>
      )}

      <NewCampaignModal
        isOpen={showNewEmailCampaignModal}
        defaultType="email"
        onClose={() => setShowNewEmailCampaignModal(false)}
        onCreated={() => {
          setShowNewEmailCampaignModal(false);
          setEmailCampaignsRefreshKey((k) => k + 1);
          loadCampaigns();
        }}
      />

      {/* TAB 1b: SUPPLIER REPLIES & UNMATCHED INBOX */}
      {activeTab === 'replies' && (
        <div className="mt-6">
          <SupplierRepliesInbox />
        </div>
      )}

      {/* TAB 1: COMPOSE & STUDIO */}
      {activeTab === 'compose' && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* LEFT COLUMN: Configuration, Mode, Content (7 Cols) */}
          <div className="flex flex-col gap-6 lg:col-span-7">
            {/* Mode Selector Card */}
            <div className="rounded-xl border border-border bg-surface p-4">
              <h2 className="text-[13px] font-semibold text-on-surface uppercase tracking-wider mb-3">
                1. Select Creation Mode
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setMode('mode_a_uploaded')}
                  className={`flex flex-col text-left p-3.5 rounded-lg border transition-all ${
                    mode === 'mode_a_uploaded'
                      ? 'border-primary bg-primary/10 text-white shadow-sm'
                      : 'border-border bg-surface-secondary text-on-surface-variant hover:border-primary/40'
                  }`}
                >
                  <div className="flex items-center justify-between w-full mb-1">
                    <span className="font-semibold text-[13px] text-on-surface flex items-center gap-1.5">
                      <Upload className="h-4 w-4 text-primary" />
                      Mode A — Uploaded Email
                    </span>
                    {mode === 'mode_a_uploaded' && (
                      <span className="h-2 w-2 rounded-full bg-[#5FA788]" />
                    )}
                  </div>
                  <p className="text-[11.5px] text-on-surface-variant leading-relaxed">
                    Provide your own email draft or document. Personalizes each email with verified lead facts while keeping your exact message and call to action.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setMode('mode_b_generated')}
                  className={`flex flex-col text-left p-3.5 rounded-lg border transition-all ${
                    mode === 'mode_b_generated'
                      ? 'border-primary bg-primary/10 text-white shadow-sm'
                      : 'border-border bg-surface-secondary text-on-surface-variant hover:border-primary/40'
                  }`}
                >
                  <div className="flex items-center justify-between w-full mb-1">
                    <span className="font-semibold text-[13px] text-on-surface flex items-center gap-1.5">
                      <Sparkles className="h-4 w-4 text-primary" />
                      Mode B — AI-Written
                    </span>
                    {mode === 'mode_b_generated' && (
                      <span className="h-2 w-2 rounded-full bg-[#5FA788]" />
                    )}
                  </div>
                  <p className="text-[11.5px] text-on-surface-variant leading-relaxed">
                    Define objective, audience, tone, and CTA. AI creates distinct B2B emails tailored to each lead. Zero fabrication: never invents companies or prices.
                  </p>
                </button>
              </div>
            </div>

            {/* Campaign & Metadata Card */}
            <div className="rounded-xl border border-border bg-surface p-4">
              <h2 className="text-[13px] font-semibold text-on-surface uppercase tracking-wider mb-3">
                2. Campaign & Commercial Desk Context
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                    Associated Campaign (Optional)
                  </label>
                  <select
                    value={selectedCampaignId}
                    onChange={(e) => setSelectedCampaignId(e.target.value)}
                    className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden"
                  >
                    <option value="">No campaign linked (Direct CRM Outreach)</option>
                    {campaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.status})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                    Sender Identity
                  </label>
                  <input
                    type="text"
                    value={senderName}
                    onChange={(e) => setSenderName(e.target.value)}
                    className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden"
                    placeholder="e.g. Sarah Jenkins — Commercial Trading Desk"
                  />
                </div>
              </div>
            </div>

            {/* Content Form: Mode A vs Mode B */}
            <div className="rounded-xl border border-border bg-surface p-4">
              <h2 className="text-[13px] font-semibold text-on-surface uppercase tracking-wider mb-3">
                3. {mode === 'mode_a_uploaded' ? 'Uploaded Content & Dynamic Tokens' : 'Campaign Objectives & Criteria'}
              </h2>

              {mode === 'mode_a_uploaded' ? (
                <div className="flex flex-col gap-4">
                  <div>
                    <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                      Subject Line Template
                    </label>
                    <input
                      type="text"
                      value={modeASubject}
                      onChange={(e) => setModeASubject(e.target.value)}
                      className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden font-mono"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-[12px] font-medium text-on-surface">
                        Email Body Content
                      </label>
                      <span className="text-[11px] text-on-surface-muted">
                        Click tokens below to append
                      </span>
                    </div>
                    <textarea
                      rows={8}
                      value={modeABody}
                      onChange={(e) => setModeABody(e.target.value)}
                      className="w-full rounded-lg border border-border bg-surface-secondary p-3 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden font-mono leading-relaxed"
                    />
                  </div>

                  {/* Token helper strip */}
                  <div>
                    <span className="text-[11px] font-medium text-on-surface-variant block mb-1.5">
                      Verified Facts Tokens:
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        '{{contact_name}}',
                        '{{company_name}}',
                        '{{material_interest}}',
                        '{{estimated_volume}}',
                        '{{material_grade}}',
                        '{{location}}',
                        '{{timeline}}',
                        '{{next_steps}}',
                      ].map((token) => (
                        <button
                          key={token}
                          type="button"
                          onClick={() => setModeABody((prev) => `${prev} ${token}`)}
                          className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-mono text-primary hover:bg-primary/15 transition-colors"
                        >
                          + {token}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                        Campaign Objective
                      </label>
                      <input
                        type="text"
                        value={modeBObjective}
                        onChange={(e) => setModeBObjective(e.target.value)}
                        className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden"
                      />
                    </div>

                    <div>
                      <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                        Target Audience
                      </label>
                      <input
                        type="text"
                        value={modeBAudience}
                        onChange={(e) => setModeBAudience(e.target.value)}
                        className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                        Email Purpose
                      </label>
                      <input
                        type="text"
                        value={modeBPurpose}
                        onChange={(e) => setModeBPurpose(e.target.value)}
                        className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden"
                      />
                    </div>

                    <div>
                      <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                        Tone & Voice
                      </label>
                      <select
                        value={modeBTone}
                        onChange={(e: any) => setModeBTone(e.target.value)}
                        className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden"
                      >
                        <option value="executive">Executive & Authoritative</option>
                        <option value="professional">Professional & Technical</option>
                        <option value="concise">Concise & Direct</option>
                        <option value="friendly">Friendly Commercial</option>
                        <option value="direct">Direct Action-Oriented</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                      Product / Material Information
                    </label>
                    <input
                      type="text"
                      value={modeBProductInfo}
                      onChange={(e) => setModeBProductInfo(e.target.value)}
                      className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden"
                    />
                  </div>

                  <div>
                    <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                      Desired Call to Action (CTA)
                    </label>
                    <textarea
                      rows={2}
                      value={modeBCta}
                      onChange={(e) => setModeBCta(e.target.value)}
                      className="w-full rounded-lg border border-border bg-surface-secondary p-3 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden"
                    />
                  </div>
                </div>
              )}

              {/* Attachments & Signature strip */}
              <div className="mt-4 pt-4 border-t border-border grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                    Company Signature Block
                  </label>
                  <textarea
                    rows={3}
                    value={companySignature}
                    onChange={(e) => setCompanySignature(e.target.value)}
                    className="w-full rounded-lg border border-border bg-surface-secondary p-2 text-[11.5px] text-on-surface font-mono focus:border-primary focus:outline-hidden"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                    Campaign Attachments
                  </label>
                  <div className="flex gap-2 mb-2">
                    <input
                      type="text"
                      placeholder="e.g. RM_Materials_Spec_2027.pdf"
                      value={newAttachmentName}
                      onChange={(e) => setNewAttachmentName(e.target.value)}
                      className="grow rounded-lg border border-border bg-surface-secondary px-2.5 py-1.5 text-[12px] text-on-surface focus:outline-hidden"
                    />
                    <button
                      type="button"
                      onClick={handleAddAttachment}
                      className="rounded-lg bg-primary/15 px-3 py-1.5 text-[12px] font-medium text-primary hover:bg-[#283B32] transition-colors"
                    >
                      Add
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {attachments.map((att, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1 rounded-md bg-primary/10 border border-primary/30 px-2 py-0.5 text-[11px] text-primary"
                      >
                        <Paperclip className="h-3 w-3" />
                        {att.filename}
                        <button
                          type="button"
                          onClick={() => handleRemoveAttachment(idx)}
                          className="hover:text-red-400 ml-1"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    {attachments.length === 0 && (
                      <span className="text-[11px] text-on-surface-muted italic">No attachments attached</span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: Lead Selection & Actions (5 Cols) */}
          <div className="flex flex-col gap-6 lg:col-span-5">
            <div className="rounded-xl border border-border bg-surface p-4 flex flex-col h-full">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h2 className="text-[13px] font-semibold text-on-surface uppercase tracking-wider">
                    4. Eligible Recipient Selection
                  </h2>
                  <p className="text-[11.5px] text-on-surface-variant mt-0.5">
                    {selectedLeadIds.length} leads selected ({filteredLeads.length} visible)
                  </p>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setLeadFilterStatus('qualified_only')}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                      leadFilterStatus === 'qualified_only'
                        ? 'bg-primary/15 text-primary'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    Qualified
                  </button>
                  <button
                    type="button"
                    onClick={() => setLeadFilterStatus('has_email')}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                      leadFilterStatus === 'has_email'
                        ? 'bg-primary/15 text-primary'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    Has Email
                  </button>
                  <button
                    type="button"
                    onClick={() => setLeadFilterStatus('all')}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                      leadFilterStatus === 'all'
                        ? 'bg-primary/15 text-primary'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    All
                  </button>
                </div>
              </div>

              {/* Search Strip */}
              <div className="relative mb-3">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-on-surface-muted" />
                <input
                  type="text"
                  placeholder="Search lead by name, company, or email..."
                  value={leadSearch}
                  onChange={(e) => setLeadSearch(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface-secondary pl-8 pr-3 py-1.5 text-[12px] text-on-surface focus:border-primary focus:outline-hidden"
                />
              </div>

              {/* Leads Table Container */}
              <div className="grow overflow-y-auto max-h-[380px] rounded-lg border border-border bg-surface-secondary">
                {isLoadingLeads ? (
                  <div className="flex items-center justify-center p-8 text-on-surface-muted text-[12px]">
                    <RefreshCw className="h-4 w-4 animate-spin mr-2" />
                    Loading CRM leads...
                  </div>
                ) : filteredLeads.length === 0 ? (
                  <div className="p-8 text-center text-on-surface-muted text-[12px]">
                    No leads matching criteria.
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {/* Header Row */}
                    <div className="flex items-center justify-between p-2.5 bg-surface text-[11px] font-semibold text-on-surface-variant">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={
                            filteredLeads.length > 0 &&
                            filteredLeads.every((l) => selectedLeadIds.includes(l.id))
                          }
                          onChange={(e) => handleSelectAllLeads(e.target.checked)}
                          className="rounded border-zinc-700 bg-zinc-900 text-primary focus:ring-0"
                        />
                        <span>Select All ({filteredLeads.length})</span>
                      </label>
                      <span>Qualification Status</span>
                    </div>

                    {/* Lead Rows */}
                    {filteredLeads.map((lead) => {
                      const isSelected = selectedLeadIds.includes(lead.id);
                      return (
                        <div
                          key={lead.id}
                          onClick={() => handleToggleLead(lead.id)}
                          className={`flex items-center justify-between p-2.5 text-[12px] cursor-pointer transition-colors ${
                            isSelected ? 'bg-primary/10/50 hover:bg-primary/10' : 'hover:bg-surface'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 overflow-hidden">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => {}} // handled by parent div
                              className="rounded border-zinc-700 bg-zinc-900 text-primary focus:ring-0"
                            />
                            <div className="truncate">
                              <p className="font-medium text-white truncate">{lead.name}</p>
                              <p className="text-[11px] text-on-surface-variant truncate">
                                {lead.company} {lead.email ? `· ${lead.email}` : '· (No email)'}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0 ml-2">
                            {lead.isDnc ? (
                              <span className="rounded bg-red-950/70 border border-red-900 px-1.5 py-0.5 text-[10px] text-red-400">
                                DNC
                              </span>
                            ) : lead.status === 'QUALIFIED' || lead.status === 'TECHNICAL_EVALUATION' || lead.status === 'COMMERCIAL_DISCUSSION' ? (
                              <span className="rounded bg-primary/15 border border-primary/30 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                Qualified
                              </span>
                            ) : (
                              <span className="rounded bg-zinc-900 border border-zinc-800 px-1.5 py-0.5 text-[10px] text-on-surface-variant">
                                {lead.status}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="mt-4 pt-4 border-t border-border flex flex-col gap-2">
                <button
                  type="button"
                  onClick={handleGeneratePreviews}
                  disabled={isGenerating || selectedLeadIds.length === 0}
                  className="flex items-center justify-center gap-2 rounded-lg bg-primary hover:bg-primary-hover px-4 py-2.5 text-[13px] font-semibold text-on-surface shadow-sm transition-colors disabled:opacity-50"
                >
                  <Eye className="h-4 w-4" />
                  <span>
                    {isGenerating
                      ? 'Personalizing with AI...'
                      : `Personalize & Preview (${selectedLeadIds.length} Selected)`}
                  </span>
                </button>

                {previews.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowPreviewModal(true)}
                      className="grow flex items-center justify-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-2 text-[12px] font-medium text-white hover:bg-primary/10 transition-colors"
                    >
                      <Eye className="h-3.5 w-3.5 text-primary" />
                      <span>Inspect Previews ({previews.length})</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowConfirmModal(true)}
                      className="grow flex items-center justify-center gap-1.5 rounded-lg bg-primary/15 border border-primary/30 px-3 py-2 text-[12px] font-medium text-primary hover:bg-[#283B32] transition-colors"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>Review & Send</span>
                    </button>
                  </div>
                )}

                {generationFeedback && (
                  <p className="text-[11.5px] text-center text-on-surface-variant mt-1">
                    {generationFeedback}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: DELIVERY HISTORY & TELEMETRY */}
      {activeTab === 'history' && (
        <div className="mt-6 flex flex-col gap-6">
          {/* Metrics Row */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Total Dispatched', value: historyCounts.total, color: 'text-white' },
              { label: 'Delivered', value: historyCounts.delivered, color: 'text-primary' },
              { label: 'Sent / Accepted', value: historyCounts.sent, color: 'text-on-surface' },
              { label: 'Queued', value: historyCounts.queued, color: 'text-amber-400' },
              { label: 'Bounced', value: historyCounts.bounced, color: 'text-red-400' },
              { label: 'Failed', value: historyCounts.failed, color: 'text-red-400' },
            ].map((stat, idx) => (
              <div key={idx} className="rounded-xl border border-border bg-surface p-3 text-center">
                <span className="block text-[11px] font-medium text-on-surface-variant uppercase tracking-wider mb-1">
                  {stat.label}
                </span>
                <span className={`text-xl font-bold tracking-tight ${stat.color}`}>
                  {stat.value.toLocaleString()}
                </span>
              </div>
            ))}
          </div>

          {/* History Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-3">
            <div className="flex items-center gap-2 grow max-w-md">
              <Search className="h-4 w-4 text-on-surface-muted" />
              <input
                type="text"
                placeholder="Search delivery history by recipient or subject..."
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                className="w-full rounded-md border border-border bg-surface-secondary px-3 py-1.5 text-[12px] text-on-surface focus:outline-hidden"
              />
            </div>

            <div className="flex items-center gap-2">
              <select
                value={historyFilterStatus}
                onChange={(e) => setHistoryFilterStatus(e.target.value)}
                className="rounded-md border border-border bg-surface-secondary px-3 py-1.5 text-[12px] text-on-surface focus:outline-hidden"
              >
                <option value="all">All Delivery States</option>
                <option value="delivered">Delivered</option>
                <option value="accepted">Sent / Accepted</option>
                <option value="queued">Queued</option>
                <option value="bounced">Bounced</option>
                <option value="failed">Failed</option>
              </select>

              <button
                type="button"
                onClick={loadHistory}
                disabled={isLoadingHistory}
                className="flex items-center gap-1.5 rounded-md border border-border bg-surface-secondary px-3 py-1.5 text-[12px] text-on-surface hover:text-primary"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isLoadingHistory ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {/* History Table */}
          <div className="rounded-xl border border-border bg-surface overflow-hidden">
            {isLoadingHistory ? (
              <div className="flex items-center justify-center p-12 text-on-surface-muted text-[12.5px]">
                <RefreshCw className="h-4 w-4 animate-spin mr-2" />
                Loading email history...
              </div>
            ) : historyItems.length === 0 ? (
              <div className="p-12 text-center text-on-surface-muted text-[12.5px]">
                No email delivery records found matching filter.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead className="border-b border-border bg-surface-secondary text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
                    <tr>
                      <th className="p-3">Recipient & Company</th>
                      <th className="p-3">Subject</th>
                      <th className="p-3">Status</th>
                      <th className="p-3">Message ID</th>
                      <th className="p-3">Dispatched At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {historyItems.map((item) => (
                      <tr key={item.id} className="hover:bg-primary/10/30 transition-colors">
                        <td className="p-3">
                          <p className="font-medium text-white">{item.toEmail}</p>
                          <p className="text-[11px] text-on-surface-variant">
                            {item.lead?.name} {item.lead?.company ? `· ${item.lead.company}` : ''}
                          </p>
                        </td>
                        <td className="p-3 max-w-[280px] truncate text-on-surface">
                          {item.subject}
                        </td>
                        <td className="p-3">
                          {item.status === 'delivered' ? (
                            <span className="inline-flex items-center gap-1 rounded bg-primary/15 border border-primary/30 px-2 py-0.5 text-[11px] font-medium text-primary">
                              <CheckCircle2 className="h-3 w-3" />
                              Delivered
                            </span>
                          ) : item.status === 'accepted' ? (
                            <span className="inline-flex items-center gap-1 rounded bg-zinc-800 border border-zinc-700 px-2 py-0.5 text-[11px] text-on-surface">
                              <Send className="h-3 w-3" />
                              Accepted
                            </span>
                          ) : item.status === 'bounced' ? (
                            <span className="inline-flex items-center gap-1 rounded bg-red-950 border border-red-900 px-2 py-0.5 text-[11px] text-red-400">
                              <AlertCircle className="h-3 w-3" />
                              Bounced
                            </span>
                          ) : item.status === 'failed' ? (
                            <span className="inline-flex items-center gap-1 rounded bg-red-950 border border-red-900 px-2 py-0.5 text-[11px] text-red-400">
                              <AlertCircle className="h-3 w-3" />
                              Failed
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-950 border border-amber-900 px-2 py-0.5 text-[11px] text-amber-400">
                              <Clock className="h-3 w-3" />
                              Queued
                            </span>
                          )}
                        </td>
                        <td className="p-3 font-mono text-[11px] text-on-surface-variant">
                          {item.resendId ? `${item.resendId.slice(0, 14)}...` : '—'}
                        </td>
                        <td className="p-3 text-on-surface-variant text-[11.5px]">
                          {new Date(item.createdAt).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* PER-LEAD PREVIEW MODAL / DRAWER */}
      {showPreviewModal && currentPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="flex flex-col w-full max-w-3xl max-h-[90vh] rounded-2xl border border-border bg-surface shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-border p-4 bg-surface-secondary">
              <div className="flex items-center gap-2">
                <span className="flex items-center justify-center h-7 w-7 rounded-lg bg-primary/15 text-primary">
                  <Eye className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-[14px] font-bold text-white">
                    Lead Personalization Preview ({selectedPreviewIndex + 1} of {previews.length})
                  </h3>
                  <p className="text-[11.5px] text-on-surface-variant">
                    Inspect tailored subject, body, and verified commercial facts prior to dispatch.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowPreviewModal(false)}
                className="text-on-surface-variant hover:text-on-surface"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Modal Body: Two column detail */}
            <div className="grow overflow-y-auto p-4 flex flex-col gap-4">
              {/* Recipient Details Strip */}
              <div className="rounded-lg border border-border bg-surface-secondary p-3 flex flex-wrap items-center justify-between gap-3 text-[12px]">
                <div>
                  <span className="text-on-surface-variant">Recipient:</span>{' '}
                  <span className="font-semibold text-on-surface">{currentPreview.leadName}</span> (
                  {currentPreview.leadCompany})
                </div>
                <div>
                  <span className="text-on-surface-variant">Email:</span>{' '}
                  <span className="font-mono text-on-surface">{currentPreview.leadEmail}</span>
                </div>
                <div>
                  {currentPreview.eligible ? (
                    <span className="inline-flex items-center gap-1 rounded bg-primary/15 border border-primary/30 px-2 py-0.5 text-[11px] font-medium text-primary">
                      <ShieldCheck className="h-3 w-3" />
                      Eligible to Send
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded bg-red-950 border border-red-900 px-2 py-0.5 text-[11px] text-red-400">
                      <BadgeAlert className="h-3 w-3" />
                      Suppressed
                    </span>
                  )}
                </div>
              </div>

              {/* Warnings if any */}
              {currentPreview.missingInfoWarnings.length > 0 && (
                <div className="rounded-lg bg-amber-950/40 border border-amber-900/50 p-2.5 text-[11.5px] text-amber-300 flex flex-col gap-1">
                  <span className="font-semibold flex items-center gap-1">
                    <Info className="h-3.5 w-3.5" />
                    Missing Information Safeguards:
                  </span>
                  {currentPreview.missingInfoWarnings.map((w, idx) => (
                    <p key={idx} className="ml-5 list-disc">
                      • {w}
                    </p>
                  ))}
                </div>
              )}

              {/* Editable Subject */}
              <div>
                <label className="block text-[11.5px] font-medium text-on-surface-variant mb-1">
                  Subject Line:
                </label>
                <input
                  type="text"
                  value={currentPreview.subject}
                  onChange={(e) => {
                    const val = e.target.value;
                    setPreviews((prev) =>
                      prev.map((p, idx) => (idx === selectedPreviewIndex ? { ...p, subject: val } : p))
                    );
                  }}
                  className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden"
                />
              </div>

              {/* Editable Body Preview */}
              <div>
                <label className="block text-[11.5px] font-medium text-on-surface-variant mb-1">
                  Personalized Body:
                </label>
                <textarea
                  rows={9}
                  value={currentPreview.textBody}
                  onChange={(e) => {
                    const val = e.target.value;
                    setPreviews((prev) =>
                      prev.map((p, idx) =>
                        idx === selectedPreviewIndex ? { ...p, textBody: val } : p
                      )
                    );
                  }}
                  className="w-full rounded-lg border border-border bg-surface-secondary p-3 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden leading-relaxed font-sans"
                />
              </div>

              {/* Source Facts Used Pill Strip */}
              {currentPreview.sourceFactsUsed.length > 0 && (
                <div>
                  <span className="text-[11px] font-medium text-on-surface-variant block mb-1">
                    Verified Source Facts Extracted:
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {currentPreview.sourceFactsUsed.map((fact, idx) => (
                      <span
                        key={idx}
                        className="rounded bg-primary/10 border border-primary/30 px-2 py-0.5 text-[10.5px] text-primary"
                      >
                        {fact}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Modal Navigation Footer */}
            <div className="flex items-center justify-between border-t border-border p-3.5 bg-surface-secondary">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={selectedPreviewIndex === 0}
                  onClick={() => setSelectedPreviewIndex((prev) => Math.max(0, prev - 1))}
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-[12px] text-on-surface hover:text-primary disabled:opacity-40"
                >
                  Previous Lead
                </button>
                <button
                  type="button"
                  disabled={selectedPreviewIndex >= previews.length - 1}
                  onClick={() =>
                    setSelectedPreviewIndex((prev) => Math.min(previews.length - 1, prev + 1))
                  }
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-[12px] text-on-surface hover:text-primary disabled:opacity-40"
                >
                  Next Lead
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(false)}
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-[12px] text-on-surface hover:text-primary"
                >
                  Done Inspecting
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPreviewModal(false);
                    setShowConfirmModal(true);
                  }}
                  className="rounded-lg bg-primary hover:bg-primary-hover px-4 py-1.5 text-[12px] font-semibold text-on-surface shadow-xs"
                >
                  Proceed to Send ({previews.filter((p) => p.eligible).length} Eligible)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* REVIEW & SEND CONFIRMATION MODAL */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="flex flex-col w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-2xl">
            <div className="flex items-center gap-3 mb-3">
              <span className="flex items-center justify-center h-9 w-9 rounded-xl bg-primary/15 text-primary">
                <Send className="h-5 w-5" />
              </span>
              <div>
                <h3 className="text-[15px] font-bold text-on-surface">Confirm Outbound Dispatch</h3>
                <p className="text-[12px] text-on-surface-variant">
                  Confirm sending emails to the eligible leads below.
                </p>
              </div>
            </div>

            <div className="rounded-lg bg-surface-secondary border border-border p-3.5 my-3 text-[12.5px] flex flex-col gap-2">
              <div className="flex justify-between">
                <span className="text-on-surface-variant">Total Previews:</span>
                <span className="font-semibold text-on-surface">{previews.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-on-surface-variant">Eligible Recipients:</span>
                <span className="font-semibold text-primary">
                  {previews.filter((p) => p.eligible).length}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-on-surface-variant">Suppressed / Invalid:</span>
                <span className="font-semibold text-amber-400">
                  {previews.filter((p) => !p.eligible).length}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-on-surface-variant">Sender Identity:</span>
                <span className="font-medium text-on-surface">{senderName}</span>
              </div>
            </div>

            <p className="text-[11.5px] text-on-surface-variant leading-relaxed mb-4">
              All deliveries are checked against suppression lists, DNC flags, and campaign authorization. Only valid, qualified prospects will receive emails.
            </p>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="rounded-lg border border-border bg-surface-secondary px-3.5 py-2 text-[12px] text-on-surface hover:text-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDispatchApprovedEmails}
                disabled={isSending}
                className="flex items-center gap-2 rounded-lg bg-primary hover:bg-primary-hover px-4 py-2 text-[12.5px] font-semibold text-on-surface shadow-sm disabled:opacity-50"
              >
                {isSending ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    <span>Dispatching...</span>
                  </>
                ) : (
                  <>
                    <Send className="h-3.5 w-3.5" />
                    <span>Authorize Dispatch</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SEND TEST EMAIL MODAL */}
      {showTestModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="flex flex-col w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[15px] font-bold text-on-surface flex items-center gap-2">
                <Send className="h-4 w-4 text-primary" />
                Send Safe Test Email
              </h3>
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                className="text-on-surface-variant hover:text-on-surface"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-[12px] text-on-surface-variant mb-4">
              Sends a single test preview to your email address so you can check formatting and signature.
            </p>

            <div className="mb-4">
              <label className="block text-[12px] font-medium text-on-surface mb-1.5">
                Test Recipient Email:
              </label>
              <input
                type="email"
                placeholder="your.email@example.com"
                value={testEmailAddress}
                onChange={(e) => setTestEmailAddress(e.target.value)}
                className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[12.5px] text-on-surface focus:border-primary focus:outline-hidden"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                className="rounded-lg border border-border bg-surface-secondary px-3.5 py-2 text-[12px] text-on-surface hover:text-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSendTestEmail}
                disabled={isSendingTest || !testEmailAddress}
                className="flex items-center gap-1.5 rounded-lg bg-primary hover:bg-primary-hover px-4 py-2 text-[12.5px] font-semibold text-on-surface disabled:opacity-50"
              >
                {isSendingTest ? 'Sending...' : 'Send Test Now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </PageShell>
  );
}
