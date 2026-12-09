'use client';

import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authenticatedFetch } from '@/lib/api/client';
import { invalidateCachePrefix } from '@/lib/api/cache';
import { normalizePhone } from '@/lib/telephony/phone';
import { Icon } from '@/lib/ui/icons';
import type { Lead } from '@/types';

const MATERIAL_OPTIONS = ['BOPP', 'CPP', 'PET', 'PETG', 'PE', 'PA', 'PP', 'POM', 'PVC', 'Metallized & Laminated Films'];

export const AddLeadStudio: React.FC = () => {
  const router = useRouter();
  const [formData, setFormData] = useState({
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
    timezone: 'America/New_York',
    materialCategories: [] as string[],
    polymerTypes: '',
    tags: '',
    note: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [duplicateLead, setDuplicateLead] = useState<Lead | null>(null);

  const phonePreview = useMemo(() => {
    if (!formData.phone.trim()) return null;
    return normalizePhone(formData.phone, formData.country || 'US');
  }, [formData.phone, formData.country]);

  const toggleMaterial = (mat: string) => {
    setFormData((prev) => ({
      ...prev,
      materialCategories: prev.materialCategories.includes(mat)
        ? prev.materialCategories.filter((m) => m !== mat)
        : [...prev.materialCategories, mat],
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setDuplicateLead(null);

    const phoneNorm = normalizePhone(formData.phone, formData.country || 'US');
    if (!phoneNorm.isValid || !phoneNorm.e164) {
      setErrorMessage(phoneNorm.reason || 'Invalid phone number. Please provide a valid E.164 or local phone number.');
      return;
    }

    const trimmedEmail = formData.email.trim().toLowerCase();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMessage('Invalid email address format.');
      return;
    }

    setIsSubmitting(true);

    try {
      const tagsArray = formData.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const polymersArray = formData.polymerTypes
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);

      const res = await authenticatedFetch('/api/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: formData.firstName.trim(),
          lastName: formData.lastName.trim(),
          companyName: formData.companyName.trim(),
          jobTitle: formData.jobTitle.trim() || undefined,
          phone: phoneNorm.e164,
          phoneE164: phoneNorm.e164,
          email: trimmedEmail || null,
          website: formData.website.trim() || undefined,
          city: formData.city.trim() || undefined,
          state: formData.state.trim() || undefined,
          country: formData.country.trim() || 'United States',
          source: formData.source || 'manual_entry',
          materialCategories: formData.materialCategories,
          polymerTypes: polymersArray,
          timezone: formData.timezone,
          tags: tagsArray,
          note: formData.note.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (res.status === 409 && data.existingLead) {
        setDuplicateLead(data.existingLead as Lead);
        setErrorMessage(data.error || 'A lead with this email already exists.');
        return;
      }

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to create lead record');
      }

      invalidateCachePrefix('/api/leads');
      invalidateCachePrefix('/api/analytics');
      router.push('/leads');
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Error creating lead');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col w-full bg-background min-h-[calc(100vh-4rem)] p-6">
      <div className="max-w-[960px] w-full mx-auto flex flex-col gap-6">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-border">
          <div className="flex flex-col gap-1">
            <Link
              href="/leads"
              className="inline-flex items-center gap-1 text-sm text-primary hover:underline font-medium"
            >
              <Icon name="arrow_back" size={16} />
              <span>Back to Leads CRM</span>
            </Link>
            <h1 className="text-2xl font-bold tracking-tight text-on-surface flex items-center gap-2.5">
              <Icon name="person_add" size={26} className="text-primary" />
              <span>Add Individual Lead</span>
            </h1>
            <p className="text-sm text-on-surface-variant">
              Register a single contact directly in Supabase with E.164 phone normalization and duplicate email detection.
            </p>
          </div>
        </div>

        {errorMessage && (
          <div className="p-4 rounded-lg bg-error-surface border border-error/30 text-error text-sm flex flex-col gap-2.5">
            <div className="flex items-center gap-2">
              <Icon name="error" size={18} />
              <span>{errorMessage}</span>
            </div>
            {duplicateLead && (
              <div className="rounded-lg border border-border bg-surface p-3 text-on-surface flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold">Existing Lead: {duplicateLead.name}</div>
                  <div className="text-xs text-on-surface-variant">
                    {duplicateLead.company} · {duplicateLead.email} · {duplicateLead.phone}
                  </div>
                </div>
                <Link
                  href={`/leads?search=${encodeURIComponent(duplicateLead.email || duplicateLead.name)}`}
                  className="px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:bg-primary/90"
                >
                  View Existing Lead
                </Link>
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="bg-surface rounded-xl border border-border p-6 flex flex-col gap-6 shadow-sm">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">
                First Name <span className="text-error">*</span>
              </label>
              <input
                type="text"
                required
                value={formData.firstName}
                onChange={(e) => setFormData({ ...formData, firstName: e.target.value })}
                placeholder="Alexander"
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">
                Last Name <span className="text-error">*</span>
              </label>
              <input
                type="text"
                required
                value={formData.lastName}
                onChange={(e) => setFormData({ ...formData, lastName: e.target.value })}
                placeholder="Wright"
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">
                Company Name <span className="text-error">*</span>
              </label>
              <input
                type="text"
                required
                value={formData.companyName}
                onChange={(e) => setFormData({ ...formData, companyName: e.target.value })}
                placeholder="Midwest Polymers Inc."
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">Job Title</label>
              <input
                type="text"
                value={formData.jobTitle}
                onChange={(e) => setFormData({ ...formData, jobTitle: e.target.value })}
                placeholder="VP of Operations"
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">
                Phone Number (E.164) <span className="text-error">*</span>
              </label>
              <input
                type="text"
                required
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                placeholder="+14158902341"
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm font-mono focus:outline-none focus:border-primary"
              />
              {phonePreview && (
                <span className={`text-[11px] font-mono ${phonePreview.isValid ? 'text-success' : 'text-error'}`}>
                  {phonePreview.isValid ? `Normalized: ${phonePreview.e164}` : phonePreview.reason}
                </span>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">
                Email Address <span className="text-on-surface-variant font-normal">(optional for phone-only)</span>
              </label>
              <input
                type="email"
                value={formData.email}
                onChange={(e) => {
                  setFormData({ ...formData, email: e.target.value });
                  setDuplicateLead(null);
                }}
                placeholder="a.wright@midwestpolymers.com"
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">Website</label>
              <input
                type="text"
                value={formData.website}
                onChange={(e) => setFormData({ ...formData, website: e.target.value })}
                placeholder="https://midwestpolymers.com"
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">Lead Source</label>
              <select
                value={formData.source}
                onChange={(e) => setFormData({ ...formData, source: e.target.value })}
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              >
                <option value="manual_entry">Manual Entry</option>
                <option value="inbound_call">Inbound Call</option>
                <option value="referral">Referral</option>
                <option value="trade_show">Trade Show</option>
                <option value="website">Website</option>
                <option value="supplier_inquiry">Supplier Inquiry</option>
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">City</label>
              <input
                type="text"
                value={formData.city}
                onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                placeholder="Chicago"
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">State / Region</label>
              <input
                type="text"
                value={formData.state}
                onChange={(e) => setFormData({ ...formData, state: e.target.value })}
                placeholder="IL"
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">Country</label>
              <input
                type="text"
                value={formData.country}
                onChange={(e) => setFormData({ ...formData, country: e.target.value })}
                placeholder="United States"
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-on-surface">Polymer Types (Comma-separated)</label>
              <input
                type="text"
                value={formData.polymerTypes}
                onChange={(e) => setFormData({ ...formData, polymerTypes: e.target.value })}
                placeholder="PP, HDPE, LDPE, PET"
                className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-on-surface">Material Categories</label>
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

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-on-surface">Initial Context & Notes</label>
            <textarea
              rows={3}
              value={formData.note}
              onChange={(e) => setFormData({ ...formData, note: e.target.value })}
              placeholder="Material specifications, available tonnage, warehouse location, or sourcing notes..."
              className="px-3.5 py-2 rounded-lg bg-surface-elevated border border-border text-on-surface text-sm focus:outline-none focus:border-primary"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-border">
            <Link
              href="/leads"
              className="px-4 py-2 rounded-lg bg-surface-elevated text-on-surface text-sm font-semibold hover:bg-surface-secondary border border-border"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-6 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-bold hover:bg-primary-hover shadow-md disabled:opacity-50"
            >
              {isSubmitting ? 'Creating Lead...' : 'Save & Register Lead'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
