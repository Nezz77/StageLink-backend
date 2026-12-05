BEGIN;

CREATE TABLE manual_arbitration_fee_settlements (
  arbitration_id uuid PRIMARY KEY REFERENCES arbitration_decisions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  request_key uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason varchar(500) NOT NULL,
  journal_id uuid NOT NULL UNIQUE REFERENCES journal_transactions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reversal_request_key uuid,
  reversed_by uuid REFERENCES auth_users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reversal_reason varchar(500),
  reversal_journal_id uuid UNIQUE REFERENCES journal_transactions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reversed_at timestamptz(3),
  CONSTRAINT manual_arbitration_fee_independent_reversal CHECK (
    num_nonnulls(reversal_request_key, reversed_by, reversal_reason, reversal_journal_id, reversed_at) = 0 OR
    (num_nonnulls(reversal_request_key, reversed_by, reversal_reason, reversal_journal_id, reversed_at) = 5 AND
      reversed_by <> actor_id AND reversal_journal_id <> journal_id AND reversed_at >= created_at)
  )
);

CREATE FUNCTION check_manual_arbitration_fee_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (
    OLD.reversal_journal_id IS NOT NULL OR
    (NEW.arbitration_id, NEW.amount_minor, NEW.request_key, NEW.actor_id, NEW.reason, NEW.journal_id, NEW.created_at)
      IS DISTINCT FROM
    (OLD.arbitration_id, OLD.amount_minor, OLD.request_key, OLD.actor_id, OLD.reason, OLD.journal_id, OLD.created_at)
  ) THEN
    RAISE EXCEPTION 'Manual arbitration fee evidence and reversals are immutable' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM arbitration_decisions a
    JOIN journal_transactions j ON j.id = NEW.journal_id
    WHERE a.id = NEW.arbitration_id AND a.payout_minor = 0 AND a.fee_minor = NEW.amount_minor
      AND a.decided_by <> NEW.actor_id AND j.source = 'arbitration.sandbox.manual.fee.settle'
      AND j.reference = a.id::text AND j.posted_at IS NOT NULL AND j.currency = 'LKR' AND j.purpose = 'service'
  ) OR NEW.reversal_journal_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM journal_transactions j WHERE j.id = NEW.reversal_journal_id
      AND j.source = 'arbitration.sandbox.manual.fee.reversal' AND j.reference = NEW.arbitration_id::text
      AND j.posted_at IS NOT NULL AND j.currency = 'LKR' AND j.purpose = 'service'
  ) THEN
    RAISE EXCEPTION 'Manual arbitration fee requires matching journal evidence' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_manual_arbitration_fee_settlement
BEFORE INSERT OR UPDATE ON manual_arbitration_fee_settlements
FOR EACH ROW EXECUTE FUNCTION check_manual_arbitration_fee_settlement();

COMMIT;
