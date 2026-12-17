'use client';

import { useEffect, useState } from 'react';
import { collection, doc, limit, onSnapshot, query, runTransaction, serverTimestamp, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import type { Student } from '@/lib/types';

type Row = { id: string; reason: string; label: string; email: string; phone: string; detail: string };
const email = (s?: string) => (s || '').trim().toLowerCase();
const digits = (s?: string) => String(s || '').replace(/\D/g, '');
export function WebsiteReview({ uid, students }: { uid: string; students: Student[] }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [pending, setPending] = useState('');
  useEffect(() => onSnapshot(query(collection(db, 'websiteActivity'), where('state', '==', 'review'), limit(50)), snapshot => {
    setRows(snapshot.docs.map(item => {
      const { source, reviewReason } = item.data();
      const fields = source.details;
      return { id: item.id, reason: reviewReason || 'Check contact information',
        label: [source.kind, fields.first_name, fields.last_name, fields.room_slug].filter(Boolean).join(' '),
        email: fields.email || '', phone: fields.phone || '', detail: fields.message || '' };
    }));
  }, () => { setRows([]); setError('Website review queue unavailable.'); }), []);

  async function resolve(row: Row, lead?: Student) {
    if (!window.confirm(lead ? 'Attach this request to ' + lead.studentId + '? This leaves the login and ownership unchanged.' : 'Dismiss this request and retain its audit record?')) return;
    setPending(row.id);
    setError('');
    try {
      await runTransaction(db, async tx => {
        const ref = doc(db, 'websiteActivity', row.id);
        const request = await tx.get(ref);
        if (request.data()?.state !== 'review') throw Error('Already reviewed');
        if (lead) {
          const target = (await tx.get(doc(db, 'students', lead.id))).data();
          if (!target || target.studentId !== lead.studentId || target.archivalStatus !== 'Active' || target.isTestRecord) throw Error('Lead changed');
          const id = 'website-' + row.id;
          tx.set(doc(db, 'activities', id), { id, activityId: id, activityType:'Website ' + request.data()?.source.kind,
            leadDocumentId:lead.id, studentId:lead.studentId, timestamp:new Date().toISOString(),
            description: [row.label, row.detail].join('\n'), performedBy:{ userId:uid, role:'internal', name:'Website review' } });
        }
        tx.update(ref, { state:lead ? 'linked' : 'dismissed', leadId:lead?.id ?? null, reviewedBy:uid, reviewedAt:serverTimestamp() });
      });
    } catch { setError('Unable to save. Refresh the queue and check the lead.'); }
    finally { setPending(''); }
  }
  if (!rows.length && !error) return null;
  return <details className="my-3 rounded-xl border border-ha-line bg-white p-4">
    <summary className="cursor-pointer font-medium">Website requests to review ({rows.length}{rows.length === 50 ? '+' : ''})</summary>
    {error && <p role="alert">{error}</p>}
    {rows.map(row => {
      const candidates = students.filter(s => s.archivalStatus === 'Active' && !s.isTestRecord &&
        ((row.email && email(s.email) === email(row.email)) || (row.phone && digits(s.phone) === digits(row.phone))));
      return <article key={row.id} className="mt-3 border-t py-3 text-sm break-words">
        <h3 className="font-semibold">{row.label}</h3><p>{row.reason}</p>
        <p>{row.email} {row.phone}</p><p>{row.detail}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {candidates.map(lead => <button className="rounded-lg border p-2" key={lead.id} disabled={!!pending}
            onClick={() => resolve(row, lead)}>Attach to {lead.fullName} · {lead.studentId}</button>)}
          <button className="rounded-lg border p-2" disabled={!!pending} onClick={() => resolve(row)}>Dismiss request</button>
        </div>
      </article>;
    })}
  </details>;
}
