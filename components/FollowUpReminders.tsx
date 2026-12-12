'use client';

import { useEffect, useMemo, useState } from 'react';
import { dueFollowUps } from '@/lib/follow-up-reminders';
import type { Student } from '@/lib/types';

export function FollowUpReminders({ students, uid, openStudent }: {
  students: Student[];
  uid: string;
  openStudent: (id: string, trigger: HTMLButtonElement) => void;
}) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const due = useMemo(() => dueFollowUps(students, uid, now), [students, uid, now]);
  if (!due.length) return null;
  return (
    <details className="rounded-lg border border-ha-line p-3">
      <summary className="cursor-pointer font-semibold">My follow-ups due ({due.length})</summary>
      <ul className="mt-2 max-h-64 overflow-y-auto">
        {due.map(({ lead, due: at }) => (
          <li key={lead.studentId}>
            <button type="button" className="w-full py-2 text-left" onClick={e => openStudent(lead.studentId, e.currentTarget)}>
              <strong>{lead.fullName}</strong> · {lead.followUpStage || 'Follow-up'} · Due <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString()}</time>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
