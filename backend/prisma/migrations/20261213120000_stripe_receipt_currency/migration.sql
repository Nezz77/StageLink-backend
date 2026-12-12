BEGIN;

CREATE OR REPLACE FUNCTION record_sandbox_refund_receipt(
  p_execution uuid, p_order uuid, p_journal uuid, p_amount integer, p_gateway text,
  p_claim uuid, p_arbitration uuid, p_reference text
)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO booking_documents (id, booking_id, kind, source_id, snapshot)
  SELECT gen_random_uuid(), o.booking_id, 'receipt', j.id, jsonb_build_object(
    'version', 2,
    'kind', 'receipt',
    'issuedAt', to_char(j.posted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'purpose', o.purpose,
    'amountMinor', p_amount,
    'gateway', gateway.label,
    'orderId', o.id,
    'disposition', 'refunded',
    'refundExecutionId', p_execution,
    'journalId', j.id,
    'refundContext', CASE WHEN p_arbitration IS NOT NULL THEN 'arbitration'
      WHEN p_claim IS NOT NULL THEN 'deposit_claim' ELSE 'cancellation' END
  ) || COALESCE((
    SELECT jsonb_build_object('stripeAmount', jsonb_build_object(
      'currency', r.provider_currency, 'amountMinor', r.provider_amount_minor
    ))
    FROM stripe_refund_executions r
    WHERE p_gateway = 'stripe' AND r.id = p_execution AND r.order_id = o.id AND r.settlement_id = j.id
      AND r.status = 'succeeded' AND r.amount_minor = p_amount AND r.provider_refund_id = p_reference
      AND r.provider_currency IN ('SGD', 'USD') AND r.provider_amount_minor IS NOT NULL
  ), '{}'::jsonb)
  FROM payment_orders o
  JOIN journal_transactions j ON j.id = p_journal
  CROSS JOIN (VALUES ('stripe', 'test', 'Stripe'), ('payhere', 'sandbox', 'PayHere'))
    AS gateway(rail, environment, label)
  WHERE o.id = p_order AND gateway.rail = p_gateway AND j.posted_at IS NOT NULL AND j.currency = 'LKR'
    AND j.source = gateway.rail || '.' || gateway.environment || '.refund.settle' AND j.reference = p_reference
    AND EXISTS (
      SELECT 1 FROM journal_entries e
      JOIN financial_accounts a ON a.id = e.account_id
      WHERE e.transaction_id = j.id AND e.amount_minor = p_amount AND a.kind = 'clearing'
        AND a.scope = 'gateway:' || gateway.rail || ':' || gateway.environment
    )
  ON CONFLICT (booking_id, kind, source_id) DO NOTHING;
$$;

COMMIT;
