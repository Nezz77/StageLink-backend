# Payment configuration capabilities

Authenticated clients can read `GET /api/v1/payments/capabilities` before presenting payment choices. The response uses `Cache-Control: no-store` and a PostgreSQL `checkedAt` timestamp. It contains no credentials, merchant identifiers, callback URLs or payment records. It makes no gateway requests.

Stripe is the primary local test provider. PayHere is available as a backup when its sandbox merchant settings are configured. An existing checkout attempt stays with its original gateway.

Each checkout gateway reports its configuration and whether this account meets the email verification and customer membership requirements. `unavailableReasons` distinguishes `GATEWAY_NOT_CONFIGURED`, `EMAIL_VERIFICATION_REQUIRED` and `CUSTOMER_MEMBERSHIP_REQUIRED`. Membership follows the existing payment-order rule: a customer role can coexist with another active role.

Stripe configuration requires the test secret key and webhook secret. PayHere configuration requires the sandbox merchant ID, secret and notification URL. These flags describe the server configuration. They do not establish merchant eligibility, LKR acceptance, account capabilities, booking ownership, an accepted quotation or a valid unpaid order. The checkout endpoints still enforce those requirements. Both `merchantEligibilityChecked` and `bookingEligibilityChecked` remain false.

Only an email-verified session currently acting as administrator receives `adminExecution`; other accounts receive null. It reports configured Stripe test refund and transfer execution, full PayHere sandbox refund execution, and manual sandbox payout reconciliation. Existing captures can be refunded with configured PayHere retrieval credentials even if checkout credentials have been removed. The execution routes enforce authorization for each refund and payout.

The gateway partial-refund flag stays disabled. `payhereManualSandboxRefundReconciliationEnabled` identifies the sandbox workflow for recording and reviewing manual partial refunds. `manualSandboxPayoutReconciliationEnabled` also covers eligible PayHere rental deductions and arbitration awards. PayHere gateway payouts to StageLink providers, live manual bank payouts, production documents and live financial totals remain disabled. All advertised routes use test or sandbox balances. [Manual PayHere sandbox refunds](README.md#reconcile-a-manual-payhere-sandbox-refund) · [Manual PayHere sandbox provider settlement](README.md#reconcile-payhere-provider-allocations-in-sandbox).

For hosted merchant evidence, use the existing verified-administrator Stripe capability check and staging payment smoke workflow. Consult [Stripe key modes](https://docs.stripe.com/keys) and [PayHere sandbox testing](https://support.payhere.lk/sandbox-and-testing) when configuring test accounts. The connected payment drawer and sandbox checkout UI are available for review in [frontend PR #16](https://github.com/Nezz77/StageLink/pull/16) and [frontend PR #17](https://github.com/Nezz77/StageLink/pull/17), with Figma links in both.

Validation covers default configuration, independent account requirements, administrator visibility, disabled and revoked sessions, credential omission and historical full PayHere refund configuration. The HTTP test rejects external network requests and verifies that the payment order count does not change.

## Checkout options for an order

The booking customer can read `GET /api/v1/payment-orders/{id}/checkout-options` before showing checkout controls. The response identifies the selected gateway when an attempt already exists. For each gateway, it returns `available`, `attemptExpiresAt`, and `unavailableReasons`. Those reasons cover account and configuration requirements, booking or order ineligibility, a different gateway already selected, an expired attempt, and too little time to create a new Stripe session.

This read uses PostgreSQL time and does not start checkout, return a checkout URL, or contact a provider. The session creation endpoints recheck eligibility when the customer proceeds. Merchant and currency acceptance still require provider verification.

## Amounts due before an order exists

The booking customer can read `GET /api/v1/bookings/{id}/payment-order-options` for eligible purposes with a positive LKR amount and no existing order. The API uses the accepted agreement for the advance and refundable deposit and uses reported completion and a paid advance for the balance. The result is private and includes the time PostgreSQL checked eligibility.

When the customer selects a purpose, send only that purpose to `POST /api/v1/bookings/{id}/payment-orders`. The write checks current eligibility again, calculates the amount and returns the existing order if the same purpose was already prepared.
