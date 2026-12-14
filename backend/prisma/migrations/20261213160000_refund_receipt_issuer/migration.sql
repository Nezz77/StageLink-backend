BEGIN;

CREATE FUNCTION inherit_refund_receipt_issuer()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  original_issuer jsonb;
BEGIN
  SELECT capture.snapshot -> 'issuer' INTO original_issuer
  FROM payment_orders o
  LEFT JOIN stripe_attempts stripe ON stripe.order_id = o.id
    AND NEW.snapshot ->> 'gateway' = 'Stripe'
  LEFT JOIN payhere_attempts payhere ON payhere.order_id = o.id
    AND NEW.snapshot ->> 'gateway' = 'PayHere'
  LEFT JOIN payhere_events event ON event.attempt_id = payhere.id AND event.status_code = '2'
  JOIN booking_documents capture ON capture.booking_id = o.booking_id AND capture.kind = 'receipt'
    AND capture.source_id = COALESCE(stripe.journal_id, event.journal_id)
  WHERE o.id = (NEW.snapshot ->> 'orderId')::uuid AND o.booking_id = NEW.booking_id
    AND capture.snapshot @> jsonb_build_object(
      'version', 1, 'orderId', o.id, 'disposition', 'captured', 'gateway', NEW.snapshot ->> 'gateway'
    )
    AND jsonb_typeof(capture.snapshot -> 'issuer') = 'object';

  IF original_issuer IS NOT NULL THEN
    NEW.snapshot := NEW.snapshot || jsonb_build_object('issuer', original_issuer);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER booking_documents_refund_receipt_issuer
BEFORE INSERT ON booking_documents
FOR EACH ROW WHEN (NEW.kind = 'receipt' AND NEW.snapshot @> '{"version":2,"disposition":"refunded"}')
EXECUTE FUNCTION inherit_refund_receipt_issuer();

COMMIT;
