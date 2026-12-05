BEGIN;

CREATE TYPE "ManualPayHereRefundDecision" AS ENUM ('flagged', 'confirmed');

CREATE TABLE manual_payhere_refund_evidence (
  id uuid NOT NULL PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES payment_orders(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  request_key uuid NOT NULL,
  damage_claim_id uuid REFERENCES damage_claims(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  arbitration_id uuid,
  reservation_id uuid NOT NULL REFERENCES journal_transactions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  payment_id varchar(120) NOT NULL,
  transfer_reference varchar(80) NOT NULL UNIQUE,
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  recorded_by uuid NOT NULL REFERENCES auth_users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  recorded_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decision "ManualPayHereRefundDecision",
  reviewed_by uuid REFERENCES auth_users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reviewed_at timestamptz(3),
  review_reason varchar(500),
  capture_observed_at timestamptz(3),
  settlement_id uuid UNIQUE REFERENCES journal_transactions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT manual_payhere_refund_arbitration_source_fkey FOREIGN KEY (arbitration_id, order_id)
    REFERENCES arbitration_sources(decision_id, order_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT manual_payhere_refund_one_target CHECK (num_nonnulls(damage_claim_id, arbitration_id) = 1),
  CONSTRAINT manual_payhere_refund_independent_review CHECK (
    (decision IS NULL AND num_nonnulls(reviewed_by, reviewed_at, review_reason, capture_observed_at, settlement_id) = 0)
    OR
    (decision IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_by <> recorded_by AND
      reviewed_at IS NOT NULL AND reviewed_at >= recorded_at AND review_reason IS NOT NULL AND
      ((decision = 'flagged' AND capture_observed_at IS NULL AND settlement_id IS NULL) OR
       (decision = 'confirmed' AND capture_observed_at IS NOT NULL AND capture_observed_at <= reviewed_at AND settlement_id IS NOT NULL)))
  ),
  UNIQUE (order_id, revision),
  UNIQUE (order_id, request_key)
);

CREATE UNIQUE INDEX manual_payhere_refund_one_settlement_per_order
  ON manual_payhere_refund_evidence(order_id) WHERE settlement_id IS NOT NULL;
CREATE UNIQUE INDEX manual_payhere_refund_one_settlement_per_payment
  ON manual_payhere_refund_evidence(payment_id) WHERE settlement_id IS NOT NULL;
CREATE UNIQUE INDEX manual_payhere_refund_one_review_per_order
  ON manual_payhere_refund_evidence(order_id) WHERE decision IS NULL;
CREATE INDEX manual_payhere_refund_evidence_payment_id_idx ON manual_payhere_refund_evidence(payment_id);
CREATE INDEX manual_payhere_refund_evidence_damage_claim_id_revision_idx ON manual_payhere_refund_evidence(damage_claim_id, revision);
CREATE INDEX manual_payhere_refund_source_revision_idx
  ON manual_payhere_refund_evidence(arbitration_id, order_id, revision);

CREATE FUNCTION check_manual_payhere_refund_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (
    OLD.decision IS NOT NULL OR
    (NEW.id, NEW.order_id, NEW.revision, NEW.request_key, NEW.damage_claim_id, NEW.arbitration_id,
     NEW.reservation_id, NEW.payment_id, NEW.transfer_reference, NEW.amount_minor, NEW.recorded_by, NEW.recorded_at)
    IS DISTINCT FROM
    (OLD.id, OLD.order_id, OLD.revision, OLD.request_key, OLD.damage_claim_id, OLD.arbitration_id,
     OLD.reservation_id, OLD.payment_id, OLD.transfer_reference, OLD.amount_minor, OLD.recorded_by, OLD.recorded_at)
  ) THEN
    RAISE EXCEPTION 'Manual refund evidence and completed reviews are immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW.decision = 'confirmed' AND NOT EXISTS (
    SELECT 1 FROM journal_transactions j
    JOIN journal_entries credit ON credit.transaction_id = j.id AND credit.amount_minor = NEW.amount_minor
    JOIN financial_accounts clearing ON clearing.id = credit.account_id AND clearing.kind = 'clearing'
      AND clearing.scope = 'sandbox:payhere:manual-refunds'
    JOIN journal_entries debit ON debit.transaction_id = j.id AND debit.amount_minor = -NEW.amount_minor
    JOIN journal_entries reserve ON reserve.transaction_id = NEW.reservation_id
      AND reserve.account_id = debit.account_id AND reserve.amount_minor >= NEW.amount_minor
    JOIN journal_transactions original ON original.id = reserve.transaction_id AND original.posted_at IS NOT NULL
    WHERE j.id = NEW.settlement_id AND j.source = 'payhere.sandbox.manual.refund.settle'
      AND j.reference = NEW.id::text AND j.posted_at IS NOT NULL AND j.currency = 'LKR'
      AND j.purpose = CASE WHEN NEW.damage_claim_id IS NULL THEN 'service'::"JournalPurpose" ELSE 'deposit'::"JournalPurpose" END
  ) THEN
    RAISE EXCEPTION 'Manual refund review requires the matching posted sandbox settlement' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_manual_payhere_refund_evidence
BEFORE INSERT OR UPDATE ON manual_payhere_refund_evidence
FOR EACH ROW EXECUTE FUNCTION check_manual_payhere_refund_evidence();

COMMIT;
