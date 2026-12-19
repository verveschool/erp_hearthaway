import { z } from 'zod';
export class Problem extends Error {}
export function check(value: unknown, message = 'Request unavailable.'): asserts value {
  if (!value) throw new Problem(message);
}
export const currency = z.enum(['GBP', 'EUR', 'AUD']);
export const key = z.string().regex(/^[\w-]{1,128}$/);
const label = z.string().trim().min(1).max(120);
const amount = z.number().int().min(100).max(10000000);
const pct = z.number().int().min(0).max(9999);
export const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9_-]{3,32}$/);
export const service = z.object({
  id: key,
  name: label,
  GBP: amount.nullable(),
  EUR: amount.nullable(),
  AUD: amount.nullable(),
});
export const settings = z.object({
  markup: z.number().int().min(0).max(2500),
  minutes: z.number().int().min(2).max(1440),
  terms: z.string().trim().min(10).max(1500),
});
export const coupon = z
  .object({
    code,
    name: label,
    kind: z.enum(['percent', 'fixed']),
    value: z.number().int().positive().max(10000000),
    currencies: z.array(currency).min(1),
    services: z.array(key).min(1),
    max: z.number().int().positive(),
    per: z.number().int().positive(),
    start: z.number().int(),
    end: z.number().int(),
    seller: key.or(z.literal('')),
    student: key.or(z.literal('')),
    active: z.boolean(),
    private: z.boolean(),
  })
  .refine((c) => c.end > c.start && c.per <= c.max && (c.kind === 'fixed' || c.value < 10000));
export const issue = z
  .object({
    student: key,
    booking: key.optional(),
    reference: label,
    service: key,
    currency,
    fee: amount.optional(),
    coupon: code.optional(),
    manual: pct.default(0),
    hours: z.number().int().min(1).max(2160),
    nonce: z.uuid(),
  })
  .refine((x) => !(x.manual && x.coupon));
export type Coupon = z.infer<typeof coupon>;
export type Service = z.infer<typeof service>;
export type Settings = z.infer<typeof settings>;
export type Sale = {
  student: string;
  studentId: string;
  seller: string;
  service: string;
  currency: string;
  fee: number;
  limit: number;
  manual: number;
  coupon: string;
  issuedDiscount?: number;
};
export type Quote = {
  subtotal: number;
  rate: number;
  discount: number;
  total: number;
  until: number;
  date: string;
  version: string;
  code: string;
  markup: number;
};
export type RecordPay = Sale & {
  region?: string;
  revision?: string;
  id: string;
  nonce: string;
  name: string;
  reference: string;
  description: string;
  created: number;
  expires: number;
  status: string;
  terms: string;
  booking: string;
  quote?: Quote;
  creating?: boolean;
  order?: string;
  verified?: string;
  payment?: string;
  paid?: number;
  refunded: number;
  pending?: number;
  refundStatus: string;
};
export function round(a: number, b: number, d: number) {
  const n = BigInt(d);
  return Number((BigInt(a) * BigInt(b) + n / BigInt(2)) / n);
}
export function discount(s: Sale, c?: Coupon, used = 0, personal = 0) {
  const error = 'This code is invalid, expired or unavailable.';
  if (c)
    check(
      !s.manual &&
        c.active &&
        c.start <= Date.now() &&
        c.end > Date.now() &&
        c.services.includes(s.service) &&
        c.currencies.some((value) => value === s.currency) &&
        (!c.student || c.student === s.student) &&
        (!c.seller || c.seller === s.seller) &&
        used < c.max &&
        personal < c.per,
      error,
    );
  const value = c?.kind === 'fixed' ? c.value : round(s.fee, c?.value ?? s.manual, 10000);
  check(value < s.fee && (!c || value > 0), error);
  if (s.coupon || s.manual)
    check(value <= round(s.fee, s.limit, 10000), 'This exceeds your discount limit.');
  return value;
}
export function price(fee: number, discount: number, base: number, markup: number) {
  check(Number.isFinite(base) && base > 0 && base < 1000, 'Rate unavailable.');
  const rate = round(Math.round(base * 1e6), 10000 + markup, 10000);
  const total = round(fee - discount, rate, 1e6);
  check(total >= 100 && total <= 100000000, 'Amount outside checkout limits.');
  return { subtotal: fee - discount, rate, total };
}
