import React from 'react';
import type { Metadata } from 'next';
import { LoginForm } from '@/features/auth/LoginForm';
import { BrandLogo } from '@/components/layout/BrandLogo';

export const metadata: Metadata = {
  title: 'Sign In — RM Group Dialer',
  description: 'RM Group Dialer — Supplier sourcing and calling workspace.',
};

export default function LoginPage() {
  return (
    <main className="relative flex min-h-screen flex-col items-center justify-center bg-background p-6 text-on-surface">
      <div className="mx-auto flex w-full max-w-md flex-col items-center">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-4">
            <BrandLogo size={48} />
          </div>

          <h1 className="mb-1.5 text-[22px] font-bold tracking-tight text-on-surface">
            RM Group Dialer
          </h1>
          <p className="max-w-xs text-[14px] text-on-surface-variant">
            Sign in to your RM Group workspace
          </p>
        </div>

        <React.Suspense fallback={<div className="h-72 w-full rounded-xl border border-border bg-surface" />}>
          <LoginForm />
        </React.Suspense>

        <div className="mt-8 text-center text-[13px] text-on-surface-muted">
          RM Group • Raw Materials Recycling BVBA
        </div>
      </div>
    </main>
  );
}
