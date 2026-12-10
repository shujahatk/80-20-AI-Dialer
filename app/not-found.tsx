import Link from 'next/link';
import { ArrowLeft, LayoutDashboard, Users, PhoneCall, Megaphone } from 'lucide-react';

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background px-4 text-on-surface">
      <div className="w-full max-w-md rounded-xl border border-border bg-surface p-8 text-center shadow-sm">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-lg font-bold text-primary">
          404
        </div>
        <h1 className="text-xl font-semibold text-on-surface">Page not found</h1>
        <p className="mt-2 text-sm text-on-surface-variant">
          The page you tried to open doesn&apos;t exist or may have moved. Choose a section below to continue.
        </p>

        <div className="mt-6 grid grid-cols-2 gap-2.5 text-left">
          <Link
            href="/dashboard"
            className="flex items-center gap-2 rounded-lg border border-border bg-surface-secondary px-3 py-2.5 text-sm font-medium text-on-surface hover:border-primary/40 hover:text-primary"
          >
            <LayoutDashboard className="h-4 w-4 text-primary" />
            <span>Dashboard</span>
          </Link>
          <Link
            href="/leads"
            className="flex items-center gap-2 rounded-lg border border-border bg-surface-secondary px-3 py-2.5 text-sm font-medium text-on-surface hover:border-primary/40 hover:text-primary"
          >
            <Users className="h-4 w-4 text-primary" />
            <span>Leads</span>
          </Link>
          <Link
            href="/campaigns"
            className="flex items-center gap-2 rounded-lg border border-border bg-surface-secondary px-3 py-2.5 text-sm font-medium text-on-surface hover:border-primary/40 hover:text-primary"
          >
            <Megaphone className="h-4 w-4 text-primary" />
            <span>Campaigns</span>
          </Link>
          <Link
            href="/calls"
            className="flex items-center gap-2 rounded-lg border border-border bg-surface-secondary px-3 py-2.5 text-sm font-medium text-on-surface hover:border-primary/40 hover:text-primary"
          >
            <PhoneCall className="h-4 w-4 text-primary" />
            <span>Call History</span>
          </Link>
        </div>

        <Link
          href="/dashboard"
          className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Dashboard</span>
        </Link>
      </div>
    </div>
  );
}
