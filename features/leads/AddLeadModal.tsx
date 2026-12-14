'use client';

import React, { useState, useMemo } from 'react';
import { authenticatedFetch } from '@/lib/api/client';
import { Icon } from '@/lib/ui/icons';
import { normalizePhone } from '@/lib/telephony/phone';
import type { Lead } from '@/types';

interface AddLeadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLeadCreated: (createdLead?: Lead) => void;
  onSelectExistingLead?: (leadId: string) => void;
}

const MATERIAL_OPTIONS = [
  'BOPP',
  'CPP',
  'PET',
  'PETG',
  'PE',
  'PA',
  'PP',
  'POM',
  'PVC',
  'Metallized & Laminated Films',
  'Other Recyclable Materials',
];

const POLYMER_SUGGESTIONS = ['PP', 'HDPE', 'LDPE', 'LLDPE', 'PET', 'BOPP', 'PA6', 'PA66', 'ABS', 'PS', 'PVC', 'POM'];

const SOURCE_OPTIONS = [
  { value: 'manual_entry', label: 'Manual Entry' },
  { value: 'inbound_call', label: 'Inbound Call' },
  { value: 'referral', label: 'Referral' },
  { value: 'trade_show', label: 'Trade Show / Expo' },
  { value: 'website', label: 'Website Inquiry' },
  { value: 'supplier_inquiry', label: 'Supplier Inquiry' },
];

const INITIAL_STATE = {
  firstName: '',
  lastName: '',
  companyName: '',
  jobTitle: '',
  phone: '',
  email: '',
  website: '',
  city: '',
  state: '',
  country: 'United States',
  source: 'manual_entry',
  status: 'new',
  priority: 'medium',
  materialCategories: [] as string[],
  polymerTypes: [] as string[],
  tags: [] as string[],
  note: '',
  timezone: 'America/New_York',
};

export const AddLeadModal: React.FC<AddLeadModalProps> = ({
  isOpen,
  onClose,
  onLeadCreated,
  onSelectExistingLead,
}) => {
  const [formData, setFormData] = useState(INITIAL_STATE);
  const [polymerInput, setPolymerInput] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [showOptional, setShowOptional] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [duplicateLead, setDuplicateLead] = useState<Lead | null>(null);

  const phonePreview = useMemo(() => {
    if (!formData.phone.trim()) return null;
    return normalizePhone(formData.phone, formData.country || 'US');
  }, [formData.phone, formData.country]);

  if (!isOpen) return null;

  const resetForm = () => {
    setFormData(INITIAL_STATE);
    setPolymerInput('');
    setTagInput('');
    setErrorMessage(null);
    setDuplicateLead(null);
  };

  const handleClose = () => {
    if (!isSubmitting) {
      resetForm();
      onClose();
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (name === 'email' && duplicateLead) {
      setDuplicateLead(null);
      setErrorMessage(null);
    }
  };

  const toggleMaterial = (mat: string) => {
    setFormData((prev) => ({
      ...prev,
      materialCategories: prev.materialCategories.includes(mat)
        ? prev.materialCategories.filter((m) => m !== mat)
        : [...prev.materialCategories, mat],
    }));
  };

  const togglePolymer = (poly: string) => {
    const cleaned = poly.trim().toUpperCase();
    if (!cleaned) return;
    setFormData((prev) => ({
      ...prev,
      polymerTypes: prev.polymerTypes.includes(cleaned)
        ? prev.polymerTypes.filter((p) => p !== cleaned)
        : [...prev.polymerTypes, cleaned],
    }));
  };

  const handleAddCustomPolymer = () => {
    const cleaned = polymerInput.trim();
    if (cleaned && !formData.polymerTypes.includes(cleaned)) {
      setFormData((prev) => ({ ...prev, polymerTypes: [...prev.polymerTypes, cleaned] }));
      setPolymerInput('');
    }
  };

  const handleAddTag = () => {
    if (tagInput.trim() && !formData.tags.includes(tagInput.trim())) {
      setFormData((prev) => ({ ...prev, tags: [...prev.tags, tagInput.trim()] }));
      setTagInput('');
    }
  };

  const handleRemoveTag = (tag: string) => {
    setFormData((prev) => ({ ...prev, tags: prev.tags.filter((t) => t !== tag) }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setDuplicateLead(null);

    if (!formData.firstName.trim()) {
      setErrorMessage('First name is required.');
      return;
    }
    if (!formData.companyName.trim()) {
      setErrorMessage('Company name is required.');
      return;
    }

    const phoneNorm = normalizePhone(formData.phone || '', formData.country || 'US');
    if (!phoneNorm.isValid || !phoneNorm.e164) {
      setErrorMessage(phoneNorm.reason || 'Invalid phone number. Use E.164 format (e.g. +14155552671) or a valid local number.');
      return;
    }

    const trimmedEmail = formData.email.trim().toLowerCase();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMessage('Please enter a valid email address, or leave email blank for a phone-only lead.');
      return;
    }

    setIsSubmitting(true);

    try {
      const payload = {
        firstName: formData.firstName.trim(),
        lastName: formData.lastName.trim(),
        companyName: formData.companyName.trim(),
        jobTitle: formData.jobTitle.trim(),
        phone: phoneNorm.e164,
        phoneE164: phoneNorm.e164,
        email: trimmedEmail || null,
        website: formData.website.trim(),
        city: formData.city.trim(),
        state: formData.state.trim(),
        country: formData.country.trim() || 'United States',
        source: formData.source || 'manual_entry',
        materialCategories: formData.materialCategories,
        polymerTypes: formData.polymerTypes,
        status: formData.status,
        priority: formData.priority,
        tags: formData.tags,
        note: formData.note.trim() || null,
        timezone: formData.timezone,
      };

      const res = await authenticatedFetch('/api/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (res.status === 409 && data.existingLead) {
        setDuplicateLead(data.existingLead as Lead);
        setErrorMessage(data.error || 'A lead with this email address already exists.');
        return;
      }

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to create lead');
      }

      const created = data.data as Lead | undefined;
      resetForm();
      onLeadCreated(created);
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'An unexpected error occurred');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="w-full max-w-2xl bg-surface rounded-xl shadow-2xl flex flex-col max-h-[92vh] overflow-hidden border border-border">
        {/* Header */}
        <div className="px-6 py-4 bg-surface-elevated flex items-center justify-between border-b border-border">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-primary/15 text-primary flex items-center justify-center">
              <Icon name="person_add" size={18} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-on-surface tracking-tight">Add Individual Lead</h2>
              <p className="text-xs text-on-surface-variant">
                Create a lead directly in CRM without CSV import or campaign enrollment.
              </p>
            </div>
          </div>
          <button
            onClick={handleClose}
            className="w-8 h-8 rounded-lg bg-surface hover:bg-surface-secondary text-on-surface-variant hover:text-on-surface flex items-center justify-center transition-colors border border-border"
            type="button"
            aria-label="Close modal"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 flex flex-col gap-5 overflow-y-auto">
          {errorMessage && (
            <div className="p-3.5 rounded-lg bg-error-surface text-error text-xs border border-error/25 flex flex-col gap-2.5">
              <div className="flex items-start gap-2">
                <Icon name="error" size={16} className="shrink-0 mt-0.5" />
                <span className="font-medium">{errorMessage}</span>
              </div>
              {duplicateLead && (
                <div className="rounded-lg border border-border bg-surface p-3 text-on-surface flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-on-surface truncate">
                      Existing Lead: {duplicateLead.name}
                    </div>
                    <div className="text-[11px] text-on-surface-variant truncate">
                      {duplicateLead.company} · {duplicateLead.email || 'No email'} · {duplicateLead.phone || 'No phone'}
                    </div>
                  </div>
                  {onSelectExistingLead && (
                    <button
                      type="button"
                      onClick={() => {
                        const existingId = duplicateLead.id;
                        resetForm();
                        onClose();
                        onSelectExistingLead(existingId);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:bg-primary/90 shrink-0"
                    >
                      Open Existing Lead
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Core Contact Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-on-surface mb-1">
                First Name <span className="text-error">*</span>
              </label>
              <input
                required
                name="firstName"
                value={formData.firstName}
                onChange={handleChange}
                className="w-full px-3 py-2 rounded-lg bg-surface-elevated text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                placeholder="e.g. Sarah"
                type="text"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-on-surface mb-1">
                Last Name <span className="text-error">*</span>
              </label>
              <input
                required
                name="lastName"
                value={formData.lastName}
                onChange={handleChange}
                className="w-full px-3 py-2 rounded-lg bg-surface-elevated text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                placeholder="e.g. Jenkins"
                type="text"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-on-surface mb-1">
                Company Name <span className="text-error">*</span>
              </label>
              <input
                required
                name="companyName"
                value={formData.companyName}
                onChange={handleChange}
                className="w-full px-3 py-2 rounded-lg bg-surface-elevated text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                placeholder="e.g. Apex Polymer Recycling"
                type="text"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-on-surface mb-1">Job Title</label>
              <input
                name="jobTitle"
                value={formData.jobTitle}
                onChange={handleChange}
                className="w-full px-3 py-2 rounded-lg bg-surface-elevated text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                placeholder="e.g. Procurement Director"
                type="text"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-on-surface mb-1">
                Phone Number (E.164 / Intl) <span className="text-error">*</span>
              </label>
              <input
                required
                name="phone"
                value={formData.phone}
                onChange={handleChange}
                className="w-full px-3 py-2 rounded-lg bg-surface-elevated text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary border border-border font-mono"
                placeholder="+1 (312) 555-0199 or +44 7700 900123"
                type="tel"
              />
              {phonePreview && (
                <div className={`mt-1 text-[11px] font-mono ${phonePreview.isValid ? 'text-success' : 'text-error'}`}>
                  {phonePreview.isValid
                    ? `E.164: ${phonePreview.e164} (${phonePreview.country || 'Intl'})`
                    : phonePreview.reason}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-on-surface mb-1">
                Email Address <span className="text-[11px] font-normal text-on-surface-variant">(optional for phone-only)</span>
              </label>
              <input
                name="email"
                value={formData.email}
                onChange={handleChange}
                className="w-full px-3 py-2 rounded-lg bg-surface-elevated text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                placeholder="e.g. sarah@apexpolymer.com"
                type="email"
              />
            </div>
          </div>

          {/* Optional Details Toggle */}
          <div className="border-t border-border pt-3">
            <button
              type="button"
              onClick={() => setShowOptional(!showOptional)}
              className="flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
            >
              <span>{showOptional ? 'Hide Additional Details' : 'Show Location, Materials, Polymers & Source'}</span>
              <Icon name={showOptional ? 'expand_less' : 'expand_more'} size={16} />
            </button>

            {showOptional && (
              <div className="mt-4 flex flex-col gap-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-on-surface-variant mb-1">Website</label>
                    <input
                      name="website"
                      value={formData.website}
                      onChange={handleChange}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface-elevated text-on-surface text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary"
                      placeholder="https://apexpolymer.com"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-on-surface-variant mb-1">Lead Source</label>
                    <select
                      name="source"
                      value={formData.source}
                      onChange={handleChange}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface-elevated text-on-surface text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary"
                    >
                      {SOURCE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-on-surface-variant mb-1">City</label>
                    <input
                      name="city"
                      value={formData.city}
                      onChange={handleChange}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface-elevated text-on-surface text-sm border border-border"
                      placeholder="Chicago"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-on-surface-variant mb-1">State / Region</label>
                    <input
                      name="state"
                      value={formData.state}
                      onChange={handleChange}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface-elevated text-on-surface text-sm border border-border"
                      placeholder="IL"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-on-surface-variant mb-1">Country</label>
                    <input
                      name="country"
                      value={formData.country}
                      onChange={handleChange}
                      className="w-full px-3 py-1.5 rounded-lg bg-surface-elevated text-on-surface text-sm border border-border"
                      placeholder="United States"
                    />
                  </div>
                </div>

                {/* Material Categories */}
                <div>
                  <label className="block text-xs font-medium text-on-surface-variant mb-1.5">
                    Material Categories
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {MATERIAL_OPTIONS.map((mat) => {
                      const active = formData.materialCategories.includes(mat);
                      return (
                        <button
                          key={mat}
                          type="button"
                          onClick={() => toggleMaterial(mat)}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                            active
                              ? 'bg-primary/15 text-primary border-primary/40'
                              : 'bg-surface-elevated text-on-surface-variant border-border hover:text-on-surface'
                          }`}
                        >
                          {mat}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Polymer Types */}
                <div>
                  <label className="block text-xs font-medium text-on-surface-variant mb-1.5">
                    Polymer Types
                  </label>
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {POLYMER_SUGGESTIONS.map((poly) => {
                      const active = formData.polymerTypes.includes(poly);
                      return (
                        <button
                          key={poly}
                          type="button"
                          onClick={() => togglePolymer(poly)}
                          className={`px-2 py-0.5 rounded text-[11px] font-mono font-medium border transition-colors ${
                            active
                              ? 'bg-primary text-on-primary border-primary'
                              : 'bg-surface-elevated text-on-surface-variant border-border hover:text-on-surface'
                          }`}
                        >
                          {poly}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={polymerInput}
                      onChange={(e) => setPolymerInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddCustomPolymer();
                        }
                      }}
                      placeholder="Add custom polymer/grade (e.g. PP Regrind)..."
                      className="flex-1 px-3 py-1.5 rounded-lg bg-surface-elevated text-on-surface text-xs border border-border"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomPolymer}
                      className="px-3 py-1.5 rounded-lg bg-surface-secondary text-on-surface text-xs font-semibold border border-border hover:bg-surface-elevated"
                    >
                      Add
                    </button>
                  </div>
                </div>

                {/* Tags */}
                <div>
                  <label className="block text-xs font-medium text-on-surface-variant mb-1">Tags</label>
                  <div className="flex gap-2">
                    <input
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddTag();
                        }
                      }}
                      className="flex-1 px-3 py-1.5 rounded-lg bg-surface-elevated text-on-surface text-xs border border-border"
                      placeholder="Type tag and press Enter..."
                      type="text"
                    />
                    <button
                      type="button"
                      onClick={handleAddTag}
                      className="px-3 py-1.5 rounded-lg bg-surface-secondary text-on-surface text-xs font-semibold border border-border"
                    >
                      Add
                    </button>
                  </div>
                  {formData.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {formData.tags.map((tag) => (
                        <span
                          key={tag}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-elevated text-xs text-on-surface border border-border"
                        >
                          <span>{tag}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveTag(tag)}
                            className="text-on-surface-variant hover:text-error"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Notes */}
                <div>
                  <label className="block text-xs font-medium text-on-surface-variant mb-1">Notes</label>
                  <textarea
                    name="note"
                    rows={2}
                    value={formData.note}
                    onChange={handleChange}
                    className="w-full px-3 py-2 rounded-lg bg-surface-elevated text-on-surface text-sm border border-border focus:outline-none focus:ring-1 focus:ring-primary"
                    placeholder="Initial commercial context, available volumes, or sourcing notes..."
                  />
                </div>
              </div>
            )}
          </div>

          {/* Live Manual Lead Eligibility & Validation Statistics */}
          <div className="rounded-lg border border-border bg-surface-elevated p-3 space-y-2">
            <div className="flex items-center justify-between text-[11.5px]">
              <span className="font-semibold text-on-surface">Lead Readiness &amp; Calling Eligibility</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                  phonePreview?.isValid && formData.status !== 'dnc'
                    ? 'bg-success-surface text-success'
                    : 'bg-warning-surface text-warning'
                }`}
              >
                {phonePreview?.isValid && formData.status !== 'dnc'
                  ? 'Eligible for Calling'
                  : 'Excluded from Calling'}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div className="rounded border border-border bg-surface px-2.5 py-1.5">
                <div className="text-on-surface-muted">Valid Phone</div>
                <div className={`font-semibold ${phonePreview?.isValid ? 'text-success' : 'text-error'}`}>
                  {phonePreview?.isValid ? `Yes (${phonePreview.e164})` : formData.phone.trim() ? 'Invalid' : 'Missing'}
                </div>
              </div>
              <div className="rounded border border-border bg-surface px-2.5 py-1.5">
                <div className="text-on-surface-muted">Valid Email</div>
                <div
                  className={`font-semibold ${
                    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email.trim())
                      ? 'text-success'
                      : 'text-on-surface-variant'
                  }`}
                >
                  {/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email.trim())
                    ? 'Yes'
                    : formData.email.trim()
                      ? 'Invalid'
                      : 'None'}
                </div>
              </div>
              <div className="rounded border border-border bg-surface px-2.5 py-1.5">
                <div className="text-on-surface-muted">Calling Status</div>
                <div className="font-semibold text-on-surface">
                  {formData.status === 'dnc'
                    ? 'Excluded (DNC)'
                    : phonePreview?.isValid
                      ? '1 Eligible'
                      : '1 Excluded (No Phone)'}
                </div>
              </div>
              <div className="rounded border border-border bg-surface px-2.5 py-1.5">
                <div className="text-on-surface-muted">Duplicate Check</div>
                <div className={`font-semibold ${duplicateLead ? 'text-warning' : 'text-on-surface'}`}>
                  {duplicateLead ? '1 Duplicate Found' : '0 Duplicates'}
                </div>
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="flex justify-end gap-2.5 pt-4 border-t border-border">
            <button
              type="button"
              onClick={handleClose}
              className="px-4 py-2 rounded-lg bg-surface-elevated hover:bg-surface-secondary text-on-surface text-sm font-medium transition-colors border border-border"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 rounded-lg bg-primary hover:bg-primary/90 text-on-primary text-sm font-semibold shadow-sm transition-all disabled:opacity-50"
            >
              {isSubmitting ? 'Creating Lead...' : 'Create Lead'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
