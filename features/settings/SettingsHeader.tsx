'use client';

import React from 'react';

interface SettingsHeaderProps {
  onDeploy?: () => void;
  isDeploying?: boolean;
}

export function SettingsHeader(_props: SettingsHeaderProps) {
  return (
    <div className="flex flex-col justify-between gap-2 rounded-xl border border-border bg-surface p-5 shadow-xs sm:flex-row sm:items-center">
      <div className="flex flex-col gap-1">
        <h1 className="text-[22px] font-bold tracking-tight text-on-surface">Settings</h1>
        <p className="max-w-2xl text-[13.5px] text-on-surface-variant">
          Manage your organization, pickup notifications, calling hours, phone numbers, email automation, and connected services.
        </p>
      </div>
    </div>
  );
}
