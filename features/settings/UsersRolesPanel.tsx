'use client';

import React, { useEffect, useState } from 'react';
import { Icon } from '@/lib/ui/icons';
import { authenticatedFetch } from '@/lib/api/client';
import { formatBrusselsDateTime } from '@/lib/telephony/timezone';
import { Badge } from '@/components/ui/badge';

interface RealTeamMember {
  id: string;
  name: string;
  email: string;
  role: string;
  createdAt: string | null;
}

export function UsersRolesPanel() {
  const [members, setMembers] = useState<RealTeamMember[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    authenticatedFetch('/api/settings')
      .then((res) => res.json())
      .then((json) => {
        const list = Array.isArray(json?.data?.users) ? json.data.users : [];
        setMembers(list);
      })
      .finally(() => setIsLoading(false));
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6 shadow-xs">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name="group" size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">Team Members &amp; Access</h2>
              <p className="text-xs text-on-surface-variant">
                Verified accounts with access to this RM Group workspace.
              </p>
            </div>
          </div>
          <Badge tone="info">{members.length} {members.length === 1 ? 'member' : 'members'}</Badge>
        </div>

        {isLoading ? (
          <div className="py-6 text-center text-xs text-on-surface-variant">Loading team members...</div>
        ) : members.length === 0 ? (
          <div className="py-6 text-center text-xs text-on-surface-variant">No team members found.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-surface-elevated text-xs uppercase text-on-surface-variant">
                <tr>
                  <th className="px-3 py-2.5">Name</th>
                  <th className="px-3 py-2.5">Email</th>
                  <th className="px-3 py-2.5">Role</th>
                  <th className="px-3 py-2.5">Added</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs">
                {members.map((member) => (
                  <tr key={member.id} className="hover:bg-surface-elevated/50">
                    <td className="px-3 py-3 font-semibold text-on-surface">{member.name}</td>
                    <td className="px-3 py-3 font-mono text-on-surface-variant">{member.email}</td>
                    <td className="px-3 py-3">
                      <Badge tone={member.role === 'admin' ? 'primary' : 'neutral'}>{member.role}</Badge>
                    </td>
                    <td className="px-3 py-3 font-mono text-on-surface-variant">
                      {member.createdAt ? formatBrusselsDateTime(member.createdAt) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
