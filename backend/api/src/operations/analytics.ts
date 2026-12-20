import { Controller, Get, Header, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { Prisma } from '../../../generated/prisma/client.js';
import { databaseNow } from '../../../shared/database-clock.js';
import { PublicError } from '../auth/errors.js';
import type { AuthService } from '../auth/service.js';
import { captureGateways, stripeReviewedRefundSource } from '../payments/capture.js';
import { schema } from '../payments/orders.js';
import { ProfileService } from '../profiles/service.js';
import { refundPosting } from '../payments/refund-reservations.js';
import { payoutAndFeeFacts } from './payout-settlement-facts.js';

const dayMs = 86_400_000;
const date = z.iso.date().refine(value => value >= '2000-01-01');
const currency = z.literal('LKR');
const environment = z.enum(['sandbox', 'live']);
const query = z.object({
  from: date.optional(), to: date.optional(), currency: currency.optional(), environment: environment.optional(),
}).strict();
const amount = z.string().regex(/^\d+$/);
const signedAmount = z.string().regex(/^-?\d+$/);
const counts = z.object({
  requested: z.number().int().nonnegative(), agreed: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(), verifiedCompleted: z.number().int().nonnegative(),
});
const financial = z.object({
  serviceCapturedMinor: amount, depositCapturedMinor: amount, captureReviewMinor: amount,
  refundReservedMinor: amount, payoutReservedMinor: amount, feeReservedMinor: amount,
});
const settled = z.object({
  refundedMinor: amount.nullable(), paidOutMinor: signedAmount.nullable(), feeRevenueMinor: signedAmount.nullable(),
});
const activity = z.object({
  bookings: counts, money: financial.nullable(), newUsers: z.number().int().nonnegative().nullable(), settled,
});
const report = activity.extend({
  from: date, to: date, currency, environment,
  days: z.array(activity.extend({ date })),
});

type BookingMetric = keyof z.infer<typeof counts>;
type MoneyMetric = keyof z.infer<typeof financial>;
type SettledMetric = keyof z.infer<typeof settled>;
type Fact = { day: string; metric: BookingMetric | MoneyMetric | SettledMetric | 'newUsers'; total: string };
type Period = ReturnType<typeof analyticsPeriod>;

export function analyticsPeriod(raw: unknown, now = new Date()) {
  const result = query.safeParse(raw);
  if (!result.success) throw new PublicError(400, 'INVALID_ANALYTICS_FILTER', 'Choose UTC dates, LKR and a supported payment environment.');
  const to = new Date(result.data.to ?? new Date(now.getTime() + dayMs).toISOString().slice(0, 10));
  const from = result.data.from ? new Date(result.data.from) : new Date(to.getTime() - 30 * dayMs);
  const days = (to.getTime() - from.getTime()) / dayMs;
  if (days <= 0 || days > 366) throw new PublicError(400, 'INVALID_ANALYTICS_PERIOD', 'Choose an increasing date range of up to 366 days.');
  return { from, to, days, currency: 'LKR' as const, environment: result.data.environment ?? 'sandbox' };
}

async function bookingFacts(tx: Prisma.TransactionClient, period: Period, providerId?: string) {
  const provider = providerId ? Prisma.sql`AND b.provider_id = ${providerId}::uuid` : Prisma.empty;
  const userGrowth = providerId ? Prisma.empty : Prisma.sql`
    UNION ALL SELECT created_at, 'newUsers' FROM auth_users WHERE created_at >= ${period.from} AND created_at < ${period.to}`;
  return tx.$queryRaw<Fact[]>`
    WITH events(at, metric) AS (
      SELECT b.created_at, 'requested' FROM bookings b WHERE b.created_at >= ${period.from} AND b.created_at < ${period.to} ${provider}
      UNION ALL
      SELECT b.agreed_at, 'agreed' FROM bookings b WHERE b.agreed_at >= ${period.from} AND b.agreed_at < ${period.to} ${provider}
      UNION ALL
      SELECT b.cancelled_at, 'cancelled' FROM bookings b WHERE b.cancelled_at >= ${period.from} AND b.cancelled_at < ${period.to} ${provider}
      UNION ALL
      SELECT c.verified_at, 'verifiedCompleted' FROM booking_completions c JOIN bookings b ON b.id = c.booking_id
      WHERE c.verified_at >= ${period.from} AND c.verified_at < ${period.to} ${provider}
      ${userGrowth}
    )
    SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, metric, count(*)::text AS total
    FROM events GROUP BY 1, 2`;
}

async function financialFacts(tx: Prisma.TransactionClient, period: Period, providerId?: string) {
  if (period.environment !== 'sandbox') return [];
  const provider = providerId ? Prisma.sql`AND b.provider_id = ${providerId}::uuid` : Prisma.empty;
  return tx.$queryRaw<Fact[]>`
    WITH journal AS (
      SELECT id, source, reference, posted_at, currency, purpose FROM journal_transactions
      WHERE posted_at >= ${period.from} AND posted_at < ${period.to} AND currency = ${period.currency}
    ),
    captures AS (
      SELECT j.*, a.order_id, ${captureGateways.payhere.clearingScope}::text AS clearing_scope
      FROM journal j
      JOIN payhere_events e ON e.journal_id = j.id
      JOIN payhere_attempts a ON a.id = e.attempt_id
      WHERE j.source = ${captureGateways.payhere.journalSource} AND j.reference = a.id::text AND e.status_code = '2'
      UNION ALL
      SELECT j.*, a.order_id, ${captureGateways.stripe.clearingScope}::text AS clearing_scope
      FROM journal j
      JOIN stripe_attempts a ON a.journal_id = j.id
      WHERE j.source = ${captureGateways.stripe.journalSource} AND j.reference = a.session_id
    ),
    ${payoutAndFeeFacts},
    refund_settlements AS (
      SELECT j.id, j.posted_at, j.purpose, r.order_id, r.amount_minor,
        r.request_id, r.damage_claim_id, r.arbitration_id, ${refundPosting.stripe.scope}::text AS clearing_scope,
        NULL::uuid AS manual_reservation_id
      FROM journal j JOIN stripe_refund_executions r ON r.settlement_id = j.id
      WHERE j.source = ${refundPosting.stripe.source} AND r.status = 'succeeded'
        AND j.reference = r.provider_refund_id
      UNION ALL
      SELECT j.id, j.posted_at, j.purpose, r.order_id, r.amount_minor,
        r.request_id, r.damage_claim_id, r.arbitration_id, ${refundPosting.payhere.scope}::text, NULL::uuid
      FROM journal j JOIN payhere_refund_executions r ON r.settlement_id = j.id
      LEFT JOIN payhere_refund_recoveries recovery ON recovery.execution_id = r.id
        AND recovery.journal_id = j.id AND recovery.payment_id = r.payment_id AND recovery.amount_minor = r.amount_minor
      WHERE j.source = ${refundPosting.payhere.source} AND r.status = 'succeeded'
        AND j.reference = COALESCE(r.provider_refund_id, 'recovery:' || recovery.execution_id)
      UNION ALL
      SELECT j.id, j.posted_at, j.purpose, m.order_id, m.amount_minor,
        NULL::uuid, m.damage_claim_id, m.arbitration_id, ${refundPosting['payhere-manual'].scope}::text, m.reservation_id
      FROM journal j JOIN manual_payhere_refund_evidence m ON m.settlement_id = j.id
      JOIN payment_orders o ON o.id = m.order_id
      WHERE j.source = ${refundPosting['payhere-manual'].source} AND j.reference = m.id::text AND m.decision = 'confirmed'
        AND m.reviewed_by <> m.recorded_by AND m.amount_minor < o.amount_minor
        AND (
          EXISTS (
            SELECT 1 FROM damage_claims claim
            WHERE claim.id = m.damage_claim_id AND claim.booking_id = o.booking_id AND claim.deposit_order_id = m.order_id
              AND claim.reservation_id = m.reservation_id AND claim.refund_minor = m.amount_minor
          ) OR EXISTS (
            SELECT 1 FROM arbitration_sources item
            JOIN arbitration_decisions decision ON decision.id = item.decision_id
            JOIN booking_disputes dispute ON dispute.id = decision.dispute_id
            WHERE item.decision_id = m.arbitration_id AND item.order_id = m.order_id AND dispute.booking_id = o.booking_id
              AND decision.reservation_id = m.reservation_id AND item.refund_minor = m.amount_minor
          )
        )
    ),
    events(at, booking_id, metric, minor) AS (
      SELECT c.posted_at, o.booking_id,
        CASE WHEN a.scope = 'sandbox:review:' || o.id THEN 'captureReviewMinor'
             WHEN c.purpose = 'deposit' THEN 'depositCapturedMinor'
             ELSE 'serviceCapturedMinor' END,
        e.amount_minor
      FROM captures c
      JOIN payment_orders o ON o.id = c.order_id AND o.currency = c.currency
      JOIN journal_entries e ON e.transaction_id = c.id AND e.amount_minor = o.amount_minor
      JOIN financial_accounts a ON a.id = e.account_id AND a.kind = 'available'
        AND a.scope IN ('sandbox:review:' || o.id, 'sandbox:booking:' || o.booking_id)
      WHERE c.purpose::text = CASE WHEN o.purpose = 'deposit' THEN 'deposit' ELSE 'service' END
        AND (SELECT count(*) FROM journal_entries line WHERE line.transaction_id = c.id) = 2
        AND EXISTS (
          SELECT 1 FROM journal_entries debit
          JOIN financial_accounts clearing ON clearing.id = debit.account_id AND clearing.kind = 'clearing'
          WHERE debit.transaction_id = c.id AND debit.amount_minor = -o.amount_minor AND clearing.scope = c.clearing_scope
        )
      UNION ALL
      SELECT j.posted_at, p.booking_id, split.metric, split.minor
      FROM journal j JOIN payout_orders p ON p.reservation_id = j.id
      CROSS JOIN LATERAL (VALUES ('payoutReservedMinor', p.net_minor), ('feeReservedMinor', p.platform_fee_minor)) AS split(metric, minor)
      WHERE j.source = 'payout.sandbox.reserve'
      UNION ALL
      SELECT j.posted_at, o.booking_id, 'refundReservedMinor', r.amount_minor
      FROM journal j JOIN refund_items r ON r.reservation_id = j.id
      JOIN payment_orders o ON o.id = r.order_id
      WHERE j.source = 'refund.sandbox.reserve'
      UNION ALL
      SELECT r.posted_at, o.booking_id, 'refundedMinor', e.amount_minor
      FROM refund_settlements r
      JOIN payment_orders o ON o.id = r.order_id
      JOIN journal_entries e ON e.transaction_id = r.id AND e.amount_minor = r.amount_minor
      JOIN financial_accounts a ON a.id = e.account_id AND a.kind = 'clearing' AND a.scope = r.clearing_scope
      WHERE r.purpose::text = CASE WHEN o.purpose = 'deposit' THEN 'deposit' ELSE 'service' END
        AND (SELECT count(*) FROM journal_entries line WHERE line.transaction_id = r.id) = 2
        AND EXISTS (
          SELECT 1 FROM journal_entries debit
          JOIN financial_accounts reserve ON reserve.id = debit.account_id AND reserve.kind = 'reserved'
          WHERE debit.transaction_id = r.id AND debit.amount_minor = -r.amount_minor
            AND reserve.scope = CASE
              WHEN r.arbitration_id IS NOT NULL THEN 'sandbox:arbitration:' || r.arbitration_id || ':customer'
              WHEN r.damage_claim_id IS NOT NULL THEN 'sandbox:damage:' || r.damage_claim_id || ':customer'
              ELSE 'sandbox:refund:' || r.request_id || ':' || r.order_id
            END
            AND (r.manual_reservation_id IS NULL OR EXISTS (
              SELECT 1 FROM journal_entries funding
              JOIN journal_transactions original ON original.id = funding.transaction_id AND original.posted_at <= r.posted_at
              WHERE funding.transaction_id = r.manual_reservation_id AND funding.account_id = reserve.id
                AND funding.amount_minor >= r.amount_minor
            ))
        )
      UNION ALL
      SELECT j.posted_at, o.booking_id, 'refundedMinor', credit.amount_minor
      FROM journal j JOIN stripe_reviewed_capture_refunds r ON r.journal_id = j.id
      JOIN payment_orders o ON o.id = r.order_id AND o.amount_minor = r.amount_minor AND o.currency = j.currency
      JOIN stripe_attempts attempt ON attempt.order_id = o.id AND attempt.journal_id = r.capture_id
      JOIN journal_transactions original ON original.id = r.capture_id AND original.posted_at <= j.posted_at
        AND original.source = ${captureGateways.stripe.journalSource} AND original.reference = attempt.session_id
        AND original.currency = j.currency AND original.purpose = j.purpose
      JOIN journal_entries credit ON credit.transaction_id = j.id AND credit.amount_minor = r.amount_minor
      JOIN financial_accounts clearing ON clearing.id = credit.account_id AND clearing.kind = 'clearing'
        AND clearing.scope = ${captureGateways.stripe.clearingScope}
      JOIN journal_entries debit ON debit.transaction_id = j.id AND debit.amount_minor = -r.amount_minor
      JOIN financial_accounts held ON held.id = debit.account_id AND held.kind = 'available' AND held.scope = 'sandbox:review:' || o.id
      WHERE j.source = ${stripeReviewedRefundSource} AND j.reference = r.provider_refund_id AND o.status = 'review'
        AND j.purpose::text = CASE WHEN o.purpose = 'deposit' THEN 'deposit' ELSE 'service' END
        AND (SELECT count(*) FROM journal_entries line WHERE line.transaction_id = j.id) = 2
        AND (SELECT count(*) FROM journal_entries line WHERE line.transaction_id = original.id) = 2
        AND EXISTS (SELECT 1 FROM journal_entries line WHERE line.transaction_id = original.id
          AND line.account_id = debit.account_id AND line.amount_minor = r.amount_minor)
        AND EXISTS (SELECT 1 FROM journal_entries line WHERE line.transaction_id = original.id
          AND line.account_id = credit.account_id AND line.amount_minor = -r.amount_minor)
      UNION ALL
      SELECT p.posted_at, p.booking_id, split.metric, p.direction * split.minor
      FROM validated_provider_settlements p
      CROSS JOIN LATERAL (VALUES ('paidOutMinor', p.net_minor), ('feeRevenueMinor', p.fee_minor)) AS split(metric, minor)
      WHERE split.minor > 0
      UNION ALL
      SELECT j.posted_at, d.booking_id, split.metric, split.minor
      FROM journal j JOIN damage_claims d ON d.reservation_id = j.id
      CROSS JOIN LATERAL (VALUES ('refundReservedMinor', d.refund_minor), ('payoutReservedMinor', d.deduction_minor)) AS split(metric, minor)
      WHERE j.source = 'deposit.sandbox.reserve'
      UNION ALL
      SELECT j.posted_at, d.booking_id, split.metric, split.minor
      FROM journal j JOIN arbitration_decisions a ON a.reservation_id = j.id
      JOIN booking_disputes d ON d.id = a.dispute_id
      CROSS JOIN LATERAL (VALUES ('refundReservedMinor', a.refund_minor), ('payoutReservedMinor', a.payout_minor),
        ('feeReservedMinor', a.fee_minor)) AS split(metric, minor)
      WHERE j.source = 'arbitration.sandbox.reserve'
    )
    SELECT to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, e.metric, sum(e.minor)::text AS total
    FROM events e JOIN bookings b ON b.id = e.booking_id
    WHERE (e.minor > 0 OR e.metric IN ('paidOutMinor', 'feeRevenueMinor')) ${provider}
    GROUP BY 1, 2`;
}

function emptyActivity() {
  return {
    bookings: { requested: 0, agreed: 0, cancelled: 0, verifiedCompleted: 0 },
    money: {
      serviceCapturedMinor: 0n, depositCapturedMinor: 0n, captureReviewMinor: 0n,
      refundReservedMinor: 0n, payoutReservedMinor: 0n, feeReservedMinor: 0n,
    },
    settled: { refundedMinor: 0n, paidOutMinor: 0n, feeRevenueMinor: 0n },
    newUsers: 0,
  };
}

type Activity = ReturnType<typeof emptyActivity>;

function addFact(activity: Activity, { metric, total }: Fact) {
  if (metric === 'newUsers') activity.newUsers += Number(total);
  else if (Object.hasOwn(activity.settled, metric)) activity.settled[metric as SettledMetric] += BigInt(total);
  else if (Object.hasOwn(activity.bookings, metric)) activity.bookings[metric as BookingMetric] += Number(total);
  else activity.money[metric as MoneyMetric] += BigInt(total);
}

export async function readAnalytics(tx: Prisma.TransactionClient, period: Period, providerId?: string) {
  const [bookings, money] = await Promise.all([bookingFacts(tx, period, providerId), financialFacts(tx, period, providerId)]);
  const total = emptyActivity();
  const days = new Map(Array.from({ length: period.days }, (_, index) =>
    [new Date(period.from.getTime() + index * dayMs).toISOString().slice(0, 10), emptyActivity()]));
  for (const fact of [...bookings, ...money]) {
    addFact(total, fact);
    addFact(days.get(fact.day)!, fact);
  }
  function present(activity: Activity) {
    const sandbox = period.environment === 'sandbox';
    return {
      bookings: activity.bookings,
      money: sandbox
        ? Object.fromEntries(Object.entries(activity.money).map(([key, value]) => [key, value.toString()])) : null,
      newUsers: providerId ? null : activity.newUsers,
      settled: {
        refundedMinor: sandbox ? activity.settled.refundedMinor.toString() : null,
        paidOutMinor: sandbox ? activity.settled.paidOutMinor.toString() : null,
        feeRevenueMinor: sandbox ? activity.settled.feeRevenueMinor.toString() : null,
      },
    };
  }
  return {
    from: period.from.toISOString().slice(0, 10), to: period.to.toISOString().slice(0, 10),
    currency: period.currency, environment: period.environment, ...present(total),
    days: [...days].map(([date, activity]) => ({ date, ...present(activity) })),
  };
}

function AnalyticsFilters() {
  return (target: object, key: string, descriptor: PropertyDescriptor) => {
    for (const name of ['from', 'to'] as const) ApiQuery({ name, required: false, type: String })(target, key, descriptor);
    ApiQuery({ name: 'currency', required: false, enum: ['LKR'] })(target, key, descriptor);
    ApiQuery({ name: 'environment', required: false, enum: environment.options })(target, key, descriptor);
  };
}

export function makeAnalyticsController(auth: AuthService) {
  const db = auth.deps.db;
  const profiles = new ProfileService(auth);
  function reportFor(raw: unknown, providerId?: string) {
    return db.$transaction(async tx => {
      const period = analyticsPeriod(raw, await databaseNow(tx));
      return readAnalytics(tx, period, providerId);
    }, { isolationLevel: 'RepeatableRead' });
  }

  @ApiTags('Analytics')
  @ApiBearerAuth()
  @Controller()
  class AnalyticsController {
    @Get('admin/analytics')
    @Header('Cache-Control', 'private, no-store')
    @AnalyticsFilters()
    @ApiOkResponse({ schema: schema(report) })
    async admin(@Req() req: Request, @Query() raw: unknown) {
      const actor = await auth.authenticate(req.get('Authorization'));
      if (actor.session.activeRole !== 'admin') throw new PublicError(403, 'ROLE_FORBIDDEN', 'Administrator access is required.');
      profiles.verified(actor);
      return reportFor(raw);
    }

    @Get('me/analytics')
    @Header('Cache-Control', 'private, no-store')
    @AnalyticsFilters()
    @ApiOkResponse({ schema: schema(report) })
    async provider(@Req() req: Request, @Query() raw: unknown) {
      const actor = await auth.authenticate(req.get('Authorization'));
      profiles.providerRole(actor);
      return reportFor(raw, actor.user.id);
    }
  }
  return AnalyticsController;
}
