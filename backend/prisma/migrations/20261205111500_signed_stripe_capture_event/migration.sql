ALTER TABLE "stripe_events"
  ADD COLUMN "capture_journal_id" UUID,
  ADD CONSTRAINT "stripe_events_capture_journal_id_fkey"
    FOREIGN KEY ("capture_journal_id") REFERENCES "journal_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "stripe_events_capture_event_check"
    CHECK ("capture_journal_id" IS NULL OR "event_type" IN ('checkout.session.completed', 'checkout.session.async_payment_succeeded'));

CREATE UNIQUE INDEX "stripe_events_capture_journal_id_key" ON "stripe_events"("capture_journal_id");
