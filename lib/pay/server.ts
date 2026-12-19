import { getApps, initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Transaction } from 'firebase-admin/firestore';
import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
import config from '../../firebase-applet-config.json';
import { check, type RecordPay } from './model';
export const hash = (v: string) => createHash('sha256').update(v).digest('hex');
export function secret(name: string) {
  const value = process.env[name];
  if (!value) throw Error('Configuration missing');
  return value;
}
export function sign(data: string, key: string) {
  return createHmac('sha256', key).update(data).digest('hex');
}
export function valid(data: string, key: string, signature: string) {
  return (
    /^[a-f0-9]{64}$/.test(signature) &&
    timingSafeEqual(Buffer.from(sign(data, key)), Buffer.from(signature))
  );
}
export function link(id: string) {
  const key = secret('PAY_TOKEN_SECRET');
  check(key.length >= 32);
  return id + '.' + sign(id, key);
}
export function decode(token: string) {
  const id = token.split('.')[0];
  check(
    /^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(token) &&
      timingSafeEqual(Buffer.from(link(id)), Buffer.from(token)),
    'Link unavailable.',
  );
  return hash(id).slice(0, 32);
}
export function connect() {
  const mode = process.env.NEXT_PUBLIC_FIREBASE_MODE;
  const local = mode === 'emulator';
  check(
    local ||
      mode === 'staging' ||
      (mode === 'production' && process.env.PAY_ENABLE_PRODUCTION_DB === 'reviewed'),
  );
  const cfg = local
    ? { projectId: 'demo-hearthaway-qa', firestoreDatabaseId: '(default)' }
    : mode === 'staging'
      ? JSON.parse(secret('NEXT_PUBLIC_FIREBASE_STAGING_CONFIG'))
      : config;
  if (local)
    check(
      process.env.FIRESTORE_EMULATOR_HOST === '127.0.0.1:48081' &&
        process.env.FIREBASE_AUTH_EMULATOR_HOST === '127.0.0.1:49199',
    );
  else
    check(
      !process.env.FIRESTORE_EMULATOR_HOST &&
        !process.env.FIREBASE_AUTH_EMULATOR_HOST &&
        !!cfg.firestoreDatabaseId &&
        (mode !== 'staging' || cfg.projectId !== config.projectId),
    );
  const app =
    getApps().find((a) => a.name === 'checkout') ??
    initializeApp(
      {
        projectId: cfg.projectId,
        ...(!local && { credential: cert(JSON.parse(secret('PAY_SERVICE_ACCOUNT'))) }),
      },
      'checkout',
    );
  return { db: getFirestore(app, cfg.firestoreDatabaseId), auth: getAuth(app) };
}
export type DB = ReturnType<typeof connect>['db'];
export async function staff({ auth, db }: ReturnType<typeof connect>, req: Request) {
  const user = await auth
    .verifyIdToken((req.headers.get('authorization') || '').replace(/^Bearer /, ''), true)
    .catch(() => null);
  check(user && !user.intakeLookup, 'Sign in with an authorised staff account.');
  const uid = user.uid;
  const [profile, assignment] = await db.getAll(
    db.doc('users/' + uid),
    db.doc('roleAssignments/' + uid),
  );
  const p = profile.data();
  const role =
    assignment.data()?.role ||
    user.internalRole ||
    (user.leadOperationsRole === 'management'
      ? 'admin'
      : ['portfolio_owner', 'sales'].includes(user.leadOperationsRole)
        ? 'management'
        : '');
  check(
    p &&
      (!('status' in p) || p.status === 'approved') &&
      p.isApproved !== false &&
      !p.deletedAt &&
      (['admin', 'management'].includes(role) || (role === 'finance' && p.role === role)),
    'Access denied.',
  );
  return { uid, role: role as string, admin: role === 'admin' };
}
export function audit(
  db: DB,
  t: Transaction,
  id: string,
  actor: string,
  event: string,
  details: object,
) {
  t.create(db.collection('payAudit').doc(), { id, actor, event, at: Date.now(), details });
}
export function gatewayKey() {
  const key = secret('RAZORPAY_KEY_ID');
  check(key.startsWith('rzp_test_'), 'Only test payments are enabled.');
  secret('RAZORPAY_WEBHOOK_SECRET');
  return key;
}
export async function gateway(path: string, body: object) {
  const auth = Buffer.from(gatewayKey() + ':' + secret('RAZORPAY_KEY_SECRET')).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1/' + path, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error('Gateway request requires review');
  return response.json();
}
export function status(r: RecordPay) {
  return !r.payment &&
    ['Pending', 'Failed'].includes(r.status) &&
    Math.min(r.expires, r.order ? r.quote!.until : Infinity) <= Date.now()
    ? 'Expired'
    : r.status;
}
export async function throttle(db: DB, bucket: string, max: number) {
  const minute = Math.floor(Date.now() / 60000);
  const ref = db.doc('payLimits/' + hash(bucket));
  await db.runTransaction(async (t) => {
    const last = (await t.get(ref)).data();
    const n = last?.minute === minute ? last.n + 1 : 1;
    check(n <= max, 'Too many attempts. Please wait a minute.');
    t.set(ref, { minute, n });
  });
}
