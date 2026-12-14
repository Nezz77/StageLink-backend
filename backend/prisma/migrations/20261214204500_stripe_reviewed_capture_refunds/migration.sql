CREATE TABLE "stripe_reviewed_capture_refunds" (
  "id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "capture_id" UUID NOT NULL,
  "journal_id" UUID NOT NULL,
  "provider_refund_id" VARCHAR(150) NOT NULL,
  "provider_payment_intent_id" VARCHAR(150) NOT NULL,
  "provider_charge_id" VARCHAR(150) NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "charge_currency" VARCHAR(3) NOT NULL,
  "charge_amount_minor" INTEGER NOT NULL,
  "reason" VARCHAR(500) NOT NULL,
  "observed_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "stripe_reviewed_capture_refunds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stripe_reviewed_capture_refunds_amounts_check" CHECK (
    "amount_minor" > 0 AND "charge_amount_minor" > 0 AND "charge_currency" ~ '^[A-Z]{3}$'
    AND ("charge_currency" <> 'LKR' OR "charge_amount_minor" = "amount_minor")
  ),
  CONSTRAINT "stripe_reviewed_capture_refunds_distinct_journals_check" CHECK ("capture_id" <> "journal_id"),
  CONSTRAINT "stripe_reviewed_capture_refunds_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "payment_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "stripe_reviewed_capture_refunds_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "auth_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "stripe_reviewed_capture_refunds_capture_id_fkey" FOREIGN KEY ("capture_id") REFERENCES "journal_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "stripe_reviewed_capture_refunds_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "journal_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "stripe_reviewed_capture_refunds_order_id_key" ON "stripe_reviewed_capture_refunds"("order_id");
CREATE UNIQUE INDEX "stripe_reviewed_capture_refunds_capture_id_key" ON "stripe_reviewed_capture_refunds"("capture_id");
CREATE UNIQUE INDEX "stripe_reviewed_capture_refunds_journal_id_key" ON "stripe_reviewed_capture_refunds"("journal_id");
CREATE UNIQUE INDEX "stripe_reviewed_capture_refunds_provider_refund_id_key" ON "stripe_reviewed_capture_refunds"("provider_refund_id");
