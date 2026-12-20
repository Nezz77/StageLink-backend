import { Prisma } from '../../../generated/prisma/client.js';
import { payoutReservationSources } from '../payments/payout-eligibility.js';

// The caller supplies the posted journals in the report period and currency.
// Ordinary payouts reserve the provider net and platform fee in one account.
export const reservationFacts = Prisma.sql`
  reservation_allocations (id, posted_at, booking_id, funding_minor, refund_scope, refund_minor,
    payout_scope, payout_minor, fee_scope, fee_minor) AS (
    SELECT j.id, j.posted_at, p.booking_id, p.gross_minor, NULL::text, 0,
      'sandbox:payout:' || p.id, p.net_minor, NULL::text, p.platform_fee_minor
    FROM journal j JOIN payout_orders p ON p.reservation_id = j.id
    WHERE j.source = ${payoutReservationSources.booking} AND j.reference = p.booking_id::text
      AND j.purpose = 'service' AND p.damage_claim_id IS NULL AND p.arbitration_id IS NULL
      AND p.net_minor > 0 AND p.platform_fee_minor >= 0 AND p.net_minor::bigint + p.platform_fee_minor = p.gross_minor
    UNION ALL
    SELECT j.id, j.posted_at, o.booking_id, r.amount_minor,
      'sandbox:refund:' || r.request_id || ':' || r.order_id, r.amount_minor, NULL, 0, NULL, 0
    FROM journal j JOIN refund_items r ON r.reservation_id = j.id
    JOIN payment_orders o ON o.id = r.order_id AND o.currency = j.currency AND o.amount_minor = r.amount_minor
    JOIN refund_requests request ON request.id = r.request_id AND request.booking_id = o.booking_id
    WHERE j.source = 'refund.sandbox.reserve' AND j.reference = r.request_id || ':' || r.order_id
      AND j.purpose::text = CASE WHEN o.purpose = 'deposit' THEN 'deposit' ELSE 'service' END
      AND request.status = 'approved' AND r.amount_minor > 0
    UNION ALL
    SELECT j.id, j.posted_at, d.booking_id, d.deposit_minor,
      'sandbox:damage:' || d.id || ':customer', d.refund_minor,
      'sandbox:damage:' || d.id || ':provider', d.deduction_minor, NULL, 0
    FROM journal j JOIN damage_claims d ON d.reservation_id = j.id
    JOIN payment_orders o ON o.id = d.deposit_order_id AND o.booking_id = d.booking_id
      AND o.purpose = 'deposit' AND o.currency = j.currency AND o.amount_minor = d.deposit_minor
    WHERE j.source = 'deposit.sandbox.reserve' AND j.reference = d.id::text AND j.purpose = 'deposit'
      AND d.resolved_at IS NOT NULL AND d.refund_minor >= 0 AND d.deduction_minor >= 0
      AND d.refund_minor::bigint + d.deduction_minor = d.deposit_minor
    UNION ALL
    SELECT j.id, j.posted_at, d.booking_id, a.held_minor,
      'sandbox:arbitration:' || a.id || ':customer', a.refund_minor,
      'sandbox:arbitration:' || a.id || ':provider', a.payout_minor,
      'sandbox:arbitration:' || a.id || ':fee', a.fee_minor
    FROM journal j JOIN arbitration_decisions a ON a.reservation_id = j.id
    JOIN booking_disputes d ON d.id = a.dispute_id
    WHERE j.source = 'arbitration.sandbox.reserve' AND j.reference = d.id::text AND j.purpose = 'service'
      AND a.refund_minor >= 0 AND a.payout_minor >= 0 AND a.fee_minor >= 0
      AND a.refund_minor::bigint + a.payout_minor + a.fee_minor = a.held_minor
  ),
  validated_reservations AS (
    SELECT r.posted_at, r.booking_id, r.refund_minor, r.payout_minor, r.fee_minor
    FROM reservation_allocations r
    WHERE r.funding_minor > 0 AND ARRAY(
      SELECT jsonb_build_array(account.scope, account.kind::text, entry.amount_minor)
      FROM journal_entries entry JOIN financial_accounts account ON account.id = entry.account_id
      WHERE entry.transaction_id = r.id
      ORDER BY account.scope, account.kind::text
    ) = ARRAY(
      SELECT jsonb_build_array(line.scope, line.kind, line.minor)
      FROM (VALUES
        ('sandbox:booking:' || r.booking_id, 'available', -r.funding_minor::bigint),
        (r.refund_scope, 'reserved', r.refund_minor::bigint),
        (r.payout_scope, 'reserved', r.payout_minor::bigint + CASE WHEN r.fee_scope IS NULL THEN r.fee_minor ELSE 0 END),
        (r.fee_scope, 'reserved', r.fee_minor::bigint)
      ) AS line(scope, kind, minor)
      WHERE line.scope IS NOT NULL AND line.minor <> 0
      ORDER BY line.scope, line.kind
    )
  )
`;
