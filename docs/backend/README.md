# StageLink backend

Submit backend changes on a separate branch and open a pull request into `main` in [Nezz77/StageLink-backend](https://github.com/Nezz77/StageLink-backend). The frontend repository is [Nezz77/StageLink](https://github.com/Nezz77/StageLink). See the [implementation plan](StageLink-Backend-Implementation-Plan.md), [completion checklist](StageLink-Completion-Backlog.md), [ticket acceptance criteria](backend-backlog.json), [UI coverage](UI-Backend-Coverage.csv), and [build history](PROGRESS.md).

## Verified build

**119 of 127 backend build checklist items are complete (93.7%)** as of 15 December 2026. The current Mac build passed 146 unit tests, 59 integration tests and 11 release checks. Signed-in Vercel matched the Mac build and denied the manual PayHere refund audit without a StageLink session. An isolated restore and rollback of an earlier build preserved signed synthetic capture records, both private receipts and the member campaign receipt. VoiceOver verified the spoken order of all 13 sandbox PDFs. [Current release verification](PROGRESS.md#15-december-refund-pdf-verification-for-rental-and-dispute-payouts) · [Restore and rollback evidence](PROGRESS.md#14-december-current-preview-release-and-restore-verification) · [Signed email evidence](PROGRESS.md#14-december-signed-reminder-and-campaign-release-evidence) · [Spoken PDF review](PROGRESS.md#14-december-reviewed-refund-migration-recovery) · [Completion checklist](StageLink-Completion-Backlog.md).

The 4 December local checks covered mail relay readiness, member email preferences, and administrator email and SMS campaigns. [Communication evidence](PROGRESS.md#4-december-communication-operations)

The 3 December checkpoint includes local verification for serial custody and inspections, deposit claims, administrator reconciliation, and private customer invoice and receipt PDFs. [Payment desk evidence](PROGRESS.md#3-december-payment-desk-integrations)

Artist gig packages and writing suggestions, provider calendars, and approved portfolio previews passed local verification using the existing backend. [Artist integration evidence](PROGRESS.md#3-december-artist-and-provider-integrations)

## Start locally

Use Node 24.22.1 and Docker. From the repository root:

```sh
node backend/scripts/setup-env.mjs
docker compose --env-file infra/.env -f infra/compose.backend.yml up --build -d --wait
```

Setup creates ignored configuration files with separate random signing, mail-encryption and payout-encryption keys. It fills missing settings and preserves valid existing keys and custom values. Do not copy an example over an existing `.env`. If setup reports mismatched existing keys, align the intended configuration explicitly; it does not rotate them silently. Database passwords in these defaults are for this loopback development stack only.

- API docs: [localhost:4000/api/docs](http://localhost:4000/api/docs).
- Local verification/recovery inbox: [127.0.0.1:8025](http://127.0.0.1:8025). Mailpit captures mail locally; it does not deliver to external inboxes.
- API health: [localhost:4000/api/v1/health/ready](http://localhost:4000/api/v1/health/ready).

Host ports bind loopback: API 4000, PostgreSQL 55432, Redis 56379, Mailpit 8025/1025, and S3Mock 59090. AI has no public port. Migrations must succeed before API/worker start. No accounts or business records are seeded automatically.

When connecting a separately running web client, set `WEB_ORIGIN` to its exact origin. Browser mutations enforce this origin. Credentialed responses expose only `Content-Disposition` and `X-Request-ID` in addition to the browser default headers, so the allowed client can read private download filenames and display server error references. This does not make download URLs public or permit other web origins. Verification and recovery messages are available in Mailpit.

Stop while retaining database/Redis volumes:

```sh
docker compose --env-file infra/.env -f infra/compose.backend.yml down
```

This is a local development configuration, not a production deployment.

## Host development

Use npm from the backend directory:

```sh
node backend/scripts/setup-env.mjs
docker compose --env-file infra/.env -f infra/compose.backend.yml up -d postgres redis mailpit storage
cd backend
npm ci
npm run db:generate
set -a
. ./.env
set +a
npm run db:migrate
npm run dev:api
# In another terminal with the same environment: npm run dev:worker
```

Docker reads `infra/.env`. Host processes use the explicitly loaded `backend/.env`. Use matching signing and encryption keys when switching between host and container processes.

## Validation

```sh
cd backend
npm run db:generate
npm run typecheck
npm test
npm run contracts
cd ..
sh backend/scripts/check-integration.sh
```

Integration uses a separate Compose project, the `stagelink_test` database, PostgreSQL on port 55433 and Redis on port 56380. Docker assigns loopback ports for the test Mailpit SMTP and inbox endpoints. The script reads those ports from the test container so it can run alongside the Mac preview and its own inbox. Tests reject non-test database names and remove only their own rows, jobs and Redis namespace. Coverage includes migrations, outages, worker restart, duplicate delivery, actual SMTP capture, single-use and expired account tokens, password replacement and session revocation.

The HTTP tests listen on a temporary loopback port.

Account email verification, email changes and password recovery use PostgreSQL time for code issuance, expiry and consumption. The mail worker uses that clock for leases, retry delays and delivery timestamps. Expired or exhausted mail jobs release their lease and discard their sealed payload.

The integration script and CI run a PostgreSQL backup and restore drill after the suites finish. The drill uses one exported snapshot for the archive and source row checks. It restores the archive in one transaction into a fresh database and compares table row counts and checksums, column definitions, ordered enum labels, sequence state, constraints, indexes, triggers and routines. It removes the temporary database and archive on exit. Repeat it from the repository root between migrations, preferably while sequence activity is idle.

```sh
docker compose -f infra/compose.test.yml exec -T postgres bash -s < backend/scripts/check-postgres-restore.sh
```

The drill covers PostgreSQL data and schema in the test environment. Hosted backup verification also needs an isolated restore of the hosted database, private media objects and access to the matching encryption keys. [PostgreSQL backup documentation](https://www.postgresql.org/docs/17/backup-dump.html)

### Check readiness after deployment or rollback

Run the check from the built backend release you expect to be serving. Set `STAGELINK_RELEASE_API_ORIGIN` and `STAGELINK_RELEASE_WORKER_ORIGIN` to the two service origins. Use the worker’s internal address. From the backend package, run `npm run --silent release:check`.

The check requires the API and worker to report PostgreSQL, Redis and private bucket access, the worker dispatcher to be active, and both schema versions to match the migration bundled with this build. The command requests a bucket check with `?verifyStorage=true` on the API and worker. Each service uses its configured storage credentials to run a read-only `HeadBucket` request. Routine health polling uses the original dependency checks. Use an authenticated document download to verify object access separately. [Amazon S3 HeadBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html) · [Cloudflare R2 S3 compatibility](https://developers.cloudflare.com/r2/api/s3/api/#implemented-bucket-level-operations). Both services must also report its build fingerprint, a SHA-256 digest of the Node backend source, migrations and dependency metadata. A different or missing fingerprint returns `build_mismatch` even when the database schema matches. After a rollback, run the check from the restored release against its API and worker. The check exits nonzero when either service fails and makes no changes to the database.

Set `STAGELINK_RELEASE_INGRESS_ORIGIN` to the direct public HTTPS gateway, such as the Mac preview relay. Set `STAGELINK_RELEASE_FRONTEND_ORIGIN` to the public frontend HTTPS origin when the frontend proxies `/api/v1` to the backend. Each configured origin must return the expected build and schema. Anonymous requests to administrator analytics, booking PDF downloads, manual payout audits, payment reconciliation, recovery history, capture receipt audits and member SMS campaign receipts must receive StageLink `401 UNAUTHORIZED` responses with `Cache-Control: private, no-store`. The document, audit and receipt requests use a fixed synthetic identifier. The internal readiness path `/health/ready` and both API documentation paths must also return HTTP 404 from the direct gateway. The checker sends no credentials and follows no redirects. Check the protected Vercel preview and booking journey in a signed-in browser.

On 13 December 2026, the enhanced check passed all nine configured checks against Mac build `9032b5e`. The private API, worker and FastAPI and the public relay reported readiness. The relay denied both anonymous requests and returned HTTP 404 for all three internal routes.

To include FastAPI, set `STAGELINK_RELEASE_AI_ORIGIN` to its private origin, for example `http://ai:8000` from the Compose network. The check accepts a healthy service with model features disabled. For a release that needs those features, set `STAGELINK_RELEASE_AI_CAPABILITIES` to `prompt-preview`, `listing-embeddings`, or both separated by a comma. Missing features cause a nonzero exit and are named in the report. The check reads FastAPI health without calling a model. Use `ai:smoke` separately to verify the configured provider and usage recording.

Generated contracts are `contracts/openapi.json` → `packages/contracts/src/api.d.ts`. Regenerate and commit both after endpoint changes; CI rejects drift. Never edit an applied migration.

The build embeds the latest bundled Prisma migration in the API and worker. Their readiness endpoints return 503 if PostgreSQL has a different latest completed migration or an unfinished migration entry. Rolled-back entries are ignored. The normal local API and worker start commands regenerate the expected version from the checkout.

The worker checks its bundled migration version before beginning a background scan or handling an outbox job. An unavailable database, a schema mismatch, or an unfinished migration defers work. Already queued jobs retry after a delay without using a delivery attempt and resume once the matching schema is available. Stop the deployed workers before applying or restoring migrations so work already in flight can finish.

The internal FastAPI service provides health checks, opt-in prompt previews, artist bio and gig draft generation, and public gig embeddings. Run its tests under `backend/ai` with Python 3.12 and uv 0.11.29 using `uv sync --frozen`, then `uv run --frozen pytest -q`. Provider calls require explicit configuration. See [prompt model previews](#prompt-model-previews) and [semantic recommendations](#semantic-recommendations).

### Local recovery rehearsal

On 1 December 2026, the API and worker ran the preview build at `a177d6b`, upgraded to the equipment lookup candidate at `6d2229c`, and rolled back to the preview build. The rehearsal used an isolated Docker network and a fresh PostgreSQL database. Both builds expected migration `20261129020000_event_brief_matching_radius`. The release readiness command confirmed both services reported the correct fingerprint at every step.

A synthetic customer signed in on the preview build. The candidate accepted the existing session, saved a profile edit, and processed an uploaded private image. The restored preview build read the edit and served the same image with that session. A second rehearsal archived a stopped local S3Mock volume and restored it into a fresh scratch volume. The restored original upload and processed image matched their pre-backup SHA-256 checksums.

The test used local storage, synthetic data and the same keys throughout. It covered rollback between builds with a shared migration version. The test containers, volumes and archive were removed after validation.

A separate rehearsal upgraded `bae02d5` to `e5b8af5` across migration `20261129020000_event_brief_matching_radius`. The old API and worker returned 503 from readiness on the migrated database, and the old worker left a pending outbox event unprocessed. The new build passed readiness, processed the event, and read and wrote event briefs, including the new matching radius.

Restoring the pre-upgrade archive to a fresh test database with fresh Redis brought the old API and worker back to readiness with the expected build fingerprint. The restored API accepted the original test session and updated the original event brief. The restored worker processed the pending event once in the restored database. A brief created after the archive was absent as expected. The rehearsal used synthetic data. In a hosted recovery, reconcile provider activity since the backup before resuming external delivery because a restored queue can contain work that already ran. Production storage, key recovery and that reconciliation remain open.

### Local catalog load and booking contention

On 1 December 2026, build `a90bd85` ran two API replicas against isolated PostgreSQL and Redis containers. The catalog contained 48 synthetic equipment listings under a storefront approved through the normal API. Both replicas served 160 browse, search and category-filter requests at eight concurrent requests. All returned HTTP 200. Median response time was 5.2 ms, p95 was 10.5 ms, and the slowest response took 18.0 ms.

Twelve customer sessions attempted to hold the same last equipment unit at once. One request returned HTTP 200 and the other eleven returned HTTP 409 with `RESERVATION_UNAVAILABLE`. Retrying the successful request on the other replica returned the same booking. PostgreSQL held one reservation, and the availability route reported one reserved unit and zero available units.

These timings cover direct requests on a private Docker network with synthetic data. The run establishes local behavior for that workload. Hosted capacity and latency still need verification. The scratch containers, database volume and network were removed after the run.

## Controlled administrator creation

There is no public administrator signup or default password. With database configuration loaded, an operator can create a new administrator using the compiled CLI. Pipe a 12–128 character password from a protected source, such as an approved password manager's stdout, into:

```sh
npm run --silent admin:create -- --email administrator@example.com --name 'StageLink Administrator'
```

The command refuses terminal password input and refuses to overwrite any account. It prints only the new user ID. Replace the example address with the intended administrator. Setup/tests create no real administrator. Provider approval and admin-management screens remain separate backlog work.

## Profiles and onboarding

Authenticated clients use the `/api/v1/me` routes to manage profile data, submit artist or renter applications, and manage payout destinations. The administrator routes accept and reject submissions. Public snapshots omit contact details and exact coordinates. See [ADR 003](ADR-003-profiles.md) for authorization and versioning.

## Persistent media (P04)

Authenticated media routes provide uploads and private asset access. The worker validates uploads and builds derivatives. Portfolio items require administrator review and an approved provider profile before public access.

The local Compose stack includes persistent S3Mock on loopback port 59090 (test: 59091). Host configuration uses `MEDIA_DRIVER=local-s3`, `S3_BUCKET=stagelink-media`, `S3_REGION=us-east-1` and `S3_ENDPOINT=http://127.0.0.1:59090`. Production must use `MEDIA_DRIVER=aws`, the intended private bucket/region and the AWS credential chain; do not use the emulator for real hosted evidence. Live AWS has not been configured/tested. Host workers and tests use FFmpeg/FFprobe and Poppler’s `pdfinfo` and `pdftoppm`. Linux workers also use `prlimit` for PDF processing bounds. The backend image and CI include those dependencies.

Images: JPEG/PNG/WebP ≤8 MiB and 16 MP. Artist audio: MP3/WAV ≤20 MiB. Artist video: MP4/WebM ≤40 MiB. Audio/video ≤10 minutes, with actual previews up to 30 seconds. The verification upload purpose also accepts private PDFs up to 5 MiB and eight pages. SVG, archives and executables are rejected. See [ADR 004](ADR-004-media.md) for processing, retention, capability and future business-reference boundaries.

## PayHere sandbox backup

Stripe test Checkout is the primary local payment route. Configure PayHere when its sandbox merchant credentials and callback are available. The gateway stays fixed once an order has a checkout attempt. Start with an eligible unpaid order when testing the backup.

Set `PAYHERE_SANDBOX_MERCHANT_ID`, `PAYHERE_SANDBOX_MERCHANT_SECRET`, and `PAYHERE_SANDBOX_NOTIFY_URL` together. Use the sandbox merchant details and a publicly reachable HTTPS endpoint at `/api/v1/payments/webhooks/payhere`. With all three settings empty, checkout is disabled.

The booking customer creates an advance or deposit order and requests a hosted checkout session. Submit the returned fields to its sandbox action URL. After returning, fetch the payment order to see the state recorded from the verified callback. PostgreSQL time governs order and checkout deadlines. A successful PayHere callback processed after expiry records the funds for review. Expired or ambiguous outcomes require reconciliation before a new attempt. Balance collection opens after the provider reports completion. See the [PayHere Checkout API](https://support.payhere.lk/api-%26-mobile-sdk/checkout-api).

## Stripe test Checkout

Set `STRIPE_TEST_SECRET_KEY` and `STRIPE_TEST_WEBHOOK_SECRET` together to enable Stripe test Checkout. Configure the test webhook endpoint at `/api/v1/payments/webhooks/stripe` for `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, and `checkout.session.async_payment_failed`. Enable `transfer.created` and `transfer.reversed` from the platform account on the same endpoint to reconcile Stripe test payout transfers. Use a public HTTPS endpoint for delivery from Stripe. See [Stripe webhooks](https://docs.stripe.com/webhooks).

The booking customer sends `{}` to `POST /api/v1/payment-orders/:id/sessions/stripe` for an eligible advance, deposit or balance order and opens the returned URL. Advance and deposit sessions require more than 30 minutes before the booking starts. StageLink uses PostgreSQL time to check eligibility before and after the Stripe request. Fetch the payment order after returning for the state recorded by the webhook. Each order stays with the first gateway selected. Expired or ambiguous attempts require reconciliation before replacement. Test account LKR support, actual webhook delivery and Connect settlement still need verification. [Stripe Checkout Session creation](https://docs.stripe.com/api/checkout/sessions/create)

Set `STRIPE_TEST_FOREIGN_CURRENCIES=true` on the test API to offer LKR, SGD and USD for eligible Stripe payments. The booking customer calls `GET /api/v1/payment-orders/:id/stripe-currency-options` and confirms one of the exact `{currency, amountMinor}` choices in the checkout request. A changed choice returns HTTP 409 and requires a refreshed quote. An existing attempt returns its saved amount and currency, so a retry uses the original Stripe request. The free daily rate feed requires attribution. If no usable rate is available, a new checkout offers LKR. [ExchangeRate-API open access](https://www.exchangerate-api.com/docs/free)

Booking agreements, StageLink PDFs and journal entries are denominated in LKR. Stripe receives and verifies the saved charge amount and currency. A confirmed refund uses the original charge currency and the proportional share of the saved charge, with cumulative rounding for partial refunds. Stripe payout submission still requires a supported LKR destination and sufficient LKR Stripe balance. Disable the flag to stop offering new foreign-currency checkouts while keeping the updated API running to verify existing attempts and refunds. [Stripe presentment and settlement](https://docs.stripe.com/currencies)

## Sandbox payment reconciliation

A verified administrator can call `GET /api/v1/admin/payment-orders/:id/reconciliation` to compare the current StageLink capture record with gateway evidence. The response reports the gateway status, whether the evidence agrees and how the capture was recorded. `signed_callback` identifies a verified callback linked to the posted journal. `audited_recovery` identifies an administrator recovery, including when the provider sends its callback later. `unverified` covers a journal without a provable origin, including Stripe captures recorded before the event link was added. Historical captures and receipts retain their financial records. A provider-confirmed capture agrees with a Paid order when it has the exact booking credit. The release smoke check also requires a signed callback linked to that credit. Review-held captures, mismatched amounts, and duplicate or reversed PayHere payments need review.

Stripe uses the existing test key to retrieve the stored Checkout Session and verify the underlying charge. For a posted capture, it compares the provider's refunded amount in the charge currency with posted StageLink refunds. A dispute flagged by Stripe or an unmatched refund needs review. Unavailable charge details make the check inconclusive. PayHere requires `PAYHERE_SANDBOX_RETRIEVAL_APP_ID` and `PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET` from the sandbox Merchant API settings. StageLink uses those credentials for a short-lived sandbox token. If PayHere returns an HTTP 401 with an invalid-token response, StageLink renews the token and retries the read-only lookup once. Domain denial stays inconclusive. A refund submission with an invalid-token response remains uncertain and requires reconciliation. A missing PayHere retrieval result is inconclusive. [Stripe Checkout Session retrieval](https://docs.stripe.com/api/checkout/sessions/retrieve) · [Stripe Charge object](https://docs.stripe.com/api/charges/object) · [PayHere Retrieval API](https://support.payhere.lk/api-%26-mobile-sdk/retrieval-api).

Checkout reconciliation and recovery use PostgreSQL time for the report and the recorded provider observation. A recovered capture receipt uses that same observation time.

For a confirmed missing capture, a verified administrator submits `{requestKey, expectedOutcome: "captured", reason}` to `POST /api/v1/admin/payment-orders/:id/reconciliation/recover` with the standard origin and CSRF headers. StageLink retrieves fresh gateway evidence and checks the amount, currency and attempt reference. A Stripe recovery also requires a matched charge without any refund or dispute flagged by the provider. StageLink records a confirmed capture in the sandbox review balance with the administrator, evidence time, reason and journal transaction. Verified Stripe expiration also supports `expectedOutcome: "expired"` for a pending order. Repeat the original request key to retrieve the saved action. Review recorded actions using `GET /api/v1/admin/payment-orders/:id/reconciliation/recoveries`. The reconciliation response sets `recoveryCaptureVerified` when the recovered capture is still in review and fresh provider evidence confirms the same journal-linked payment without a refund or dispute. Inconclusive, duplicate, mismatched and reversed evidence requires manual review.

From `backend/`, build the backend and run `npm run --silent payments:preflight -- --checkout-only` with the local API environment. The default checks Stripe test Checkout and its webhook settings. Use `--gateway=payhere` or `--gateway=both` to check the backup. For a receipt or reconciliation rehearsal, omit `--checkout-only` to also check the issuer and any selected PayHere retrieval settings. Use `--require-refund` for a refund rehearsal. The command exits nonzero for missing required settings and makes no provider requests. Merchant eligibility and transaction evidence are verified separately.

After preparing test transactions, run `npm run --silent payments:smoke` with a verified staging administrator's access token piped through stdin. Supply these environment variables before running the command.

| Setting | Value |
| --- | --- |
| `STAGELINK_SMOKE_ORIGIN` | HTTPS origin of the staging API, such as `https://staging-api.example.com` |
| `STAGELINK_SMOKE_GATEWAY` | `both` (default), `stripe` or `payhere` |
| `STAGELINK_SMOKE_STRIPE_ORDER_ID` | ID of a paid Stripe test order captured through a signed callback on the updated backend |
| `STAGELINK_SMOKE_PAYHERE_ORDER_ID` | ID of a paid PayHere sandbox order captured through a signed callback |
| `STAGELINK_SMOKE_STRIPE_ACCOUNT_ID` | Stripe test connected account ID, required for `both` and optional for `stripe` |
| `STAGELINK_SMOKE_RECOVERY_ORDER_ID` | Optional single sandbox recovery order ID for a targeted check |
| `STAGELINK_SMOKE_STRIPE_RECOVERY_ORDER_ID` | ID of a Stripe test order with an audited capture recovery |
| `STAGELINK_SMOKE_PAYHERE_RECOVERY_ORDER_ID` | ID of a PayHere sandbox order with an audited capture recovery |
| `STAGELINK_SMOKE_REQUIRE_GATEWAY_RECOVERIES` | Set to `true` to require a recovery order for each selected gateway |
| `STAGELINK_SMOKE_REQUIRE_CAPTURE_RECEIPTS` | Set to `true` to require verified private receipts for the selected captures, recoveries and settled refunds |
| `STAGELINK_SMOKE_PAYHERE_REFUND_EXECUTION_ID` | Optional ID of a PayHere sandbox full refund execution with a recorded recovery |
| `STAGELINK_SMOKE_PAYHERE_REFUND_AMOUNT_MINOR` | Expected positive integer refund amount in minor LKR units, required with the refund execution ID |
| `STAGELINK_SMOKE_STRIPE_SETTLED_REFUND_ID` / `STAGELINK_SMOKE_STRIPE_SETTLED_REFUND_AMOUNT_MINOR` | Optional Stripe test refund execution ID and expected amount in minor LKR units |
| `STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_ORDER_ID` / `STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_AMOUNT_MINOR` | Optional distinct Stripe test order held for review and its expected refund in minor LKR units |
| `STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_CHARGE_CURRENCY` / `STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_CHARGE_AMOUNT_MINOR` | Original Stripe payment currency and expected full refunded amount in its minor units, required with the review refund order |
| `STAGELINK_SMOKE_PAYHERE_SETTLED_REFUND_ID` / `STAGELINK_SMOKE_PAYHERE_SETTLED_REFUND_AMOUNT_MINOR` | Optional PayHere sandbox full refund execution ID and expected amount in minor LKR units |
| `STAGELINK_SMOKE_STRIPE_PAYOUT_ORDER_ID` | Optional StageLink payout order ID with a recorded Stripe test bank settlement |
| `STAGELINK_SMOKE_STRIPE_BANK_PAYOUT_ID` | Stripe bank payout ID beginning with `po_`, required with the StageLink payout order ID |

The command reads API readiness and requires a signed callback with a matching posted journal and fresh provider evidence for each checkout fixture. Use `stripe` or `payhere` with that provider's paid order when setting up the sandboxes separately. Stripe checkout can be checked before Connect onboarding. Supply a connected account ID to also check Stripe LKR and Connect capabilities. The combined mode requires that evidence and both orders, including a Stripe charge that the provider currently confirms was captured in LKR. Use the Stripe-only check for an SGD or USD checkout.

Connect checks report the aggregate LKR balance and the LKR card balance as separate booleans. For a new transfer, the checker requires a positive available LKR card balance, an automatic payout schedule, and the connected account's default LKR bank account eligible for standard payouts. The transfer endpoint checks whether the balance covers the actual provider payout. A historical settlement can verify after funds or bank details change. When a connected account ID is supplied, the historical payout must belong to that account. [Stripe Balance API](https://docs.stripe.com/api/balance/balance_object) · [Stripe connected account payouts](https://docs.stripe.com/connect/manage-connected-account-payouts).

For P11 release evidence, select `both`, set `STAGELINK_SMOKE_REQUIRE_GATEWAY_RECOVERIES=true`, and provide both gateway-specific recovery IDs. Use a different order for each of the two signed captures and two recoveries. Each recovery must have a posted journal in its history and current gateway evidence confirming the same captured payment in review. Use the single recovery setting by itself for a targeted check.

For a rehearsal that includes document issuance, set `STAGELINK_SMOKE_REQUIRE_CAPTURE_RECEIPTS=true`. Each receipt must trace to the requested order and gateway and to the appropriate signed callback or audited recovery. The audit also requires a saved issuer and a stored PDF matching its recorded fingerprint.

The optional PayHere refund recovery fixture requires the recovery audit to match the expected execution and amount. The audit must verify the original reservation, refund journal and linked receipt, and PayHere must currently report the exact card payment as refunded. The Stripe bank payout fixture compares fresh paid payout evidence with the same connected account, transfer and balance transaction in StageLink. It also requires an audit that confirms the original reserve, provider transfer, bank and fee postings, and linked settlement statement. A missing, inconsistent or reversed record needs review. Prepare the sandbox transactions and recoveries in staging before running these checks. The command makes GET requests only and reports sanitized results without credentials, IDs, amounts or response bodies. Any requested check that fails or needs review produces a nonzero exit status.

For settled refund fixtures, the command calls `GET /api/v1/admin/refund-executions/:gateway/:id/audit`. The audit requires a matching capture, original reservation, settlement posting and customer receipt snapshot. It checks the receipt's booking, order, execution, amount, refund context, journal and issuer from the original capture. A foreign-currency Stripe refund must include the exact saved provider currency and amount. The response reports `receiptPdfIntegrity` for the private PDF. When `STAGELINK_SMOKE_REQUIRE_CAPTURE_RECEIPTS=true`, the release check requires `verified` for each selected refund, including the PayHere recovery fixture. Older receipts with missing fingerprints need separate review for payment sign-off.

For Stripe, the original Checkout Session must still resolve to the saved PaymentIntent. Its captured charge must be undisputed, and its total refunded amount must agree with StageLink's posted refunds in the charge currency. The individual refund also has to match. PayHere must still report the matching full payment as refunded, including when its response was recovered through an audited action. Use a separate checkout fixture that remains captured for the checkout check. [Stripe Checkout Session](https://docs.stripe.com/api/checkout/sessions/object) · [Stripe refund retrieval](https://docs.stripe.com/api/refunds/retrieve).


## Date-specific equipment availability

Use `GET /api/v1/listings/:id/availability` with the published listing version, date range, requested quantity and rate unit. For standalone equipment with a bookable calendar window, the response includes `stock.totalUnits`, `stock.reservedUnits` and `stock.availableUnits`. The published limit caps the stock. For serialized equipment, the stock also accounts for registered units and their current condition. A unit already dispatched or awaiting inspection counts once toward the overlapping reservation that assigned it. It stays unavailable for another booking until it clears inspection. Reserved stock includes equipment demand from bundles. Availability compares the requested quantity against remaining stock across the entire interval.

Calendar closures and other listing types return the existing `available` flag. Refresh the counts when the date range changes. The booking request still checks capacity inside the provider lock.

## Booking completion

Booking hold creation, renewal, and expiry use the PostgreSQL clock. Booking and quotation status use that same clock. Writes sample it after acquiring the booking participants' locks so the timestamp reflects any wait for another request.

Adding a provider blackout through `POST /api/v1/me/availability/blocks` returns `409 BLACKOUT_BOOKING_CONFLICT` when the selected time overlaps an agreed booking or an accepted request with an active hold. A blackout and a booking decision use the same provider lock. An expired negotiation hold leaves the interval eligible for blocking. A blackout can begin exactly when a booking ends. Blackout reasons appear only in the provider's private calendar.

Booking participants can read `GET /api/v1/bookings/:id/journey`. The provider submits `{"confirmed":true}` to the booking's `check-ins` route during its scheduled window and to its `completion` route after the scheduled and approved overtime end. Both require a paid advance. PostgreSQL time determines the booking window, the overtime cutoff and the recorded decision times. A check-in records the provider's manual confirmation. Either gig participant can propose overtime after check-in, and the other participant must resolve the proposal before completion.

After the completion report, the customer can open a balance payment order for the original price plus approved overtime less the paid advance. A separate admin verification records the reviewer, time and reason. Completion and verification leave settlement to the payout workflow.

## Cancellations and refund review

The customer can cancel an unpaid upcoming booking using `POST /api/v1/bookings/:id/cancellations` or request a refund review for captured funds using `POST /api/v1/bookings/:id/refund-requests`. Both take a reason and use PostgreSQL time to check that the booking has yet to start. Administrators review pending requests at `GET /api/v1/admin/refund-requests` and submit a decision and reason to `POST /api/v1/admin/refund-requests/:id/decisions`. The request and approval check each payment against its posted capture for the same gateway reference, amount, currency and booking account. Approval reserves sandbox funds by payment and remains pending gateway execution. A gateway-confirmed refund is required to close a paid booking through this flow.

Before executing or auditing a refund, StageLink matches the reserved credit and verifies that the same booking funded it. For rental deposit claims and arbitration decisions, the debit must equal the full amount allocated by the decision. The server also checks that debit before using the reserve for a provider deduction or new arbitration fee settlement.

## Stripe test refund execution

For a Stripe test payment held for review, an independent verified administrator with a recent sign-in can reconcile an already completed full refund. Send `{refundId, reason}` to `POST /api/v1/admin/payment-orders/:id/reconciliation/stripe-review-refund` with the standard origin and CSRF headers. StageLink verifies the signed or recovered capture and retrieves the Checkout Session, underlying charge and refund from Stripe. The refund must be successful and match the same charge, original currency and full amount. The endpoint records a single ledger settlement from the original review balance and queues a private refund receipt for the customer. Repeating the exact request returns the original record. `GET` on the same path reads that record. The route uses Stripe test data and only reads the provider. [Stripe refund retrieval](https://docs.stripe.com/api/refunds/retrieve).

The ordinary administrator reconciliation read returns `reviewRefund` when a refund has been recorded for a capture held in review. It reports `consistent` only if the current Stripe refund matches the recorded charge and the exact settlement ledger. A discrepancy leaves the assessment in review. The payment order retains its original `review` status for booking and payout eligibility.

The verified administrator route `GET /api/v1/admin/payment-orders/:id/reconciliation/stripe-review-refund/receipt-audit` checks the linked receipt against the refund ledger, the original held capture and its issuer snapshot. It checks the stored private PDF against its saved size and SHA-256. For the optional review refund fixture, `payments:smoke` requires the same refund ID in the current Stripe reconciliation and the PDF audit, both expected currency amounts, and verified PDF integrity. The command reads the recorded settlement and leaves its state intact.

Enable `STRIPE_TEST_REFUND_EXECUTION=true` with the Stripe test settings. The feature is off by default. A verified administrator with a recent sign-in can send `{}` to `POST /api/v1/admin/refund-requests/:id/items/:orderId/stripe-execution` with the standard origin and CSRF headers. StageLink uses the approved LKR amount from the reservation and the PaymentIntent from the matching paid test Checkout Session. For a foreign-currency charge, Stripe receives the matching share in the charge currency. StageLink posts a settlement only after Stripe confirms the exact refund. The existing refund view includes the last Stripe execution status for each item.

Before sending a new refund, StageLink checks that the exact Stripe charge is undisputed and that its refunded amount matches StageLink's posted refunds in the charge currency. A mismatch, insufficient remaining charge balance, or another pending execution on the same order blocks submission. A retry can still recover the same refund from Stripe. If Stripe has no matching refund, the retry checks the charge balance again before sending. [Stripe charge and refunded amount](https://docs.stripe.com/api/charges/object).

Use `GET` on the execution path to read local state. Repeat the `POST` to reconcile a pending or uncertain execution by Stripe refund ID or metadata. StageLink reuses the original execution reference. It checks the 30-second submission lease and the 23-hour replay window with PostgreSQL time immediately before sending a refund. After the replay window closes, older attempts can still reconcile from provider evidence. Uncertain and terminal failed executions keep the reservation for review. [Stripe refund API](https://docs.stripe.com/api/refunds/create) · [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)

For a resolved rental damage claim with a captured Stripe test deposit, use `POST /api/v1/admin/damage-claims/:id/stripe-refund` with the same `{}` body and administrator checks. StageLink submits the approved customer amount, including a partial refund when the claim includes a deduction. A confirmed refund settles the customer's reserve. Any provider deduction stays reserved. Use `GET` on the same path to check execution, and repeat `POST` to reconcile a pending or uncertain refund. Booking participants can read the recorded `stripeRefundState` at `GET /api/v1/bookings/:id/damage-claim`.

## PayHere sandbox refund execution

Enable `PAYHERE_SANDBOX_REFUND_EXECUTION=true` with the sandbox Merchant API credentials. A verified administrator with a recent sign-in sends `{}` to `POST /api/v1/admin/refund-requests/:id/items/:orderId/payhere-execution` with the standard origin and CSRF headers. StageLink ties the reserved amount to one captured PayHere card payment with fresh retrieval evidence and submits a full refund. A non-card or missing payment method leaves the reservation for review. Successful submission records the provider refund number and leaves the reservation pending. Repeat the `POST` to reconcile it. Fresh retrieval must confirm that the same card payment was refunded before the original reservation can be settled. Use `GET` on the same path to read local execution status.

A lost or ambiguous submission response retains the reservation for manual review. Repeating the request returns its saved state. [PayHere Refund API](https://support.payhere.lk/api-%26-mobile-sdk/refund-api) · [PayHere Retrieval API](https://support.payhere.lk/api-%26-mobile-sdk/retrieval-api)

To recover an `uncertain` full card refund after a lost response, an independent verified administrator with a recent sign-in sends `{requestKey, expectedUpdatedAt, reason}` to `POST /api/v1/admin/payhere-refund-executions/:id/recover` with the standard origin and CSRF headers. Use a UUID request key, the execution's current `updatedAt`, and a reason of 10–500 characters. The command retrieves fresh PayHere evidence and requires the exact captured card payment to be `REFUNDED`. It settles the original reservation once and records the reviewer, reason, payment evidence and journal. It makes no refund submission and leaves the missing provider refund number empty. A late submission response preserves the recovered settlement.

Use `GET /api/v1/admin/payhere-refund-executions/:id/recovery` to read the audit record. PostgreSQL time records refund updates, when StageLink observes authenticated PayHere evidence, and when the recovery is saved. Repeating the same recovery command returns that record. A changed command, stale execution, pending refund, chargeback or mismatched evidence cannot settle the funds. Recovery applies to approved cancellation items, resolved full rental deposit refunds and full arbitration allocations. Hosted verification and partial refund evidence remain pending.

PostgreSQL requires a matching recovery record when a successful execution has no provider refund number. The audit must match the execution, captured payment, amount and settlement journal. Removing or changing that evidence fails the transaction.

For a resolved rental deposit claim with a zero deduction, use `POST /api/v1/admin/damage-claims/:id/payhere-refund` with the same `{}` body and administrator checks. StageLink requires authenticated evidence of the matching LKR card payment. Once PayHere reports the payment as refunded, repeating the `POST` settles the customer reserve. Use `GET` on the same path to check execution. Booking participants can read `payHereRefundState` at `GET /api/v1/bookings/:id/damage-claim`.

PayHere documents manual bank refunds for partial amounts. StageLink offers sandbox recording and independent review for partial rental deposit and arbitration allocations. Enable `PAYHERE_SANDBOX_MANUAL_REFUND_RECONCILIATION=true` with the sandbox Merchant API retrieval credentials. The payment capability read reports this setting to verified administrators. [PayHere refund process](https://support.payhere.lk/refund-process).

### Reconcile a manual PayHere sandbox refund

A verified administrator with a recent sign-in can record a fictional transfer at `POST /api/v1/admin/payment-orders/:orderId/manual-payhere-refunds`. Send a UUID `requestKey`, the booking customer's `recipientId`, the exact approved `amountMinor`, and the transfer's opaque `transferReference`. Select `target: {kind: "deposit_claim", claimId}` or `target: {kind: "arbitration", arbitrationId}`. Use the normal origin and CSRF headers. Use fictional references for this configuration and keep banking details outside StageLink.

A second verified administrator with a recent sign-in posts `{evidenceId, decision, reason}` to the same path with `/review` appended. Use `flagged` to request corrected evidence or `confirmed` after independently checking the reference, recipient and amount. The confirmation retrieves the current PayHere sandbox capture before posting the matching reservation to the sandbox manual refund ledger and issuing a private receipt. This workflow records a transfer for reconciliation. PayHere and the banking network receive zero refund or transfer submissions from this route.

Use `GET /api/v1/admin/payment-orders/:orderId/manual-payhere-refunds/:evidenceId/audit` with a recently signed-in verified administrator to verify a recorded rental or arbitration refund. The audit checks the approved allocation, independent review, original reservation, exact debit and clearing credit, and whether the linked receipt preserves the issuer from the original capture. The response reports `receiptPdfIntegrity` separately from the ledger outcome after comparing the stored PDF with its saved size and SHA-256. The response omits bank references and review notes. Use independent bank evidence to verify a real transfer.

An identical repeated record or review returns the saved outcome. A flagged record stays in the audit history and allows a new evidence revision. Administrators with a recent sign-in can page through the history using the same `GET` route and its `beforeRevision` parameter. Booking participants receive only `manualPayHereRefundState`, with staff and transfer references hidden. A confirmed refund with a failed independence check appears as `review_required`. The same rule applies before a PayHere-funded rental deduction, arbitration payout or fee settlement can proceed. Production banking authorization and independently confirmed hosted receipts remain release gates.

### Collect PayHere partial-refund sandbox evidence

Create a dedicated test card capture in the PayHere sandbox. Set the sandbox Retrieval API credentials in `PAYHERE_SANDBOX_RETRIEVAL_APP_ID` and `PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET`. Set `STAGELINK_PROBE_PAYHERE_ORDER_ID` and `STAGELINK_PROBE_PAYHERE_PAYMENT_ID` from the test payment, and use `STAGELINK_PROBE_PAYHERE_CAPTURE_MINOR` and `STAGELINK_PROBE_PAYHERE_REFUND_MINOR` for the original and intended refund amounts in LKR minor units.

After building, run `npm run --silent payhere:partial-refund-probe` from `backend/` to record the initial payment state. Run it with `-- --submit` to send the exact partial amount. The command saves an exclusive local marker for that test payment before contacting the refund endpoint. It uses `~/.stagelink/payhere-sandbox-probes` by default or `STAGELINK_PROBE_STATE_DIR` if set. Keep that directory across runs, including container restarts. A repeat from the same directory returns `submissionBlocked: "previous_attempt"`, including after a timeout. Use a fresh sandbox capture for another submission.

Run without flags to observe the payment again with the same capture and refund amounts. The saved marker binds the original order, payment and amounts. If a submission response was recorded, the observation returns its status, refund number and requested amount. A different fixture fails the check. Existing markers that store only the request ID still block a second submission. An incomplete marker means the outcome must be reconciled with the merchant before any further action.

The observation reports payment-level status and the names of refund-related fields. Its `passed` result indicates a matching observation. The `exactPartialSettlementVerified` field stays false because the documented retrieval response does not identify the exact amount of a partial refund. For release sign-off, match the exact settled amount and refund number against the sandbox merchant record. [PayHere Retrieval API](https://support.payhere.lk/api-%26-mobile-sdk/retrieval-api) · [PayHere Refund API](https://support.payhere.lk/api-%26-mobile-sdk/refund-api).

## Payout reservations

Providers can read `GET /api/v1/me/earnings`. Administrators can read `GET /api/v1/admin/payments` and submit `{expectedRevision, held, reason}` to `POST /api/v1/admin/bookings/:id/holds`. Use hold revision `0` for a booking without a prior hold.

Verified administrators can read `GET /api/v1/admin/bookings/:id/payout-preparation` for the current hold, reservation, or eligible sandbox amounts. The response includes the approved destination revision and any eligibility blocker. A request for a booking the administrator participates in is denied. Both payout preparation and reservation check each service capture against its payment. An unmatched capture requires reconciliation. The preparation route also checks the available sandbox balance and uses private, uncached responses.

`POST /api/v1/admin/payouts` takes `{bookingId, destinationRevision}` and reserves the sandbox service funds once. It requires administrator-verified completion, paid service orders and the current approved destination. Send `expectedGrossMinor` and `expectedPlatformFeeMinor` together to bind the reservation to the amounts reviewed in the UI. The server rechecks them under the booking lock and returns `PAYOUT_AMOUNTS_CHANGED` if either differs. `GET /api/v1/payouts/:id` is scoped to the provider and administrators. A reservation status of `review_required` signals a hold, destination change or payment review. `stripeTransferStatus` reports the status of a connected-account transfer separately from reservation eligibility.

Before a new payout submission or settlement, StageLink verifies the original journal's payout credit and the corresponding debits. A service payout must debit the same booking's available service balance. A rental deduction must debit that claim's provider reserve. An arbitration payout must match the provider and fee debits to that decision's exact allocations. A funding mismatch leaves the balance reserved for review.

### Reconcile PayHere provider allocations in sandbox

With `MANUAL_SANDBOX_PAYOUT_RECONCILIATION=true`, the existing damage-claim and arbitration payout endpoints can reserve a PayHere-funded provider allocation. Each source needs an exact posted sandbox capture and settlement of its required customer refund. The refund must debit the customer reserve for that claim or decision and credit the correct clearing account for the approved amount. For a partial PayHere refund, use the independently reviewed manual refund record. A mixed arbitration also needs a matching completed Stripe test refund for each Stripe source with a customer allocation.

Use the same `manual-sandbox-settlement` record, review and reversal endpoints for the returned payout ID. The reservation retains the approved destination revision, provider net and platform fee. A second administrator's confirmation posts the provider and any fee amounts once. The existing private statement records the damage claim or arbitration decision, and a reversal restores the original sandbox reserve. A PayHere settlement to the merchant and a StageLink payout to the provider are separate transactions. [PayHere merchant settlement](https://support.payhere.lk/general-questions).

For a PayHere-funded arbitration with a platform fee and zero provider payout, a verified administrator with a recent sign-in can post `{requestKey, expectedFeeMinor, reason}` to `/api/v1/admin/arbitrations/:id/manual-sandbox-fee`. The operator must be different from the administrator who decided the arbitration. The endpoint checks the original fee reservation and each captured payment and customer refund. It credits only sandbox platform revenue. Use `GET` on the same route for the audit record. A different administrator can post `{requestKey, reason}` to `/reversals` under that route to restore the original fee reserve. Hosted transfer evidence, the authorized bank route and production fee reconciliation remain release requirements.

Use `GET /api/v1/admin/arbitrations/:id/manual-sandbox-fee/audit` with a verified administrator session to check a posted sandbox fee. The audit matches the original reserve and revenue entries, checks the current reserve balance and all confirmed refund sources, and detects a provider payout or a second fee settlement. The fee operator must be different from the administrator who decided the arbitration, and both the fee operator and any reversal operator must be outside the booking. A reversal passes when a different operator posts the offsetting entries and restores the full reserve. The report contains check results without provider references or personal details. Use it alongside independent evidence of the hosted refunds.

For a fee-only Stripe test arbitration, use `GET /api/v1/admin/arbitrations/:id/stripe-fee/audit` with a verified administrator session. It checks the recorded capture and refund evidence, the original fee journal, the current reserve and any compensating reversal. It also checks that the arbitration has zero provider payout and a single fee route. The report contains check results and makes no calls to Stripe. Pair it with the Stripe refund execution audit when verifying a hosted refund.

### Repair a stale payout destination

A verified administrator with a recent sign-in can use `POST /api/v1/admin/bookings/:id/payout-destination-repairs` with the standard origin and CSRF headers. Send `requestKey`, the payout's `expectedDestinationRevision`, the newer approved `destinationRevision`, and a review `reason`. StageLink requires verified completion, current provider identity approval, paid service orders, the full original reserve, and clearance of booking and payment holds. An existing Stripe attempt blocks repair until a retry is authorized after a confirmed rejection or full reversal.

The repair preserves the payout ID, reserved balance and fee amount. StageLink records both revisions and the approving administrator, then issues a new reservation statement alongside the original. Replay the same request key and input to get the saved decision. Review and link the newer Stripe test destination before submitting a transfer.

## Stripe test Connect capabilities

A verified administrator can read `GET /api/v1/admin/payments/stripe-capabilities` using the configured Stripe test key. It reports whether the platform country lists LKR for payments, the available aggregate LKR amount in `availableLkrMinor`, and the available card-funded amount in `availableLkrCardMinor`. With `connectedAccountId=acct_…`, it also reports the account controller relationship, transfer capability, payout status and the available country-spec evidence for LKR bank settlement and destinations. Missing evidence appears as `null`. The report is a read-only diagnostic. Hosted validation still needs a test platform, the actual connected account and a supported transfer route for the chosen payout. [Stripe Accounts](https://docs.stripe.com/api/accounts/retrieve) · [Country specs](https://docs.stripe.com/api/country_specs/retrieve) · [Connect transfers](https://docs.stripe.com/connect/separate-charges-and-transfers)

On 13 December 2026, read-only queries from the Mac release at `077b0d0` confirmed the configured Singapore test platform had no available LKR card funds and no connected accounts. Stripe also reported platform charges and payouts disabled. No transfer or payout was attempted.

## Stripe test payout destination links

A verified administrator can link a platform-controlled Stripe test account to a provider’s current approved payout destination revision. Use `POST /api/v1/admin/providers/:id/stripe-destination` with `requestKey`, `destinationRevision`, `expectedLinkId`, `accountId` and a review reason. Set `expectedLinkId` to `null` for the first link or to the current link ID for a replacement. The administrator signs in recently, verifies the provider-account match, and includes the standard origin and CSRF headers. Stripe account evidence confirms that the configured test platform controls the account. [Stripe account retrieval](https://docs.stripe.com/api/accounts/retrieve) · [Stripe test balance](https://docs.stripe.com/api/balance/balance_retrieve)

Use `GET` on the same path for the active link, its match to the current approved destination and the latest 20 historical changes. To revoke, send `{expectedLinkId, reason}` to `POST /api/v1/admin/providers/:id/stripe-destination/revoke`. Links record the platform, destination revision, reviewer and reason. A new payout destination revision requires a new link. Payout submission still requires a validated transfer route and current booking and provider eligibility.

## Stripe test payout transfers

`STRIPE_TEST_PAYOUT_TRANSFERS=true` enables submission with the Stripe test settings. The feature defaults off. A verified administrator with a recent sign-in sends `{}` to `POST /api/v1/admin/payouts/:id/stripe-transfer` with the standard origin and CSRF headers. StageLink rechecks booking completion, holds, current provider verification, the approved linked destination, the reservation and the paid Stripe test captures. The connected account must have an active transfer capability and the platform must have enough available LKR card balance.

New submissions, including retries, also require the linked account to have payouts enabled, an automatic payout schedule and a default LKR bank account eligible for standard payouts. StageLink checks the destination bank country against Stripe's currency rules and checks whether Stripe lists the destination country for cross-border transfers. If the route cannot be verified, StageLink leaves the money reserved and can still reconcile an existing attempt. [Stripe account settings](https://docs.stripe.com/api/accounts/object) · [Stripe country specifications](https://docs.stripe.com/api/country_specs/object) · [Stripe bank account attributes](https://docs.stripe.com/api/external_account_bank_accounts/object).

Use `GET` on the same path to read the latest created transfer attempt. Send `{reconcileOnly:true}` to check an unsettled or completed active attempt against Stripe without initiating a transfer. For the first attempt, a retry with `{}` first looks for the original transfer and reuses its idempotency key only while the 30-second submission lease and the 23-hour replay window are active. PostgreSQL measures both deadlines. After the replay window closes, StageLink can still reconcile the original transfer with Stripe. A confirmed transfer posts the provider's net amount once to Stripe transfer clearing. `transferred` means Stripe confirmed the movement to the connected account balance. [Stripe transfers](https://docs.stripe.com/api/transfers) · [Stripe idempotency](https://docs.stripe.com/api/idempotent_requests)

Reconciliation credits confirmed partial or full reversals back to the payout reserve. The API reports the cumulative posted amount in `reversedMinor`. Reconciliation posts only increases in that total and preserves the original transfer journal. A reversal keeps the payout in `review_required` and the returned funds and platform fee remain reserved. [Stripe transfer reversals](https://docs.stripe.com/api/transfer_reversals)

Signed platform `transfer.created` and `transfer.reversed` events reconcile existing attempts, including when a submission response was lost. StageLink matches the test transfer and retrieves it with the configured platform key before posting. Event IDs and the retrieved reversal totals are stored with the attempt. Duplicate deliveries share one receipt and stale totals leave later postings intact. Reconciliation remains available for existing attempts when submission is disabled. Hosted webhook delivery and the LKR route require a configured test platform. [Stripe transfer events](https://docs.stripe.com/api/events/types) · [Stripe webhook ordering](https://docs.stripe.com/webhooks#event-ordering)

A first Stripe submission that returns an authenticated `balance_insufficient` rejection with a Stripe request ID records `rejected` and preserves the full reserve. The administrator view includes the error code and request ID for review. Network errors, server errors, and rejection responses from retries of uncertain submissions keep the original attempt in reconciliation. [Stripe transfer creation](https://docs.stripe.com/api/transfers/create) · [Stripe error handling](https://docs.stripe.com/error-low-level)

An independent verified administrator can send `{transferId, reason}` to `POST /api/v1/admin/payouts/:id/stripe-transfer/retry-authorizations` after a confirmed rejection or full reversal with the original gross reserve intact. StageLink records the approval and retains the prior attempt and journals. Repeating the same approval returns the saved decision. Use `GET /api/v1/admin/payouts/:id/stripe-transfer/attempts` for the most recent 20 attempts and their retry approvals.

Use `GET /api/v1/admin/payouts/:id/stripe-transfer/attempts/:attemptId/investigation` as a verified administrator to review a specific attempt. One database snapshot shows the attempt status and lease, recorded journal ID, original gross reserve, current posted reserve, booking payout block, and the 20 most recently received signed Stripe events for that attempt. The reserve balance is a decimal string in minor LKR units and is null when the reservation account cannot be verified for the attempt. Historical attempts share the current payout reserve balance. `latestAttempt` identifies the attempt targeted by reconciliation.

For an uncertain latest attempt, check the investigation record before using the existing `{ "reconcileOnly": true }` transfer command. The investigation endpoint reads stored evidence and makes zero Stripe calls. An empty event list and intact reserve leave the Stripe outcome uncertain. A new attempt still requires a confirmed rejection or a reconciled full reversal and recorded retry approval.

To begin a new attempt, send `{retryOfTransferId}` to the transfer endpoint using the approved transfer's ID. Use the same body to retry an uncertain response for that new attempt. A new attempt uses a new Stripe idempotency key and rechecks the current destination, captures, holds and reserve. An empty body returns the latest state after retry approval. Partial reversals and unresolved submissions remain held for review. Hosted LKR verification and bank payout execution remain open.

#### Stripe test bank payout confirmation

A verified administrator can use `GET /api/v1/admin/payouts/:id/stripe-transfer/bank-payout?bankPayoutId=po_…` to check the latest recorded unreversed transfer against a specific automatic standard LKR bank payout. StageLink retrieves the transfer with the platform test key, then checks the payout and its balance transactions on the linked connected account. `included` means Stripe currently reports the payout as paid and lists the transfer's exact full LKR credit among its reconciled balance transactions. The response may identify one transfer within a larger payout batch. [Stripe connected-account requests](https://docs.stripe.com/connect/authentication) · [Stripe payout balance transactions](https://docs.stripe.com/api/balance_transactions/list)

Use `GET /api/v1/admin/payouts/:id/stripe-transfer/bank-settlements/:settlementId/audit` to verify the saved reserve, transfer, bank and fee postings, and settlement statement for that payout. A reversed settlement must have an exact compensating journal and a statement linked to the original transaction. The audit checks the local records in one snapshot. With `?verifyProvider=true` and a coherent historical reversal, it then reads Stripe test evidence for the linked transfer or connected-account bank payout. A `providerReversalStatus` of `confirmed` means Stripe agreed with the recorded cause. `unconfirmed` means the provider result did not match. `unavailable` means there was no usable provider observation, and `changed` means the local audit changed during the lookup. Use the bank-payout endpoint for fresh evidence on an active settlement.

The check returns the current Stripe payout state on each request. A later failure returns `review_required`, and reconciliation still in progress returns `pending`. Use the settlement endpoint to record those outcomes in the sandbox journal. Hosted verification still needs a configured Stripe test platform and a supported LKR payout route. [Stripe payout statuses](https://docs.stripe.com/api/payouts/object)

#### Stripe test bank payout settlement

A verified administrator with a recent sign-in can send `{bankPayoutId}` to `POST /api/v1/admin/payouts/:id/stripe-transfer/bank-settlements` with the standard origin and CSRF headers. StageLink fetches fresh Stripe test evidence and rechecks the connected account, destination revision, exact transfer journal and original reserve before recording a settlement or bank failure. When the linked transfer is included in a paid, reconciled automatic LKR bank payout, the booking is clear of holds, and its fee reserve is intact, the journal moves the provider amount into bank clearing and records the reserved platform fee as settled. One active settlement per transfer is allowed, so duplicate requests share the recorded journal.

Use the same POST to reconcile a later bank payout failure. StageLink posts accounting entries that compensate the original settlement, restores the fee reserve, and preserves both journal entries. Reconciliation of a Stripe transfer reversal also compensates any active bank settlement for that transfer. `GET /api/v1/admin/payouts/:id/stripe-transfer/bank-settlements` shows the most recent 20 records and their review reasons. Manual bank payout initiation and hosted verification remain open.

### Manual sandbox payout reconciliation

Set `MANUAL_SANDBOX_PAYOUT_RECONCILIATION=true` to exercise the manual workflow with fictional payout references. This posts sandbox ledger records for ordinary booking service payouts. Live bank payouts remain disabled.

A verified administrator with a recent sign-in sends `{testReference, amountMinor, destinationRevision, reason}` to `POST /api/v1/admin/payouts/:id/manual-sandbox-settlement` using the standard origin and CSRF headers. Use a unique reference beginning with `SBX-`. The amount is the exact net payout in minor LKR units. StageLink checks the reviewed destination, booking eligibility and full original reserve. An identical retry using the same administrator returns the saved record.

A different verified administrator submits `{decision, reason, expectedRevision}` to `POST /api/v1/admin/payouts/:id/manual-sandbox-settlement/review`. Older clients can omit `expectedRevision` to review revision 1. A `confirm` decision rechecks eligibility and posts the provider net and platform fee once. A `flag` decision preserves the full reserve for review. A prior Stripe attempt prevents recording a manual payout. Reservations with manual evidence stay assigned to manual sandbox reconciliation.

For a flagged or reversed revision, submit `{expectedRevision, testReference, reason}` to `POST /api/v1/admin/payouts/:id/manual-sandbox-settlement/corrections`. StageLink rechecks the reserve, payout holds and approved destination, then records the unused test reference as a new revision awaiting review. The prior reference, review, reversal and statements stay in the audit history. A different administrator from the correction author must review the new revision. An identical retry returns the saved correction.

If the provider's approved destination changes after the latest manual payout is reversed, repair the reservation through `POST /api/v1/admin/bookings/:id/payout-destination-repairs` with the standard repair body. The repair requires the full restored reserve and clearance of payout holds. It records the old and new destinations in the audit history and issues a fresh reservation statement. Include the new `expectedDestinationRevision` in the replacement correction so the new evidence is bound to the reviewed destination.

To reverse a posted sandbox settlement, a verified administrator other than the administrator who confirmed it submits `{expectedRevision, requestKey, reason}` to `POST /api/v1/admin/payouts/:id/manual-sandbox-settlement/reversals`. StageLink checks the original journal and restores the gross reserve with one compensating journal. The original approval and postings remain in the history. Provider status becomes `reversed`, and sandbox analytics reflect the offsetting payout and fee. The reservation stays on the manual sandbox path. An identical reversal request returns the original reversal, including after a later revision replaces it.

Administrators can read the current revision using `GET /api/v1/admin/payouts/:id/manual-sandbox-settlement` and page through older records using `GET /api/v1/admin/payouts/:id/manual-sandbox-settlement/history?beforeRevision=<cursor>`. History starts at the newest revision when the cursor is omitted. Providers see the latest manual settlement status beside the reservation in their payout and earnings views. Posted journal entries appear in sandbox analytics.

## Booking documents

List documents at `GET /api/v1/bookings/:id/documents`, preview a snapshot at `GET /api/v1/documents/:id`, and download the worker-rendered PDF at `GET /api/v1/documents/:id/download`. The worker claims each render for 60 seconds using PostgreSQL time. If an upload to private object storage fails, the document stays pending and a worker retries after the claim expires. Only the worker holding the current claim can publish its PDF. A failed PDF render can be queued again with `POST /api/v1/documents/:id/render-retry`.

Booking participants can see the invoice. The customer can see capture and refund receipts. The provider can see their payout reservation, bank settlement and settlement reversal statements. Administrators need an active administrator session and a verified email to list, open, download or retry rendering any of these documents.

For newly rendered PDFs, the worker records the file digest, byte length, and digest of the document data used for the render. Each authorized download checks the available integrity values before sending the file. A mismatch returns HTTP 503 with `DOCUMENT_INTEGRITY_MISMATCH`. A missing or unreadable object returns HTTP 503 with `DOCUMENT_STORAGE_UNAVAILABLE`. Earlier PDFs retain their original bytes and remain readable.

Newly rendered booking PDFs declare English, request a descriptive window title, embed fonts with Unicode mappings, and tag the heading and each label and value in reading order. Decorative marks are excluded from the reading order. Existing downloads keep their stored bytes. Verify the exported PDF in a screen reader before release sign-off. [PDF language](https://www.w3.org/WAI/WCAG22/Techniques/pdf/PDF16) · [PDF document title](https://www.w3.org/WAI/WCAG22/Techniques/pdf/PDF18) · [PDF reading order](https://www.w3.org/WAI/WCAG22/Techniques/pdf/PDF3).

The PDF/UA-1 identifier is stored in the document metadata. The release fixtures passed the automated PDF/UA-1 profile in veraPDF 1.30.4 and exposed their headings and ordered fields in Safari’s accessibility tree. To repeat the check from `backend/`, run `npm run build` and `node dist/scripts/export-booking-pdf-fixtures.js <new-directory>`. The exporter writes thirteen synthetic PDFs, including the Stripe refund for a capture held in review, and prints the source build fingerprint. Run `verapdf --flavour ua1 <new-directory>` and compute each PDF’s SHA-256 with `shasum -a 256`.

Reuse the recorded spoken result when the PDF’s SHA-256 matches a verified sample for the same reader and operating system. For each new or changed PDF, or when signing off a different reader or operating system, verify the heading, every label and value, and the closing sandbox label in spoken order. The Stripe samples must identify the LKR ledger amount and the actual currency and amount charged or refunded. The reversal samples must identify the original journal and reversal status. Record the PDF hash, reader, operating system, build fingerprint and result for each sample. [Spoken PDF evidence](PROGRESS.md#14-december-current-release-pdf-reader-verification) · [veraPDF profiles](https://docs.verapdf.org/cli/validation/).

Use `BOOKING_DOCUMENT_ISSUER` to rehearse the registered issuer on new invoices and capture receipts. Set a single JSON object with `legalName` and `registeredAddress`. Supply `registrationNumber` and `taxRegistration` only when the issuer has approved those values. Use the registered Latin-script versions for the PDF font. The API saves these fields with each document. A later configuration change applies to future documents, while retries render the original snapshot. Older records remain readable.

A verified administrator can call `GET /api/v1/admin/documents/:id/invoice-audit` to review a sandbox invoice before sign-off. The audit checks that the source is the booking's accepted agreement, recomputes the agreement digest, and matches the accepted quote, dates, service price, advance and deposit against the invoice. It separately checks for a saved issuer, verifies the stored bytes, and checks that the document data matches the render. Authorized roles retain download access to legacy PDFs. The audit reports `legacy_unverified` when the file or rendered document data lacks a recorded digest. The response carries check outcomes and record IDs.

Use `GET /api/v1/admin/payment-orders/:id/capture-receipt-audit` to verify a sandbox payment receipt against its posted capture and saved provider evidence. It checks the amount, purpose, issue time, whether the order and receipt agree with the ledger's booking or review credit, and any separately recorded Stripe charge currency and amount. It also verifies issuer presence and the saved PDF bytes. The audit uses stored evidence. Use payment reconciliation separately when fresh gateway verification is needed.

The PDFs in this flow carry the sandbox watermark. Production issuance requires an authorized issuer and a document tied to a confirmed live financial record.

A successful sandbox refund creates one receipt for its matching posted journal. This covers Stripe test and PayHere sandbox refunds for cancellations, rental deposit claims and arbitration, including audited PayHere recovery. Existing successful refunds with matching journals are backfilled. The API returns these receipts as `version: 2` receipt snapshots with `disposition: "refunded"`, the exact refunded amount, gateway, original payment order, and refund context. Newly issued refund receipts inherit the issuer from the original captured payment receipt when one was recorded. This also applies to independently reviewed manual PayHere refunds. Existing refund documents retain their stored snapshots and PDFs.

New Stripe test capture and refund receipts for SGD and USD show the confirmed Stripe amount alongside the LKR booking or refund amount. The receipt snapshot stores `stripeAmount.currency` and `stripeAmount.amountMinor` from the original verified capture or the confirmed refund execution. The journal stays in LKR. Previously issued receipts keep their original snapshots and PDFs.

Stripe test bank settlement and reversal statements come from posted ledger movements, with one document per journal. A later reversal adds a statement that references the original journal and preserves the original statement. Posting attempts without a bank settlement journal produce no statement. Existing posted journals are backfilled by the migration. The API exposes these as settlement snapshots with `version: 2` and a `bankSettlement` object. Deploy the matching API and PDF worker together so both understand the new snapshot version.

Manual sandbox settlement and reversal statements use `version: 3` settlement snapshots with a `manualSettlement` object. Each statement identifies the posted ledger journal and the evidence revision. Reversal statements also identify the original settlement journal. Providers and authorized administrators can download both PDFs. Historical posted manual journals are backfilled.

### Verify a booking invoice

Use a dedicated sandbox booking with an accepted quote and a ready invoice PDF. Set `STAGELINK_SMOKE_BOOKING_ID` and `STAGELINK_SMOKE_INVOICE_DOCUMENT_ID` to the fixture IDs. Set `STAGELINK_SMOKE_ORIGIN` to the staging API HTTPS origin or an HTTP loopback origin for local testing. After `npm run build`, run `npm run --silent booking-invoice:smoke` in `backend/`. Supply four distinct access tokens through protected stdin as `{"admin":"...","provider":"...","customer":"...","outsider":"..."}`. Use the booking's two participants and a signed-in account outside the booking for the outsider.

The command verifies the saved agreement, issuer and rendered PDF via the administrator audit. It compares the PDF downloaded by the customer, provider and administrator, verifies each response's content digest and private cache policy, and verifies that each access denial is a StageLink error with the expected status, code and private cache policy. It prints check outcomes and HTTP statuses and returns a failing exit code if any check fails. Use a production booking and authorized issuer evidence separately for the production issuance gate.

### Verify payout statements on staging

Use a dedicated sandbox booking with a posted manual payout or Stripe test bank settlement. Wait until its PDF is ready, then set `STAGELINK_SMOKE_ORIGIN` to the staging API HTTPS origin and set `STAGELINK_SMOKE_BOOKING_ID` and `STAGELINK_SMOKE_PAYOUT_SETTLEMENT_DOCUMENT_ID` to the fixture IDs. For a payout with an existing reversal, also set `STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID` to its ready PDF. After `npm run build`, run `npm run --silent payout-statements:smoke` in `backend/` and supply the three staging access tokens as `{"admin":"...","provider":"...","customer":"..."}` through protected stdin.

Set `STAGELINK_SMOKE_PAYOUT_ORDER_ID` for any Stripe test settlement or allocated payout. On a manual payout, the command reads the ledger audit for the exact settlement named in the document. The audit must confirm independent review and match the revision, destination revision, amount, journals and document IDs. A reversed statement can be verified after its replacement settles. For arbitration, the historical audit establishes the reversal while the current decision supplies the approved allocation and matching refund records. For a rental deduction, also set `STAGELINK_SMOKE_DAMAGE_CLAIM_ID`. For a dispute award, set `STAGELINK_SMOKE_ARBITRATION_ID` instead. Those modes compare the provider amount, retained fee and confirmed refunds with the booking's approved allocation and require verified PDF integrity for each refund receipt. The command checks role-restricted PDF downloads without sending a payment or printing private evidence.

For Stripe test settlements, the administrator audit must identify the exact settlement and reversal documents. An active statement also requires current Stripe evidence for the same paid bank payout, connected account, transfer and balance transaction. A historical reversal requires compensating ledger entries for the original settlement, the linked reversal PDF, and fresh Stripe test confirmation of the recorded cause. The audit checks the cumulative reversed amount for a transfer reversal or the failure status or reversal fields of the exact connected-account bank payout. Run the same command with a provider-backed staging fixture to collect hosted evidence.

A verified administrator can call `GET /api/v1/admin/payouts/:id/manual-sandbox-settlement/:settlementId/audit` for a specific revision, including a historical one. The read-only audit checks the original reserve, independent review, exact ledger debits and credits, and settlement statement snapshot. A reversal must offset the same accounts and amounts and have its own linked statement. The audit returns the revision and the matching document and journal IDs under the sandbox payment environment. Confirm an authorized bank's execution evidence separately before closing the manual bank payout release requirement.

When the allocation includes a manual PayHere refund, the command finds the payment order and checks its latest refund review against the [manual refund audit](#reconcile-a-manual-payhere-sandbox-refund). Use a recently signed-in verified administrator. The audit must match the booking, allocation, payment order and amount, and must confirm the reserve debit, clearing credit and receipt. Each manual refund on an arbitration award is checked separately.

When a refund went through Stripe test or PayHere sandbox, the checker first matches its execution to the claim or arbitration item, order and approved amount. It then requires the [provider and ledger audit](#sandbox-payment-reconciliation) to confirm that execution. A saved success status alone cannot pass. These checks retrieve provider evidence without submitting refunds.

The command reads the linked records and checks that the administrator and booked provider receive identical private PDF bytes. Both copies must match the server’s `Content-Digest` header, which StageLink returns only after verifying the saved render and document data. The customer and anonymous requests must receive the expected denials. It exits nonzero on any failure. The report contains check names, outcomes and HTTP status codes.

## Verified reviews

The customer submits one review after completion is verified. Use `POST /api/v1/bookings/:id/reviews` with `{rating, body, photoIds?}`. Use the private media upload pipeline with purpose `review` for photos. Administrators can list reviews at `GET /api/v1/admin/reviews` and record a revisioned moderation decision at `PATCH /api/v1/admin/reviews/:id/moderation`.

`GET /api/v1/listings/:id/reviews?targetKind=gig|rental` returns published reviews and the listing average. Browse responses from `GET /api/v1/listings` and `GET /api/v1/rentals` include each listing's `ratingSummary` with the published review average and count. Listings with no published reviews return an average of `null` and a count of zero. The optional `minRating` filter includes listings at or above the requested average.

## Equipment inspections

The renter opens an inspection at `POST /api/v1/bookings/:id/inspections` during the booking window with the accessory manifest. PostgreSQL time governs eligibility and timestamps for handover, return and inventory release. The server allocates registered serials from the booking's equipment lines. Use upload purpose `inspection` for private photos. The provider submits condition and photo evidence, and the customer acknowledges the submitted revision or requests a correction.

The renter opens return inspection at `POST /api/v1/inspections/:id/return`. Booking participants can compare submitted conditions and photo sets at `GET /api/v1/inspections/:id/comparison`. Discrepancies keep units quarantined until the provider submits clearance evidence.

## Deposit claims

The renter submits a proposal at `POST /api/v1/damage-claims` after the customer acknowledges the return. The customer responds at `POST /api/v1/damage-claims/:id/respond`. Administrators review the response and record a decision at `POST /api/v1/admin/damage-claims/:id/resolve`. Positive deductions require evidence and are capped at the collected deposit. Proposal and resolution both require the collected deposit to match its posted capture for that booking. The `reserved` state represents an internal sandbox allocation pending gateway execution.

For a resolved claim backed by a Stripe test deposit, an administrator can send `{destinationRevision}` to `POST /api/v1/admin/damage-claims/:id/payout`. StageLink requires verified renter identity, a current approved payout destination, clear payout controls, and a confirmed Stripe test refund for any customer share. The deduction gets its own payout and sandbox statement. The net equals the approved deduction and the platform fee is zero.

Use the returned payout ID with the existing administrator Stripe transfer and bank settlement endpoints. Before submitting a transfer, StageLink verifies the captured deposit and exact refunded total with Stripe. Transfer reversals restore the deduction to its payout reserve and reverse any posted bank settlement. The earnings and admin payments views list the reservation under `deductionPayout`. If the destination revision changes, use `POST /api/v1/admin/damage-claims/:id/payout-destination-repairs` with the standard repair body, then review the Stripe test link for the new revision. [Stripe Charge object](https://docs.stripe.com/api/charges/object) · [Stripe Transfer API](https://docs.stripe.com/api/transfers/create)

## AI operations

Administrators can read `GET /api/v1/admin/ai/status`, `GET /api/v1/admin/ai/config` and `GET /api/v1/admin/ai/metrics`. Use `PUT /api/v1/admin/ai/config` with `{expectedRevision, weights}` to save weights that total 100. The status endpoint checks the configured internal FastAPI origin. Metrics report recorded requests, outcomes, latency, token usage and model counts.

Administrators manage the biography and equipment prompts under `/api/v1/admin/ai/prompts`. Draft saves, publish and rollback use `expectedRevision`. Rollback creates a new published version from the selected prior version. Preview resolves the template and reports model output as unavailable until a provider is connected.

Customers can request up to three ranked published gigs at `POST /api/v1/event-posts/:id/recommendations` with `{requestKey, expectedRevision, genres?}`. Read saved results at `GET /api/v1/recommendations/:id`. Rankings use the published base price and event brief budget, optional genres, published ratings, location and the saved matching weights. The event date follows Sri Lanka time. When the artist has weekly hours, at least one operating interval in their calendar timezone must overlap that date after blackouts are removed. For calendars without usable weekly hours, a complete blackout of that date excludes the artist. Confirm the specific time through the availability endpoint before booking.

Event briefs and their private drafts accept an optional `location` with `latitude`, `longitude`, and an integer `radiusKm` from 1 to 500. With a radius, weighted and semantic recommendations award the configured location points to providers whose approved approximate coordinates fall within it. Other artists can still rank based on the remaining criteria. When the brief has no location, the city name determines the location points. Send `location: null` in a brief edit to clear the preference. Coordinates stay in the owner’s brief and are omitted from recommendation results and embedding requests.

Private briefs and drafts also accept an optional `eventType` (up to 80 characters) and `eventTime` (24-hour `HH:mm` in Asia/Colombo). A brief edit preserves omitted fields and clears fields sent as `null`. Artist recommendations check the proposed start time against provider hours, blackouts and active bookings. When the brief has a date only, artists need an open interval on that date. Rental estimates still use the event date. The booking flow checks the full time and duration again.

## Prompt model previews

The administrator preview endpoint `POST /api/v1/admin/ai/prompts/:key/preview` resolves the template with the supplied fields. Set `generate: true` to request a model suggestion as well. The response includes the rendered template, model status and optional plain-text draft for review.

Enable model previews by configuring the API and its private FastAPI service with the same `AI_INTERNAL_TOKEN` (32 random bytes encoded as hex). Set `AI_PREVIEW_PRIMARY_PROVIDER` to `openai` (default) or `gemini`. Configure the selected provider's API key and structured-output model in FastAPI with `AI_OPENAI_API_KEY` and `AI_OPENAI_MODEL`, or `AI_GEMINI_API_KEY` and `AI_GEMINI_MODEL`.

Set `AI_PREVIEW_FALLBACK=true` and configure both providers to permit a second attempt after an explicit HTTP 429. The same template and fields may then be sent to both providers. Both attempts share an eight-second deadline. Refusals, timeouts, incomplete results and other provider errors end the preview. The API uses a shared 24-hour Redis counter (`AI_PREVIEW_DAILY_LIMIT`, default 20 submitted previews). Each attempt requests a maximum of 450 output tokens and supplies no tools.

Provider-reported usage and template source are recorded in PostgreSQL per attempt. Draft, inline and published templates are traced separately. Preview output requires review before copying into a listing. Equipment prompts direct the model to omit unverified technical claims.

To check the hosted model, set `STAGELINK_SMOKE_ORIGIN` and `STAGELINK_SMOKE_WEB_ORIGIN` to the staging API and configured web HTTPS origins. From `backend/`, run `npm run build` and then `npm run --silent ai:smoke`, piping a JSON object with `accessToken` and `csrfToken` from a verified administrator session through protected stdin.

The command checks the service's preview capability and sends one synthetic biography preview with an inline prompt. After PostgreSQL stores the attempts, the API returns the responding provider, model and attempt count for that request. The smoke report uses this evidence directly, so concurrent previews cannot affect the result.

Set both `STAGELINK_SMOKE_MODEL_PROVIDER` and `STAGELINK_SMOKE_MODEL` to require the exact responding provider and model in a single attempt. Configure the staging AI service with the planned provider and disable fallback before starting a provider-specific run. The command consumes one preview quota entry. The report contains statuses and model evidence, with no prompt, generated text or session data. A failed check exits with a nonzero status.

## Artist writing suggestions

Verified artist accounts can request a biography at `POST /api/v1/ai/generations/bio` with `requestKey` and `fields` containing `artist_name`, `genres` and `event_type`. For a gig title and description, use `POST /api/v1/ai/generations/gig` with `artist_name`, `performance` and `event_type`. Each request uses the latest published template at acceptance. The result can be retrieved by its owner from `GET /api/v1/ai/generations/:id`. Artists review and copy suggestions into their own drafts before saving.

Supply a fresh UUID for each intended generation. Reuse that key and the same fields to recover the existing result after a network interruption. PostgreSQL measures the 30-second processing deadline and the rolling 24-hour request limits. After the deadline, the job returns `unavailable` and any late model response is recorded as usage without saving its suggested text. User input fields are sent to the configured provider as data. The job retains a request fingerprint, the suggested text when available, the prompt version and links to usage records. The limits are five requests per artist and `AI_GENERATION_DAILY_LIMIT` (default 20) across all artists. Configured provider fallback follows the same rules as administrator previews.

## Equipment specification suggestions

Administrators review source documents and approve each manufacturer/model reference with `POST /api/v1/admin/equipment-spec-sources`. Supply `manufacturer`, `model`, `specs`, an HTTPS `url`, a document `title` and an optional `locator` such as the page number. Use listing-format values for wattage, SPL, frequency and weight. One reference can be active per manufacturer and model. List references with the admin GET route and retire a reference with `POST /api/v1/admin/equipment-spec-sources/:id/retire` and a reason.

Administrators can also review 12 manufacturer references and approve a selection using its preview digest. [Manufacturer reference bundle](Equipment-Reference-Bundle.md).

Verified renters can submit `requestKey`, `model` and optionally `manufacturer` to `POST /api/v1/ai/generations/equipment-specs`. The model field accepts an exact model such as `DXR15` or its full manufacturer and model label such as `Yamaha DXR15`. Matching ignores differences in case and whitespace. A separate manufacturer field narrows the search to that manufacturer. An ambiguous or unknown match returns empty specs. Matching suggestions include a source citation and can be reopened by their owner at `GET /api/v1/ai/generations/:id`. After retirement, saved suggestions retain the citation and return `withdrawn` with empty specs. Reuse the request key to reopen a lookup or use a fresh one to check the current catalog. Renters review suggestions and save applicable values through the existing listing editor. The lookup uses approved catalog records and has a rolling limit of 30 new searches per renter over 24 hours.

## Published gig embeddings

Set the same `AI_EMBEDDING_MODEL` on the API and private FastAPI service. Use `text-embedding-3-small` or `text-embedding-3-large` with `AI_OPENAI_API_KEY`, or `gemini-embedding-2` with `AI_GEMINI_API_KEY`. Set the provider key only on FastAPI and configure the shared `AI_INTERNAL_TOKEN` on both services. The API requires `AI_SERVICE_ORIGIN` in host development. Indexing is disabled by default. The shared 24-hour quota defaults to 20 provider requests through `AI_EMBEDDING_DAILY_LIMIT`.

Both providers use 256 normalized values per vector. Switching models requires indexing the current listings with the new model. Stored vectors and recommendation runs retain their original model provenance. Gemini uses distinct document and search-query formats. Gemini Embedding 2 has a standard free tier for text input on eligible projects. Use synthetic event briefs for free-tier staging because Google may use submitted content to improve its products. [Gemini embedding formats](https://ai.google.dev/gemini-api/docs/embeddings) · [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing/#gemini-embedding-2).

Verified administrators can send `POST /api/v1/admin/ai/listing-embeddings/:gigId` with the current published `expectedVersion` and the normal origin and CSRF headers. The provider receives the public title and description. Repeating an in-progress or completed request returns its status. An attempt can be retried after its 30-second PostgreSQL deadline. Late responses are recorded as model usage and leave the stored listing vector intact. `GET` on the same path reports the state for the currently published version and configured model. Vectors remain in PostgreSQL. Recommendations use the weighted catalog by default.

## Equipment and bundle recommendations

Event brief recommendation responses include up to three equipment or bundle alternatives in `rentalItems`. The API matches equipment requirements against published item titles and categories. It recognizes common variants such as mic and microphone, lapel and lavalier, and mixing console and mixer. A requirement can include a purpose after “for”, such as “wireless lapel mic for speeches”. The matcher still requires the equipment descriptors before that phrase. Bundles use the current component publications. The ranking scores requirement coverage, price, location and reviews using the recorded weights. Each result gives an estimated one-day subtotal for the suggested quantity before any deposit. The budget applies to each alternative individually.

The ranking checks reservations and serial availability across the event date in Sri Lanka. A rental provider must have an open interval that day after applying calendar hours and blackouts. Available alternatives covering every equipment requirement rank first. The configured weights order alternatives within the complete and partial groups. The event time describes the event itself. Customers choose their pickup and return times and confirm the price and stock in the booking flow. A saved run retains its original order and estimates, and `currentVersion` indicates whether the listing still has the recommended publication. Runs created before this feature return an empty rental list. Rental matching uses the StageLink catalog and stays the same when an optional model reranks the artist results.

## Semantic recommendations

Verified customers can read `GET /api/v1/recommendations/capabilities` before offering model ranking. It returns `semanticProvider` as `openai`, `gemini`, or `null`. The endpoint reports server configuration without calling a model or reading a brief. Confirm the named provider and the transfer of the brief title and description before the customer opts in. Weighted recommendations remain available without consent.

Set `AI_SEMANTIC_RECOMMENDATIONS=true` on the API to allow an opt-in request. A new request with `useSemantic: true` authorizes sending the current private brief title and description to the configured embedding provider. For Gemini, also send `semanticProvider: "gemini"` after confirming the provider with the customer. OpenAI clients can send `semanticProvider: "openai"` to require that provider explicitly. Brief requirements and account data stay in StageLink. Repeating a request key reuses its saved result and requires the same opt-in setting. While the 30-second PostgreSQL deadline is active, the API returns `RECOMMENDATION_PROCESSING` and the caller can retry with the same key. If the deadline passes first, that key returns the saved weighted results. A late model response leaves those results intact.

The API applies the same budget, publication, provider approval and calendar checks as weighted recommendations before scoring up to 30 candidates. When at least two candidates have compatible embeddings for their current published revision, it blends the weighted catalog score (70%) with nonnegative cosine similarity (30%). Candidates without an embedding retain their weighted score. Insufficient coverage, provider failure and exhausted quotas return weighted results. Rankings remain based on the published weight revision recorded with each run. The semantic result records the embedding model and formats plus candidate scores and listing embedding attempts. The run stores neither the query vector nor another copy of the brief text.

Semantic calls are limited to five per customer per 24 hours and `AI_SEMANTIC_DAILY_LIMIT` across customers (default 20). The feature defaults to off. The deterministic `semantic-ranking.test.ts` evaluation compares reciprocal ranks on three labeled synthetic briefs. The hosted Gemini smoke and paired evaluation passed across five briefs and 14 fictional artist listings. [Gemini verification](PROGRESS.md#12-december-hosted-gemini-verification).

### Weighted ranking evaluation

Use `recommendations:capture` with a plan containing `version: 1` and `mode: "weighted"` to evaluate the weighted ranker without an embedding model. Include the case's `weightedRequestKey` and relevance judgments using the case format below. Omit `expectedModel` and `semanticRequestKey`. The command captures and rereads only weighted results, then reports top-three reciprocal rank, nDCG and judged recall. It excludes cases with stale or unjudged results.

The representative ranking integration covers 14 fictional listings and five Sri Lankan event briefs. It assigns relevance before making API requests. The initial isolated PostgreSQL run scored all five cases with mean reciprocal rank and judged recall of 1.00 and mean nDCG@3 of 0.914. The jazz gala and baila wedding ranked a lower-priced solo act above the preferred ensemble, reflecting the signals available to the weighted ranker. This run establishes a weighted baseline for comparison with the configured hosted model.

### Weighted equipment and bundle evaluation

Use `recommendations:capture` with `version: 1` and `mode: "weighted-rentals"` to score the rental part of a brief. For each case, set `key`, `briefId`, `briefRevision`, `weightedRequestKey`, and `judgments`. A judgment uses `{listingId, relevance}`. Label every returned equipment item and package, and include other relevant listings before checking the results. Use relevance grades 0 to 3, with at least one positive judgment per case. Use a fresh request key for each case or a previously saved run with verified rental results.

The capture disables model calls and reads the saved recommendation from the API. The report uses reciprocal rank, nDCG and judged recall at three. An empty rental ranking scores zero. Missing rental data, stale publications, and unjudged returned listings exclude a case. Reports contain the case keys and scores. To score previously saved responses offline, pass a manifest with the same version and mode to `recommendations:evaluate`. Each case in that manifest uses `key`, `judgments` and the saved response as `weighted`.

### Paired ranking evaluation

For each staging brief, capture one weighted run and one run with `useSemantic: true`. Use separate request keys and keep the brief revision, requested genres, published catalog and matching weights fixed. Save both responses from `GET /api/v1/recommendations/:id`. Label results before inspecting how the two rankers ordered them.

Create a JSON manifest with `version: 1`, `expectedModel` set to the deployed embedding model, and a `cases` array. Each case has a short lowercase `key`, both full run responses under `weighted` and `semantic`, and `judgments` containing `{gigId, relevance}` records. Use grades 0 (irrelevant), 1 (partial fit), 2 (good fit), and 3 (strong fit). Judge every result returned by either run and include any other known relevant listings. Each case needs at least one positive judgment. Use case keys that contain no private details.

From `backend/`, run `npm run build` and then `npm run --silent recommendations:evaluate -- <manifest.json>`. The evaluator reports reciprocal rank of the first relevant result, graded nDCG, and recall over judged relevant listings, all at rank three. Averages use the same comparable cases for both methods. It counts semantic fallbacks and excludes pairs with changed revisions, mismatched embedding provenance, stale listings or missing judgments. Incomplete data returns a nonzero status with the available results. A complete report can still show a quality regression. The command reads the file locally and emits no brief text, listing IDs, or request credentials.

To capture and score staging runs in one command, set `STAGELINK_SMOKE_ORIGIN` and `STAGELINK_SMOKE_WEB_ORIGIN` to the staging HTTPS origins. From `backend/`, build and run `npm run --silent recommendations:capture -- <plan.json>`, piping the staging brief owner's `{accessToken, csrfToken}` session JSON through protected stdin. The command compares each saved response with the response that created it, including the ranked listings, publication versions, matching weights and model provenance. A change to the saved snapshot stops the capture. If either response marks a ranked publication stale, the evaluator excludes the case for that ranking.

The plan uses `version: 1`, `expectedModel`, and one to five `cases` for briefs owned by that customer. Each case supplies `key`, `briefId`, `briefRevision`, optional `genres`, two distinct UUIDs as `weightedRequestKey` and `semanticRequestKey`, and the `judgments` described above. Choose staging briefs and listings that represent the event types and budgets you want to evaluate. Keep the catalog and matching weights fixed during capture.

The command opts each staging brief into the semantic model once per new semantic request key. Use synthetic briefs cleared for embedding and preserve the plan's request keys to recover the same runs after interruption. It rereads both saved results and prints the existing evaluation report. A capture error prints the case key, failed stage and available HTTP status. The command exits nonzero on a capture error or an incomplete comparison.

## Provider verification

Providers submit two to five validated private images or PDFs with `POST /api/v1/verification-cases`. Upload them with purpose `verification`, then pass their asset IDs in the case. Providers read their own history at `GET /api/v1/me/verification`. Administrators review pending cases at `GET /api/v1/admin/verification-cases` and record a reasoned decision at `POST /api/v1/admin/verification-cases/:id/decisions`. A rejected provider can submit a new version.

The worker renders each PDF page and reconstructs the download from the resulting images. The rendered copy preserves the visible pages. Embedded text, interactive content and digital signatures are discarded. The PDF download uses a short-lived asset capability checked at download time. The owner can access their copy. A verified administrator can access the copy while it is attached to a pending verification case. The original remains in private asset storage under the existing retention rules.

To check the hosted PDF path, use two ready synthetic PDFs owned by the same staging provider. Attach one to a pending verification case and the other only to a closed case. Set `STAGELINK_SMOKE_ORIGIN` to the staging API HTTPS origin, `STAGELINK_SMOKE_WEB_ORIGIN` to its configured web HTTPS origin, and `STAGELINK_SMOKE_PENDING_PDF_ASSET_ID` and `STAGELINK_SMOKE_CLOSED_PDF_ASSET_ID` to the two asset IDs. Use a dedicated provider whose fixture cases appear on the first history page.

Run `npm run build` from `backend/` and then `npm run --silent verification:smoke` with a JSON object piped through protected stdin. It has `owner`, `admin` and `outsider` entries, each with `accessToken` and `csrfToken` from its current staging session. Use the fixture owner, a verified administrator with the admin role active, and an unrelated member. The tool checks case state, both owner downloads, the pending-case administrator download, and denials for the closed-case administrator, outsider and unsigned requests. Verified downloads must return private attachment headers and PDF bytes. The owner and administrator must receive the same pending PDF. The report includes check results only. It prints no asset IDs, capabilities, credentials, file bytes or digests. Failed checks produce a nonzero exit status.

## Support cases

See [live support refresh](Support-Realtime.md) for case subscriptions, member/staff visibility and reconnect recovery.

Members create and read their own cases through `POST /api/v1/cases` and `GET /api/v1/me/cases`. Use the case replies endpoint for the shared conversation. Administrators use `/api/v1/admin/cases` for the queue, replies, private notes, assignment and status changes. Validated private images and PDFs use upload purpose `support`. PDFs are limited to 5 MiB and one to eight unencrypted pages. The worker renders and rebuilds the file; downloads expose only the sanitized derivative and use the fixed name `support-attachment.pdf`. The owner can read their library file, and a verified active administrator gains access only after it is attached to a support case. Existing download grants recheck the session and case binding. Original quarantined files are not downloadable. The connected frontend branch includes attachment controls and matching Figma flows. The local API and worker verified a sanitized PDF and role-scoped access. End-to-end browser attachment and hosted verification remain pending. [Frontend #49](https://github.com/Nezz77/StageLink/pull/49).

## Realtime booking chat

Connect Socket.IO 4.x to the API host with path `/api/v1/chat/socket.io`, transport `websocket`, and `auth: { accessToken }`. The handshake expects the configured StageLink web origin. Each client event takes one payload and an acknowledgment callback. Acknowledgments return `{ ok: true, data }` or `{ ok: false, error: { code, message } }`.

| Client event | Payload | Success data |
| --- | --- | --- |
| `chat:join` | `{ bookingId }` | `{ bookingId }` |
| `chat:leave` | `{ bookingId }` | `{ bookingId }` |
| `chat:send` | `{ bookingId, data: { requestKey, body, draft?, attachmentIds? } }` | Saved message |
| `chat:read` | `{ bookingId, data: { throughId } }` | Saved read receipt |
| `chat:typing` | `{ bookingId, typing }` | `{ bookingId }` |

Join as a booking participant before sending, reading or publishing typing state. `chat:changed` carries a booking ID and either `{ kind: 'message', messageId }` or `{ kind: 'read', readerId, throughId }`. The API sends changes from REST and socket writes. Use `GET /api/v1/conversations/:id/messages?after=<last applied message ID>` to recover committed messages and current read receipts on change and after reconnect. When no messages have been loaded yet, request the initial page without a cursor. Retry an unacknowledged send with the same request key. `chat:typing` carries `{ bookingId, userId, typing }` and is transient. Expire typing indicators locally.

When an access token expires, reconnect with a refreshed token and rejoin the conversation. A revoked session is rejected. Forward WebSocket upgrades through the proxy. Replicas that share PostgreSQL and Redis must use the same Redis database and `AUTH_RATE_PREFIX` for booking fanout. Redis relays booking IDs and event references, while each replica checks active sessions before delivering to its local rooms. If a relay signal is missed, recover the conversation through the REST history endpoint.

To check the hosted proxy, use a disposable staging booking that permits chat and has two separate test participants. Set `STAGELINK_SMOKE_ORIGIN` to the API HTTPS origin behind the proxy, `STAGELINK_SMOKE_WEB_ORIGIN` to the configured web HTTPS origin and `STAGELINK_SMOKE_BOOKING_ID` to the fixture booking ID. From `backend/`, run `npm run build` and then `npm run --silent chat:smoke`, piping a JSON object with `sender` and `receiver` access tokens through protected stdin.

The check writes three synthetic messages to the fixture conversation. It opens two WebSocket connections, verifies live delivery, disconnects one participant while a message is saved, then reconnects and rejoins that participant. It verifies the missed message through cursor-based REST history and confirms live delivery resumes. It reports check outcomes without printing tokens, booking IDs, message IDs or bodies. A failed check exits with a nonzero status.

## Booking disputes

Booking participants can open a dispute at `POST /api/v1/bookings/:id/disputes` and attach private images uploaded with purpose `evidence`. Administrators review the case and eligible service balance under `/api/v1/admin/disputes`. A dismissal releases the dispute hold. A financial decision requires the reviewed balance and reserves the sandbox refund, fee and provider amounts atomically. `GET /api/v1/arbitrations/:id` reports execution as `awaiting_gateway`, `settled` or `review_required`, with the related `payoutId` when reserved.

The arbitration read reports `settled` after the approved allocations match the posted refund, payout and fee records for the applicable routes. A mismatched refund amount, invalid settlement reference or reversed payment moves the execution to `review_required`. These checks use one database snapshot and make no provider requests. Use the separate provider and ledger audits to verify current external payment evidence.

Review and decision require a posted capture for each service payment that matches the gateway reference, amount, currency and booking account. If a capture fails this check, the administrator must reconcile the payment before recording a decision.

The arbitration read includes `refundItems` with the captured amount, approved refund amount and recorded `stripeRefundState` and `payHereRefundState` for each source payment. For a positive Stripe test allocation, a verified administrator with a recent sign-in sends `{}` to `POST /api/v1/admin/arbitrations/:id/items/:orderId/stripe-refund` with the standard origin and CSRF headers. Enable the existing `STRIPE_TEST_REFUND_EXECUTION` setting. The server submits the saved payment allocation and settles that amount from the customer reserve after Stripe confirms the exact refund.

Use `GET` on the same execution path to read local state. Repeat `POST` to reconcile a pending or uncertain result using its original reference. Different source payments can reconcile against the shared customer reserve, and each settlement posts once. [Stripe refund API](https://docs.stripe.com/api/refunds/create) · [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)

For a PayHere sandbox allocation equal to its full captured card payment, an independent verified administrator with a recent sign-in sends `{}` to `POST /api/v1/admin/arbitrations/:id/items/:orderId/payhere-refund` with the standard origin and CSRF headers. Enable `PAYHERE_SANDBOX_REFUND_EXECUTION` and configure the sandbox retrieval credentials. StageLink retrieves matching payment evidence before submitting once. Repeat `POST` to reconcile an accepted pending refund, and use `GET` on the same path to read its local state. Authenticated retrieval must confirm the full payment as refunded before the saved allocation settles from the shared customer reserve. An uncertain submission stays reserved for review and is never automatically resubmitted. Partial allocations and non-card payments require separate review. [PayHere refund API](https://support.payhere.lk/api-%26-mobile-sdk/refund-api) · [PayHere retrieval API](https://support.payhere.lk/api-%26-mobile-sdk/retrieval-api)

For an award with a positive provider amount and Stripe test captures, a verified administrator with a recent sign-in sends `{destinationRevision}` to `POST /api/v1/admin/arbitrations/:id/payout`. StageLink requires confirmed customer refunds, clear payout controls, verified provider identity for the booking role, and the current approved destination. It moves the award's saved provider and fee amounts into one payout reserve and issues a sandbox statement. The new payout ID appears under `arbitrationPayout` in provider earnings and administrator payments.

Use that payout ID with the existing Stripe test transfer, bank settlement, reconciliation and retry endpoints. The transfer uses the saved provider amount. Bank settlement posts the saved fee, and a reversal compensates both amounts. Each source capture is checked against its approved refunded total before submission. Use `POST /api/v1/admin/arbitrations/:id/payout-destination-repairs` with the standard repair body when the approved destination revision changes. Hosted verification, partial PayHere refund reconciliation, and PayHere provider payout and fee execution remain in the backlog. [Stripe Transfer API](https://docs.stripe.com/api/transfers/create) · [Stripe Charge object](https://docs.stripe.com/api/charges/object)

For an award with a fee and zero provider payment, use `POST /api/v1/admin/arbitrations/:id/stripe-fee` with `{}`, the standard administrator origin and CSRF headers, and `STRIPE_TEST_PAYOUT_TRANSFERS=true`. A verified independent administrator signs in recently. StageLink requires confirmed customer refunds, clear payout controls and fresh matching Stripe test capture evidence. The command moves the saved fee from the award reserve into sandbox fee revenue once. `GET` on the same path reads the recorded settlement. Participants can read `stripeFeeState` on the arbitration.

Repeat the fee `POST` to reconcile. Temporary provider failures return `unavailable` alongside the last recorded settlement. A confirmed charge dispute or changed refunded total posts compensating entries, restores the fee reserve and marks the award for review. Administrator and provider analytics include settlement and reversal amounts on their journal posting dates. [Stripe Charge object](https://docs.stripe.com/api/charges/object)

## Booking reminders

Set `BOOKING_EMAIL_REMINDERS=true` to have the worker queue and send email reminders for eligible bookings. Development Compose uses Mailpit. Administrators can inspect and manage rows at `/api/v1/admin/reminders`. SMTP acceptance means the receiving server accepted the message. An unknown send outcome requires reconciliation before any resend.

To check the staging SMTP transport, load the staging worker environment, build from `backend/`, and pipe a single test inbox address you control into `npm run --silent smtp:smoke`. The command uses the worker's SMTP and TLS settings and sends one synthetic probe. It reports a probe ID and the SMTP outcome. Search the inbox for `StageLink SMTP smoke <probeId>` to verify receipt. Failed and unknown outcomes exit with a nonzero status.

The backend integration suite exercises due 24-hour and 2-hour reminders and a scheduled campaign over SMTP with isolated PostgreSQL and Mailpit. It matches received messages to administrator records and uses the delivered one-click unsubscribe header. Run only that check with `node --test dist/tests/email-delivery.integration.js` from `backend/` after building and configuring the test services. The relay or [StageLink worker](HOSTING.md#use-an-smtp-relay-on-the-mac-preview) can sign the two one-click unsubscribe headers. Verify actual delivery in a controlled external inbox and confirm that both headers are covered by a passing DKIM signature. [RFC 8058](https://www.rfc-editor.org/rfc/rfc8058.html#section-3.1).

Members list notifications at `GET /api/v1/me/notifications` and mark a notification read with `PUT /api/v1/me/notifications/:id/read`. The worker materializes notifications from booking and support outbox events. `PATCH /api/v1/me/notification-preferences` updates the booking reminder email preference using the revision returned by the corresponding GET.

A new booking request alerts the assigned provider. A submitted quotation or counter-offer alerts the other participant, and a declined quotation alerts its author. Accepted quotations continue to produce an agreement notification. These alerts are created in the same transaction as the booking change. The inbox includes the booking ID and notification kind. Open the booking to read the authorized quote and its terms.

Use `filter=unread` to page over unread rows. The response still carries the account-wide unread count. To mark a visible batch as read, send `PUT /api/v1/me/notifications/read` with `throughId` set to the newest notification ID from the loaded list. The API marks that account's unread rows through that ID and leaves newer notifications unread. Repeating the same request leaves the stored read time intact.

For live inbox updates, send `notifications:subscribe` with `{}` on the authenticated Socket.IO connection, wait for the acknowledgment, then load the inbox over REST. On `notifications:changed`, a signal with payload `{}`, reload the list and unread count. Redis Pub/Sub fans out signals to API replicas after database commits. Reconnect, subscribe again and reload to recover missed changes. Keep the REST inbox available during broker outages and reload periodically while the inbox is open.

## Administrator system controls

Read maintenance state at `GET /api/v1/system/public-status`. Administrators use `PUT /api/v1/admin/system/maintenance` with the current revision, an enabled flag and a reason. While enabled, new business writes receive `503 MAINTENANCE_MODE`. Reads, sign-in, account recovery, payment callbacks, and these recovery controls remain available. Background workers continue running. Verified administrators can still cancel queued email/SMS reminders and email/SMS campaigns using their existing cancellation endpoints; creating, scheduling and retrying communication remain blocked. Origin, CSRF, authorization and audit checks still apply.

Administrators list and schedule announcements under `/api/v1/admin/announcements`. PostgreSQL time determines publication, scheduled visibility, expiry and when the announcement cache refreshes. Publishing or unpublishing also refreshes the cache across API instances. `POST /api/v1/admin/cache/invalidate` accepts the `public_announcements` scope. `POST /api/v1/admin/sessions/revoke` accepts one user ID and an optional session ID. `GET /api/v1/admin/audit` lists recorded control changes.

## Promotional campaigns

Members manage opt-in with `GET` and `PUT /api/v1/me/marketing-preferences`. Consent applies to the verified address at the time of opt-in and is independent of booking reminders. Administrators create campaigns under `/api/v1/admin/campaigns`. Preview returns the eligible recipient count and an audience fingerprint to submit with a schedule. The recipient cap is 100 per campaign. Scheduled rows are stored for the future delivery worker.

## Analytics

Administrators use `GET /api/v1/admin/analytics`. Providers use `GET /api/v1/me/analytics` for their own bookings. Both accept `from` (inclusive) and `to` (exclusive) as UTC calendar dates. The default is 30 days through the current UTC day in PostgreSQL. The maximum range is 366 days. Booking requests, agreements, cancellations and verified completions count on the dates those events occurred. The administrator view includes new user registrations. These operational counts are independent of the payment environment.

Financial activity uses the journal posting date and accepts `currency=LKR` and `environment=sandbox|live`. Amounts are decimal strings in minor units. Service capture is the successfully posted booking payment total before refunds and fees. Deposits and captures posted for reconciliation appear separately. Refund, payout and fee reservations show newly reserved amounts in the period when the linked journal matches the original booking debit and each approved reserve credit. Reports count a rental deduction or arbitration allocation at its original reservation and include the provider net and platform fee separately. In sandbox reports, `settled.refundedMinor` includes confirmed Stripe test and PayHere sandbox refunds posted in the period and is also available for each UTC day. A refund contributes when its journal matches the provider reference, audited recovery or reviewed manual evidence and contains the exact reserve debit and clearing credit. A manual PayHere refund must also match its approved rental or arbitration allocation and the original reserve. Its recorder and reviewer must be different people outside the booking, and the provider capture observation must fall between recording and review. Refund reservations count under `money.refundReservedMinor` when posted.

Sandbox `settled.paidOutMinor` and `settled.feeRevenueMinor` report net payouts and platform fees from posted Stripe test bank settlements and manual sandbox settlements. A payout contributes only when its referenced journal contains the exact debits, net credit and any fee credit. A manual payout requires different recording and reviewing actors outside the booking. Its reversal requires an actor outside the booking who differs from the original reviewer. Standalone arbitration fees must match the approved fee-only award, the reserve and both journal entries. A reversal must match the original settlement and post the opposite amounts to the same accounts, including when the original falls outside the reporting period. It reduces the totals on its own posting date, so a day or period can show a negative amount. An empty sandbox period reports zero. Provider reports include only their own bookings. Live financial activity and settlement amounts return `null` pending supported provider execution.

## Communication readiness

Verified administrators use `GET /api/v1/admin/communications` for delivery-enabled flags, SMTP security mode and SMS provider configuration presence. The response omits credentials, relay host, sender identity and recipient details.

`POST /api/v1/admin/communications/smtp-check` accepts `{}` with the configured Origin and CSRF token and requires a sign-in within 15 minutes. It checks the deployment's configured SMTP relay using Nodemailer's connection verification, closes the transport, and returns a normalized connection result, security mode, latency and database timestamp with `messageSent: false`. It does not submit email, select recipients or accept arbitrary relay settings. Failures omit private provider replies. Checks are limited to three per administrator per five minutes and twenty per deployment per minute. The endpoint remains available during maintenance.

After building the backend, set `STAGELINK_SMOKE_ORIGIN` and `STAGELINK_SMOKE_WEB_ORIGIN` to the staging HTTPS origins, then run `npm --prefix backend run --silent communications:check` with a recently signed-in administrator `{accessToken, csrfToken}` JSON object piped from a protected source to stdin. Do not put tokens in shell arguments. The command checks API readiness, secure SMTP connection and the email/SMS reminder queue APIs. It returns sanitized check names/results and sets a failing exit status for missing access, connection failure, plaintext development SMTP, malformed responses or inconsistent queue flags.

For P17 email delivery evidence, prepare a booking reminder and a one-recipient campaign for the same controlled external inbox. Open each received message's original headers and add `emailReceipts` to the input JSON. This object contains `reminderId`, `campaignId`, the controlled member's `recipientId`, and the received `reminderMessageId` and `campaignMessageId`. Copy the header values without the `Message-ID:` label. The command checks both against the IDs saved when SMTP accepted the delivery. It verifies the reminder's member, the campaign's sole accepted recipient, and that recipient's delivery record at `GET /api/v1/admin/campaigns/:id/deliveries/:recipientId`. Send fresh test messages after deploying the migration. Existing delivery records keep their status and predate the saved IDs.

For release verification, download the two original `.eml` files from the controlled inbox. Set `requireSignedEmailEvidence` to `true` and supply both `reminderSignature` and `campaignSignature`. Each object contains `emlPath`, `publicKeyPath`, `domain`, `selector` and `recipient`. Use a PEM public key independently obtained from the verified sender configuration. The originals must have distinct Message-IDs, the same signing domain and the same controlled recipient. The command verifies each RSA-SHA256 signature, full body hash and signed `From`, `To` and `Message-ID` headers. The campaign must also have both signed one-click unsubscribe headers. It then matches each verified ID to its accepted delivery record for that member. The command reports results without printing messages, addresses, links or keys. [DKIM verification](https://www.rfc-editor.org/rfc/rfc6376.html#section-6) · [One-click unsubscribe](https://www.rfc-editor.org/rfc/rfc8058.html#section-4).

The command sends no messages. With no inbox evidence supplied, it verifies the SMTP connection and queue state. [Nodemailer SMTP verification](https://nodemailer.com/smtp).

## Promotional email

Verified administrators preview, schedule and cancel campaigns under `/api/v1/admin/campaigns`. Scheduling uses PostgreSQL time and accepts a future time within 30 days. Worker claims and delivery outcomes use the same clock. Cancelling a campaign records the same timestamp on the campaign and its skipped queued recipients. A delivery already claimed by the worker can finish.

## SMS contact verification

`SMS_VERIFICATION_ENABLED` enables contact verification and `BOOKING_SMS_REMINDERS` enables 24-hour and 2-hour reminders for opted-in verified contacts. Both settings default to false and share `SMS_HOURLY_LIMIT`. Members read delivery status at `GET /api/v1/me/booking-sms-reminders`. [SMS verification and booking reminders](SMS-Contact-Verification.md).

Booking reminder and SMS verification deadlines use database time, including after lock waits. Interrupted-send recovery and SMS receipt polling use that same clock. See [notification timing](SMS-Contact-Verification.md#notification-time-across-replicas) for regression coverage and hosted boundaries.

## Stop SMS notifications

Members can stop booking SMS, promotional SMS or both through the authenticated off-only action, including during maintenance. Contact revocation now records consent evidence and invalidates queued messages without erasing submitted delivery history. See [SMS contact and opt-out flow](SMS-Contact-Verification.md). Local member enrollment, consent and history checks passed. Hosted delivery remains open. [Member SMS screens](https://github.com/Nezz77/StageLink/pull/25).

## Promotional SMS

Verified administrators can draft, preview, schedule, cancel and monitor consent-based SMS campaigns. Delivery defaults off, shares the SMS submission budget, and rechecks saved contact consent before submission. See [promotional SMS workflow](Promotional-SMS.md). Local administrator draft, audience review and cancellation checks passed. Hosted delivery remains open. [Administrator communications screens](https://github.com/Nezz77/StageLink/pull/43).

## Booking SMS operations

Verified administrators can monitor real booking SMS queue counts, filter by booking/window/state and cancel an unsent reminder with recorded review evidence. See [SMS reminder operations](SMS-Reminder-Operations.md). Delivery defaults off; frontend/Figma controls and hosted delivery checks remain pending.

### Staging SMS delivery evidence

Use a controlled, opted-in staging audience and record the IDs of a completed contact verification, a booking reminder, and a promotional campaign. Set `STAGELINK_SMOKE_ORIGIN` to the staging API HTTPS origin. Set `STAGELINK_SMOKE_SMS_VERIFICATION_ID`, `STAGELINK_SMOKE_SMS_REMINDER_ID`, and `STAGELINK_SMOKE_SMS_CAMPAIGN_ID` to those IDs, and set `STAGELINK_SMOKE_SMS_CAMPAIGN_RECIPIENTS` to the campaign's expected audience size.

Build from `backend/` and run `npm run --silent sms:smoke`. Pipe a JSON object with `member` and `admin` access tokens through protected stdin. The member must own the verification and reminder records, which must be in that account's latest 20 history entries. The command requires a delivered and confirmed verification, a delivered booking reminder, and delivery to the whole expected campaign audience. The administrator reminder detail must match the member's reminder ID, booking, offset and provider check time. The same member's campaign delivery must be marked delivered, with a provider check time at or after the campaign's scheduled time. The report prints check outcomes and status codes. A failed check exits with a nonzero status. Confirm delivery separately on the controlled handset when collecting hosted evidence.

Run `npm run --silent sms:provider-audit` from the staging worker environment to verify the same messages directly against Text.lk. Set the same verification, reminder and campaign IDs and the same `STAGELINK_SMOKE_SMS_CAMPAIGN_RECIPIENTS` count, plus `STAGELINK_SMOKE_SMS_MEMBER_ID` for the controlled member. The direct audit defaults to one campaign recipient. It requires Text.lk credentials and a sender other than the demo sender. Before any lookup, the audit checks that both individual messages and the member’s campaign message used the same handset, the scheduled campaign has exactly the expected number of locally delivered recipients, and every message has a distinct provider ID. Text.lk must confirm delivery for each message, including every campaign recipient. The audit compares the local records before and after the provider lookups. It makes GET requests only, works with delivery flags disabled, and changes no records. The results contain no contact numbers, IDs, provider credentials or message bodies.

Payment choices can use the account-scoped [payment configuration capabilities](Payment-Capabilities.md) endpoint. Configured sandbox credentials do not establish merchant or booking eligibility.
