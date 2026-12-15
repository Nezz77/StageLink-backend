import { Prisma } from '../../../generated/prisma/client.js';
import { manualPayoutLedger } from '../payments/manual-sandbox-payouts.js';
import { stripeBankLedger } from '../payments/stripe-bank-payout-settlement.js';

// The caller supplies the period's journal CTE. A reversal can reference an original outside that period.
export const payoutSettlementFacts = Prisma.sql`
  payout_movements AS (
    SELECT j.id, j.posted_at, j.currency, j.purpose, p.booking_id,
      s.journal_id AS original_id, ${stripeBankLedger.settlementSource}::text AS original_source, s.id AS original_reference,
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
    WHERE j.reference = s.id::text AND s.balance_transaction_id ~ '^txn_[A-Za-z0-9_]+$'
      AND t.amount_minor = p.net_minor
      AND j.purpose::text = CASE WHEN p.damage_claim_id IS NULL THEN 'service' ELSE 'deposit' END
    UNION ALL
    SELECT j.id, j.posted_at, j.currency, j.purpose, p.booking_id,
      m.journal_id, ${manualPayoutLedger.settlementSource}::text, m.id,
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
    WHERE m.amount_minor = p.net_minor AND m.reviewed_at IS NOT NULL AND m.reviewed_by <> m.recorded_by
      AND j.purpose::text = CASE WHEN p.damage_claim_id IS NULL THEN 'service' ELSE 'deposit' END
  ),
  validated_payout_movements AS (
    SELECT m.posted_at, m.booking_id, m.direction, m.net_minor, m.fee_minor
    FROM payout_movements m
    JOIN journal_transactions original ON original.id = m.original_id
      AND original.reference = m.original_reference::text AND original.source = m.original_source
      AND original.currency = m.currency AND original.purpose = m.purpose AND original.posted_at <= m.posted_at
    WHERE NOT EXISTS (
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
