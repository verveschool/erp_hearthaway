import { createHash } from 'node:crypto';

const outcomes = new Set(['Confirmed', 'Cancelled']);
const retryWindow = 23 * 60 * 60 * 1000;
const digest = (value) => createHash('sha256').update(value).digest('hex');
export const isEmail = (value) => typeof value === 'string' && /^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(value);

export function makeAfsEmail(config, recipient, referenceId) {
  const snippet = JSON.stringify({
    recipientName: recipient.name,
    recipientEmail: recipient.email,
    referenceId,
  }).replaceAll('<', '\\u003c');
  return {
    from: config.from,
    to: [config.to],
    subject: 'HearthAway booking service review invitation trigger',
    html: `<script type="application/json+trustpilot">${snippet}</script>`,
  };
}

export async function sendAfsEmail(message, referenceId, apiKey, request = fetch) {
  const response = await request('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': referenceId,
    },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new Error('Trustpilot trigger email request timed out or could not connect.');
  });
  const body = await response.json().catch(() => ({}));
  if (response.ok && typeof body.id === 'string' && body.id) return { messageId: body.id };
  if (response.ok || response.status >= 500 || response.status === 429 ||
      (response.status === 409 && body.name === 'concurrent_idempotent_requests')) {
    throw new Error(`Trustpilot trigger email result is retryable (HTTP ${response.status}).`);
  }
  return { issue: `email_http_${response.status}` };
}

export async function handleBooking({ previous, booking, occurredAt, bookingPath, config, ledger, send, now = Date.now }) {
  if (!outcomes.has(booking?.bookingStatus) || outcomes.has(previous?.bookingStatus)) return;
  if (config.startAt === 'disabled') return;
  const launch = Date.parse(config.startAt);
  if (!config.startAt.endsWith('Z') || !Number.isFinite(launch)) throw new Error('Invalid Trustpilot launch timestamp.');
  if (!Number.isFinite(occurredAt) || occurredAt < launch) return;
  if (!isEmail(config.from) || !isEmail(config.to) || config.from.toLowerCase() === config.to.toLowerCase()) {
    throw new Error('Invalid Trustpilot sender or AFS address.');
  }

  const referenceId = `ha-booking-${digest(bookingPath)}`;
  const expired = now() >= occurredAt + retryWindow;
  const settings = digest(JSON.stringify([config.from, config.to]));
  const claim = await ledger.reserve(referenceId, { studentId: booking.studentId, expired, settings });
  if (claim.status === 'submitted' || claim.status === 'suppressed') return;
  if (claim.status === 'needs_review') {
    return { referenceId, issue: claim.issue };
  }

  const message = makeAfsEmail(config, claim.recipient, referenceId);
  const result = await send(message, referenceId);
  const completed = await ledger.finish(referenceId, result);
  if (completed.issue) return { referenceId, issue: completed.issue };
}
