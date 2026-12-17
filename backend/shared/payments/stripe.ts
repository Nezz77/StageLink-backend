import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { stripeCurrency, stripeProviderCurrency } from './stripe-currencies.js';

const id = (prefix: string) => z.string().max(150).regex(new RegExp('^' + prefix + '[A-Za-z0-9_]+$'));
const replayWindowMs = 23 * 60 * 60_000;

export function canSubmitStripeAttempt(attempt: { createdAt: Date; leaseUntil: Date | null }, now: Date) {
  const age = now.getTime() - attempt.createdAt.getTime();
  return attempt.leaseUntil !== null && now < attempt.leaseUntil && age >= 0 && age < replayWindowMs;
}

export const stripeSessionReference = z.object({
  object: z.literal('checkout.session'), client_reference_id: z.string().uuid(),
});

export const stripeSession = stripeSessionReference.extend({
  id: id('cs_test_'), livemode: z.literal(false), mode: z.literal('payment'),
  amount_total: z.number().int().positive(),
  payment_intent: id('pi_').nullable().optional(),
  currency: stripeProviderCurrency, expires_at: z.number().int().positive(),
  status: z.enum(['open', 'complete', 'expired']), payment_status: z.enum(['paid', 'unpaid', 'no_payment_required']),
  client_secret: z.string().max(512).regex(/^cs_test_[A-Za-z0-9_]+_secret_(?:[A-Za-z0-9_]|%[0-9a-fA-F]{2})+$/).nullish(),
  url: z.url().max(2048).refine(value => {
    const url = new URL(value);
    return url.origin === 'https://checkout.stripe.com' && !url.username && !url.password;
  }).nullable(),
});

export const stripeEvent = z.object({
  id: id('evt_'), object: z.literal('event'), livemode: z.literal(false),
  created: z.number().int().min(1).max(8_640_000_000_000), type: z.string().max(80),
  data: z.object({ object: z.unknown() }),
});

export function validStripeSignature(raw: Buffer, header: string, secret: string, nowSeconds: number) {
  if (header.length > 4096) return false;
  const values = header.split(',').map(part => part.trim());
  const times = values.filter(part => /^t=\d{1,12}$/.test(part));
  if (times.length !== 1) return false;
  const timestamp = times[0]!.slice(2);
  if (Math.abs(nowSeconds - Number(timestamp)) > 300) return false;
  const expected = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest();
  return values.some(part => /^v1=[a-fA-F0-9]{64}$/.test(part) &&
    timingSafeEqual(expected, Buffer.from(part.slice(3), 'hex')));
}

type StripeCharge = { amountMinor: number; chargeCurrency?: string; chargeAmountMinor?: number | null };
type StripeExpectation = StripeCharge & { id: string; expiresAt: Date };
type StripeCheckout = StripeExpectation & { returnUrl: string; embedded?: boolean };

export function stripeCharge(attempt: StripeCharge) {
  return {
    currency: stripeCurrency.parse(attempt.chargeCurrency ?? 'LKR'),
    amountMinor: attempt.chargeAmountMinor ?? attempt.amountMinor,
  };
}

export function matchesStripeSession(session: z.infer<typeof stripeSession>, attempt: StripeExpectation) {
  const charge = stripeCharge(attempt);
  return session.client_reference_id === attempt.id && session.currency === charge.currency.toLowerCase() &&
    session.amount_total === charge.amountMinor && session.expires_at === Math.floor(attempt.expiresAt.getTime() / 1000);
}

export async function retrieveStripeCheckout(secret: string, sessionId: string, attempt: StripeCheckout, send = fetch) {
  const session = id('cs_test_').parse(sessionId);
  const response = await send('https://api.stripe.com/v1/checkout/sessions/' + session, {
    redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Bearer ' + secret, 'Stripe-Version': '2025-09-30.clover' },
  });
  const checkout = await parseStripeCheckout(response, attempt);
  if (checkout.id !== session) throw new Error('Stripe Checkout returned a different session.');
  return checkout;
}

async function parseStripeCheckout(response: Response, attempt: StripeCheckout) {
  if (!response.ok) throw new Error('Stripe Checkout request failed.');
  const session = stripeSession.parse(await response.json());
  if (!matchesStripeSession(session, attempt) ||
      (attempt.embedded && session.status === 'open' &&
        (session.url !== null || !session.client_secret?.startsWith(session.id + '_secret_')))) {
    throw new Error('Stripe Checkout response differs from the payment order.');
  }
  return session;
}

export async function createStripeCheckout(secret: string, attempt: StripeCheckout, send = fetch) {
  const expiresAt = Math.floor(attempt.expiresAt.getTime() / 1000);
  const charge = stripeCharge(attempt);
  const body = new URLSearchParams({
    mode: 'payment', client_reference_id: attempt.id,
    ...(attempt.embedded ? { ui_mode: 'custom', return_url: attempt.returnUrl }
      : { success_url: attempt.returnUrl, cancel_url: attempt.returnUrl }),
    expires_at: String(expiresAt), 'payment_method_types[0]': 'card', 'adaptive_pricing[enabled]': 'false',
    'line_items[0][price_data][currency]': charge.currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(charge.amountMinor),
    'line_items[0][price_data][product_data][name]': 'StageLink booking payment',
    'line_items[0][quantity]': '1',
  });
  const response = await send('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000), body,
    headers: {
      Authorization: 'Bearer ' + secret,
      // Keep the Checkout request fields stable across account API upgrades and retries.
      'Stripe-Version': '2025-09-30.clover',
      'Idempotency-Key': 'stagelink-checkout-' + attempt.id,
    },
  });
  return parseStripeCheckout(response, attempt);
}
