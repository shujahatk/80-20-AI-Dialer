'use client';

import React, { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { SettingsHeader } from '@/features/settings/SettingsHeader';
import { SettingsCategoryTabs } from '@/features/settings/SettingsCategoryTabs';
import { GeneralSettingsPanel } from '@/features/settings/GeneralSettingsPanel';
import { NotificationsSettingsPanel } from '@/features/settings/NotificationsSettingsPanel';
import { AppearanceSettingsCard } from '@/features/settings/AppearanceSettingsCard';
import { CallingServicePanel } from '@/features/settings/CallingServicePanel';
import { AiVoiceSettingsPanel } from '@/features/settings/AiVoiceSettingsPanel';
import { AiModelSettingsPanel } from '@/features/settings/AiModelSettingsPanel';
import { WorkingHoursPanel } from '@/features/settings/WorkingHoursPanel';
import { UsersRolesPanel } from '@/features/settings/UsersRolesPanel';
import { IntegrationsPanel } from '@/features/settings/IntegrationsPanel';
import { StorageSecurityPanel } from '@/features/settings/StorageSecurityPanel';
import { EmailAutomationPanel } from '@/features/settings/EmailAutomationPanel';

function SettingsContent() {
  const searchParams = useSearchParams();
  const tabParam = searchParams.get('tab') || 'general';
  const normalizeTab = (t: string) =>
    t === 'providers' || t === 'connections'
      ? 'integrations'
      : t === 'guardrails'
        ? 'working-hours'
        : t === 'email-settings' || t === 'email' || t === 'signature' || t === 'corporate-signature'
          ? 'email-automation'
          : t;

  const [activeCategory, setActiveCategory] = useState(() => normalizeTab(tabParam));

  useEffect(() => {
    setActiveCategory(normalizeTab(tabParam));
  }, [tabParam]);

  const currentTab = normalizeTab(activeCategory);

  return (
    <div className="rm-page flex min-h-[calc(100vh-4rem)] w-full flex-col overflow-x-hidden bg-background">
      <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-5 p-3 sm:p-5 lg:p-6">
        <SettingsHeader />

        <div className="grid items-start gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
          <SettingsCategoryTabs
            activeCategory={currentTab}
            onSelectCategory={(cat) => setActiveCategory(cat)}
          />

          <div className="min-w-0">
            {currentTab === 'general' && <GeneralSettingsPanel />}
            {currentTab === 'notifications' && <NotificationsSettingsPanel />}
            {(currentTab === 'appearance' || currentTab === 'theme') && <AppearanceSettingsCard />}
            {(currentTab === 'calling' || currentTab === 'telephony') && <CallingServicePanel />}
            {(currentTab === 'ai-voice' || currentTab === 'voice_ai' || currentTab === 'voice') && (
              <AiVoiceSettingsPanel />
            )}
            {(currentTab === 'ai-model' || currentTab === 'model') && <AiModelSettingsPanel />}
            {(currentTab === 'working-hours' || currentTab === 'hours' || currentTab === 'guardrails') && (
              <WorkingHoursPanel />
            )}
            {(currentTab === 'users' || currentTab === 'roles') && <UsersRolesPanel />}
            {(currentTab === 'integrations' || currentTab === 'providers') && <IntegrationsPanel />}
            {(currentTab === 'security' || currentTab === 'storage' || currentTab === 'data_security') && (
              <StorageSecurityPanel />
            )}
            {currentTab === 'email-automation' && <EmailAutomationPanel />}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-on-surface-variant">Loading Settings...</div>}>
      <SettingsContent />
    </Suspense>
  );
}
