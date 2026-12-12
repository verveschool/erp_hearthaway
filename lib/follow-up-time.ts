// Old date-only entries use the team's India calendar. Timestamp entries must identify an instant.
function timestamp(value: string) {
  const parts = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.exec(value);
  if (!parts) return NaN;
  const calendarDay = new Date(parts[1] + 'T00:00:00Z');
  if (!Number.isFinite(calendarDay.getTime()) || !calendarDay.toISOString().startsWith(parts[1])) return NaN;
  return Date.parse(value.length === 10 ? value + 'T00:00:00+05:30' : value);
}

export function followUpTime(lead: { nextFollowUpAt?: string; createdAt?: string }) {
  const value = lead.nextFollowUpAt?.trim() || '';
  return value === 'Within 2 hours' ? timestamp(lead.createdAt || '') + 7_200_000 : timestamp(value);
}
