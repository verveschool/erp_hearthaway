import { followUpTime } from './follow-up-time';
export { followUpTime } from './follow-up-time';
import { getLeadOwner } from './lead-details';
import type { Student } from './types';

type ScheduledLead = Pick<Student, 'studentId' | 'fullName' | 'createdAt' | 'nextFollowUpAt' |
  'leadOwnerId' | 'assignedSalesExecutiveId' | 'followUpStage' | 'pipelineStage' | 'archivalStatus'>;

export function dueFollowUps(leads: ScheduledLead[], uid: string, now: number) {
  const reminders = new Map<string, { lead: ScheduledLead; due: number }>();
  for (const lead of leads) {
    if (!uid || getLeadOwner(lead).id !== uid || lead.archivalStatus === 'Archived' ||
        ['Closed Won', 'Disqualified', 'Cancelled'].includes(lead.pipelineStage)) continue;
    const due = followUpTime(lead);
    if (due <= now) reminders.set(lead.studentId, { lead, due });
  }
  return [...reminders.values()].sort((a, b) => a.due - b.due || a.lead.studentId.localeCompare(b.lead.studentId));
}

export function checkScheduleEdit(current: string | undefined, expected: string | undefined, next: string | undefined) {
  if (next !== undefined && (current ?? '') !== (expected ?? '') && next !== current) {
    throw new Error('The follow-up changed while you were editing. Reopen the lead to see its current schedule.');
  }
}
