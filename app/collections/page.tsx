'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { auth } from '@/lib/firebase';
import { useHearthAway } from '@/lib/context';
import type { Service, RecordPay, Coupon, Settings } from '@/lib/pay/model';
import './office.css';
type Row = RecordPay & { url: string; late?: boolean; failedPayment?: string };
type Data = {
  uid: string;
  role: string;
  services: Service[];
  coupons: (Coupon & { createdBy: string; used: number })[];
  settings: Settings;
  limits: { id: string; limit: number }[];
  rows: Row[];
};
type History = { event: string; actor: string; at: number; details: object };
const currencies = ['GBP', 'EUR', 'AUD'] as const;
const tabs = [
  'Overview',
  'Payment requests',
  'Transactions',
  'Coupons',
  'Service pricing',
  'Exchange rates',
  'Refunds',
  'Settings',
];
const fmt = (v: number, c = 'INR') =>
  c + ' ' + (v / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
const date = (n: number) => new Date(n).toLocaleString();
const minor = (x: string) => Math.round(Number(x) * 100);
const utc = (n: number) => new Date(n).toISOString().slice(0, 16);
async function api<T>(path: string, body: object = {}): Promise<T> {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch('/api/pay/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
  });
  const value = await res.json();
  if (!res.ok) throw Error(value.error);
  return value;
}
export default function Collections() {
  const { students, bookings, availableUsers } = useHearthAway();
  const [data, set] = useState<Data>(),
    [tab, select] = useState('Overview'),
    [notice, tell] = useState(''),
    [busy, lock] = useState(false);
  const [id, detail] = useState(''),
    [history, events] = useState<History[]>([]),
    [editor, edit] = useState(''),
    [student, pick] = useState(''),
    [service, choose] = useState('support'),
    [currency, unit] = useState<(typeof currencies)[number]>('GBP');
  const [filters, filter] = useState<Record<string, string>>({}),
    [nonce, request] = useState('');
  const [openedAt] = useState(() => Date.now());
  const refresh = useCallback(async () => {
    set(await api<Data>('list'));
  }, []);
  useEffect(() => {
    let active = true;
    void api<Data>('list')
      .then((result) => {
        if (active) set(result);
      })
      .catch((e) => {
        if (active) tell(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  async function perform(task: () => Promise<void>) {
    lock(true);
    tell('');
    try {
      await task();
    } catch (e) {
      tell(e instanceof Error ? e.message : 'Please retry.');
    } finally {
      lock(false);
    }
  }
  async function inspect(value: string) {
    events([]);
    detail(value);
    events(await api<History[]>('history', { id: value }));
  }
  if (!data) return <p>{notice || 'Loading online payments…'}</p>;
  const admin = data.role === 'admin';
  const s = data.services.find((v) => v.id === editor);
  const c = data.coupons.find((v) => v.code === editor);
  const fee = data.services.find((v) => v.id === service)?.[currency];
  const selected = data.rows.find((r) => r.id === id);
  const person = (uid: string) => availableUsers.find((u) => u.uid === uid)?.displayName || uid;
  const name = (r: Row) => students.find((s) => s.id === r.student)?.fullName || r.name;
  const rows = data.rows.filter(
    (r) =>
      (!filters.from || r.created >= Date.parse(filters.from)) &&
      (!filters.to || r.created < Date.parse(filters.to) + 86400000) &&
      (!filters.seller || r.seller === filters.seller) &&
      (!filters.currency || r.currency === filters.currency) &&
      (!filters.status || r.status === filters.status) &&
      (!filters.student ||
        [name(r), r.studentId, r.reference]
          .join(' ')
          .toLowerCase()
          .includes(filters.student.toLowerCase())),
  );
  const paid = rows.filter((r) => r.paid);
  const sum = (fn: (r: Row) => number) => paid.reduce((n, r) => n + fn(r), 0);
  const metrics = {
    'Collected (gross)': fmt(sum((r) => r.quote!.total)),
    Outstanding: rows.filter((r) => ['Pending', 'Failed'].includes(r.status)).length,
    Successful: paid.length,
    'Failed requests': rows.filter((r) => r.status === 'Failed').length,
    'Discounts issued': currencies
      .map((k) =>
        fmt(
          sum((r) => (r.currency === k ? r.quote!.discount : 0)),
          k,
        ),
      )
      .join(' · '),
    'Coupon redemptions': paid.filter((r) => r.quote?.code).length,
    Refunds: fmt(sum((r) => r.refunded)),
  };
  function move(next: string) {
    select(next);
    detail('');
    edit('');
    tell('');
    pick('');
    request(crypto.randomUUID());
  }
  function submit(action: string) {
    return (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget),
        v = (k: string) => String(f.get(k) || ''),
        num = (k: string) => Number(v(k)),
        money = (k: string) => minor(v(k));
      let body: object = Object.fromEntries(f);
      if (action === 'issue')
        body = {
          student,
          service,
          currency,
          fee: v('fee') ? money('fee') : undefined,
          manual: money('manual'),
          coupon: v('coupon') || undefined,
          hours: num('hours'),
          reference: v('reference') || 'Booking',
          booking: v('booking') || undefined,
          nonce,
        };
      if (action === 'coupon')
        body = {
          ...body,
          currencies: f.getAll('currencies'),
          services: f.getAll('services'),
          value: money('value'),
          max: num('max'),
          per: num('per'),
          active: f.has('active'),
          private: f.has('private'),
          start: Date.parse(v('start') + 'Z'),
          end: Date.parse(v('end') + 'Z'),
        };
      if (action === 'service')
        body = { ...body, ...Object.fromEntries(currencies.map((k) => [k, v(k) ? money(k) : null])) };
      if (action === 'settings')
        body = {
          ...data!.settings,
          ...(f.has('terms')
            ? { terms: v('terms') }
            : { markup: money('markup'), minutes: num('minutes') }),
        };
      if (action === 'limit') body = { id: v('id'), limit: money('limit') };
      if (action === 'refund') {
        if (!confirm('Submit this INR refund to Razorpay?')) return;
        body = { id, amount: money('amount') };
      }
      void perform(async () => {
        const result = await api<{ id?: string }>(action, body);
        await refresh();
        edit('');
        if (result.id) {
          move('Payment requests');
          await inspect(result.id);
        } else if (id) await inspect(id);
        tell(action === 'issue' ? 'Payment link created.' : 'Saved.');
      });
    };
  }
  const studentsList = students.map((x) => (
    <option key={x.id} value={x.id}>
      {x.fullName} · {x.studentId}
    </option>
  ));
  const staff = availableUsers
    .filter((x) => x.role !== 'partner')
    .map((x) => (
      <option value={x.uid} key={x.uid}>
        {x.displayName}
      </option>
    ));
  const config = data.settings;
  const table =
    tab === 'Transactions'
      ? rows.filter((x) => x.payment || x.failedPayment)
      : tab === 'Refunds'
        ? rows.filter((x) => x.payment)
        : tab === 'Coupons'
          ? paid.filter((x) => x.quote?.code)
          : tab === 'Overview'
            ? rows.slice(0, 8)
            : rows;
  return (
    <section className="office">
      <div className="bar">
        <h1>Online payments</h1>
        <button
          onClick={() =>
            void perform(async () => {
              await refresh();
              if (id) await inspect(id);
            })
          }
        >
          Refresh
        </button>
        <button className="primary" onClick={() => move('Create request')}>
          Create request
        </button>
      </div>
      <nav>
        {tabs
          .filter((t) => admin || t !== 'Settings')
          .map((t) => (
            <button key={t} aria-current={tab === t} onClick={() => move(t)}>
              {t}
            </button>
          ))}
      </nav>
      <p role="status">{busy ? 'Working…' : notice}</p>
      <fieldset disabled={busy}>
        {selected ? (
          <>
            <button onClick={() => detail('')}>← Back to {tab}</button>
            <h2>
              {name(selected)} · {selected.reference}
            </h2>
            <p>
              {selected.description} · {selected.status}{' '}
              {selected.late && '· Late capture — review required'}
            </p>
            <p>
              {fmt(selected.fee, selected.currency)} ·{' '}
              {selected.coupon || selected.quote?.code || selected.manual / 100 + '%'} ·{' '}
              {fmt(selected.quote?.discount ?? selected.issuedDiscount ?? 0, selected.currency)} off ·{' '}
              {person(selected.seller)} · Expires {date(selected.expires)}
            </p>
            {selected.quote && (
              <p>
                Discount {fmt(selected.quote.discount, selected.currency)} · Rate{' '}
                {selected.quote.rate / 1e6} · {fmt(selected.quote.total)} · Refunded{' '}
                {fmt(selected.refunded)}
              </p>
            )}
            <p>
              Request {id} · Order {selected.order || '—'} · Payment{' '}
              {selected.payment || selected.failedPayment || '—'} ·{' '}
              {selected.paid && date(selected.paid)}
            </p>
            {selected.creating && <p>Order creation pending. Reconcile by receipt before retrying.</p>}
            {['Pending', 'Failed'].includes(selected.status) && (
              <div className="bar">
                <input readOnly aria-label="Payment URL" value={selected.url} />
                <button
                  onClick={() =>
                    void perform(async () => {
                      await navigator.clipboard.writeText(selected.url);
                      tell('Copied.');
                    })
                  }
                >
                  Copy link
                </button>
                {admin &&
                  ['cancel', 'expire'].map((action) => (
                    <button
                      key={action}
                      onClick={() => {
                        if (confirm('Close this link? An open checkout may still settle.'))
                          void perform(async () => {
                            await api(action, { id });
                            await refresh();
                            await inspect(id);
                          });
                      }}
                    >
                      {action}
                    </button>
                  ))}
              </div>
            )}
            {admin && selected.payment && !selected.pending && selected.status !== 'Refunded' && (
              <form onSubmit={submit('refund')}>
                <label>
                  Refund in INR
                  <input
                    type="number"
                    required
                    name="amount"
                    min=".01"
                    step=".01"
                    max={(selected.quote!.total - selected.refunded) / 100}
                  />
                </label>
                <button>Issue refund</button>
              </form>
            )}
            <h2>Audit history</h2>
            {history.map((h, i) => (
              <details key={i}>
                <summary>
                  {date(h.at)} · {h.event} · {person(h.actor)}
                </summary>
                <pre>{JSON.stringify(h.details, null, 2)}</pre>
              </details>
            ))}
          </>
        ) : (
          <>
            {['Overview', 'Payment requests', 'Transactions', 'Refunds', 'Coupons'].includes(tab) && (
              <div className="filters">
                {['from', 'to', 'student', 'seller', 'currency', 'status'].map((k) => {
                  const opts =
                    k === 'seller'
                      ? Array.from(new Set(data.rows.map((r) => r.seller)))
                      : k === 'currency'
                        ? currencies
                        : k === 'status'
                          ? [
                              'Pending',
                              'Failed',
                              'Paid',
                              'Expired',
                              'Cancelled',
                              'Partially refunded',
                              'Refunded',
                            ]
                          : null;
                  const props = {
                    value: filters[k] || '',
                    onChange: (e: { target: { value: string } }) =>
                      filter({ ...filters, [k]: e.target.value }),
                  };
                  return (
                    <label key={k}>
                      {k}
                      {opts ? (
                        <select {...props}>
                          <option value="">All</option>
                          {opts.map((x) => (
                            <option value={x} key={x}>
                              {k === 'seller' ? person(x) : x}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input type={k === 'student' ? 'search' : 'date'} {...props} />
                      )}
                    </label>
                  );
                })}
              </div>
            )}
            {tab === 'Overview' && (
              <div className="metrics">
                {Object.entries(metrics).map(([k, v]) => (
                  <div key={k}>
                    {k}
                    <b>{v}</b>
                  </div>
                ))}
              </div>
            )}
            {tab === 'Create request' && (
              <>
                <h2>Create payment request</h2>
                <form onSubmit={submit('issue')}>
                  <label>
                    Existing student
                    <select required value={student} onChange={(e) => pick(e.target.value)}>
                      <option value="">Select student</option>
                      {studentsList}
                    </select>
                  </label>
                  {data.role !== 'management' && (
                    <label>
                      Booking
                      <select key={student} name="booking">
                        <option value="">Service only</option>
                        {bookings
                          .filter(
                            (b) => b.studentId === students.find((x) => x.id === student)?.studentId,
                          )
                          .map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.bookingReference || b.bookingId}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  <label>
                    Public reference
                    <input name="reference" required placeholder="Service or booking reference" />
                  </label>
                  <label>
                    Service
                    <select value={service} onChange={(e) => choose(e.target.value)}>
                      {data.services.map((v) => (
                        <option value={v.id} key={v.id}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Currency
                    <select value={currency} onChange={(e) => unit(e.target.value as typeof currency)}>
                      {currencies.map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Service fee
                    <input
                      key={service + currency}
                      type="number"
                      name="fee"
                      disabled={!admin}
                      step=".01"
                      min="1"
                      defaultValue={fee ? fee / 100 : ''}
                      placeholder="Price unavailable"
                    />
                  </label>
                  <label>
                    Coupon
                    <select name="coupon">
                      <option value="">None</option>
                      {data.coupons
                        .filter(
                          (x) =>
                            x.active &&
                            x.services.includes(service) &&
                            x.currencies.includes(currency) &&
                            (!x.seller || x.seller === data.uid) &&
                            (!x.student || x.student === student),
                        )
                        .map((x) => (
                          <option key={x.code}>{x.code}</option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Or manual discount %
                    <input
                      name="manual"
                      type="number"
                      min="0"
                      step=".01"
                      max={
                        admin ? 99.99 : (data.limits.find((l) => l.id === data.uid)?.limit || 0) / 100
                      }
                      defaultValue="0"
                    />
                  </label>
                  <label>
                    Valid for hours
                    <input name="hours" type="number" min="1" max="2160" defaultValue="72" required />
                  </label>
                  <button className="primary" disabled={!fee}>
                    Generate payment link
                  </button>
                </form>
              </>
            )}
            {tab === 'Coupons' && (
              <>
                <h2>Coupons</h2>
                {admin && <button onClick={() => edit('+')}>New coupon</button>}
                {data.coupons.map((x) => (
                  <div className="bar" key={x.code}>
                    <b>
                      {x.code} · {x.name}
                    </b>{' '}
                    {x.value / 100}
                    {x.kind === 'percent' ? '%' : ' ' + x.currencies.join('/')} ·{' '}
                    {x.private ? 'Private' : 'Public'} · {x.active ? 'Active' : 'Inactive'} · {x.used}/
                    {x.max} reserved or used · Created by {person(x.createdBy)}{' '}
                    {admin && <button onClick={() => edit(x.code)}>Edit</button>}
                  </div>
                ))}
                {editor && admin && (
                  <form key={editor} onSubmit={submit('coupon')}>
                    <label>
                      Code
                      <input name="code" required readOnly={!!c} defaultValue={c?.code} />
                    </label>
                    <label>
                      Internal name
                      <input required name="name" defaultValue={c?.name} />
                    </label>
                    <label>
                      Discount
                      <select name="kind" defaultValue={c?.kind}>
                        <option value="percent">Percentage</option>
                        <option value="fixed">Fixed in selected currency</option>
                      </select>
                    </label>
                    <label>
                      Value
                      <input
                        required
                        type="number"
                        step=".01"
                        min=".01"
                        name="value"
                        defaultValue={c && c.value / 100}
                      />
                    </label>
                    {currencies.map((k) => (
                      <label key={k}>
                        <input
                          type="checkbox"
                          name="currencies"
                          value={k}
                          defaultChecked={c?.currencies.includes(k)}
                        />
                        {k}
                      </label>
                    ))}
                    {data.services.map((k) => (
                      <label key={k.id}>
                        <input
                          type="checkbox"
                          name="services"
                          value={k.id}
                          defaultChecked={c?.services.includes(k.id)}
                        />
                        {k.name}
                      </label>
                    ))}
                    <label>
                      Maximum uses
                      <input required type="number" min="1" name="max" defaultValue={c?.max || 100} />
                    </label>
                    <label>
                      Per student
                      <input required type="number" min="1" name="per" defaultValue={c?.per || 1} />
                    </label>
                    <label>
                      Start UTC
                      <input
                        required
                        type="datetime-local"
                        name="start"
                        defaultValue={utc(c?.start ?? openedAt)}
                      />
                    </label>
                    <label>
                      Expiry UTC
                      <input required type="datetime-local" name="end" defaultValue={c && utc(c.end)} />
                    </label>
                    <label>
                      Salesperson
                      <select name="seller" defaultValue={c?.seller}>
                        <option value="">Any</option>
                        {staff}
                      </select>
                    </label>
                    <label>
                      Customer
                      <select name="student" defaultValue={c?.student}>
                        <option value="">Any</option>
                        {studentsList}
                      </select>
                    </label>
                    <label>
                      <input type="checkbox" name="private" defaultChecked={c?.private ?? true} />
                      Private
                    </label>
                    <label>
                      <input type="checkbox" name="active" defaultChecked={c?.active ?? true} />
                      Active
                    </label>
                    <button>Save coupon</button>
                  </form>
                )}
              </>
            )}
            {tab === 'Service pricing' && (
              <>
                <h2>Service pricing</h2>
                {data.services.map((x) => (
                  <div className="bar" key={x.id}>
                    {x.name} · {currencies.map((k) => (x[k] ? fmt(x[k], k) : k + ' unset')).join(' · ')}
                    {admin && <button onClick={() => edit(x.id)}>Edit</button>}
                  </div>
                ))}
                {admin && <button onClick={() => edit('+')}>Add service</button>}
                {editor && admin && (
                  <form key={editor} onSubmit={submit('service')}>
                    <label>
                      Service key
                      <input required name="id" defaultValue={s?.id} readOnly={!!s} />
                    </label>
                    <label>
                      Description
                      <input required name="name" defaultValue={s?.name} />
                    </label>
                    {currencies.map((k) => (
                      <label key={k}>
                        {k}
                        <input
                          type="number"
                          min="1"
                          step=".01"
                          name={k}
                          defaultValue={s?.[k] ? s[k] / 100 : ''}
                        />
                      </label>
                    ))}
                    <button>Save pricing</button>
                  </form>
                )}
              </>
            )}
            {tab === 'Exchange rates' && (
              <>
                <h2>Exchange rates</h2>
                <p>
                  ECB via Frankfurter · INR per unit · {config.markup / 100}% markup · {config.minutes}{' '}
                  minutes per quote
                </p>
                {admin && (
                  <form onSubmit={submit('settings')}>
                    <label>
                      Markup %
                      <input
                        required
                        type="number"
                        min="0"
                        max="25"
                        step=".01"
                        name="markup"
                        defaultValue={config.markup / 100}
                      />
                    </label>
                    <label>
                      Validity in minutes
                      <input
                        required
                        type="number"
                        min="2"
                        max="1440"
                        name="minutes"
                        defaultValue={config.minutes}
                      />
                    </label>
                    <button>Save rates</button>
                  </form>
                )}
              </>
            )}
            {tab === 'Settings' && admin && (
              <>
                <h2>Settings</h2>
                <form onSubmit={submit('settings')}>
                  <label>
                    Payment and refund terms
                    <textarea name="terms" minLength={10} required defaultValue={config.terms} />
                  </label>
                  <button>Save terms</button>
                </form>
                <h2>Sales discount limits</h2>
                {data.limits.map((l) => (
                  <p key={l.id}>
                    {person(l.id)} · {l.limit / 100}%
                  </p>
                ))}
                <form onSubmit={submit('limit')}>
                  <label>
                    Salesperson
                    <select required name="id">
                      {staff}
                    </select>
                  </label>
                  <label>
                    Maximum %<input required type="number" name="limit" min="0" max="99.99" step=".01" />
                  </label>
                  <button>Set limit</button>
                </form>
              </>
            )}
            {['Overview', 'Payment requests', 'Transactions', 'Refunds', 'Coupons'].includes(tab) && (
              <>
                <h2>
                  {tab === 'Coupons'
                    ? 'Redemption history'
                    : tab === 'Overview'
                      ? 'Recent requests'
                      : tab}
                </h2>
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        {[
                          'Reference',
                          'Student',
                          'Created',
                          'Salesperson',
                          'Fee',
                          'Coupon',
                          'INR payable',
                          'Status',
                          'Refund',
                        ].map((k) => (
                          <th key={k}>{k}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {table.map((r) => (
                        <tr key={r.id}>
                          <td>
                            <button onClick={() => void perform(() => inspect(r.id))}>
                              {r.reference}
                            </button>
                          </td>
                          <td>{name(r)}</td>
                          <td>{date(r.created)}</td>
                          <td>{person(r.seller)}</td>
                          <td>{fmt(r.fee, r.currency)}</td>
                          <td>{r.quote?.code || r.coupon || '—'}</td>
                          <td>{r.quote ? fmt(r.quote.total) : 'Awaiting quote'}</td>
                          <td>{r.status}</td>
                          <td>
                            {r.refundStatus} {r.refunded ? fmt(r.refunded) : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!table.length && <p>No matching records.</p>}
                </div>
              </>
            )}
          </>
        )}
      </fieldset>
    </section>
  );
}
