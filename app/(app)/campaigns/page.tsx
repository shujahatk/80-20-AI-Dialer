'use client';

import React, { useState, useEffect, useCallback, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { Icon } from '@/lib/ui/icons';
import { PageShell } from '@/components/ui/page-shell';
import { authenticatedFetch } from '@/lib/api/client';
import { getCachedValue, setCachedValue, invalidateCachePrefix } from '@/lib/api/cache';
import { CampaignsHeader } from '@/features/campaigns/CampaignsHeader';
import { CampaignCard } from '@/features/campaigns/CampaignCard';
import { SecondaryCampaignsList } from '@/features/campaigns/SecondaryCampaignsList';
import type { Campaign } from '@/types';

const NewCampaignModal = dynamic(() => import('@/features/campaigns/NewCampaignModal').then((m) => m.NewCampaignModal), { ssr: false });
const NewCampaignStudio = dynamic(() => import('@/features/campaigns/NewCampaignStudio').then((m) => m.NewCampaignStudio), { ssr: false });
const EditCampaignModal = dynamic(() => import('@/features/campaigns/EditCampaignModal').then((m) => m.EditCampaignModal), { ssr: false });
const CampaignDrawer = dynamic(() => import('@/features/campaigns/CampaignDrawer').then((m) => m.CampaignDrawer), { ssr: false });
const DeleteCampaignModal = dynamic(() => import('@/features/campaigns/DeleteCampaignModal').then((m) => m.DeleteCampaignModal), { ssr: false });
const BulkCampaignActionModal = dynamic(() => import('@/features/campaigns/BulkCampaignActionModal').then((m) => m.BulkCampaignActionModal), { ssr: false });

function CampaignsContent() {
  const searchParams = useSearchParams();
  const actionParam = searchParams.get('action') || searchParams.get('view');
  const statusParam = searchParams.get('status');

  if (actionParam === 'new') {
    return <NewCampaignStudio />;
  }

  return <CampaignsMainView initialStatusFilter={statusParam} />;
}

function CampaignsMainView({ initialStatusFilter }: { initialStatusFilter?: string | null }) {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [archivedCount, setArchivedCount] = useState<number>(0);
  const [userRole, setUserRole] = useState<string>('agent');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkActionMode, setBulkActionMode] = useState<'archive' | 'delete' | null>(null);
  const [bulkCampaigns, setBulkCampaigns] = useState<Campaign[]>([]);
  const [activeTabFilter, setActiveTabFilter] = useState<string>(initialStatusFilter || 'all');
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [isNewCampaignOpen, setIsNewCampaignOpen] = useState(false);
  const [selectedCampaignForEdit, setSelectedCampaignForEdit] = useState<Campaign | null>(null);
  const [selectedCampaignIdForDrawer, setSelectedCampaignIdForDrawer] = useState<string | null>(null);
  const [drawerInitialTab, setDrawerInitialTab] = useState<'overview' | 'leads' | 'calls' | 'performance' | 'configuration'>('overview');
  const [selectedCampaignForDelete, setSelectedCampaignForDelete] = useState<Campaign | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const loadCampaigns = useCallback(async (opts?: { force?: boolean }) => {
    const queryStatus = activeTabFilter === 'all' ? 'all' : activeTabFilter === 'archived' ? 'archived' : 'active';
    const cacheKey = `/api/campaigns?status=${queryStatus}&limit=100`;

    const cached = !opts?.force ? getCachedValue<any>(cacheKey, 25_000) : null;
    if (cached) {
      setCampaigns(cached.data);
      if (typeof cached.archivedCount === 'number') setArchivedCount(cached.archivedCount);
      if (cached.userRole) setUserRole(cached.userRole);
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }

    try {
      setErrorMessage(null);

      const res = await authenticatedFetch(cacheKey, { cache: 'no-store' });
      const json = await res.json();

      if (json.success && Array.isArray(json.data)) {
        const nextArchivedCount =
          typeof json.counts?.archived === 'number'
            ? json.counts.archived
            : queryStatus === 'archived'
            ? json.data.length
            : 0;
        setCampaigns(json.data);
        setArchivedCount(nextArchivedCount);
        if (json.userRole) setUserRole(json.userRole);
        setCachedValue(cacheKey, {
          data: json.data,
          archivedCount: nextArchivedCount,
          userRole: json.userRole,
        });
      } else {
        setErrorMessage(json.error || 'Failed to load campaigns');
      }
    } catch (err: unknown) {
      if (!cached) {
        const message = err instanceof Error ? err.message : 'Error fetching campaigns';
        setErrorMessage(message);
      }
    } finally {
      setIsLoading(false);
    }
  }, [activeTabFilter]);

  useEffect(() => {
    loadCampaigns();
  }, [loadCampaigns]);

  useEffect(() => {
    const hasRunning = campaigns.some((c) => c.status === 'running' || c.status === 'live');
    if (!hasRunning) return;
    let tickCount = 0;
    const timer = setInterval(() => {
      tickCount += 1;
      if (tickCount % 3 === 0) {
        authenticatedFetch('/api/campaigns/tick', { method: 'POST' })
          .then(() => loadCampaigns({ force: true }))
          .catch(() => loadCampaigns({ force: true }));
      } else {
        loadCampaigns({ force: true });
      }
    }, 8000);
    return () => clearInterval(timer);
  }, [campaigns, loadCampaigns]);

  const handleCampaignAction = async (campaignId: string, action: 'start' | 'pause' | 'resume') => {
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!data.success) {
        showToast(data.error || `Failed to ${action} campaign`);
        return;
      }
      showToast(data.warning ? data.warning : `Campaign ${action}ed successfully.`);
      invalidateCachePrefix('/api/campaigns');
      await loadCampaigns({ force: true });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Action failed';
      showToast(message);
    }
  };

  const handleArchiveCampaign = async (campaign: Campaign) => {
    try {
      const res = await fetch(`/api/campaigns/${campaign.id}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'archive' }),
      });
      const data = await res.json();
      if (!data.success) {
        showToast(data.error || 'Failed to archive campaign');
        return;
      }
      showToast(`Campaign "${campaign.name}" archived.`);
      invalidateCachePrefix('/api/campaigns');
      await loadCampaigns({ force: true });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Archive failed';
      showToast(message);
    }
  };

  const handleRestoreCampaign = async (campaign: Campaign) => {
    try {
      const res = await fetch(`/api/campaigns/${campaign.id}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore' }),
      });
      const data = await res.json();
      if (!data.success) {
        showToast(data.error || 'Failed to restore campaign');
        return;
      }
      showToast(`Campaign "${campaign.name}" restored to draft.`);
      invalidateCachePrefix('/api/campaigns');
      await loadCampaigns({ force: true });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Restore failed';
      showToast(message);
    }
  };

  const headerMetrics = {
    running: campaigns.filter((c) => c.status === 'running' || c.status === 'live').length,
    scheduled: campaigns.filter((c) => c.status === 'scheduled').length,
    paused: campaigns.filter((c) => c.status === 'paused').length,
    completed: campaigns.filter((c) => c.status === 'completed').length,
    archived: archivedCount,
  };

  const featuredCampaign =
    campaigns.find((c) => c.status === 'running' || c.status === 'live') ||
    campaigns.find((c) => c.status === 'scheduled') ||
    null;

  return (
    <PageShell wide>
      <div className="flex flex-col gap-4">
        <CampaignsHeader
          metrics={headerMetrics}
          activeFilter={activeTabFilter}
          onFilterChange={(filter) => setActiveTabFilter(filter)}
          onCreateCampaign={() => setIsNewCampaignOpen(true)}
        />

        {/* Centralized Campaign Dashboard Summary Strip */}
        {!isLoading && campaigns.length > 0 && activeTabFilter !== 'archived' && (() => {
          const activeList = campaigns.filter((c) => c.status !== 'archived');
          const activeCalling = activeList.filter((c) => (c.status === 'running' || c.status === 'live') && (c.campaignType || 'calling') === 'calling').length;
          const activeEmail = activeList.filter((c) => (c.status === 'running' || c.status === 'live') && c.campaignType === 'email').length;
          const activeCombined = activeList.filter((c) => (c.status === 'running' || c.status === 'live') && c.campaignType === 'combined').length;
          const totalProcessed = activeList.reduce((acc, c) => acc + (c.completedLeads || 0), 0);
          const totalCallsCompleted = activeList.reduce((acc, c) => acc + (c.connectedLeads || 0), 0);
          const totalEmailsSent = activeList.reduce((acc, c) => acc + (c.emailsSent || 0), 0);
          const totalEmailsDelivered = activeList.reduce((acc, c) => acc + (c.emailsDelivered || 0), 0);
          const totalEmailsFailed = activeList.reduce((acc, c) => acc + (c.emailsFailed || 0) + (c.emailsBounced || 0), 0);
          const totalQualified = activeList.reduce((acc, c) => acc + (c.qualifiedLeads || 0), 0);
          const totalPending = activeList.reduce((acc, c) => acc + (c.remainingLeads || 0) + (c.emailsQueued || 0), 0);

          const summaryTiles = [
            { label: 'Total Campaigns', value: activeList.length, sub: `${activeCalling} calling · ${activeEmail} email · ${activeCombined} combined` },
            { label: 'Leads Processed', value: totalProcessed, sub: `${totalPending} pending activities` },
            { label: 'Calls Connected', value: totalCallsCompleted, sub: `${totalQualified} leads qualified` },
            { label: 'Emails Sent', value: totalEmailsSent, sub: `${totalEmailsDelivered} delivered · ${totalEmailsFailed} failed/bounced` },
          ];

          return (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {summaryTiles.map((tile) => (
                <div key={tile.label} className="rounded-xl border border-border bg-surface px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">
                    {tile.label}
                  </div>
                  <div className="mt-1 text-2xl font-bold font-mono text-on-surface">{tile.value}</div>
                  <div className="mt-0.5 text-[11px] text-on-surface-muted truncate">{tile.sub}</div>
                </div>
              ))}
            </div>
          );
        })()}

        {activeTabFilter === 'archived' && (
          <div className="flex items-center justify-between rounded-lg border border-[#1E2B25] bg-[#0E1412] px-4 py-2.5 text-xs text-[#9BA7A1]">
            <span>
              Viewing <strong className="text-[#F2F5F3] font-semibold">Archived Campaigns</strong> ({campaigns.length}).
              Archived campaigns are hidden from active dialer runs and can be restored or permanently deleted.
            </span>
            <button
              onClick={() => setActiveTabFilter('active')}
              className="font-semibold text-primary hover:underline"
              type="button"
            >
              Back to Active Campaigns
            </button>
          </div>
        )}

        {errorMessage && (
          <div className="flex items-center justify-between rounded-lg border border-error/25 bg-error-surface p-3 text-xs text-error">
            <span>{errorMessage}</span>
            <button onClick={() => loadCampaigns({ force: true })} className="font-semibold text-primary hover:underline" type="button">
              Retry
            </button>
          </div>
        )}

        {isLoading ? (
          <div className="flex items-center justify-center rounded-lg border border-border bg-surface p-12">
            <span className="text-[13px] text-on-surface-variant">Loading campaigns...</span>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {featuredCampaign && activeTabFilter !== 'archived' && (
              <CampaignCard
                campaign={featuredCampaign}
                onStart={() => handleCampaignAction(featuredCampaign.id, 'start')}
                onPause={() => handleCampaignAction(featuredCampaign.id, 'pause')}
                onResume={() => handleCampaignAction(featuredCampaign.id, 'resume')}
                onEdit={() => setSelectedCampaignForEdit(featuredCampaign)}
                onArchive={() => handleArchiveCampaign(featuredCampaign)}
                onRestore={() => handleRestoreCampaign(featuredCampaign)}
                onDelete={() => setSelectedCampaignForDelete(featuredCampaign)}
                onViewDetails={() => {
                  setDrawerInitialTab('overview');
                  setSelectedCampaignIdForDrawer(featuredCampaign.id);
                }}
                onViewLeads={() => {
                  setDrawerInitialTab('leads');
                  setSelectedCampaignIdForDrawer(featuredCampaign.id);
                }}
              />
            )}

            <SecondaryCampaignsList
              campaigns={campaigns}
              selectedIds={selectedIds}
              isAdmin={userRole === 'admin'}
              onSelectCampaign={(id, selected) =>
                setSelectedIds((prev) => (selected ? [...prev, id] : prev.filter((i) => i !== id)))
              }
              onSelectAllFiltered={(filteredIds) => {
                const allSelected =
                  filteredIds.length > 0 && filteredIds.every((id) => selectedIds.includes(id));
                setSelectedIds(allSelected ? [] : filteredIds);
              }}
              onClearSelection={() => setSelectedIds([])}
              onBulkArchive={(selectedCamps) => {
                setBulkCampaigns(selectedCamps);
                setBulkActionMode('archive');
              }}
              onBulkDelete={(selectedCamps) => {
                setBulkCampaigns(selectedCamps);
                setBulkActionMode('delete');
              }}
              onStartCampaign={(campaign) => handleCampaignAction(campaign.id, 'start')}
              onPauseCampaign={(campaign) => handleCampaignAction(campaign.id, 'pause')}
              onResumeCampaign={(campaign) => handleCampaignAction(campaign.id, 'resume')}
              onEditCampaign={(campaign) => setSelectedCampaignForEdit(campaign)}
              onArchiveCampaign={(campaign) => handleArchiveCampaign(campaign)}
              onRestoreCampaign={(campaign) => handleRestoreCampaign(campaign)}
              onDeleteCampaign={(campaign) => setSelectedCampaignForDelete(campaign)}
              onViewCampaignDetails={(campaign) => {
                setDrawerInitialTab('overview');
                setSelectedCampaignIdForDrawer(campaign.id);
              }}
            />
          </div>
        )}

        <NewCampaignModal
          isOpen={isNewCampaignOpen}
          onClose={() => setIsNewCampaignOpen(false)}
          onCreated={() => {
            invalidateCachePrefix('/api/campaigns');
            showToast('Campaign created successfully.');
            loadCampaigns({ force: true });
          }}
        />

        <EditCampaignModal
          isOpen={Boolean(selectedCampaignForEdit)}
          campaign={selectedCampaignForEdit}
          onClose={() => setSelectedCampaignForEdit(null)}
          onUpdated={() => {
            invalidateCachePrefix('/api/campaigns');
            showToast('Campaign settings updated.');
            loadCampaigns({ force: true });
          }}
        />

        <DeleteCampaignModal
          isOpen={Boolean(selectedCampaignForDelete)}
          campaign={selectedCampaignForDelete}
          onClose={() => setSelectedCampaignForDelete(null)}
          onDeleted={(deletedId) => {
            setCampaigns((prev) => prev.filter((c) => c.id !== deletedId));
            setSelectedIds((prev) => prev.filter((id) => id !== deletedId));
            invalidateCachePrefix('/api/campaigns');
            invalidateCachePrefix('/api/analytics');
            showToast('Campaign deleted successfully.');
            loadCampaigns({ force: true });
          }}
        />

        <BulkCampaignActionModal
          isOpen={bulkActionMode !== null}
          mode={bulkActionMode || 'archive'}
          campaigns={bulkCampaigns}
          isAdmin={userRole === 'admin'}
          onClose={() => {
            setBulkActionMode(null);
            setBulkCampaigns([]);
          }}
          onCompleted={() => {
            invalidateCachePrefix('/api/campaigns');
            invalidateCachePrefix('/api/analytics');
            setSelectedIds([]);
            showToast(
              bulkActionMode === 'delete'
                ? 'Bulk campaign deletion completed with full audit retention.'
                : 'Selected campaigns archived.'
            );
            loadCampaigns({ force: true });
          }}
        />

        <CampaignDrawer
          isOpen={Boolean(selectedCampaignIdForDrawer)}
          campaignId={selectedCampaignIdForDrawer}
          initialTab={drawerInitialTab}
          onClose={() => setSelectedCampaignIdForDrawer(null)}
          onActionComplete={() => {
            invalidateCachePrefix('/api/campaigns');
            loadCampaigns({ force: true });
          }}
        />

        {toastMessage && (
          <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-lg border border-primary/30 bg-surface-elevated p-3 text-[13px] font-medium text-on-surface shadow-lg rm-fade">
            <Icon name="check_circle" size={16} className="text-primary" />
            <span>{toastMessage}</span>
          </div>
        )}
      </div>
    </PageShell>
  );
}

export default function CampaignsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-on-surface-variant">Loading Campaigns...</div>}>
      <CampaignsContent />
    </Suspense>
  );
}
