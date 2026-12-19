import { catalog, regionalQuote, edit } from '@/lib/pay/regions';
import { status } from '@/lib/pay/server';
import type { RecordPay } from '@/lib/pay/model';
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
    if (
      ['regions', 'regional-quote', 'regional-admin', 'offer-save', 'region-save'].includes(action)
    )
      check(process.env.PAY_REGIONAL_ENABLED === '1', 'Regional checkout is disabled.');
    const ctx = connect();
    const { db } = ctx;
    if (action === 'webhook')
      return reply(await webhook(db, raw, req.headers.get('x-razorpay-signature') || ''));
    const data = JSON.parse(raw);
    if (action === 'regions' || action === 'regional-quote') {
      await throttle(
        db,
        'regional/' + (req.headers.get('x-vercel-forwarded-for') || 'local') + action,
        action === 'regions' ? 300 : 40,
      );
      return reply(action === 'regions' ? await catalog(db) : await regionalQuote(db, data));
    }
    if (['quote', 'order', 'verify', 'read'].includes(action)) {
      await throttle(
        db,
        'ip/' +
          (req.headers.get('x-vercel-forwarded-for') || req.headers.get('x-real-ip') || 'local'),
        150,
      );
      const id = decode(String(data.token));
      await throttle(db, id + '/' + action, action === 'read' ? 60 : 12);
      return reply(await checkout(db, action, data));
    }
    const actor = await staff(ctx, req);
    await throttle(db, actor.uid, 120);
    if (['regional-admin', 'offer-save', 'region-save'].includes(action)) {
      check(actor.admin || actor.role === 'finance' || (action === 'regional-admin' && actor.role === 'management'), 'Administrator, finance, or management access required.');
      if (action !== 'regional-admin') return reply(await edit(db, actor, action, data));
      const [regions, codes, requests, history] = await Promise.all([
        catalog(db),
        db.collection('payRegionalCodes').get(),
        db.collection('payRequests').where('service', '==', 'regional').get(),
        db.collection('payAudit').where('id', '==', 'regional').get(),
      ]);
      const rows = requests.docs
        .map((d) => {
          const r = d.data() as RecordPay & { email: string };
          return {
            reference: r.reference,
            name: r.name,
            email: r.email,
            region: r.region,
            created: r.created,
            payment: r.payment || '',
            order: r.order || '',
            amount: r.quote?.total,
            code: r.quote?.code,
            status: r.creating ? 'Order pending review' : status(r),
          };
        })
        .sort((a, b) => b.created - a.created);
      return reply({
        admin: actor.admin,
        regions,
        codes: codes.docs.map((d) => d.data()),
        rows,
        history: history.docs.map((d) => d.data()).sort((a, b) => b.at - a.at),
      });
    }
    return reply(await office(db, actor, action, data));
  } catch (e) {
    if (e instanceof Problem) return reply({ error: e.message }, 400);
    if (e instanceof ZodError || e instanceof SyntaxError)
      return reply({ error: 'Check your entries and try again.' }, 400);
    return reply(
      {
        error: 'Service unavailable. Check the request status before retrying or contact support.',
      },
      503,
    );
  }
}
