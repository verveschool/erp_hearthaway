'use client';
import { useState, useEffect } from 'react';
import { auth } from '@/lib/firebase';
import './regional.css';
type Region = {
  slug: string;
  name: string;
  fee: number | null;
  currency: string;
  revision: string;
};
type Code = {
  slug: string;
  code: string;
  final: number;
  currency: string;
  active: boolean;
  end: number | null;
  max: number | null;
  held: number;
  paid: number;
  revision: string;
};
type Data = {
  admin: boolean;
  regions: Region[];
  codes: Code[];
  rows: {
    reference: string;
    name: string;
    email: string;
    region: string;
    payment: string;
    order: string;
    amount: number;
    status: string;
    created: number;
    code: string;
  }[];
  history: {
    actor: string;
    event: string;
    at: number;
    details: { after: Region & Code; before: unknown };
  }[];
};
const base = 'https://hearthaway.com/pay';
const demoPreview = process.env.NEXT_PUBLIC_PAY_DEMO_PREVIEW === '1';
const demoData: Data = {
  admin: true,
  regions: [
    { slug: 'uk', name: 'United Kingdom', fee: 29900, currency: 'GBP', revision: 'demo' },
    { slug: 'europe', name: 'Europe', fee: 29900, currency: 'EUR', revision: 'demo' },
    { slug: 'australia', name: 'Australia', fee: 59900, currency: 'AUD', revision: 'demo' },
    { slug: 'uae', name: 'United Arab Emirates', fee: 139900, currency: 'AED', revision: 'demo' },
  ],
  codes: [],
  rows: [],
  history: [],
};
function generate() {
  return Array.from(
    crypto.getRandomValues(new Uint8Array(8)),
    (n) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n % 32],
  ).join('');
}
async function call(action: string, data: object = {}) {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw Error('Sign in again.');
  const response = await fetch('/api/pay/' + action, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Unable to save.');
  return result;
}
const time = (ms: number) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
export default function Admin() {
  const [data, set] = useState<Data>(),
    [tab, show] = useState('Regions'),
    [msg, say] = useState(''),
    [busy, wait] = useState(true),
    [now, setNow] = useState(0),
    [draft, edit] = useState<Code>();
  async function load(action = '', body = {}) {
    if (demoPreview) {
      wait(false);
      say(action ? 'Demo preview only. Changes are not saved.' : '');
      return;
    }
    wait(true);
    say('');
    try {
      if (action) await call(action, body);
      set(await call('regional-admin'));
      setNow(Date.now());
      edit(undefined);
      if (action) say('Saved.');
    } catch (e) {
      say(e instanceof Error ? e.message : 'Refresh and try again.');
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    let active = true;
    if (demoPreview) {
      set(demoData);
      setNow(Date.now());
      wait(false);
      return () => { active = false; };
    }
    void call('regional-admin')
      .then((result: Data) => {
        if (!active) return;
        set(result);
        setNow(Date.now());
      })
      .catch((e: unknown) => {
        if (active) say(e instanceof Error ? e.message : 'Refresh and try again.');
      })
      .finally(() => { if (active) wait(false); });
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  function newCoupon(slug: string, final: number) {
    edit({ code: generate(), slug, currency: '', final, end: null, max: null, paid: 0, held: 0, active: true, revision: '' });
  }
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      say('Copied ' + url);
    } catch {
      say(url);
    }
  }
  return (
    <div className="hareg">
      <div className="tools">
        <h1>Regional payments</h1>
        <button onClick={() => void load()} disabled={busy}>
          Refresh
        </button>
        <button onClick={() => void copy(base)}>Copy main link</button>
      </div>
      <p>{demoPreview
        ? 'Demo preview · sample configuration only. No payments are processed or changes saved.'
        : 'Test mode · Times in IST · Permanent URLs are for launch.'}</p>
      <nav>
        {['Regions', 'Coupons', 'Transactions', 'Activity'].map((x) => (
          <button key={x} aria-pressed={x === tab} onClick={() => show(x)}>
            {x}
          </button>
        ))}
      </nav>
      <p role="status">{busy ? 'Updating…' : msg}</p>
      {data && (
        <fieldset disabled={busy}>
          {tab === 'Regions' &&
            data.regions.map((r) => (
              <form
                key={r.slug + r.revision}
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  void load('region-save', {
                    ...r,
                    currency: f.get('currency'),
                    fee: f.get('fee') ? Math.round(Number(f.get('fee')) * 100) : null,
                  });
                }}
              >
                <div>
                  <b>{r.name}</b>
                  <p>/pay/{r.slug}</p>
                </div>
                <label>
                  Currency
                  <select name="currency" defaultValue={r.currency} disabled={!data.admin}>
                    {['GBP', 'EUR', 'AUD', 'NZD', 'USD', 'CAD', 'AED', 'SGD', 'HKD', 'INR'].map(
                      (c) => (
                        <option key={c}>{c}</option>
                      ),
                    )}
                  </select>
                </label>
                <label>
                  Fee
                  <input
                    name="fee"
                    type="number"
                    min="1"
                    max="100000"
                    step=".01"
                    defaultValue={r.fee ? r.fee / 100 : ''}
                    placeholder="Off"
                    disabled={!data.admin}
                  />
                </label>
                {data.admin && <button>Save</button>}
                <button type="button" onClick={() => void copy(base + '/' + r.slug)}>
                  Copy link
                </button>
              </form>
            ))}
          {tab === 'Coupons' && (
            <>
              {data.admin && (
                <>
                  <button onClick={() => newCoupon('uk', 0)}>Generate custom coupon</button>
                  <div className="coupon-presets">
                    {data.regions.filter((r) => ['uk', 'europe', 'north-america'].includes(r.slug) && ['GBP', 'EUR', 'USD'].includes(r.currency)).map((r) => (
                      <div key={r.slug}>
                        <b>{r.currency} · Fixed final price</b>
                        <div>
                          {[100, 150, 200, 250].filter((value) => r.fee && value * 100 < r.fee).map((value) => (
                            <button key={value} onClick={() => newCoupon(r.slug, value * 100)}>
                              {r.currency} {value}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
              {draft && (
                <form
                  key={draft.code + draft.revision}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void load('offer-save', {
                      ...draft,
                      slug: f.get('slug') || draft.slug,
                      final: Math.round(Number(f.get('final')) * 100),
                      end: f.get('end') ? Date.parse(f.get('end') + ':00+05:30') : null,
                      max: Number(f.get('max')) || null,
                      active: f.has('active'),
                    });
                  }}
                >
                  <b>{draft.code}</b>
                  <label>
                    Region
                    <select disabled={!!draft.revision} name="slug" defaultValue={draft.slug}>
                      {data.regions.map((x) => (
                        <option key={x.slug} value={x.slug}>
                          {x.name} · {x.currency}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Final amount
                    <input
                      required
                      type="number"
                      min="1"
                      step=".01"
                      name="final"
                      defaultValue={draft.final / 100 || ''}
                    />
                  </label>
                  <label>
                    Expires (IST)
                    <input
                      type="datetime-local"
                      name="end"
                      defaultValue={
                        draft.end ? new Date(draft.end + 19800000).toISOString().slice(0, 16) : ''
                      }
                    />
                  </label>
                  <label>
                    Usage limit
                    <input
                      type="number"
                      name="max"
                      min="1"
                      placeholder="Unlimited"
                      defaultValue={draft.max || ''}
                    />
                  </label>
                  <label>
                    <input name="active" type="checkbox" defaultChecked={draft.active} /> Active
                  </label>
                  <button>Save coupon</button>
                </form>
              )}
              {data.codes.length === 0 && <p>No regional coupons.</p>}
              {data.codes.map((c) => (
                <article key={c.code}>
                  <b>
                    {c.code} · {c.slug} · {c.currency} {c.final / 100}
                  </b>
                  <span>
                    {!c.active ? 'Off' : c.end && c.end <= now ? 'Expired' : 'Active'} ·{' '}
                    {c.paid} paid · {c.held} reserved · Limit {c.max ?? '∞'} ·{' '}
                    {c.end ? time(c.end) : 'No expiry'}
                  </span>
                  {data.admin && <button onClick={() => edit(c)}>Edit</button>}
                </article>
              ))}
            </>
          )}
          {tab === 'Transactions' && (
            <>
              {!data.rows.length && <p>No regional checkouts.</p>}
              {data.rows.map((x) => (
                <article key={x.reference}>
                  <div>
                    <b>
                      {x.name} · {x.region}
                    </b>
                    <p>{x.email}</p>
                    <p>{time(x.created)}</p>
                  </div>
                  <div>
                    {x.reference} · {x.code || 'No coupon'}
                    <p>
                      {x.order} {x.payment}
                    </p>
                  </div>
                  <b>
                    ₹{(x.amount / 100).toFixed(2)} · {x.status}
                  </b>
                </article>
              ))}
            </>
          )}
          {tab === 'Activity' && (
            <>
              {!data.history.length && <p>No configuration changes.</p>}
              {data.history.map((h, i) => (
                <article key={i}>
                  <div>
                    <b>
                      {h.event} · {h.details.after.code || h.details.after.slug}
                    </b>
                    <p>
                      {time(h.at)} · {h.actor}
                    </p>
                  </div>
                  <details>
                    <summary>Before and after</summary>
                    <pre>{JSON.stringify(h.details, null, 2)}</pre>
                  </details>
                </article>
              ))}
            </>
          )}
        </fieldset>
      )}
    </div>
  );
}
