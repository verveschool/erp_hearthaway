import { ZodError } from 'zod';
import { checkout } from '@/lib/pay/checkout';
import { office } from '@/lib/pay/office';
import { webhook } from '@/lib/pay/webhook';
import { connect, staff, throttle, decode } from '@/lib/pay/server';
import { Problem, check } from '@/lib/pay/model';
export const runtime = 'nodejs';
export async function POST(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  const reply = (value: unknown, status = 200) =>
    Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
  try {
    check(req.headers.get('content-type')?.startsWith('application/json'));
    const raw = await req.text();
    check(raw.length < 65536);
    const ctx = connect();
    const { db } = ctx;
    if (action === 'webhook')
      return reply(await webhook(db, raw, req.headers.get('x-razorpay-signature') || ''));
    const data = JSON.parse(raw);
    if (['quote', 'order', 'verify', 'read'].includes(action)) {
      await throttle(
        db,
        'ip/' + (req.headers.get('x-vercel-forwarded-for') || req.headers.get('x-real-ip') || 'local'),
        150,
      );
      const id = decode(String(data.token));
      await throttle(db, id + '/' + action, action === 'read' ? 60 : 12);
      return reply(await checkout(db, action, data));
    }
    const actor = await staff(ctx, req);
    await throttle(db, actor.uid, 120);
    return reply(await office(db, actor, action, data));
  } catch (e) {
    if (e instanceof Problem) return reply({ error: e.message }, 400);
    if (e instanceof ZodError || e instanceof SyntaxError)
      return reply({ error: 'Check your entries and try again.' }, 400);
    return reply(
      { error: 'Service unavailable. Check the request status before retrying or contact support.' },
      503,
    );
  }
}
