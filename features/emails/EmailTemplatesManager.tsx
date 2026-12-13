'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  Plus,
  Copy,
  Trash2,
  Star,
  Eye,
  Save,
  CheckCircle2,
  AlertCircle,
  Power,
  Send,
  FileText,
} from 'lucide-react';
import { authenticatedFetch } from '@/lib/api/client';

export interface EmailTemplateItem {
  id: string;
  name: string;
  description: string;
  category: string;
  subject: string;
  body_text: string;
  is_default: boolean;
  is_active: boolean;
  updated_at: string;
}

const VARIABLES = [
  { token: '{{first_name}}', label: 'First Name' },
  { token: '{{last_name}}', label: 'Last Name' },
  { token: '{{full_name}}', label: 'Full Name' },
  { token: '{{company_name}}', label: 'Company Name' },
  { token: '{{email}}', label: 'Email' },
  { token: '{{phone}}', label: 'Phone' },
  { token: '{{sender_name}}', label: 'Sender Name' },
];

export function EmailTemplatesManager({
  sampleLeads = [],
}: {
  sampleLeads?: Array<{ id: string; name: string; company: string; email: string | null }>;
}) {
  const [templates, setTemplates] = useState<EmailTemplateItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Form state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('sourcing');
  const [subject, setSubject] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [isActive, setIsActive] = useState(true);

  // Live preview state
  const [previewLeadId, setPreviewLeadId] = useState<string>('');
  const [previewResult, setPreviewResult] = useState<{
    subject: string;
    textBody: string;
    valid: boolean;
    unresolvedTags: string[];
    warnings: string[];
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authenticatedFetch('/api/email/templates', { cache: 'no-store' });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setTemplates(json.data);
        if (!selectedId && !isCreating && json.data.length > 0) {
          selectTemplate(json.data[0]);
        }
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Failed to load templates.' });
    } finally {
      setLoading(false);
    }
  }, [selectedId, isCreating]);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  const selectTemplate = (tpl: EmailTemplateItem) => {
    setIsCreating(false);
    setSelectedId(tpl.id);
    setName(tpl.name);
    setDescription(tpl.description || '');
    setCategory(tpl.category || 'general');
    setSubject(tpl.subject);
    setBodyText(tpl.body_text);
    setIsDefault(tpl.is_default);
    setIsActive(tpl.is_active);
    setPreviewResult(null);
    setFeedback(null);
  };

  const startCreate = () => {
    setIsCreating(true);
    setSelectedId(null);
    setName('');
    setDescription('');
    setCategory('sourcing');
    setSubject('Material Sourcing Inquiry — {{company_name}}');
    setBodyText(
      'Dear {{first_name}},\n\nWe are reaching out from {{sender_name}} regarding surplus or post-industrial plastic materials at {{company_name}}.\n\nPlease let us know if you have current availability or a stocklist to share.\n\nBest regards,\n{{sender_name}}'
    );
    setIsDefault(false);
    setIsActive(true);
    setPreviewResult(null);
    setFeedback(null);
  };

  const insertVariable = (token: string, target: 'subject' | 'body') => {
    if (target === 'subject') {
      setSubject((prev) => `${prev}${prev.endsWith(' ') || !prev ? '' : ' '}${token}`);
    } else {
      setBodyText((prev) => `${prev}${token}`);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const url = isCreating ? '/api/email/templates' : `/api/email/templates/${selectedId}`;
      const method = isCreating ? 'POST' : 'PATCH';
      const res = await authenticatedFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          description,
          category,
          subject,
          bodyText,
          isDefault,
          isActive,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        setFeedback({ type: 'error', text: json.error || 'Could not save template.' });
        return;
      }
      setFeedback({ type: 'success', text: isCreating ? 'Template created.' : 'Template updated.' });
      setIsCreating(false);
      if (json.data?.id) {
        setSelectedId(json.data.id);
      }
      await loadTemplates();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Save failed.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async (id: string) => {
    setFeedback(null);
    try {
      const res = await authenticatedFetch(`/api/email/templates/${id}/duplicate`, { method: 'POST' });
      const json = await res.json();
      if (!json.success) {
        setFeedback({ type: 'error', text: json.error || 'Could not duplicate template.' });
        return;
      }
      setFeedback({ type: 'success', text: `Duplicated as "${json.data.name}".` });
      await loadTemplates();
      if (json.data) selectTemplate(json.data);
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Duplicate failed.' });
    }
  };

  const handleDelete = async (tpl: EmailTemplateItem) => {
    if (!confirm(`Delete template "${tpl.name}"? This cannot be undone.`)) return;
    setFeedback(null);
    try {
      const res = await authenticatedFetch(`/api/email/templates/${tpl.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.success) {
        setFeedback({ type: 'error', text: json.error || 'Could not delete template.' });
        return;
      }
      setFeedback({ type: 'success', text: `Deleted template "${tpl.name}".` });
      setSelectedId(null);
      await loadTemplates();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Delete failed.' });
    }
  };

  const handleToggleActive = async (tpl: EmailTemplateItem) => {
    try {
      const res = await authenticatedFetch(`/api/email/templates/${tpl.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !tpl.is_active }),
      });
      const json = await res.json();
      if (json.success) {
        await loadTemplates();
        if (selectedId === tpl.id) setIsActive(!tpl.is_active);
      }
    } catch {
      // handled on refresh
    }
  };

  const handleSetDefault = async (tpl: EmailTemplateItem) => {
    try {
      const res = await authenticatedFetch(`/api/email/templates/${tpl.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isDefault: true }),
      });
      const json = await res.json();
      if (json.success) {
        setFeedback({ type: 'success', text: `"${tpl.name}" is now the default template.` });
        await loadTemplates();
        if (selectedId === tpl.id) setIsDefault(true);
      }
    } catch {
      // handled on refresh
    }
  };

  const handlePreview = async () => {
    setPreviewLoading(true);
    try {
      const lead = sampleLeads.find((l) => l.id === previewLeadId);
      const nameParts = (lead?.name || 'Alex Morgan').split(' ');
      const res = await authenticatedFetch('/api/email/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview',
          subject,
          bodyText,
          sampleLead: {
            firstName: nameParts[0] || 'Alex',
            lastName: nameParts.slice(1).join(' ') || 'Morgan',
            fullName: lead?.name || 'Alex Morgan',
            companyName: lead?.company || 'Sample Plastics BV',
            email: lead?.email || 'procurement@example.com',
            phone: '+1 302 555 0199',
            senderName: 'RM Group',
          },
        }),
      });
      const json = await res.json();
      if (json.success && json.data) {
        setPreviewResult(json.data);
      }
    } finally {
      setPreviewLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Left: Templates list */}
      <div className="lg:col-span-4 rounded-xl border border-border bg-surface p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-on-surface">Saved Templates ({templates.length})</h3>
            <p className="text-[11px] text-on-surface-variant">Reusable across email & combined campaigns</p>
          </div>
          <button
            type="button"
            onClick={startCreate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary hover:bg-primary/90"
          >
            <Plus className="h-3.5 w-3.5" />
            New
          </button>
        </div>

        {loading ? (
          <div className="py-8 text-center text-xs text-on-surface-variant">Loading templates...</div>
        ) : templates.length === 0 ? (
          <div className="py-8 text-center text-xs text-on-surface-variant">
            No templates yet. Click &quot;New&quot; to create your first template.
          </div>
        ) : (
          <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
            {templates.map((tpl) => {
              const isSelected = !isCreating && selectedId === tpl.id;
              return (
                <div
                  key={tpl.id}
                  onClick={() => selectTemplate(tpl)}
                  className={`cursor-pointer rounded-lg border p-3 transition-colors ${
                    isSelected
                      ? 'border-primary bg-primary/10'
                      : 'border-border bg-surface-elevated hover:bg-surface-secondary'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <FileText className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="truncate text-xs font-semibold text-on-surface">{tpl.name}</span>
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-on-surface-variant">{tpl.subject}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {tpl.is_default && (
                        <span className="rounded bg-primary/20 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                          Default
                        </span>
                      )}
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          tpl.is_active
                            ? 'bg-success-surface text-success'
                            : 'bg-surface-secondary text-on-surface-muted'
                        }`}
                      >
                        {tpl.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                  </div>
                  <div className="mt-2 flex items-center justify-end gap-1.5 border-t border-border/60 pt-2">
                    {!tpl.is_default && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSetDefault(tpl);
                        }}
                        title="Set as Default"
                        className="rounded p-1 text-on-surface-variant hover:bg-surface hover:text-primary"
                      >
                        <Star className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleActive(tpl);
                      }}
                      title={tpl.is_active ? 'Disable template' : 'Enable template'}
                      className="rounded p-1 text-on-surface-variant hover:bg-surface hover:text-on-surface"
                    >
                      <Power className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDuplicate(tpl.id);
                      }}
                      title="Duplicate template"
                      className="rounded p-1 text-on-surface-variant hover:bg-surface hover:text-on-surface"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(tpl);
                      }}
                      title="Delete template"
                      className="rounded p-1 text-on-surface-variant hover:bg-error-surface hover:text-error"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Right: Editor + Live Preview */}
      <div className="lg:col-span-8 rounded-xl border border-border bg-surface p-5">
        <form onSubmit={handleSave} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <h3 className="text-sm font-semibold text-on-surface">
              {isCreating ? 'Create New Email Template' : selectedId ? 'Edit Email Template' : 'Select or Create a Template'}
            </h3>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePreview}
                disabled={!subject || !bodyText || previewLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-secondary disabled:opacity-50"
              >
                <Eye className="h-3.5 w-3.5" />
                {previewLoading ? 'Rendering...' : 'Live Preview'}
              </button>
              <button
                type="submit"
                disabled={saving || (!isCreating && !selectedId)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-on-primary hover:bg-primary/90 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? 'Saving...' : isCreating ? 'Create Template' : 'Save Changes'}
              </button>
            </div>
          </div>

          {feedback && (
            <div
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                feedback.type === 'success'
                  ? 'border-success/30 bg-success-surface text-success'
                  : 'border-error/30 bg-error-surface text-error'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-on-surface mb-1">Template Name *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Plastic Stocklist Sourcing Intro"
                className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-on-surface mb-1">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
              >
                <option value="sourcing">Sourcing / Outreach</option>
                <option value="follow_up">Post-Call Follow-Up</option>
                <option value="qualified">Qualified Confirmation</option>
                <option value="callback">Callback Confirmation</option>
                <option value="general">General</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface mb-1">Description</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="When should this template be used?"
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          {/* Clickable Dynamic Variables */}
          <div className="rounded-lg border border-border bg-surface-elevated p-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-on-surface-variant mr-1">Insert variable into body:</span>
              {VARIABLES.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  onClick={() => insertVariable(v.token, 'body')}
                  className="rounded border border-border bg-surface px-2 py-0.5 text-[11px] font-mono text-primary hover:border-primary"
                >
                  {v.token}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface mb-1">Email Subject *</label>
            <input
              type="text"
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Material Sourcing Inquiry — {{company_name}}"
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-on-surface mb-1">Email Body *</label>
            <textarea
              required
              rows={9}
              value={bodyText}
              onChange={(e) => setBodyText(e.target.value)}
              className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm font-mono text-on-surface focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-4">
              <label className="inline-flex items-center gap-2 text-xs text-on-surface cursor-pointer">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                <span>Set as default template</span>
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-on-surface cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                <span>Active</span>
              </label>
            </div>

            {sampleLeads.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-on-surface-variant">Preview lead:</span>
                <select
                  value={previewLeadId}
                  onChange={(e) => setPreviewLeadId(e.target.value)}
                  className="rounded-md border border-border bg-surface-elevated px-2 py-1 text-xs text-on-surface"
                >
                  <option value="">Sample Contact (Alex Morgan)</option>
                  {sampleLeads.slice(0, 25).map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.company})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </form>

        {/* Rendered Live Preview */}
        {previewResult && (
          <div className="mt-4 rounded-xl border border-primary/30 bg-surface-elevated p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-primary flex items-center gap-1.5">
                <Send className="h-3.5 w-3.5" />
                Rendered Preview (Zero Unresolved Placeholders Checked)
              </span>
              {previewResult.valid ? (
                <span className="rounded-full bg-success-surface px-2 py-0.5 text-[10px] font-semibold text-success">
                  Valid for Sending
                </span>
              ) : (
                <span className="rounded-full bg-error-surface px-2 py-0.5 text-[10px] font-semibold text-error">
                  Blocked: Unresolved {previewResult.unresolvedTags.join(', ')}
                </span>
              )}
            </div>
            <div className="text-xs text-on-surface">
              <span className="font-semibold text-on-surface-variant">Subject: </span>
              {previewResult.subject}
            </div>
            <pre className="whitespace-pre-wrap rounded-lg border border-border bg-surface p-3 text-xs text-on-surface font-sans">
              {previewResult.textBody}
            </pre>
            {previewResult.warnings.length > 0 && (
              <p className="text-[11px] text-warning">{previewResult.warnings.join(' ')}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
