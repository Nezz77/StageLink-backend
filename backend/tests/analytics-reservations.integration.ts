import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { analyticsPeriod, readAnalytics } from '../api/src/operations/analytics.js';
import { payoutReservationSources } from '../api/src/payments/payout-eligibility.js';
import { readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { openAccount, postJournal } from '../shared/payments/journal.js';
import { createDb } from '../shared/resources.js';

const config = readConfig();
if (config.NODE_ENV !== 'test' || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Reserve reporting integration requires an isolated *_test database.');
}

test('reserve totals require the exact funding and split for each reservation', async () => {
  const db = createDb(config);
  const rollback = new Error('Discard reserve reporting fixtures');

  try {
    await assert.rejects(db.$transaction(async tx => {
      const now = await databaseNow(tx);
      const dayMs = 86_400_000;
      const utcDay = (offset: number) => new Date(now.getTime() + offset * dayMs).toISOString().slice(0, 10);
      const period = analyticsPeriod({ from: utcDay(-1), to: utcDay(2) });
      const baseline = await readAnalytics(tx, period);

      async function user(role: 'customer' | 'artist' | 'admin') {
        return tx.authUser.create({ data: {
          roles: [role], email: randomUUID() + '@stagelink.test',
          emailVerifiedAt: now, displayName: 'Reserve report fixture', passwordHash: 'unused',
        } });
      }
      const customer = await user('customer');
      const provider = await user('artist');
      const outsider = await user('artist');
      const admin = await user('admin');
      await tx.payoutDestinationVersion.create({ data: {
        userId: provider.id, revision: 1, sealedDetails: 'fixture', accountLast4: '0000',
      } });

      async function booking(targetKind: 'gig' | 'rental' = 'gig') {
        const startsAt = new Date(now.getTime() + dayMs);
        return tx.booking.create({ data: {
          customerId: customer.id, providerId: provider.id, targetKind, targetVersion: 1,
          requestKey: randomUUID(), requestDigest: '0'.repeat(64), targetId: randomUUID(),
          startsAt, holdExpiresAt: startsAt, endsAt: new Date(startsAt.getTime() + dayMs), snapshot: {},
        } });
      }

      async function reserve(
        purpose: 'service' | 'deposit', bookingId: string, source: string, reference: string,
        allocations: [scope: string, amount: number][], mismatch: 'funding' | 'split' | 'reference' | null,
      ) {
        const fund = { currency: 'LKR', purpose };
        const total = allocations.reduce((sum, [, amount]) => sum + BigInt(amount), 0n);
        const fundingScope = 'sandbox:booking:' + (mismatch === 'funding' ? randomUUID() : bookingId);
        const available = await openAccount(tx, { ...fund, scope: fundingScope, kind: 'available' });
        const clearing = await openAccount(tx, { ...fund, scope: 'fixture:reserve-reporting', kind: 'clearing' });
        await postJournal(tx, { ...fund, source: 'fixture.reserve.funding', reference }, [
          { accountId: clearing.id, amountMinor: -total }, { accountId: available.id, amountMinor: total },
        ]);
        const entries = [{ accountId: available.id, amountMinor: -total }];
        for (const [index, [scope, amount]] of allocations.entries()) {
          if (!amount) continue;
          const account = await openAccount(tx, { ...fund, scope, kind: 'reserved' });
          const difference = mismatch === 'split' ? (index === 0 ? 1n : -1n) : 0n;
          entries.push({ accountId: account.id, amountMinor: BigInt(amount) + difference });
        }
        return postJournal(tx, { ...fund, source, reference: mismatch === 'reference' ? randomUUID() : reference }, entries);
      }

      for (const mismatch of [null, 'funding'] as const) {
        const service = await booking();
        const payoutId = randomUUID();
        const payoutReserve = await reserve('service', service.id, payoutReservationSources.booking, service.id,
          [['sandbox:payout:' + payoutId, 100_000]], mismatch);
        await tx.payoutOrder.create({ data: {
          id: payoutId, bookingId: service.id, providerId: provider.id, destinationRevision: 1,
          createdBy: admin.id, createdAt: now, grossMinor: 100_000, netMinor: 95_000, platformFeeMinor: 5_000, reservationId: payoutReserve,
        } });

        const refundBooking = await booking();
        const order = await tx.paymentOrder.create({
          data: { bookingId: refundBooking.id, purpose: 'advance', amountMinor: 50_000, status: 'paid' },
        });
        const request = await tx.refundRequest.create({ data: {
          bookingId: refundBooking.id, reason: 'Refund reserve test', createdAt: now, status: 'approved',
          decidedAt: now, decidedBy: admin.id, decisionReason: 'Approved test refund',
        } });
        const reference = request.id + ':' + order.id;
        const refundReserve = await reserve('service', refundBooking.id, 'refund.sandbox.reserve', reference,
          [['sandbox:refund:' + reference, 50_000]], mismatch);
        await tx.refundItem.create({
          data: { requestId: request.id, orderId: order.id, amountMinor: 50_000, reservationId: refundReserve },
        });

        const rental = await booking('rental');
        const deposit = await tx.paymentOrder.create({
          data: { bookingId: rental.id, purpose: 'deposit', amountMinor: 20_000, status: 'paid' },
        });
        const inspection = await tx.equipmentInspection.create({ data: {
          bookingId: rental.id, revision: 2, accessories: [], reports: { create: {
            revision: 2, phase: 'return', evidence: {}, submittedBy: provider.id,
          } },
        } });
        const claimId = randomUUID();
        const scope = 'sandbox:damage:' + claimId;
        const deductionMinor = mismatch ? 8_000 : 0;
        const refundMinor = 20_000 - deductionMinor;
        const damageReserve = await reserve('deposit', rental.id, 'deposit.sandbox.reserve', claimId,
          [[scope + ':customer', refundMinor], [scope + ':provider', deductionMinor]], mismatch ? 'split' : null);
        await tx.damageClaim.create({ data: {
          id: claimId, bookingId: rental.id, depositOrderId: deposit.id, inspectionId: inspection.id, reportRevision: 2,
          depositMinor: 20_000, proposedMinor: 8_000, reason: 'Damage reserve test',
          response: 'accepted', responseReason: 'Accepted test claim', respondedAt: now,
          resolvedAt: now, resolvedBy: admin.id, resolutionReason: 'Resolved test claim',
          refundMinor, deductionMinor, reservationId: damageReserve,
        } });

        const disputed = await booking();
        const dispute = await tx.bookingDispute.create({ data: {
          bookingId: disputed.id, openedBy: customer.id, subject: 'Reservation test', body: 'The booking customer requests a review of the reserved allocation.',
        } });
        const decisionId = randomUUID();
        const award = 'sandbox:arbitration:' + decisionId;
        const disputeReserve = await reserve('service', disputed.id, 'arbitration.sandbox.reserve', dispute.id,
          [[award + ':customer', 35_000], [award + ':provider', 53_000], [award + ':fee', 2_000]], mismatch ? 'reference' : null);
        await tx.arbitrationDecision.create({ data: {
          id: decisionId, disputeId: dispute.id, decidedBy: admin.id, providerId: provider.id, destinationRevision: 1,
          mode: 'split', heldMinor: 90_000, refundMinor: 35_000, payoutMinor: 53_000, feeMinor: 2_000,
          reason: 'Arbitration reserve test', reservationId: disputeReserve,
        } });
      }

      const providerReport = await readAnalytics(tx, period, provider.id);
      const adminReport = await readAnalytics(tx, period);
      const outsiderReport = await readAnalytics(tx, period, outsider.id);
      const expected = { refundReservedMinor: 105_000n, payoutReservedMinor: 148_000n, feeReservedMinor: 7_000n } as const;
      for (const metric of Object.keys(expected) as (keyof typeof expected)[]) {
        assert.equal(providerReport.money?.[metric], String(expected[metric]), metric);
        assert.equal(BigInt(adminReport.money?.[metric] ?? '') - BigInt(baseline.money?.[metric] ?? ''), expected[metric], metric);
        assert.equal(providerReport.days.reduce((sum, row) => sum + BigInt(row.money?.[metric] ?? ''), 0n), expected[metric], metric);
        assert.equal(outsiderReport.money?.[metric], '0', metric);
      }
      throw rollback;
    }, { isolationLevel: 'RepeatableRead', timeout: 20_000 }), error => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
