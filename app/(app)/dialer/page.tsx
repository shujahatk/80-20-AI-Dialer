import { redirect } from 'next/navigation';

export default async function DialerRedirectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const qs = new URLSearchParams();
  qs.set('action', 'dial');
  for (const [k, v] of Object.entries(sp || {})) {
    if (k === 'action') continue;
    if (typeof v === 'string' && v.trim()) {
      qs.set(k, v);
    }
  }
  redirect(`/workstation?${qs.toString()}`);
}
