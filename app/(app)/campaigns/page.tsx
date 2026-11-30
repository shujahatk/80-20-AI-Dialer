'use client';

import React, { useState, useEffect, useCallback, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { Icon } from '@/lib/ui/icons';
import { PageShell } from '@/components/ui/page-shell';
import { CampaignsHeader } from '@/features/campaigns/CampaignsHeader';
import { CampaignCard } from '@/features/campaigns/CampaignCard';
import { SecondaryCampaignsList } from '@/features/campaigns/SecondaryCampaignsList';
import { NewCampaignModal } from '@/features/campaigns/NewCampaignModal';
import { NewCampaignStudio } from '@/features/campaigns/NewCampaignStudio';
import { EditCampaignModal } from '@/features/campaigns/EditCampaignModal';
import { CampaignDrawer } from '@/features/campaigns/CampaignDrawer';
import { DeleteCampaignModal } from '@/features/campaigns/DeleteCampaignModal';
import type { Campaign } from '@/types';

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
  const [archivedCampaigns, setArchivedCampaigns] = useState<Campaign[]>([]);
  const [activeTabFilter, setActiveTabFilter] = useState<string>(initialStatusFilter || 'active');
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [isNewCampaignOpen, setIsNewCampaignOpen] = useState(false);
  const [selectedCampaignForEdit, setSelectedCampaignForEdit] = useState<Campaign | null>(null);
  const [selectedCampaignIdForDrawer, setSelectedCampaignIdForDrawer] = useState<string | null>(null);
  const [selectedCampaignForDelete, setSelectedCampaignForDelete] = useState<Campaign | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const loadCampaigns = useCallback(async () => {
    try {
      setIsLoading(true);
      setErrorMessage(null);

      // Fetch active/all campaigns
      const queryStatus = activeTabFilter === 'all' ? 'all' : activeTabFilter === 'archived' ? 'archived' : 'active';
      const res = await fetch(`/api/campaigns?status=${queryStatus}&limit=100`);
      const json = await res.json();

      if (json.success && Array.isArray(json.data)) {
        setCampaigns(json.data);
      } else {
        setErrorMessage(json.error || 'Failed to load campaigns');
      }

      // Also fetch count of archived campaigns for telemetry
      const archivedRes = await fetch('/api/campaigns?status=archived&limit=100');
      const archivedJson = await archivedRes.json();
      if (archivedJson.success && Array.isArray(archivedJson.data)) {
        setArchivedCampaigns(archivedJson.data);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error fetching campaigns';
      setErrorMessage(message);
    } finally {
      setIsLoading(false);
    }
  }, [activeTabFilter]);

  useEffect(() => {
    loadCampaigns();
  }, [loadCampaigns]);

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
      showToast(`Campaign ${action}ed successfully.`);
      await loadCampaigns();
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
      await loadCampaigns();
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
      await loadCampaigns();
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
    archived: archivedCampaigns.length,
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
            <button onClick={loadCampaigns} className="font-semibold text-primary hover:underline" type="button">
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
                onViewDetails={() => setSelectedCampaignIdForDrawer(featuredCampaign.id)}
              />
            )}

            <SecondaryCampaignsList
              campaigns={campaigns}
              onStartCampaign={(campaign) => handleCampaignAction(campaign.id, 'start')}
              onPauseCampaign={(campaign) => handleCampaignAction(campaign.id, 'pause')}
              onResumeCampaign={(campaign) => handleCampaignAction(campaign.id, 'resume')}
              onEditCampaign={(campaign) => setSelectedCampaignForEdit(campaign)}
              onArchiveCampaign={(campaign) => handleArchiveCampaign(campaign)}
              onRestoreCampaign={(campaign) => handleRestoreCampaign(campaign)}
              onDeleteCampaign={(campaign) => setSelectedCampaignForDelete(campaign)}
              onViewCampaignDetails={(campaign) => setSelectedCampaignIdForDrawer(campaign.id)}
            />
          </div>
        )}

        <NewCampaignModal
          isOpen={isNewCampaignOpen}
          onClose={() => setIsNewCampaignOpen(false)}
          onCreated={() => {
            showToast('Campaign created successfully.');
            loadCampaigns();
          }}
        />

        <EditCampaignModal
          isOpen={Boolean(selectedCampaignForEdit)}
          campaign={selectedCampaignForEdit}
          onClose={() => setSelectedCampaignForEdit(null)}
          onUpdated={() => {
            showToast('Campaign settings updated.');
            loadCampaigns();
          }}
        />

        <DeleteCampaignModal
          isOpen={Boolean(selectedCampaignForDelete)}
          campaign={selectedCampaignForDelete}
          onClose={() => setSelectedCampaignForDelete(null)}
          onDeleted={() => {
            showToast('Campaign deleted successfully with full audit retention.');
            loadCampaigns();
          }}
        />

        <CampaignDrawer
          isOpen={Boolean(selectedCampaignIdForDrawer)}
          campaignId={selectedCampaignIdForDrawer}
          onClose={() => setSelectedCampaignIdForDrawer(null)}
          onActionComplete={() => loadCampaigns()}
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
