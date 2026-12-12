ALTER TABLE "stripe_attempts"
  ADD COLUMN "charge_currency" VARCHAR(3) NOT NULL DEFAULT 'LKR',
  ADD COLUMN "charge_amount_minor" INTEGER,
  ADD COLUMN "currency_rate_updated_at" TIMESTAMPTZ(3),
  ADD CONSTRAINT "stripe_attempts_charge_currency_check" CHECK (
    ("charge_currency" = 'LKR' AND "charge_amount_minor" IS NULL AND "currency_rate_updated_at" IS NULL)
    OR ("charge_currency" IN ('SGD', 'USD') AND "charge_amount_minor" IS NOT NULL
      AND "charge_amount_minor" >= 100 AND "currency_rate_updated_at" IS NOT NULL)
  );

ALTER TABLE "stripe_refund_executions"
  ADD COLUMN "provider_currency" VARCHAR(3) NOT NULL DEFAULT 'LKR',
  ADD COLUMN "provider_amount_minor" INTEGER,
  ADD CONSTRAINT "stripe_refunds_provider_currency_check" CHECK (
    ("provider_currency" = 'LKR' AND "provider_amount_minor" IS NULL)
    OR ("provider_currency" IN ('SGD', 'USD') AND "provider_amount_minor" IS NOT NULL AND "provider_amount_minor" > 0)
  );

CREATE INDEX "stripe_refund_executions_order_id_status_idx" ON "stripe_refund_executions" ("order_id", "status");
