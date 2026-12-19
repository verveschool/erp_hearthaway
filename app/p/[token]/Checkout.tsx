'use client';
import { useState, useEffect, useCallback } from 'react';
import Image from 'next/image';
import { ArrowRight, LockKeyhole, ShieldCheck, Mail, CheckCircle2 } from 'lucide-react';
import type { RecordPay, Quote } from '@/lib/pay/model';
type Summary = Pick<
  RecordPay,
  'name' | 'description' | 'reference' | 'currency' | 'fee' | 'status' | 'terms' | 'refunded'
> & { quote?: Omit<Quote, 'code'>; ordered: boolean; locked: boolean; processing: boolean };
type Options = { amount: number; key: string; order_id: string; currency: string };
type Result = { razorpay_signature: string; razorpay_payment_id: string; razorpay_order_id: string };
declare global {
  interface Window {
    Razorpay: new (opts: object) => {
      open: () => void;
      on: (event: string, listener: () => void) => void;
    };
  }
}
const money = (v: number, c = 'INR') =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: c,
    currencyDisplay: c === 'INR' ? 'symbol' : 'code',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(v / 100);
async function post<T>(token: string, action: string, data: object = {}): Promise<T> {
  const res = await fetch('/api/pay/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, ...data }),
  });
  const value = await res.json();
  if (!res.ok) throw Error(value.error);
  return value;
}
async function loadGateway() {
  if (typeof window.Razorpay === 'function') return;
  await new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve();
    s.onerror = () => reject(Error('Checkout could not load. Please retry.'));
    document.head.appendChild(s);
  });
}
export default function Checkout({ token }: { token: string }) {
  const [opened, opening] = useState(false);
  const [r, set] = useState<Summary>(),
    [error, show] = useState(''),
    [busy, setBusy] = useState(true),
    [waiting, wait] = useState(false),
    [failed, fail] = useState(false),
    [code, enter] = useState(''),
    [expired, expire] = useState(false),
    [fresh, success] = useState(false);
  const q = r?.quote;
  const paid = ['Paid', 'Partially refunded', 'Refunded'].includes(r?.status || '');
  const closed = ['Cancelled', 'Expired'].includes(r?.status || '');
  const processing = !paid && (waiting || r?.processing);
  const run = useCallback(async (task: () => Promise<void>) => {
    setBusy(true);
    show('');
    try {
      await task();
    } catch (e) {
      show(e instanceof Error ? e.message : 'Please retry.');
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    let live = true;
    void post<Summary>(token, 'read')
      .then(async (row) => {
        if (!live) return;
        set(row);
        if (!row.quote && !row.processing && row.status === 'Pending') {
          const next = await post<Summary>(token, 'quote');
          if (live) set(next);
        }
      })
      .catch((e) => {
        if (live) show(e.message);
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [token]);
  useEffect(() => {
    if (!q) return;
    const timer = setTimeout(() => expire(true), Math.max(0, q.until - Date.now()));
    return () => clearTimeout(timer);
  }, [q]);
  useEffect(() => {
    if (!processing) return;
    let count = 0;
    const timer = setInterval(async () => {
      if (++count > 30) {
        clearInterval(timer);
        show('Confirmation is taking longer than usual. Refresh to check before paying again.');
        return;
      }
      try {
        const next = await post<Summary>(token, 'read');
        set(next);
        if (next.status === 'Paid') {
          success(true);
          wait(false);
        }
        if (next.status === 'Failed' && !next.processing && !fresh) {
          fail(true);
          wait(false);
        }
      } catch {
        show('Unable to check payment. Please refresh.');
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [processing, token, fresh]);
  function quote(value?: string) {
    void run(async () => {
      const next = await post<Summary>(token, 'quote', { code: value || undefined });
      expire(false);
      set(next);
      enter('');
    });
  }
  function pay() {
    void run(async () => {
      fail(false);
      await loadGateway();
      const opts = await post<Options>(token, 'order', { version: q?.version });
      if (q?.total !== opts.amount || q.until <= Date.now()) throw Error('Review the quote again.');
      set((prev) => prev && { ...prev, locked: true });
      const checkout = new window.Razorpay({
        ...opts,
        name: 'HearthAway',
        description: r?.description,
        theme: { color: '#01329c' },
        retry: { enabled: false },
        timeout: Math.max(1, Math.floor((q.until - Date.now()) / 1000)),
        handler: (result: Result) => {
          opening(false);
          wait(true);
          void run(async () => {
            const next = await post<Summary>(token, 'verify', result);
            set(next);
            success(true);
          });
        },
        modal: { ondismiss: () => opening(false) },
      });
      checkout.on('payment.failed', () => {
        opening(false);
        fail(true);
      });
      checkout.open();
      opening(true);
    });
  }
  const title = paid
    ? r?.status === 'Paid'
      ? fresh
        ? 'Payment successful'
        : 'Already paid'
      : r?.status
    : processing
      ? 'Confirming payment'
      : closed
        ? 'Link ' + r?.status.toLowerCase()
        : failed || r?.status === 'Failed'
          ? 'Payment failed'
          : 'Payment summary';
  const open = r && !paid && !closed && !processing;
  return (
    <main className="pay">
      <header>
        <Image unoptimized src="/pay/logo.png" width={180} height={60} alt="HearthAway" priority />
        <span>
          <LockKeyhole size={15} /> Secure payment
        </span>
      </header>
      <div className="paygrid">
        <section>
          <div className="eyebrow">Service payment</div>
          <h1>{r ? 'Hello, ' + r.name : error ? 'Link unavailable' : 'Retrieving your payment…'}</h1>
          {r && (
            <dl>
              <dt>Service</dt>
              <dd>{r.description}</dd>
              <dt>Booking or service reference</dt>
              <dd>{r.reference}</dd>
            </dl>
          )}
          <div className="help">
            <Mail size={17} /> <a href="mailto:faraz@hearthaway.com">Contact HearthAway support</a>
          </div>
        </section>
        <article aria-live="polite">
          <h2>
            {paid && <CheckCircle2 color="#16704a" />}
            {title}
          </h2>
          {error && <p role="alert">{error}</p>}
          {processing && (
            <p>We’re waiting for confirmation from Razorpay. Please don’t make another payment.</p>
          )}
          {closed && !processing && <p>Contact HearthAway for a new payment link.</p>}
          {open && q && (
            <>
              <div className="line">
                Service fee <b>{money(r.fee, r.currency)}</b>
              </div>
              {q.discount > 0 && (
                <div className="line saving">
                  Discount <b>− {money(q.discount, r.currency)}</b>
                </div>
              )}
              <div className="line">
                Subtotal <b>{money(q.subtotal, r.currency)}</b>
              </div>
              {!r.locked &&
                (q.discount ? (
                  <button disabled={busy} onClick={() => quote()}>
                    Remove code
                  </button>
                ) : (
                  <details>
                    <summary>Have a code?</summary>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        quote(code.trim());
                      }}
                    >
                      <input
                        aria-label="Coupon code"
                        required
                        maxLength={32}
                        value={code}
                        onChange={(e) => enter(e.target.value)}
                      />
                      <button disabled={busy}>Apply</button>
                    </form>
                  </details>
                ))}
              <div className="rate">
                1 {r.currency} = ₹{q.rate / 1e6}
                <br />
                <small>
                  ECB · {q.date}
                  {q.markup ? ' · Includes ' + q.markup / 100 + '% markup' : ''} · Valid until{' '}
                  {new Date(q.until).toLocaleTimeString()}
                </small>
              </div>
            </>
          )}
          {r && q && !closed && (
            <div className="line total">
              {paid ? 'Amount paid' : 'Total payable'} <strong>{money(q.total)}</strong>
            </div>
          )}
          {!!r?.refunded && (
            <div className="line">
              Refunded <b>{money(r.refunded)}</b>
            </div>
          )}
          {paid && <p>Payment confirmed. Keep your reference for any questions.</p>}
          {open &&
            (!q || expired ? (
              <button
                className="cta"
                disabled={busy}
                onClick={() => (r.ordered && q ? location.reload() : quote())}
              >
                {busy ? 'Updating…' : expired ? 'Quote expired · Review again' : 'Get exchange rate'}
              </button>
            ) : (
              <button className="cta" disabled={busy || opened} onClick={pay}>
                <LockKeyhole size={16} />
                {busy || opened
                  ? 'Please wait…'
                  : failed || r.status === 'Failed'
                    ? 'Retry payment'
                    : 'Pay ' + money(q.total)}
                <ArrowRight size={18} />
              </button>
            ))}
          {open && (
            <div className="trust">
              <ShieldCheck size={16} /> Secure checkout by Razorpay
            </div>
          )}
          {r && (
            <details className="terms">
              <summary>Payment and refund terms</summary>
              <p>{r.terms}</p>
              <a href="https://hearthaway.com/terms">HearthAway terms</a>
            </details>
          )}
        </article>
      </div>
    </main>
  );
}
