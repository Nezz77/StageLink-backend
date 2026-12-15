import { isWebOrigin } from '../../../shared/config.js';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiParam, ApiQuery, ApiTags, type SchemaObject } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import type { Booking, PaymentOrder, Prisma } from '../../../generated/prisma/client.js';
import { databaseNow } from '../../../shared/database-clock.js';
import { checkoutAccountReason, checkoutGatewayCapabilities } from '../../../shared/payments/capabilities.js';
import type { AuthService, Identity } from '../auth/service.js';
import { PublicError } from '../auth/errors.js';
import { agreementAmounts, checkoutExpiry, lockBooking, paidAdvance, paymentBlocked } from '../bookings/lifecycle.js';
import { member } from '../bookings/requests.js';
import { snapshot } from '../bookings/selection.js';
import { ProfileService } from '../profiles/service.js';
import { stripeCheckoutDeadline, stripeCheckoutLifetimeMs } from './checkout-timing.js';

export const uuid = z.string().uuid();
const purpose = z.enum(['advance', 'balance', 'deposit']);
type Purpose = z.infer<typeof purpose>;
const create = z.object({ purpose }).strict();
const minor = z.number().int().min(0).max(2_147_483_647);
const order = z.object({
  id: uuid, bookingId: uuid, purpose, amountMinor: minor.positive(), currency: z.literal('LKR'),
  status: z.enum(['open', 'pending', 'failed', 'cancelled', 'paid', 'review']), createdAt: z.iso.datetime(),
});
const page = z.object({ items: z.array(order) });
const paymentHistory = z.object({
  items: z.array(z.object({
    bookingId: uuid, title: z.string().nullable(), startsAt: z.iso.datetime(),
    completionReportedAt: z.iso.datetime().nullable(), documentCount: z.number().int().nonnegative(), orders: z.array(order),
  })),
  nextCursor: uuid.nullable(),
});
const customerDocuments = { kind: { in: ['invoice', 'receipt'] } } satisfies Prisma.BookingDocumentWhereInput;
const historyPageSize = 20;
const orderOptions = z.object({
  bookingId: uuid, checkedAt: z.iso.datetime(), currency: z.literal('LKR'),
  items: z.array(z.object({ purpose, amountMinor: minor.positive() })),
});
const gateway = z.enum(['stripe', 'payhere']);
const checkoutReason = z.enum([
  ...checkoutAccountReason.options, 'CHECKOUT_NOT_ELIGIBLE', 'CHECKOUT_GATEWAY_SELECTED',
  'CHECKOUT_EXPIRED', 'INSUFFICIENT_CHECKOUT_TIME',
]);
const checkoutOptions = z.object({
  checkedAt: z.iso.datetime(),
  selectedGateway: gateway.nullable(),
  gateways: z.array(z.object({
    gateway, available: z.boolean(), attemptExpiresAt: z.iso.datetime().nullable(),
    unavailableReasons: z.array(checkoutReason),
  })),
});
export const schema = (value: z.ZodType) => z.toJSONSchema(value, { target: 'openapi-3.0' }) as SchemaObject;

export function parse<T>(type: z.ZodType<T>, value: unknown): T {
  const parsed = type.safeParse(value);
  if (!parsed.success) throw new PublicError(400, 'INVALID_PAYMENT_INPUT', 'Check the payment details.');
  return parsed.data;
}

export function presentOrder(record: PaymentOrder) {
  return { ...record, createdAt: record.createdAt.toISOString() };
}

export async function readOrder(db: Prisma.TransactionClient, id: string, userId: string) {
  const record = await db.paymentOrder.findFirst({
    where: { id, booking: { OR: [{ customerId: userId }, { providerId: userId }] } },
    include: { booking: true },
  });
  if (!record) throw new PublicError(404, 'PAYMENT_ORDER_NOT_FOUND', 'This payment order is unavailable.');
  return record;
}

async function newOrderAmounts(
  tx: Prisma.TransactionClient, booking: Pick<Booking, 'id' | 'agreedAt' | 'startsAt'>,
  purposes: readonly Purpose[], now: Date,
) {
  const amounts: Partial<Record<Purpose, number>> = {};
  if (booking.agreedAt && booking.startsAt > now &&
    (purposes.includes('advance') || purposes.includes('deposit'))) {
    const terms = await agreementAmounts(tx, booking.id);
    amounts.advance = terms.serviceAdvanceMinor;
    amounts.deposit = terms.depositMinor;
  }
  if (purposes.includes('balance')) {
    const report = await tx.bookingCompletion.findUnique({
      where: { bookingId: booking.id }, select: { balanceMinor: true },
    });
    if (report && await paidAdvance(tx, booking.id)) amounts.balance = report.balanceMinor;
  }
  return amounts;
}

export function paymentAccess(auth: AuthService) {
  const profiles = new ProfileService(auth);
  const identity = (req: Request) => auth.authenticate(req.get('Authorization'));
  return {
    identity,
    async write<T>(req: Request, work: (tx: Prisma.TransactionClient, actor: Identity, webOrigin: string) => Promise<T>) {
      const webOrigin = req.get('Origin');
      if (!isWebOrigin(auth.config, webOrigin) || req.get('Sec-Fetch-Site') === 'cross-site' || !req.is('application/json')) {
        throw new PublicError(403, 'ORIGIN_REJECTED', 'Open StageLink in its own browser tab and try again.');
      }
      const actor = await identity(req);
      profiles.checkCsrf(actor, req.get('X-CSRF-Token'));
      return auth.deps.db.$transaction(async tx => {
        const current = await profiles.actor(tx, actor);
        if (!current.user.roles.includes('customer')) throw new PublicError(403, 'ROLE_FORBIDDEN', 'A customer membership is required.');
        profiles.verified(current);
        return work(tx, current, webOrigin);
      });
    },
  };
}

export function makePaymentOrdersController(auth: AuthService) {
  const db = auth.deps.db;
  const access = paymentAccess(auth);

  @ApiTags('Payment orders')
  @ApiBearerAuth()
  @Controller()
  class PaymentOrdersController {
    @Get('me/payment-history')
    @Header('Cache-Control', 'private, no-store')
    @ApiQuery({ name: 'cursor', type: String, required: false })
    @ApiOkResponse({ schema: schema(paymentHistory) })
    async history(@Req() req: Request, @Query('cursor') raw?: string) {
      const { user } = await access.identity(req);
      if (!user.roles.includes('customer')) throw new PublicError(403, 'ROLE_FORBIDDEN', 'A customer membership is required.');
      const cursor = raw === undefined ? undefined : parse(uuid, raw);
      const before = cursor ? await db.booking.findFirst({
        where: { id: cursor, customerId: user.id },
        select: { createdAt: true, id: true },
      }) : null;
      if (cursor && !before) throw new PublicError(404, 'PAYMENT_HISTORY_CURSOR_UNAVAILABLE', 'Refresh your payment history before continuing.');
      const records = await db.booking.findMany({
        where: {
          customerId: user.id,
          AND: [
            { OR: [{ paymentOrders: { some: {} } }, { documents: { some: customerDocuments } }] },
            ...(before ? [{ OR: [{ createdAt: { lt: before.createdAt } }, { createdAt: before.createdAt, id: { lt: before.id } }] }] : []),
          ],
        },
        select: {
          id: true, startsAt: true, snapshot: true,
          completion: { select: { reportedAt: true } },
          paymentOrders: { orderBy: { purpose: 'asc' } },
          _count: { select: { documents: { where: customerDocuments } } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: historyPageSize + 1,
      });
      const items = records.slice(0, historyPageSize).map(record => {
        const saved = snapshot.safeParse(record.snapshot);
        return {
          bookingId: record.id, title: saved.success ? saved.data.title : null, startsAt: record.startsAt.toISOString(),
          completionReportedAt: record.completion?.reportedAt.toISOString() ?? null,
          orders: record.paymentOrders.map(presentOrder), documentCount: record._count.documents,
        };
      });
      return { items, nextCursor: records.length > historyPageSize ? items[historyPageSize - 1]!.bookingId : null };
    }

    @Post('bookings/:id/payment-orders')
    @HttpCode(200)
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiBody({ schema: schema(create) })
    @ApiOkResponse({ schema: schema(order) })
    create(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
      const bookingId = parse(uuid, id);
      const { purpose } = parse(create, body);
      return access.write(req, async (tx, actor) => {
        const booking = await member(tx, bookingId, actor.user.id);
        if (booking.customerId !== actor.user.id) throw new PublicError(403, 'PAYMENT_CUSTOMER_REQUIRED', 'Only the booking customer can create a payment order.');
        await lockBooking(tx, booking.id);
        const where = { bookingId_purpose: { bookingId, purpose } };
        const existing = await tx.paymentOrder.findUnique({ where });
        if (existing) return presentOrder(existing);
        if (await paymentBlocked(tx, bookingId)) {
          throw new PublicError(409, 'BOOKING_PAYMENT_BLOCKED', 'This booking is cancelled or under refund review.');
        }
        const now = await databaseNow(tx);
        const current = await tx.booking.findUniqueOrThrow({
          where: { id: bookingId }, select: { id: true, agreedAt: true, startsAt: true },
        });
        const amountMinor = (await newOrderAmounts(tx, current, [purpose], now))[purpose];
        if (amountMinor === undefined) {
          if (purpose === 'balance') {
            throw new PublicError(409, 'BALANCE_NOT_DUE', 'Balance collection requires reported completion and a paid advance.');
          }
          throw new PublicError(409, 'PAYMENT_NOT_ELIGIBLE', 'An upcoming booking agreement is required.');
        }
        if (amountMinor === 0) throw new PublicError(409, 'PAYMENT_NOT_DUE', 'No payment is due for this purpose.');
        return presentOrder(await tx.paymentOrder.create({ data: { bookingId, purpose, amountMinor, currency: 'LKR', createdAt: now } }));
      });
    }

    @Get('bookings/:id/payment-orders')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(page) })
    async list(@Req() req: Request, @Param('id') id: string) {
      const { user } = await access.identity(req);
      const booking = await member(db, parse(uuid, id), user.id);
      const records = await db.paymentOrder.findMany({ where: { bookingId: booking.id }, orderBy: { purpose: 'asc' } });
      return { items: records.map(presentOrder) };
    }

    @Get('bookings/:id/payment-order-options')
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(orderOptions) })
    async listOrderOptions(@Req() req: Request, @Param('id') id: string) {
      const { user } = await access.identity(req);
      const bookingId = parse(uuid, id);
      return db.$transaction(async tx => {
        const booking = await tx.booking.findFirst({
          where: { id: bookingId, customerId: user.id }, select: { id: true, agreedAt: true, startsAt: true },
        });
        if (!booking) throw new PublicError(404, 'BOOKING_NOT_FOUND', 'This booking is unavailable.');
        const now = await databaseNow(tx);
        const metadata = { bookingId, checkedAt: now.toISOString(), currency: 'LKR' as const };
        if (await paymentBlocked(tx, bookingId)) return { ...metadata, items: [] };
        const existing = await tx.paymentOrder.findMany({ where: { bookingId }, select: { purpose: true } });
        const eligible = purpose.options.filter(candidate => !existing.some(row => row.purpose === candidate));
        const amounts = await newOrderAmounts(tx, booking, eligible, now);
        const items = eligible.flatMap(purpose => {
          const amountMinor = amounts[purpose];
          return amountMinor ? [{ purpose, amountMinor }] : [];
        });
        return { ...metadata, items };
      }, { isolationLevel: 'RepeatableRead' });
    }

    @Get('payment-orders/:id')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(order) })
    async get(@Req() req: Request, @Param('id') id: string) {
      const { user } = await access.identity(req);
      const { booking: _booking, ...record } = await readOrder(db, parse(uuid, id), user.id);
      return presentOrder(record);
    }

    @Get('payment-orders/:id/checkout-options')
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(checkoutOptions) })
    async getCheckoutOptions(@Req() req: Request, @Param('id') id: string) {
      const { user } = await access.identity(req);
      const orderId = parse(uuid, id);
      const capabilities = checkoutGatewayCapabilities(auth.config, {
        customerMembership: user.roles.includes('customer'), emailVerified: Boolean(user.emailVerifiedAt),
      });
      return db.$transaction(async tx => {
        const record = await tx.paymentOrder.findFirst({
          where: { id: orderId, booking: { customerId: user.id } },
          include: {
            booking: { select: { id: true, agreedAt: true, startsAt: true } },
            stripeAttempt: { select: { expiresAt: true } },
            payhereAttempt: { select: { expiresAt: true } },
          },
        });
        if (!record) throw new PublicError(404, 'PAYMENT_ORDER_NOT_FOUND', 'This payment order is unavailable.');
        const now = await databaseNow(tx);
        const deadline = ['open', 'pending'].includes(record.status)
          ? await checkoutExpiry(tx, record.booking, record.purpose, now, stripeCheckoutLifetimeMs) : null;
        const attempts = { stripe: record.stripeAttempt, payhere: record.payhereAttempt };
        const selected = capabilities.filter(({ gateway }) => attempts[gateway]);
        return {
          checkedAt: now.toISOString(),
          selectedGateway: selected.length === 1 ? selected[0]!.gateway : null,
          gateways: capabilities.map(({ gateway, unavailableReasons }) => {
            const reasons: z.infer<typeof checkoutReason>[] = [...unavailableReasons];
            const attempt = attempts[gateway];
            const otherAttempt = attempts[gateway === 'stripe' ? 'payhere' : 'stripe'];
            if (otherAttempt) reasons.push('CHECKOUT_GATEWAY_SELECTED');
            if (!deadline) reasons.push('CHECKOUT_NOT_ELIGIBLE');
            else if (attempt && attempt.expiresAt <= now) reasons.push('CHECKOUT_EXPIRED');
            else if (!attempt && gateway === 'stripe' && !stripeCheckoutDeadline(deadline, now)) reasons.push('INSUFFICIENT_CHECKOUT_TIME');
            return { gateway, available: reasons.length === 0, attemptExpiresAt: attempt?.expiresAt.toISOString() ?? null, unavailableReasons: reasons };
          }),
        };
      }, { isolationLevel: 'RepeatableRead' });
    }
  }
  return PaymentOrdersController;
}
