import { Prisma } from '../../../generated/prisma/client.js';
import { manualArbitrationFeeLedger, stripeArbitrationFeeLedger } from '../payments/arbitration-fee-journal.js';
import { manualPayoutLedger } from '../payments/manual-sandbox-payouts.js';
import { payoutReservationSources } from '../payments/payout-eligibility.js';
import { stripeBankLedger } from '../payments/stripe-bank-payout-settlement.js';

// The caller supplies the period's journal CTE. A reversal can reference an original outside that period.
export const payoutAndFeeFacts = Prisma.sql`
  standalone_fee_movements AS (
    SELECT j.id, j.posted_at, j.currency, j.purpose, f.arbitration_id, f.amount_minor, f.journal_id,
      CASE WHEN j.id = f.journal_id THEN 1 ELSE -1 END AS direction,
      ${stripeArbitrationFeeLedger.source}::text AS original_source, ${stripeArbitrationFeeLedger.revenueScope}::text AS fee_scope
    FROM journal j
    JOIN stripe_arbitration_fee_settlements f ON
      (j.source = ${stripeArbitrationFeeLedger.source} AND f.journal_id = j.id) OR
      (j.source = ${stripeArbitrationFeeLedger.reversalSource} AND f.reversal_journal_id = j.id)
    WHERE j.reference = f.arbitration_id::text AND j.purpose = 'service'
    UNION ALL
    SELECT j.id, j.posted_at, j.currency, j.purpose, f.arbitration_id, f.amount_minor, f.journal_id,
      CASE WHEN j.id = f.journal_id THEN 1 ELSE -1 END,
      ${manualArbitrationFeeLedger.source}::text, ${manualArbitrationFeeLedger.revenueScope}::text
    FROM journal j
    JOIN manual_arbitration_fee_settlements f ON
      (j.source = ${manualArbitrationFeeLedger.source} AND f.journal_id = j.id) OR
      (j.source = ${manualArbitrationFeeLedger.reversalSource} AND f.reversal_journal_id = j.id)
    JOIN arbitration_decisions decision ON decision.id = f.arbitration_id
    JOIN booking_disputes dispute ON dispute.id = decision.dispute_id
    JOIN bookings booking ON booking.id = dispute.booking_id
    WHERE j.reference = f.arbitration_id::text AND j.purpose = 'service'
      AND f.actor_id <> decision.decided_by AND f.actor_id NOT IN (booking.customer_id, booking.provider_id)
      AND (j.id = f.journal_id OR (f.reversed_by <> f.actor_id AND f.reversed_by NOT IN (booking.customer_id, booking.provider_id)))
  ),
  provider_settlement_movements AS (
    SELECT j.id, j.posted_at, j.currency, j.purpose, p.booking_id,
      p.id AS payout_id, s.journal_id AS original_id, ${stripeBankLedger.settlementSource}::text AS original_source, s.id AS original_reference,
      CASE WHEN j.id = s.journal_id THEN 1 ELSE -1 END AS direction,
      'sandbox:payout:' || p.id AS reserve_scope,
      ${stripeBankLedger.clearing}::text AS debit_scope, 'clearing' AS debit_kind, p.net_minor AS debit_minor,
      ${stripeBankLedger.bank}::text AS payee_scope, p.net_minor, p.platform_fee_minor AS fee_reserve_minor,
      ${stripeBankLedger.revenue}::text AS fee_scope, p.platform_fee_minor AS fee_minor
    FROM journal j
    JOIN stripe_bank_payout_settlements s ON
      (j.source = ${stripeBankLedger.settlementSource} AND s.journal_id = j.id) OR
      (j.source = ${stripeBankLedger.reversalSource} AND s.reversal_journal_id = j.id
        AND s.review_reason IN ('bank_payout_failed', 'transfer_reversed'))
    JOIN stripe_payout_transfers t ON t.id = s.transfer_id
    JOIN payout_orders p ON p.id = t.payout_id
    JOIN stripe_payout_destination_links destination ON destination.id = t.destination_link_id
      AND destination.provider_id = p.provider_id AND destination.destination_revision = p.destination_revision
    JOIN journal_transactions transfer ON transfer.id = t.journal_id
      AND transfer.posted_at IS NOT NULL AND transfer.reference = t.provider_transfer_id
      AND transfer.source = ${stripeBankLedger.transferSource}
      AND transfer.currency = j.currency AND transfer.purpose = j.purpose
    JOIN journal_entries debit ON debit.transaction_id = transfer.id
      AND debit.account_id = t.reserved_account_id AND debit.amount_minor = -p.net_minor
    JOIN financial_accounts transfer_reserve ON transfer_reserve.id = debit.account_id
      AND transfer_reserve.kind = 'reserved' AND transfer_reserve.scope = 'sandbox:payout:' || p.id
    JOIN journal_entries credit ON credit.transaction_id = transfer.id AND credit.amount_minor = p.net_minor
    JOIN financial_accounts transfer_clearing ON transfer_clearing.id = credit.account_id
      AND transfer_clearing.kind = 'clearing' AND transfer_clearing.scope = ${stripeBankLedger.clearing}
    WHERE j.reference = s.id::text AND s.balance_transaction_id ~ '^txn_[A-Za-z0-9_]+$'
      AND (s.review_reason IS NOT NULL OR (t.status = 'transferred' AND t.reversed_minor = 0))
      AND t.amount_minor = p.net_minor AND p.net_minor > 0
      AND p.platform_fee_minor >= 0 AND p.net_minor::bigint + p.platform_fee_minor = p.gross_minor
      AND j.purpose::text = CASE WHEN p.damage_claim_id IS NULL THEN 'service' ELSE 'deposit' END
      AND (SELECT count(*) FROM journal_entries WHERE transaction_id = transfer.id) = 2
    UNION ALL
    SELECT j.id, j.posted_at, j.currency, j.purpose, p.booking_id,
      p.id, m.journal_id, ${manualPayoutLedger.settlementSource}::text, m.id,
      CASE WHEN j.id = m.journal_id THEN 1 ELSE -1 END,
      'sandbox:payout:' || p.id,
      'sandbox:payout:' || p.id, 'reserved', p.gross_minor,
      ${manualPayoutLedger.clearingScope}::text, p.net_minor, 0,
      ${manualPayoutLedger.feeScope}::text, p.platform_fee_minor
    FROM journal j
    LEFT JOIN manual_sandbox_payout_reversals r ON j.source = ${manualPayoutLedger.reversalSource}
      AND r.journal_id = j.id AND j.reference = r.id::text
    JOIN manual_sandbox_payouts m ON
      (j.source = ${manualPayoutLedger.settlementSource} AND m.journal_id = j.id AND j.reference = m.id::text) OR
      (r.settlement_id = m.id AND r.actor_id <> m.reviewed_by)
    JOIN payout_orders p ON p.id = m.payout_id
    JOIN bookings booking ON booking.id = p.booking_id
    WHERE m.amount_minor = p.net_minor AND m.reviewed_at IS NOT NULL AND m.reviewed_by <> m.recorded_by
      -- Match the independent review and reversal checks in auditManualSandboxPayout.
      AND m.recorded_by NOT IN (booking.customer_id, booking.provider_id)
      AND m.reviewed_by NOT IN (booking.customer_id, booking.provider_id)
      AND (r.id IS NULL OR r.actor_id NOT IN (booking.customer_id, booking.provider_id))
      AND j.purpose::text = CASE WHEN p.damage_claim_id IS NULL THEN 'service' ELSE 'deposit' END
    UNION ALL
    SELECT f.id, f.posted_at, f.currency, f.purpose, d.booking_id,
      NULL::uuid, f.journal_id, f.original_source, a.id, f.direction,
      reserve.scope, reserve.scope, 'reserved', f.amount_minor,
      f.fee_scope, 0, 0, f.fee_scope, f.amount_minor
    FROM standalone_fee_movements f
    JOIN arbitration_decisions a ON a.id = f.arbitration_id AND a.payout_minor = 0 AND a.fee_minor = f.amount_minor
    JOIN booking_disputes d ON d.id = a.dispute_id
    JOIN journal_transactions allocation ON allocation.id = a.reservation_id
      AND allocation.source = 'arbitration.sandbox.reserve' AND allocation.reference = d.id::text
      AND allocation.currency = f.currency AND allocation.purpose = f.purpose AND allocation.posted_at <= f.posted_at
    JOIN journal_entries credit ON credit.transaction_id = allocation.id AND credit.amount_minor = f.amount_minor
    JOIN financial_accounts reserve ON reserve.id = credit.account_id AND reserve.kind = 'reserved'
      AND reserve.scope = 'sandbox:arbitration:' || a.id || ':fee'
  ),
  validated_payout_reserves AS (
    SELECT p.id
    FROM (SELECT DISTINCT payout_id FROM provider_settlement_movements WHERE payout_id IS NOT NULL) candidate
    JOIN payout_orders p ON p.id = candidate.payout_id
    JOIN journal_transactions reservation ON reservation.id = p.reservation_id
      AND reservation.posted_at IS NOT NULL AND reservation.currency = 'LKR'
      AND reservation.purpose::text = CASE WHEN p.damage_claim_id IS NULL THEN 'service' ELSE 'deposit' END
      AND reservation.reference = COALESCE(p.arbitration_id, p.damage_claim_id, p.booking_id)::text
      AND reservation.source = CASE
        WHEN p.arbitration_id IS NOT NULL THEN ${payoutReservationSources.arbitration}
        WHEN p.damage_claim_id IS NOT NULL THEN ${payoutReservationSources.deduction}
        ELSE ${payoutReservationSources.booking}
      END
    WHERE ARRAY(
      SELECT jsonb_build_array(a.scope, a.kind::text, e.amount_minor)
      FROM journal_entries e JOIN financial_accounts a ON a.id = e.account_id
      WHERE e.transaction_id = reservation.id
      ORDER BY a.scope, a.kind::text
    ) = ARRAY(
      SELECT jsonb_build_array(line.scope, line.kind, line.minor)
      FROM (VALUES
        ('sandbox:payout:' || p.id, 'reserved', p.gross_minor::bigint),
        ('sandbox:booking:' || p.booking_id, 'available',
          CASE WHEN p.damage_claim_id IS NULL AND p.arbitration_id IS NULL THEN -p.gross_minor::bigint ELSE 0 END),
        ('sandbox:damage:' || p.damage_claim_id || ':provider', 'reserved',
          CASE WHEN p.damage_claim_id IS NOT NULL THEN -p.gross_minor::bigint ELSE 0 END),
        ('sandbox:arbitration:' || p.arbitration_id || ':provider', 'reserved',
          CASE WHEN p.arbitration_id IS NOT NULL THEN -p.net_minor::bigint ELSE 0 END),
        ('sandbox:arbitration:' || p.arbitration_id || ':fee', 'reserved',
          CASE WHEN p.arbitration_id IS NOT NULL THEN -p.platform_fee_minor::bigint ELSE 0 END)
      ) AS line(scope, kind, minor)
      WHERE line.minor <> 0
      ORDER BY line.scope, line.kind
    )
  ),
  validated_provider_settlements AS (
    SELECT m.posted_at, m.booking_id, m.direction, m.net_minor, m.fee_minor
    FROM provider_settlement_movements m
    JOIN journal_transactions original ON original.id = m.original_id
      AND original.reference = m.original_reference::text AND original.source = m.original_source
      AND original.currency = m.currency AND original.purpose = m.purpose AND original.posted_at <= m.posted_at
    LEFT JOIN validated_payout_reserves reserve ON reserve.id = m.payout_id
    WHERE (m.payout_id IS NULL OR reserve.id IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1
        FROM (
          SELECT m.id AS id, m.direction AS direction
          UNION ALL SELECT m.original_id, 1 WHERE m.direction = -1
        ) AS posting
        WHERE ARRAY(
          SELECT jsonb_build_array(a.scope, a.kind::text, e.amount_minor)
          FROM journal_entries e JOIN financial_accounts a ON a.id = e.account_id
          WHERE e.transaction_id = posting.id
          ORDER BY a.scope, a.kind::text
        ) <> ARRAY(
          SELECT jsonb_build_array(line.scope, line.kind, line.minor * posting.direction)
          FROM (VALUES
            (m.debit_scope, m.debit_kind, -m.debit_minor),
            (m.payee_scope, 'clearing', m.net_minor),
            (m.reserve_scope, 'reserved', -m.fee_reserve_minor),
            (m.fee_scope, 'available', m.fee_minor)
          ) AS line(scope, kind, minor)
          WHERE line.minor <> 0
          ORDER BY line.scope, line.kind
        )
      )
  )
`;
