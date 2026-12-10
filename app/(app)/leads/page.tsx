'use client';

import React, { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams, useRouter } from 'next/navigation';
import { authenticatedFetch } from '@/lib/api/client';
import { getCachedValue, setCachedValue, invalidateCachePrefix } from '@/lib/api/cache';
import { LeadsHeaderStrip } from '@/features/leads/LeadsHeaderStrip';
import { LeadsFiltersBar } from '@/features/leads/LeadsFiltersBar';
import { BulkSelectionBanner } from '@/features/leads/BulkSelectionBanner';
import { LeadsTable } from '@/features/leads/LeadsTable';
import { DeleteLeadModal } from '@/features/leads/DeleteLeadModal';
import { Tabs } from '@/components/ui/tabs';
import { Toast } from '@/components/ui/toast';
import { PageShell } from '@/components/ui/page-shell';
import type { Lead } from '@/types';

const LeadsKanban = dynamic(() => import('@/features/leads/LeadsKanban').then((m) => m.LeadsKanban), {
  ssr: false,
});
const CsvImportModal = dynamic(() => import('@/features/leads/CsvImportModal').then((m) => m.CsvImportModal), {
  ssr: false,
});
const CsvImportStudio = dynamic(() => import('@/features/leads/CsvImportStudio').then((m) => m.CsvImportStudio), {
  ssr: false,
});
const AddLeadStudio = dynamic(() => import('@/features/leads/AddLeadStudio').then((m) => m.AddLeadStudio), {
  ssr: false,
});
const AddLeadModal = dynamic(() => import('@/features/leads/AddLeadModal').then((m) => m.AddLeadModal), {
  ssr: false,
});
const LeadDrawer = dynamic(() => import('@/features/leads/LeadDrawer').then((m) => m.LeadDrawer), {
  ssr: false,
});

function LeadsContent() {
  const searchParams = useSearchParams();
  const actionParam = searchParams.get('action') || searchParams.get('view');
  const initialStatusParam = searchParams.get('status');
  const initialSearchParam = searchParams.get('search');
  const initialLeadIdParam = searchParams.get('leadId');

  if (actionParam === 'import') {
    return <CsvImportStudio />;
  }

  if (actionParam === 'new') {
    return <AddLeadStudio />;
  }

  return (
    <LeadsMainTable
      key={`${initialStatusParam || 'all'}-${initialSearchParam || 'all'}-${initialLeadIdParam || 'none'}`}
      initialStatus={initialStatusParam}
      initialSearch={initialSearchParam}
      initialLeadId={initialLeadIdParam}
    />
  );
}

function LeadsMainTable({
  initialStatus,
  initialSearch,
  initialLeadId,
}: {
  initialStatus?: string | null;
  initialSearch?: string | null;
  initialLeadId?: string | null;
}) {
  const router = useRouter();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [metrics, setMetrics] = useState({
    totalLeads: 0,
    contacted: 0,
    qualified: 0,
    dncRestricted: 0,
  });
  const [totalCount, setTotalCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [perPage, setPerPage] = useState(25);
  const [search, setSearch] = useState(initialSearch || '');
  const [debouncedSearch, setDebouncedSearch] = useState(initialSearch || '');
  const [status, setStatus] = useState(
    initialStatus === 'qualified'
      ? 'qualified'
      : initialStatus === 'callback'
        ? 'contacted'
        : 'All'
  );
  const [campaignFilter, setCampaignFilter] = useState('All');
  const [availableCampaigns, setAvailableCampaigns] = useState<Array<{ id: string; name: string }>>([]);
  const [priority, setPriority] = useState('All');
  const [dncFilter, setDncFilter] = useState<'all' | 'callable' | 'dnc'>(
    initialStatus === 'dnc' ? 'dnc' : 'all'
  );
  const [selectedTag, setSelectedTag] = useState('All');
  const [source, setSource] = useState('All');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [allFilteredSelected, setAllFilteredSelected] = useState(false);
  const [userRole, setUserRole] = useState<string>('agent');
  const [selectedLeadIdForDrawer, setSelectedLeadIdForDrawer] = useState<string | null>(initialLeadId || null);
  const [drawerInitialEditMode, setDrawerInitialEditMode] = useState(false);
  const [leadToDelete, setLeadToDelete] = useState<Lead | null>(null);
  const [isBulkDeleteModalOpen, setIsBulkDeleteModalOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const deleteInFlightRef = useRef(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isAddLeadOpen, setIsAddLeadOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [view, setView] = useState<'table' | 'board'>(initialStatus === 'qualified' ? 'board' : 'table');
  const [quickDncPhone, setQuickDncPhone] = useState('');
  const [quickDncName, setQuickDncName] = useState('');
  const [isAddingDnc, setIsAddingDnc] = useState(false);

  useEffect(() => {
    setStatus(
      initialStatus === 'qualified'
        ? 'qualified'
        : initialStatus === 'callback'
          ? 'contacted'
          : 'All'
    );
    setDncFilter(initialStatus === 'dnc' ? 'dnc' : 'all');
    if (initialStatus === 'qualified') {
      setView('board');
    } else if (initialStatus === 'dnc') {
      setView('table');
    }
    setSearch(initialSearch || '');
    setDebouncedSearch(initialSearch || '');
    setCurrentPage(1);
  }, [initialStatus, initialSearch]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setCurrentPage(1);
    }, 280);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const cachedCamps = getCachedValue<Array<{ id: string; name: string }>>('/api/campaigns?limit=50', 60_000);
    if (cachedCamps) {
      setAvailableCampaigns(cachedCamps);
      return;
    }
    authenticatedFetch('/api/campaigns?limit=50')
      .then((res) => res.json())
      .then((json) => {
        if (json.success && Array.isArray(json.data)) {
          const mapped = json.data.map((c: { id: string; name: string }) => ({ id: c.id, name: c.name }));
          setAvailableCampaigns(mapped);
          setCachedValue('/api/campaigns?limit=50', mapped);
        }
      })
      .catch(() => null);
  }, []);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  };

  const fetchLeads = useCallback(async (opts?: { force?: boolean }) => {
    const effectiveLimit = view === 'board' ? 200 : perPage;
    const effectivePage = view === 'board' ? 1 : currentPage;
    const params = new URLSearchParams({
      page: String(effectivePage),
      limit: String(effectiveLimit),
    });

    if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
    if (status && status.toLowerCase() !== 'all') params.set('status', status.toLowerCase());
    if (priority && priority.toLowerCase() !== 'all') params.set('priority', priority);
    if (dncFilter === 'dnc') params.set('isDnc', 'true');
    if (dncFilter === 'callable') params.set('isDnc', 'false');
    if (campaignFilter && campaignFilter !== 'All') params.set('campaignId', campaignFilter);
    if (source && source.toLowerCase() !== 'all') params.set('source', source);

    const cacheKey = `/api/leads?${params.toString()}`;
    const cached = !opts?.force ? getCachedValue<any>(cacheKey, 20_000) : null;
    if (cached) {
      setLeads(cached.leads);
      setTotalCount(cached.totalCount);
      setTotalPages(cached.totalPages);
      if (cached.metrics) setMetrics(cached.metrics);
      if (cached.userRole) setUserRole(cached.userRole);
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }

    try {
      const res = await authenticatedFetch(cacheKey);
      if (res.status === 401) {
        setLeads([]);
        setTotalCount(0);
        setTotalPages(1);
        showToast('Session expired. Redirecting to sign in...');
        router.push('/login?redirectTo=/leads');
        return;
      }

      const data = await res.json();

      if (data.success) {
        const nextLeads = Array.isArray(data.data) ? data.data : [];
        const nextTotal = Number(data.totalCount) || 0;
        const nextPages = Number(data.totalPages) || 1;
        setLeads(nextLeads);
        setTotalCount(nextTotal);
        setTotalPages(nextPages);
        if (data.metrics) {
          setMetrics(data.metrics);
        }
        if (data.userRole) {
          setUserRole(data.userRole);
        }
        setCachedValue(cacheKey, {
          leads: nextLeads,
          totalCount: nextTotal,
          totalPages: nextPages,
          metrics: data.metrics,
          userRole: data.userRole,
        });
      } else {
        setLeads([]);
        setTotalCount(0);
        setTotalPages(1);
        if (data.error) {
          showToast(`Error: ${data.error}`);
        }
      }
    } catch {
      if (!cached) {
        setLeads([]);
        setTotalCount(0);
        setTotalPages(1);
        showToast('Could not connect to CRM backend. Please refresh.');
      }
    } finally {
      setIsLoading(false);
    }
  }, [currentPage, perPage, view, debouncedSearch, status, priority, dncFilter, campaignFilter, source, router]);

  useEffect(() => {
    fetchLeads();
  }, [fetchLeads]);

  const handleClearFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setStatus('All');
    setCampaignFilter('All');
    setPriority('All');
    setDncFilter('all');
    setSelectedTag('All');
    setSource('All');
    setCurrentPage(1);
    router.push('/leads');
  };

  const availableTags = Array.from(
    new Set(leads.flatMap((l) => l.tags || []))
  ).filter(Boolean);

  const displayedLeads = leads.filter((l) => {
    if (selectedTag !== 'All' && !(l.tags || []).includes(selectedTag)) return false;
    return true;
  });

  const handleSelectLead = (id: string, selected: boolean) => {
    setAllFilteredSelected(false);
    setSelectedIds((prev) => (selected ? [...prev, id] : prev.filter((i) => i !== id)));
  };

  const handleSelectAll = () => {
    setAllFilteredSelected(false);
    if (selectedIds.length === displayedLeads.length && displayedLeads.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(displayedLeads.map((l) => l.id));
    }
  };

  const handleInstantDial = (lead: Lead) => {
    if (lead.status === 'dnc' || lead.isDnc) {
      showToast(`Cannot dial ${lead.name}: Prospect is marked Do-Not-Call (DNC).`);
      return;
    }
    showToast(`Opening Manual Dialpad for ${lead.name}...`);
    router.push(
      `/workstation?action=dial&leadId=${encodeURIComponent(lead.id)}&phone=${encodeURIComponent(lead.phone || '')}`
    );
  };

  const handleConfirmSingleDelete = async (opts?: { permanent?: boolean }) => {
    if (!leadToDelete || deleteInFlightRef.current) return;
    deleteInFlightRef.current = true;
    setDeleteError(null);
    setIsDeleting(true);
    try {
      const qs = opts?.permanent ? '?permanent=true' : '';
      const res = await authenticatedFetch(`/api/leads/${leadToDelete.id}${qs}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        const deletedId = leadToDelete.id;
        setLeads((prev) => prev.filter((l) => l.id !== deletedId));
        setTotalCount((prev) => Math.max(0, prev - 1));
        showToast(data.message || `Deleted "${leadToDelete.name}" from active CRM.`);
        setSelectedIds((prev) => prev.filter((id) => id !== deletedId));
        if (selectedLeadIdForDrawer === deletedId) {
          setSelectedLeadIdForDrawer(null);
        }
        setLeadToDelete(null);
        setDeleteError(null);
        invalidateCachePrefix('/api/leads');
        invalidateCachePrefix('/api/analytics');
        await fetchLeads({ force: true });
      } else {
        const msg = data.error || 'Could not delete lead.';
        setDeleteError(msg);
        showToast(msg);
      }
    } catch {
      const msg = 'Failed to delete lead. Please check your connection and retry.';
      setDeleteError(msg);
      showToast(msg);
    } finally {
      deleteInFlightRef.current = false;
      setIsDeleting(false);
    }
  };

  const handleConfirmBulkDelete = async (opts?: { permanent?: boolean }) => {
    if ((selectedIds.length === 0 && !allFilteredSelected) || deleteInFlightRef.current) return;
    deleteInFlightRef.current = true;
    setDeleteError(null);
    setIsDeleting(true);
    try {
      const action = opts?.permanent ? 'permanent_delete' : 'delete';
      const res = await authenticatedFetch('/api/leads/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          leadIds: selectedIds,
          selectAllFiltered: allFilteredSelected,
          filters: allFilteredSelected
            ? {
              search: debouncedSearch.trim() || undefined,
              status: status !== 'All' ? status.toLowerCase() : undefined,
              isDnc: dncFilter === 'dnc' ? true : dncFilter === 'callable' ? false : undefined,
              campaignId: campaignFilter !== 'All' ? campaignFilter : undefined,
            }
            : undefined,
        }),
      });
      const data = await res.json();
      if (data.success) {
        const affected = data.data?.affected ?? selectedIds.length;
        const blocked = Array.isArray(data.data?.blocked) ? data.data.blocked : [];
        const deletedSet = new Set(selectedIds);
        if (allFilteredSelected) {
          setLeads([]);
        } else {
          setLeads((prev) => prev.filter((l) => !deletedSet.has(l.id)));
        }
        setTotalCount((prev) => Math.max(0, prev - affected));
        if (blocked.length > 0) {
          const names = blocked.map((b: any) => b.leadName || b.leadId).slice(0, 3).join(', ');
          showToast(`Deleted ${affected} lead(s). ${blocked.length} skipped (active call: ${names}).`);
        } else {
          showToast(data.message || `Deleted ${affected} ${affected === 1 ? 'lead' : 'leads'} from active CRM.`);
        }
        setSelectedIds([]);
        setAllFilteredSelected(false);
        setIsBulkDeleteModalOpen(false);
        setDeleteError(null);
        invalidateCachePrefix('/api/leads');
        invalidateCachePrefix('/api/analytics');
        await fetchLeads({ force: true });
      } else {
        const msg = data.error || 'Could not delete selected leads.';
        setDeleteError(msg);
        showToast(msg);
      }
    } catch {
      const msg = 'Failed to perform bulk delete operation. Please check your connection and retry.';
      setDeleteError(msg);
      showToast(msg);
    } finally {
      deleteInFlightRef.current = false;
      setIsDeleting(false);
    }
  };

  const handleBulkDnc = async () => {
    const count = allFilteredSelected ? totalCount : selectedIds.length;
    if (count === 0) return;
    if (!window.confirm(`Mark ${count} selected ${count === 1 ? 'lead' : 'leads'} as Do Not Call? They will never be called or emailed again.`)) {
      return;
    }
    try {
      const res = await authenticatedFetch('/api/leads/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'dnc',
          leadIds: allFilteredSelected ? [] : selectedIds,
          selectAllFiltered: allFilteredSelected,
          filters: allFilteredSelected
            ? {
              search: debouncedSearch.trim() || undefined,
              status: status !== 'All' ? status.toLowerCase() : undefined,
              isDnc: dncFilter === 'dnc' ? true : dncFilter === 'callable' ? false : undefined,
              campaignId: campaignFilter !== 'All' ? campaignFilter : undefined,
            }
            : undefined,
          dncReason: 'Marked Do Not Call by user',
        }),
      });

      const data = await res.json();
      if (data.success) {
        showToast(`Marked ${count} ${count === 1 ? 'lead' : 'leads'} as Do Not Call.`);
        setSelectedIds([]);
        setAllFilteredSelected(false);
        invalidateCachePrefix('/api/leads');
        fetchLeads({ force: true });
      } else {
        showToast(data.error || 'Failed to update Do Not Call status');
      }
    } catch {
      showToast('Failed to update Do Not Call status');
    }
  };

  const handleQuickAddDnc = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = quickDncPhone.trim();
    if (!cleaned) return;
    setIsAddingDnc(true);
    try {
      const res = await authenticatedFetch('/api/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: quickDncName.trim() || 'Do Not Call',
          lastName: '',
          companyName: 'Do Not Call Entry',
          phone: cleaned,
          isDnc: true,
          status: 'dnc',
          dncReason: 'Added manually to Do Not Call list',
        }),
      });
      const json = await res.json();
      if (json.success) {
        setQuickDncPhone('');
        setQuickDncName('');
        invalidateCachePrefix('/api/leads');
        showToast(`Added ${cleaned} to Do Not Call list.`);
        fetchLeads({ force: true });
      } else {
        showToast(json.error || 'Could not add number to Do Not Call list.');
      }
    } catch {
      showToast('Could not add number to Do Not Call list.');
    } finally {
      setIsAddingDnc(false);
    }
  };

  const handleExportCsv = () => {
    const params = new URLSearchParams();
    if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
    if (status && status.toLowerCase() !== 'all') params.set('status', status.toLowerCase());
    if (dncFilter === 'dnc') params.set('isDnc', 'true');
    if (dncFilter === 'callable') params.set('isDnc', 'false');
    if (campaignFilter && campaignFilter !== 'All') params.set('campaignId', campaignFilter);
    if (selectedIds.length > 0 && !allFilteredSelected) params.set('ids', selectedIds.join(','));
    const qs = params.toString();
    window.location.href = qs ? `/api/leads/export?${qs}` : '/api/leads/export';
  };

  const handleKanbanStatus = async (leadId: string, apiStatus: string) => {
    try {
      const res = await authenticatedFetch(`/api/leads/${leadId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: apiStatus }),
      });
      const data = await res.json();
      if (data.success) {
        showToast('Lead qualification stage updated');
        fetchLeads();
      }
    } catch {
      showToast('Could not update lead stage');
    }
  };

  return (
    <PageShell wide>
      <div className="relative flex flex-col gap-3.5">
        {/* Dedicated DNC Quick-Add Strip when viewing Do Not Call list (Section 1) */}
        {dncFilter === 'dnc' && (
          <form
            onSubmit={handleQuickAddDnc}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-error/30 bg-error-surface/40 p-3.5"
          >
            <div>
              <h2 className="text-[13.5px] font-semibold text-on-surface">Do Not Call List</h2>
              <p className="text-[12px] text-on-surface-variant">
                Numbers on this list are blocked from all campaigns, manual calls and follow-up emails.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={quickDncPhone}
                onChange={(e) => setQuickDncPhone(e.target.value)}
                placeholder="Phone number (e.g. +1415...)"
                className="h-8 rounded-md border border-border bg-surface px-2.5 text-[12px] text-on-surface focus:border-primary focus:outline-none"
                required
              />
              <input
                type="text"
                value={quickDncName}
                onChange={(e) => setQuickDncName(e.target.value)}
                placeholder="Name (optional)"
                className="h-8 rounded-md border border-border bg-surface px-2.5 text-[12px] text-on-surface focus:border-primary focus:outline-none"
              />
              <button
                type="submit"
                disabled={isAddingDnc || !quickDncPhone.trim()}
                className="h-8 rounded-md bg-error px-3 text-[12px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {isAddingDnc ? 'Adding...' : 'Add number to DNC'}
              </button>
            </div>
          </form>
        )}

        {/* Header & Compact Summary Row */}
        <LeadsHeaderStrip
          metrics={metrics}
          onOpenImport={() => setIsImportOpen(true)}
          onAddLead={() => setIsAddLeadOpen(true)}
          onExportCsv={handleExportCsv}
          onRefresh={fetchLeads}
          isRefreshing={isLoading}
        />

        {/* Compact Search & Filter Toolbar */}
        <LeadsFiltersBar
          search={search}
          onSearchChange={(val) => {
            setSearch(val);
            setCurrentPage(1);
          }}
          status={status}
          onStatusChange={(val) => {
            setStatus(val);
            setCurrentPage(1);
          }}
          campaignFilter={campaignFilter}
          onCampaignFilterChange={(val) => {
            setCampaignFilter(val);
            setCurrentPage(1);
          }}
          availableCampaigns={availableCampaigns}
          priority={priority}
          onPriorityChange={(val) => {
            setPriority(val);
            setCurrentPage(1);
          }}
          dncFilter={dncFilter}
          onDncFilterChange={(val) => {
            setDncFilter(val);
            setCurrentPage(1);
          }}
          selectedTag={selectedTag}
          onTagChange={(val) => {
            setSelectedTag(val);
            setCurrentPage(1);
          }}
          availableTags={availableTags}
          source={source}
          onSourceChange={(val) => {
            setSource(val);
            setCurrentPage(1);
          }}
          onClearAll={handleClearFilters}
        />

        <div className="flex items-center justify-between">
          <Tabs
            value={view}
            onChange={(id) => setView(id as 'table' | 'board')}
            items={[
              { id: 'table', label: 'Table View' },
              { id: 'board', label: 'Pipeline Board' },
            ]}
          />
          <span className="text-[12px] text-on-surface-variant">
            {displayedLeads.length} shown · {totalCount} total leads
          </span>
        </div>

        {/* Bulk Selection Action Bar */}
        <BulkSelectionBanner
          selectedCount={selectedIds.length}
          totalMatched={totalCount}
          allFilteredSelected={allFilteredSelected}
          onSelectAllMatched={() => setAllFilteredSelected(true)}
          onMarkDnc={handleBulkDnc}
          onDeleteSelected={() => {
            setDeleteError(null);
            setIsBulkDeleteModalOpen(true);
          }}
          onClearSelection={() => {
            setSelectedIds([]);
            setAllFilteredSelected(false);
          }}
          onExport={handleExportCsv}
        />

        {view === 'board' ? (
          <LeadsKanban
            leads={displayedLeads}
            isLoading={isLoading}
            onViewLead={(id) => {
              setDrawerInitialEditMode(false);
              setSelectedLeadIdForDrawer(id);
            }}
            onStatusChange={handleKanbanStatus}
          />
        ) : (
          <LeadsTable
            leads={displayedLeads}
            searchQuery={debouncedSearch}
            selectedIds={selectedIds}
            onSelectLead={handleSelectLead}
            onSelectAll={handleSelectAll}
            onInstantDial={handleInstantDial}
            onViewLead={(id) => {
              setDrawerInitialEditMode(false);
              setSelectedLeadIdForDrawer(id);
            }}
            onEditLead={(lead) => {
              setDrawerInitialEditMode(true);
              setSelectedLeadIdForDrawer(lead.id);
            }}
            onDeleteLead={(lead) => {
              setDeleteError(null);
              setLeadToDelete(lead);
            }}
            onArchiveLead={(lead) => {
              setDeleteError(null);
              setLeadToDelete(lead);
            }}
            currentPage={currentPage}
            totalPages={totalPages}
            totalCount={totalCount}
            perPage={perPage}
            onPageChange={(page) => setCurrentPage(page)}
            onPerPageChange={(limit) => {
              setPerPage(limit);
              setCurrentPage(1);
            }}
            isLoading={isLoading}
          />
        )}

        {/* Lead Detail & Edit Drawer */}
        <LeadDrawer
          leadId={selectedLeadIdForDrawer}
          initialEditMode={drawerInitialEditMode}
          onClose={() => {
            setSelectedLeadIdForDrawer(null);
            setDrawerInitialEditMode(false);
          }}
          onLeadUpdated={() => {
            invalidateCachePrefix('/api/leads');
            fetchLeads({ force: true });
          }}
          onInstantDial={handleInstantDial}
          onRequestDelete={(lead) => {
            setDeleteError(null);
            setLeadToDelete(lead);
          }}
        />

        {/* Individual Delete Confirmation Modal */}
        <DeleteLeadModal
          isOpen={Boolean(leadToDelete)}
          lead={leadToDelete}
          isAdmin={userRole === 'admin'}
          isDeleting={isDeleting}
          error={deleteError}
          onClose={() => {
            if (!isDeleting) {
              setLeadToDelete(null);
              setDeleteError(null);
            }
          }}
          onConfirm={handleConfirmSingleDelete}
        />

        {/* Bulk Delete Confirmation Modal */}
        <DeleteLeadModal
          isOpen={isBulkDeleteModalOpen}
          bulkCount={allFilteredSelected ? totalCount : selectedIds.length}
          isAdmin={userRole === 'admin'}
          isDeleting={isDeleting}
          error={deleteError}
          onClose={() => {
            if (!isDeleting) {
              setIsBulkDeleteModalOpen(false);
              setDeleteError(null);
            }
          }}
          onConfirm={handleConfirmBulkDelete}
        />

        {/* Add Lead Modal */}
        <AddLeadModal
          isOpen={isAddLeadOpen}
          onClose={() => setIsAddLeadOpen(false)}
          onLeadCreated={(created) => {
            invalidateCachePrefix('/api/leads');
            invalidateCachePrefix('/api/analytics');
            showToast(created ? `Lead "${created.name}" created successfully.` : 'Lead created successfully.');
            fetchLeads({ force: true });
          }}
          onSelectExistingLead={(existingId) => {
            setDrawerInitialEditMode(false);
            setSelectedLeadIdForDrawer(existingId);
          }}
        />

        {/* CSV Import Modal */}
        <CsvImportModal
          isOpen={isImportOpen}
          onClose={() => setIsImportOpen(false)}
          onImportComplete={(count) => {
            invalidateCachePrefix('/api/leads');
            invalidateCachePrefix('/api/analytics');
            if (count > 0) {
              showToast(`Imported ${count} leads into CRM.`);
            } else {
              showToast('Import completed: No new leads added (duplicates or invalid rows).');
            }
            fetchLeads({ force: true });
          }}
        />

        <Toast message={toastMessage || ''} />
      </div>
    </PageShell>
  );
}

export default function LeadsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-on-surface-variant">Loading Leads...</div>}>
      <LeadsContent />
    </Suspense>
  );
}
