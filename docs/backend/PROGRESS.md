# StageLink backend checkpoint

Updated 23 December 2026 with the StageLink Stripe destination link rehearsal, Stripe Connect sandbox onboarding, the SGD transfer and paid test payout, staging financial and delivery prerequisites, hosted and local PostgreSQL column and enum restore verification, database-timed checkout recovery, SMS receipt reconciliation during a send pause, PayHere arbitration fee review, Stripe bank settlement binding, independent manual settlement reporting, local booking invoice release verification, private storage readiness and rollback evidence, current Stripe LKR charge and PayHere recovery evidence, independent PayHere refund review checks, historical manual payout verification, full SMS campaign receipt verification, Stripe payout reversal evidence, payout statement download verification, PayHere refund method verification, signed-in staging readiness and a database probe comparison, the SMS delivery audit gate, local financial reserve reporting and Gemini event brief verification, the local development upgrade, a Mac preview-compatible build, readiness probe coalescing and current HTTPS release verification, PayHere token refresh and booking PDF migration recovery and content checks, concurrent SMS receipt checks, local SMS sender and response checks, payout reserve and Stripe transfer reporting checks, local browser and arbitration payout status verification, PDF accessibility, Text.lk rejection checks and Mac preview readiness. The [completion backlog](StageLink-Completion-Backlog.md) tracks **119 of 127 backend checklist items complete (93.7%)**. The [implementation plan](StageLink-Backend-Implementation-Plan.md#14-current-release-priorities) maps the verified build to each phase.

## 23 December local HTTPS release verification

The Mac development API and worker are running the release built from `475873b` with fingerprint `16a0bf52a32bc5b8934afc78c5741c2b3412ecee99a7596fa54ac098a0ba7f6c`. Both use the existing local PostgreSQL database and matching schema `20261220120000_booking_document_snapshot_integrity`. The image switch reused the existing data and did not run migrations.

The release verifier passed 15 checks through the development API, worker and a disposable Caddy HTTPS ingress using StageLink's release routing rules. Both private service checks reported PostgreSQL, Redis and storage up. The ingress matched the expected build, returned authentic StageLink HTTP 401 denials with `private, no-store` for all nine protected routes, and returned HTTP 404 for internal readiness, API docs and OpenAPI. The probe trusted its temporary CA only for that run and removed the gateway afterward.

Hosted verification of this exact build remains open. The Mac staging API and worker continued running their earlier image. The Vercel and Neon configurations were not changed.

## 23 December Stripe payout administration release checks

The Mac development and staging APIs returned HTTP 401 with the default `no-store` policy for unauthenticated Stripe capability and payout destination reads. Both routes now explicitly use `private, no-store`, including successful administrator reads. The release verifier checks the denial body and cache policy through the public ingress and configured frontend rewrite. Eight release verifier tests and three focused PostgreSQL integration tests passed on the Mac. The regenerated API contract was unchanged.

Safari reached the protected Vercel preview. The preview and Mac staging API reported build `f04a064a15c460f53854120a818f541d35fe41ec29b422b233093f0251021b02` and schema `20261216185000_stripe_embedded_checkout`. The preview's administrator Stripe capability route denied the request without a StageLink session. The staging API omitted storage from the explicit storage check and the staging worker returned HTTP 404 for that check. The Mac development API and worker both reported storage up on the newer booking document snapshot schema. Hosted release verification of the updated build remains open.

## 23 December StageLink Stripe destination link rehearsal

An isolated Mac API ran against newly migrated PostgreSQL and Redis containers using the existing FutureTech Stripe test credential. An artist, a renter and an administrator signed in through the StageLink login route. The artist submitted synthetic bank details through the member payout destination route. The admin link route rejected the pending revision, then linked the real Singapore Stripe test account after the administrator approved that exact revision.

The admin endpoint returned the saved link again on replay without another provider request. It rejected linking the same Stripe account to the renter, even after that renter's separate destination passed review. Changing the artist's bank details invalidated the approved-revision match. Revoking the link preserved the admin and reason in history. Anonymous and non-admin reads were denied.

The administrator capability endpoint reported active Stripe transfers and enabled payouts with `automaticLkrBankPayoutReady=false`. The run recorded thirteen read-only Stripe requests, zero Stripe mutations and zero StageLink transfer attempts. The disposable database, Redis and network were removed. P11 and P12 still need an eligible LKR route and matched transfer and bank settlement for the same StageLink payout.

## 23 December Stripe Connect sandbox onboarding and SGD payout

The existing Mac development backend's Stripe test credential generated a Stripe-hosted Account Link for the FutureTech sandbox provider. The form accepted synthetic individual and business details, Stripe's built-in phone and code options, and its simulated successful identity verification. Stripe submitted the provider's details and returned to the requested localhost URL. The temporary return URL was unreachable in the browser, so it did not exercise a StageLink onboarding callback.

Stripe later reported active transfers, enabled payouts, no outstanding requirements and a default Singapore SGD test bank. A direct Stripe test API probe transferred SGD 1.00 to the provider. Retrieval under the provider account matched an available SGD 1.00 credit. A separate SGD 1.00 test payout to the provider's default test bank reached `paid` and matched its SGD 1.00 debit. Both objects reported `livemode=false`. The probe used stable idempotency keys and the Stripe metadata value `stagelink_20261223_sgd_sandbox_probe`. These operations tested the provider directly and created no StageLink payout order or ledger posting.

Both running Mac APIs used StageLink's existing Stripe capability check to confirm active transfers and enabled payouts. That check still returned `automaticLkrBankPayoutReady=false`, and neither API saw available LKR card funds. P11, P12 and P14 still require the eligible LKR route and the StageLink transfer, bank settlement and ledger evidence.

## 23 December Stripe Connect sandbox recipient

The FutureTech Stripe sandbox completed marketplace setup and created a Singapore individual test connected account. In the sandbox Dashboard, the Recipient configuration was added with Transfers and Payouts requested. The connected account remained Restricted.

Read-only Stripe API checks from both Mac services matched the same sandbox platform and retrieved the new connected account. Stripe reported `details_submitted=false`, `payouts_enabled=false`, inactive transfers and `requirements.past_due` for the business profile and representative details. The only external bank account was a Singapore test bank with SGD as its default currency. Both services had transfer execution disabled.

The Singapore test provider can be used to exercise onboarding once the sandbox requirements are supplied. P11, P12 and P14 still require evidence of an eligible LKR destination and matched transfer and payout records. The Dashboard changes applied only to the test account. No payout was submitted.

## 22 December Mac staging upgrade and rollback rehearsal

The expanded PostgreSQL restore check matched a snapshot of the database used by Mac staging. The existing staging image passed API and worker readiness against an isolated copy with 102 completed migrations. The candidate added the booking document snapshot integrity migration. A second migration run found nothing pending. Account, booking, payment order, journal and document counts matched the original restored copy.

The candidate API and worker passed the release checker on the upgraded copy, including PostgreSQL, Redis, private storage and the worker dispatcher. The previous image returned HTTP 503 for both services on the upgraded schema. It returned HTTP 200 for both after switching back to the verified pre-upgrade copy. The rehearsal used an internal Mac network for all migrations and application requests. The hosted API and worker kept running on their original containers, and the disposable database and services were removed.

This verifies upgrade and rollback with a real staging snapshot on the Mac. The protected Vercel preview still requires sign-in. P18 also needs live financial reconciliation and production release sign-off.

## 22 December signed-in invoice access verification

The booking invoice verifier now requires access denials to carry the expected StageLink error code and a private, no-store cache policy. It checks anonymous users, unrelated signed-in users and the booking participants when they request the administrator audit. Regression coverage rejects a proxy 404, a 401 with a different error code and a cacheable 403.

An isolated booking fixture signed in a customer, provider, administrator and unrelated user through the normal API. The invoice verifier passed all ten checks through a temporary loopback HTTPS proxy, including byte-identical verified downloads for the customer, provider and administrator. It rejected all three simulated invalid denials. Type checking, 157 unit tests, 63 integration tests and the PostgreSQL restore drill passed. Production issuance and protected Vercel browser verification remain open.

## 22 December private payment reconciliation release checks

Administrator payment reconciliation and recovery history now explicitly return private, uncached responses. The release checker also covers reconciliation, recovery history and capture receipt audit on every configured HTTPS path. It uses anonymous requests for a synthetic order ID and requires StageLink's own HTTP 401 response with a private, no-store policy.

The regression checks cover successful administrator reconciliation and history responses and denied requests from anonymous users and customers. Type checking, 157 unit tests, 63 integration tests, the PostgreSQL restore drill and the generated contract comparison passed. The local API and worker were upgraded on the same schema and passed all 13 checks through a disposable HTTPS gateway, including the three payment audit checks. The Mac staging database and the Vercel preview have not verified this candidate.

## 22 December Stripe LKR bank settlement eligibility

Read-only Stripe queries from the running local and Mac staging APIs confirmed Singapore test platforms with LKR card presentment, zero connected test accounts, no available or pending LKR card funds, and transfer execution disabled.

The local account's country specification listed 37 destinations when Singapore itself is included. Stripe returned 36 country specifications, none with LKR under supported bank account currencies. Iceland returned HTTP 400 when queried separately. Stripe's published standard Connect cross-border availability excludes Iceland and Sri Lanka. The checked account therefore has no verified standard Connect route for StageLink's LKR bank settlement. [Country specifications](https://docs.stripe.com/api/country_specs/object) · [Stripe Connect country availability](https://docs.stripe.com/connect/cross-border-payouts).

Stripe Global Payouts also lists LKR wires for Sri Lankan recipients. Singapore is absent from both its sender availability and sender private-preview lists. The recipient listing therefore does not establish an alternative for the current Singapore platform. [Global Payouts availability](https://docs.stripe.com/global-payouts#availability) · [Recipient requirements](https://docs.stripe.com/global-payouts/recipient-requirements).

P11, P12 and P14 still need an eligible connected test account, a supported LKR bank route and the provider records for an executed test transfer and matched bank payout. The audit used test-mode GET requests and made no payout or account changes.

## 22 December local Stripe LKR capture reconciliation

A read-only verification of the local API database checked four existing LKR test captures, three embedded and one hosted. All four orders had the exact booking credit and gateway clearing debit. For each, Stripe returned a paid test Checkout Session and the corresponding undisputed charge. The provider's refund total agreed with the recorded refund postings.

Stripe also returned all four original test events. Each event matched the event type, timestamp and paid Checkout Session stored for the capture journal. All four private receipt PDFs were readable and matched their recorded file digests. The integrity check classified each as legacy because the render snapshot digest was absent. They cannot serve as fully verified receipt evidence for production issuance. [Stripe Checkout retrieval](https://docs.stripe.com/api/checkout/sessions/retrieve) · [Stripe event retrieval](https://docs.stripe.com/api/events/retrieve).

These are existing sandbox payments. The lookup did not start a checkout, make a payment, or replay a webhook. New browser checkout and protected preview verification remain open, as does Stripe Connect payout evidence.

## 22 December Stripe-first local payment verification

The local payment preflight defaults to Stripe. Its checkout-only mode requires the selected provider's checkout and callback configuration and can run before an issuer is available. Receipt and refund rehearsals retain their issuer checks. Selecting both providers still requires PayHere configuration. The backup stays available to eligible orders that have no checkout attempt.

The existing local StageLink adapter created, retrieved and expired one unpaid LKR 1,000 Checkout Session in the configured Stripe sandbox. The provider reported a matching amount and currency. The account's country specification listed LKR for charges, but its test balance had no available LKR card funds and it had no connected test account. The session was never paid, so this probe supplies checkout and retrieval evidence. Capture, refunds and payouts retain their separate release checks. [Stripe test mode](https://docs.stripe.com/testing) · [Stripe Connect payouts](https://docs.stripe.com/connect/manage-connected-account-payouts).

## 22 December staging financial and delivery prerequisites

A read-only query against the database used by the Mac staging API found zero posted financial journals, paid orders and ready payment receipts across all dates. On the running build, the sandbox analytics capture total matched the empty ledger for 22 December 2025 through 22 December 2026 UTC. The Live view kept capture, refund, payout and fee figures unavailable for the whole period and each day. Booking activity agreed across both views. Reconciliation still requires actual confirmed settlements for each approved workflow.

The staging payment preflight reported Stripe test Checkout and its callback configured. The receipt issuer, Stripe test refund execution, PayHere sandbox Checkout, PayHere retrieval and PayHere refund execution checks failed. Effective configuration also had Stripe test transfers and manual sandbox reconciliation disabled. P11, P12, P14 and P16 require configured merchants and verified provider results that match the relevant journal. P12 manual payout and P13 issuance also need an authorized bank route and an approved issuer with a confirmed funding record, respectively. [Payment preflight](README.md#sandbox-payment-reconciliation).

The same API configuration pointed email to the private test inbox and had SMS verification, booking reminder SMS and promotional SMS disabled. P17 still needs delivery to a controlled external inbox and handset, matched to member and administrator records. The checks did not send messages or initiate payment activity.

## 22 December PostgreSQL column and enum restore verification

The release restore drill now compares column types, nullability, defaults, identity and generated definitions, collations and ordered enum labels. The existing data and constraint comparisons could accept a database with any of those schema changes when the saved rows still matched. Mismatch reports identify the affected column or type.

The migrated test database restored successfully with 102 applied migrations. Five disposable restores with the same rows were rejected after altering a payment status default, column nullability, column type, enum labels or enum ordering. The clean fixture also restored correctly with a dropped column and an enum label inserted between existing values. The scratch databases and fixture container were removed.

The expanded drill then passed against the Neon snapshot used by the Mac staging API and worker. It matched the configured direct endpoint to both services, exported a TLS-verified snapshot and restored it into disposable PostgreSQL 17.12 on the Mac. Table contents, columns, enums, sequences, constraints, indexes, triggers and routines matched. The temporary archive, database, container and network were removed.

The original API and worker stayed online with matching build fingerprint `f04a064a15c460f53854120a818f541d35fe41ec29b422b233093f0251021b02` and schema `20261216185000_stripe_embedded_checkout`. The protected Vercel readiness URL redirected to Vercel sign-in. This run verifies hosted PostgreSQL recovery. P18 remains open for live financial reconciliation and the remaining production release checks. [Restore instructions](HOSTING.md#verify-the-mac-hosted-preview).

## 22 December database-timed checkout recovery

Checkout reconciliation records its check time in PostgreSQL. Capture recovery and Stripe expiration recovery record the confirmed provider observation and the subsequent audit write using PostgreSQL time. Recovered capture receipts use the same observation time as the audit.

The previous build could record a future provider observation when the API clock was fast. The isolated integration used a fast API clock for Stripe capture and expiration recovery and a slow clock for PayHere capture recovery. It verified the order of observation and audit timestamps, repeat submissions, callback deduplication, the receipt timestamps and PostgreSQL time in the reconciliation response.

Build `70776ec` passed type checking, 156 unit tests and 63 integration tests. The local API, worker and proxy passed the release check on fingerprint `fac2fa1924639062305641e33d7498ef7e40fa5ec1fdd154adb5e3540e1bc141`. Anonymous reconciliation and capture receipt audit requests returned HTTP 401. The disposable test database and services were removed.

P11 still needs a configured PayHere merchant with a real sandbox capture, retrieval and audited recovery, plus supported Stripe Connect eligibility. [PayHere Retrieval API](https://support.payhere.lk/api-%26-mobile-sdk/retrieval-api).

## 22 December SMS receipt reconciliation during a send pause

The verification, booking reminder and campaign workers continue read-only receipt checks for previously submitted messages when their send flags are off and the provider token and sender are still configured. The existing 24-hour lookup window and recipient, sender and message checks still apply. Restarting a worker or pausing a channel leaves unknown submissions without a provider message ID unresolved.

With all three send flags off, the previous worker stopped updating receipt status. The isolated regression now confirms three fictional receipts through the Text.lk adapter, keeps new submissions paused and skips receipt requests when the token is absent. The member and administrator delivery audit passed after the receipt updates. Type checking, 156 unit tests and 63 integration tests passed.

Build `b3a82fe` passed local API, worker and frontend proxy readiness at fingerprint `34101a5119ece52903f7ce53238c2f0524bec2c995e601773ce52d5d479ca098`. The proxy denied anonymous verification and reminder history requests with HTTP 401. The disposable test database and services were removed.

P17 still requires an approved Text.lk sender, a controlled handset and real inbox delivery evidence. [Verification and reminder settings](SMS-Contact-Verification.md).

## 21 December PayHere arbitration fee review

The audit and participant status now require the manual fee operator to be outside the booking and distinct from the arbitration decision maker. A reversal also requires a different operator outside the booking. Administrator and provider analytics apply the same rules to the original fee and reversal. An independently posted fee stays in the totals when its reversal fails this check.

The earlier audit passed a synthetic PayHere-funded arbitration fee after its operator became the booking customer, with otherwise valid refunded amounts and ledger postings. The corrected audit rejected the conflicted fee and reversal. Participant status requested review for the conflicted fee, and administrator and provider totals reflected only the valid movements. The same walkthrough passed the original full and independently reviewed partial refunds, the valid fee, and the valid reversal. The provider payout stayed at zero.

Build `ea9e3d5` passed type checking, 156 unit tests and 63 integration tests. The local API, worker and frontend proxy reported ready with fingerprint `c6902a019a51d520335167cd6b10b1495a48a5f41bd3fa676dd5b4c6f8ecdc75`. The release command passed, the proxy rejected the anonymous fee audit with private, no-store caching, and the disposable test services were removed.

P16 still needs hosted PayHere refund and fee settlement evidence. [PayHere provider allocations](README.md#reconcile-payhere-provider-allocations-in-sandbox).

## 21 December Stripe bank settlement binding

Stripe bank reconciliation now rechecks that the transfer and connected account match the provider and approved destination revision after retrieving provider evidence. It verifies the original reserve and transfer posting before recording a bank settlement or failure. Sandbox analytics require the same destination binding and an unreversed transfer for an active bank settlement. Verified historical reversals retain their accounting effect. [Stripe connected account requests](https://docs.stripe.com/connect/authentication) · [Stripe payout retrieval](https://docs.stripe.com/api/payouts/retrieve).

The previous backend accepted a paid synthetic bank payout after the local transfer's destination changed during lookup. The corrected integration returned HTTP 409, left the fee reserve and settlement ledger intact, and excluded active settlements with a mismatched destination or transfer under review from administrator and provider totals. Valid duplicate submissions, bank failures, reversal statements and replacement settlements continued to pass.

Build `5780331` passed type checking, 156 unit tests and 63 integration tests. The local API, worker and frontend proxy were ready at fingerprint `2b094c08bd13c2fe94f642daa88c8e28745e2b4ed5f78db21b3f4a8d79c379e5`. The release check passed, the local proxy rejected the anonymous bank payout request, and the disposable database and test services were removed.

P12 still requires provider-backed hosted Stripe test bank payout evidence for a supported LKR route and PayHere refund evidence.

## 21 December independent manual settlement reporting

Sandbox administrator and provider analytics now apply the same actor checks as the manual settlement audits. A PayHere refund requires separate recording and reviewing actors outside the booking, with provider capture evidence observed between recording and review. A manual payout uses the same independent actor rules. A payout reversal changes the totals only when the actor is outside the booking and differs from the original reviewer.

On the previous build, the local PostgreSQL regressions counted a manual PayHere refund and manual payout with a booking participant involved in the review. A separate fixture showed a conflicted reversal reducing the reported payout and fee. The corrected reports excluded those events, rejected a refund with a provider observation from before recording, and counted valid settlements and reversals. The tests also checked administrator totals after excluding the conflicted refund or payout.

Build `038c900` passed type checking, 156 unit tests and 63 integration tests. The local API, worker and frontend proxy reported ready on fingerprint `1cf08d7d073ed2ed3e54e117513d434afdae12267cf9c07a8cc08d88510c86fa`. The release check passed, and the local proxy denied anonymous analytics access with HTTP 401 and private, no-store caching. The test services and fixtures were removed. The existing Mac preview API and worker both returned HTTP 200 on their earlier build.

P18 still requires live financial totals reconciled against supported provider settlement evidence and release sign-off. [Analytics reporting](README.md#analytics).

## 21 December booking invoice release verification

The read-only booking invoice smoke command checks that the sandbox invoice matches the selected booking and its saved accepted agreement. It requires a recorded issuer and verified render. It checks the customer, provider and administrator downloads against the content digest and compares their PDF bytes. It also verifies the anonymous and unrelated-account download denials and the customer and provider audit denials. The report contains check names and HTTP statuses.

The isolated rental integration passed all ten checks against an invoice created by accepting a quote. The command failed when given the wrong booking or a legacy PDF without verification data. Type checking, 156 unit tests and 63 integration tests passed. The disposable test environment was removed.

The regular container build timed out reaching the package registry. Build `2011f4a` reused the previous local image with the identical dependency lockfile and compiled the committed sources offline. The local API, worker and frontend proxy reported ready with fingerprint `3ddb800bf8324fb135011c02a5a4229ceee6e0e1e1a2fe37989429f631abadb4`. The release checker passed, and the local proxy returned HTTP 401 for an anonymous invoice download and audit request.

P13 production document issuance still requires an authorized issuer and a confirmed live financial record. [Booking invoice smoke command](README.md#verify-a-booking-invoice).

## 20 December private storage readiness and rollback

The release checker now requires the API and worker to confirm access to their configured private buckets. Both use the existing read-only bucket check. The integration test gave both services a missing bucket and received HTTP 503 from their release probes while routine application health remained available. The release command passed after the test worker and API used the configured bucket. [Amazon S3 HeadBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html) · [Cloudflare R2 storage API](https://developers.cloudflare.com/r2/api/s3/api/#implemented-bucket-level-operations).

An isolated Mac rehearsal ran the previous image `c5e4ed0`, the candidate `a1ed2cd`, and a rollback to `c5e4ed0` against the same disposable PostgreSQL and private storage. The corresponding release checks passed at each step. The same private object matched byte for byte across upgrade and rollback. The rehearsal services and data were removed.

Build `a1ed2cd` passed type checking, 156 unit tests and 63 integration tests. The local API, worker and frontend proxy reported storage available on fingerprint `35fe503426e0df79f7f9ff945efe20117cf1ca09164b21e684bfb9358864bd23`. The local release command passed. P18 still requires production financial records and full hosted release evidence.

## 20 December Stripe LKR charge and PayHere recovery evidence

The combined payment release check requires Stripe to confirm that the matched charge was captured in LKR. Stripe-only checks also verify other supported checkout currencies. The PayHere recovery check now uses the same provider and ledger audit as other settled refunds, with an audited recovery required as its source. PayHere must currently show the exact card payment as refunded, and the StageLink reserve, settlement posting and receipt must agree. A release run that supplies the same execution for recovery and settlement shares one provider audit request. [Stripe charge currency](https://docs.stripe.com/api/charges/object) · [PayHere Retrieval API](https://support.payhere.lk/api-%26-mobile-sdk/retrieval-api).

Local tests verified signed LKR and SGD captures, rejected a foreign-currency charge in the combined check, and rejected a recovered refund when simulated PayHere reported processing instead of refunded. Build `c5e4ed0` passed type checking, 155 unit tests and 63 integration tests. The local API, worker and frontend proxy reported fingerprint `4b265a53d6c498f4bdd66068f3e77f98960df12007b4a5cbf75bed5b28b57126`. The proxy denied an anonymous refund audit with HTTP 401. The disposable test services were removed.

P11 and P12 still require hosted PayHere merchant evidence and the supported Stripe Connect settlement route.

## 20 December independent PayHere refund review

The refund audit, participant status and downstream PayHere settlement checks use the same evidence for independent manual refunds. StageLink requires separate recording and reviewing administrators outside the booking, with PayHere capture evidence dated between recording and review. A failed check reports `review_required` and blocks the dependent rental deduction payout, arbitration payout or fee settlement.

The isolated PostgreSQL regression reproduced a rental deduction remaining eligible when the saved refund recorder was a booking participant. The corrected API blocked the rental payout, arbitration payout and fee settlement for synthetic participant conflicts. It still completed each workflow once the fixture restored independent actors. The refund audit and participant views also reported the failed review.

Build `3b4b7e8` passed type checking, 152 unit tests and 63 integration tests. The regenerated API contracts matched. The development API, worker and frontend proxy reported fingerprint `445ba23f04dafd64105fd58723a6389e5204ea6e66f8461f24d187f0f8bd5e9d`. The proxy denied an anonymous refund audit with HTTP 401. The disposable test services were removed. Hosted P14 and P16 still require PayHere merchant configuration and independent bank evidence for the manual refund and payout. [PayHere refund process](https://support.payhere.lk/refund-process).

## 20 December historical manual payout verification

The payout statement check now requests the independently reviewed ledger audit for the settlement named in the document. The audit returns the matched statement and reversal document IDs, journal IDs, and destination and settlement revisions. The release check compares those fields against the requested PDFs. For historical arbitration payouts, the decision verifies the allocation and refunds while the exact audit verifies the reversed payout.

The regression reproduced a valid reversal failing when a newer payout revision became current. An isolated PostgreSQL walkthrough verified the original reversal after a destination repair and replacement payout, the new payout PDF, and a PayHere-funded arbitration reversal after its replacement was settled. The smoke tests rejected mismatched document and journal IDs.

Build `79076b0` passed type checking, 152 unit tests and 63 integration tests. The local API, worker and frontend proxy reported fingerprint `acabbeb061bba5ce4f7e9627d93c9ae76a97d25b9400a7170ceee5187b1fc37f`. The local proxy denied anonymous audit access with HTTP 401. Both the development and existing Mac preview checks reported that PayHere sandbox checkout, retrieval and refund execution settings and the receipt issuer were unavailable. An authorized bank execution record is still required for P12. [PayHere refund process](https://support.payhere.lk/refund-process).

## 20 December full SMS campaign receipt verification

The release audit checks the expected size of the scheduled campaign, the individual verification and booking reminder for the controlled member, and a matching Text.lk delivery receipt for every campaign recipient. It also compares the local delivery evidence before and after the provider reads. The PostgreSQL regression reproduced a passing provider audit when only the first recipient was delivered. The revised audit rejected an incomplete audience, a contradictory provider receipt for a second recipient, and a fixture changed during lookup. It passed the two-recipient example with matching simulated receipts. [Text.lk message lookup](https://text.lk/docs/view-sms/).

Build `05684cb` passed type checking, 152 unit tests and 63 integration tests. The local development API, worker and frontend proxy reported fingerprint `eb9d36e435eb6627e476219827ea35303d601d1b07d5f3c2d6e6d5e2f648b874` on schema `20261220120000_booking_document_snapshot_integrity`. The audit on the local worker exited before provider lookup because Text.lk credentials were absent. The test services were removed.

The signed-in protected preview and direct Mac API both returned ready on the older build `f04a064a15c460f53854120a818f541d35fe41ec29b422b233093f0251021b02` with schema `20261216185000_stripe_embedded_checkout`. The Mac worker also reported a ready dispatcher. This verifies readiness for those requests. P17 still requires a configured approved Text.lk sender, actual delivery to a controlled handset, and external inbox delivery. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 20 December Stripe payout reversal evidence

The payout statement release check now requires fresh Stripe test confirmation before an existing Stripe reversal can qualify. An administrator requests provider verification alongside the local audit. StageLink checks the cumulative reversed amount on the exact saved transfer or checks the exact bank payout for failure on the linked Stripe account. Evidence for a different amount or account, an unavailable response, or a change to the local audit during the provider read prevents the release check from passing. [Stripe transfer evidence](https://docs.stripe.com/api/transfers/object) · [Stripe payout evidence](https://docs.stripe.com/api/payouts/object).

The regression reproduced acceptance of a historical statement without provider confirmation. Local PostgreSQL integration tests verified bank payout failures, partial and full transfer reversals, contradictory provider responses, and linked rental and arbitration payout documents using simulated Stripe responses.

Build `b3362a7` passed type checking, 152 unit tests and 63 integration tests. The development API, worker and local frontend proxy reported fingerprint `8c6fbb79f0d7fbd9559174e74af8e15220cd8b145ea55896021208f28aed1166` on the existing schema. The proxy denied an anonymous audit with HTTP 401. The disposable test services were removed. P12, P14 and P16 still require provider-backed evidence from an eligible Stripe test Connect account and LKR settlement route.

## 20 December payout statement download verification

A private booking PDF download now supplies a `Content-Digest` header when its stored bytes and saved document data both match the recorded render. The payout release checker verifies that both the administrator and provider receive the matching bytes for the settlement and any reversal. Older PDFs can still be downloaded under their existing access rules. [HTTP Digest Fields](https://www.rfc-editor.org/rfc/rfc9530.html).

The local regression showed that matching downloads with an omitted or incorrect digest had been eligible to pass the statement check. The revised check rejects these downloads. The integration tests exercised manual and Stripe payout statements, protected downloads, corrupt bytes, and legacy documents with and without stored file digests.

Build `ff3bd7c` passed type checking, 151 unit tests and 63 integration tests. The generated API contract adds the optional response header. The local API, worker and frontend proxy reported fingerprint `9df977c88ec5265340a805c53433ec767ea54d3c3897383ba31eaefb61ceb9cb` on the existing schema. The local frontend proxy denied an anonymous booking PDF request with HTTP 401 and private cache controls. The disposable test stack was removed. Hosted settlement evidence and production issuance remain open.

## 20 December PayHere refund method verification

All automated PayHere sandbox refund paths now require fresh card-payment evidence for submission, pending settlement and provider audit. Booking cancellations now use the same card rule as rental and arbitration refunds. A missing or non-card method leaves the reservation available for review. A fresh audit requires the same card payment to be marked refunded. [PayHere refund methods](https://support.payhere.lk/refund-process#which-payment-methods-support-refunding-via-payhere).

The isolated regression reproduced an accepted booking refund submission with a simulated FriMi wallet payment. The updated flow rejected wallet and missing-method evidence before submission, kept a pending refund reserved when the retrieval reported a wallet method, and rejected a refund audit where the method was missing. Matching Visa evidence settled the full refund once and kept the original receipt and ledger checks valid.

Build `ee97dc9` passed type checking, 150 unit tests and 63 integration tests. The generated API contract matched. The local API, worker and frontend proxy reported fingerprint `28c1280432d5071a97545ed7b81ef98f9f1b128887240d6895d816a7e65e6afb` on the same database schema. The disposable test services were removed. The current local PayHere preflight still requires sandbox checkout and Merchant API credentials before the provider can verify a refund.

## 20 December signed-in staging readiness and database probe comparison

Two completed checks from the signed-in Vercel preview returned StageLink HTTP 503 with `DEPENDENCIES_UNAVAILABLE`. Direct requests within the Mac staging API and worker also returned both 503 and 200 in successive checks. The worker sometimes reported the expected PostgreSQL migration while its dispatcher was down. A read-only connection from the same API container resolved the Neon endpoint and ran `SELECT 1`. This confirms intermittent readiness and leaves the cause of each failed request unproven. The separate local development API was ready. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

Two short-lived Mac containers ran the deployed image and the schema-compatible `ce45993` candidate against the same staging database. Each ran three rounds of three simultaneous checks of `20261216185000_stripe_embedded_checkout`. Both images passed all nine checks. The deployed build sent nine migration reads. The candidate shared overlapping requests and sent three. This sample verifies the reduction in queries against the actual database. The candidate remains built locally and still needs observation in the full staging API and worker.

A separate read-only Stripe test-account check returned an empty connected-account list. The Singapore platform lists LKR as a charge currency and showed no available LKR card balance. Test transfer submission is disabled locally. The next transfer evidence still requires a supported connected account, a qualifying balance, and a Stripe test transfer and bank settlement for the same reservation. [Stripe connected account list](https://docs.stripe.com/api/accounts/list).

## 20 December SMS provider delivery audit gate

The staging provider audit now requires Text.lk credentials and a non-demo sender before reading local delivery records or requesting provider receipts. The regression supplied otherwise matching simulated receipts from the demo sender. The previous audit passed them. The corrected audit rejects the demo setup and missing credentials without a provider request. The same regression checks that matching non-demo receipt fixtures can still pass when sending is disabled. [Text.lk demo and sender rules](https://text.lk/faq/).

Build `191b874` passed type checking, 150 unit tests and 63 integration tests. The generated API contract matched. The regular local API, worker and frontend proxy reported fingerprint `41934b40cef0ad3f92b429d091186a954dd663c195b99f2d19540ff5b802b495` on schema `20261220120000_booking_document_snapshot_integrity`. The deployed audit reported missing Text.lk settings and exited without a provider lookup. The disposable test services were removed.

The local worker still uses Mailpit. Its Text.lk token and sender are unconfigured and SMS verification, booking reminder, and campaign delivery are disabled. The local payment preflight confirmed Stripe test checkout and callback settings and reported missing PayHere sandbox checkout and retrieval settings, refund execution settings, and the receipt issuer. The handset and external inbox checks require their real provider evidence.

## 20 December local financial reserve reporting verification

Administrator and provider sandbox reports match ordinary payout, booking refund, rental deposit and arbitration reservations to the original booking debit and the exact reserve credits. The report counts the original rental or arbitration allocation once and retains separate provider net and platform fee totals.

The PostgreSQL regression used correct postings alongside balanced mismatches for the funding account, the rental split and the journal reference. The prior report returned 202,000 minor units for fixture refund reserves. The corrected report returned the expected 105,000 minor units. The regression also checked payout and fee totals, UTC daily totals, administrator totals and provider isolation.

Build `55e6879` passed type checking, 150 unit tests and 63 integration tests. The API contract matched. Restoring a copy of the test database preserved table contents, sequences, constraints, indexes, triggers and routines. The disposable stack was removed.

The local development API, its worker and the frontend proxy on `localhost:8443` reported fingerprint `8253b7041d576311651cd4ebc23a72adaefbac562642e69c3a7cd4928b32c989` on schema `20261220120000_booking_document_snapshot_integrity`. The frontend proxy returned a non-cacheable HTTP 401 for anonymous analytics. The existing local database and Redis containers and the hosted API and worker kept their container IDs. Live financial reconciliation still requires verified production settlements.

## 20 December local Gemini event brief verification

The regular development API and private AI service already had Gemini Embedding 2 enabled for opt-in artist recommendations. An isolated PostgreSQL database and Redis ran with the same development API image from `e525ca8` and called the configured local AI service. A verified test customer saved a fictional Colombo acoustic jazz dinner brief and requested both rankings. The weighted catalog ranked the big band first. After explicit Gemini opt-in, the acoustic jazz trio moved to first place. The saved run reported `semantic_hybrid_v1`, `gemini-embedding-2` and a 30% semantic weight.

The backend recorded three successful provider calls, two fictional listing embeddings and one fictional brief embedding. Reusing the request key returned the same run without another provider call. A separate customer could not read the saved results. The test database, volumes and network were removed. A read-only check of the regular development database found three published gigs and a ready embedding for each current published version.

## 20 December local development backend upgrade

The regular Mac stack at `http://127.0.0.1:4000` now runs the image built from `e525ca8`, fingerprint `137dc7c43b133624e98bb98c81a771856d45b672a9245096ce87f0ae8e32529b`. Before applying `20261220120000_booking_document_snapshot_integrity`, a backup of the local `stagelink_dev` database was restored into a disposable PostgreSQL container. User, session, booking, document and payment order counts and identifiers matched across the original database, backup restore and upgraded database. All eight ready PDF objects matched their saved file digests after the upgrade.

The updated API and worker both returned HTTP 200 with PostgreSQL and Redis ready. The worker dispatcher reported ready, and the loopback API accepted credentialed preflight requests from the existing frontend origin `http://localhost:8443`. The runtime uses the saved local Compose image override alongside the existing environment and Compose files. The backup folder contains that override, the pre-upgrade database archive and its checksum. The previous image is retained locally as `stagelink-backend:dev-before-e525ca8`; it expects the pre-upgrade schema. The earlier isolated migration rehearsal verified restoring that schema and keeping the associated private objects.

This upgrade covered the development stack. The hosted preview API and worker retained their original container and image IDs. Hosted and provider evidence remains open.

## 20 December Mac preview-compatible readiness build

Local branch `backend/mac-readiness-preview-compatible` at `ce45993` starts from the running preview source at `50febcb`. It carries PostgreSQL connection reuse, sharing of overlapping readiness queries, and private cache headers for financial analytics. Its build fingerprint is `0891f886f415542a791f9ba9d8e961609d46d26271234e4ddc774da43e612350`. The image keeps the deployed schema `20261216185000_stripe_embedded_checkout`. A rehearsal on that schema reported no pending migrations.

The isolated candidate passed all 15 HTTPS release checks in the test and production profiles. The baseline passed 13, with cache-policy failures on the two analytics denial routes. A rollback with the same database and private object store preserved both synthetic booking receipts, original sessions, private access checks, and the single journal posting for a repeated signed Stripe test callback. Reapplying the candidate restored all 15 checks. The separate image test suite passed type checking, 149 unit tests and 61 integration tests. The regenerated API contracts matched the deployed source. Both disposable stacks were removed.

This evidence applies to the isolated Mac-compatible build. It still needs a rollout and hosted verification to determine whether it reduces the preview's intermittent readiness failures. P18 also requires live reconciliation and release sign-off.

## 20 December overlapping readiness probes

The API and worker now share one in-flight PostgreSQL schema query per database client. A completed check is discarded so subsequent probes still detect an unfinished or incompatible migration. The worker's scheduled scans and queue consumer share the same check with worker readiness.

The local regression held eight readiness probes open together. The previous code queued eight PostgreSQL queries. The updated code issued one query and checked the database again on the next request. Existing integration checks still block processing on a mismatched or unfinished migration and verify recovery after rollback. The change reduces overlapping database work during slow probes. Type checking, 150 unit tests and 62 integration tests passed. The generated API contracts matched. It still needs verification on the hosted Mac preview.

## 20 December current HTTPS candidate and hosted preview checks

The isolated Mac Docker image built from `6514b73` passed all 15 release checks in both test and production settings. The API, worker and two local HTTPS origins reported fingerprint `5a623bb2eac7b377d83d55214d482f29ff77f25ad76e21761254c9410fe974d6` and schema `20261220120000_booking_document_snapshot_integrity`. Both origins accepted requests from the configured frontend origin and rejected sign-in requests from an unrelated origin without setting a cookie. The production-profile checks used placeholder storage settings.

A same-schema rollback to `36c89ce` preserved both receipts byte for byte, the original customer and administrator sessions, and anonymous and unrelated-account denials. Both receipts retained verified data and payment evidence. The current checker detected the prior fingerprint at all four readiness paths during rollback. Reapplying the candidate passed all 15 checks again. Cleanup removed the isolated services, test records and certificates.

Direct Mac API and worker readiness and a successful public Vercel check still reported the older hosted fingerprint `f04a064a15c460f53854120a818f541d35fe41ec29b422b233093f0251021b02` and schema `20261216185000_stripe_embedded_checkout`. A later public health request returned 503. The direct relay returned StageLink's `DEPENDENCIES_UNAVAILABLE` on the same round. Successful public and relay analytics requests returned StageLink's uncached 401. The protected preview returned Vercel's authentication response. The signed-in browser check was unavailable during this run. P18 still requires hosted verification for the candidate, live financial reconciliation and production sign-off. [Public readiness](https://stagelink-kohl.vercel.app/api/v1/health/ready) · [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 20 December PayHere retrieval token verification

PayHere lookups now renew a rejected access token and retry once when the Merchant API returns HTTP 401 with its documented invalid-token response. Concurrent lookups share the renewal. Persistent token rejection or domain denial leaves reconciliation inconclusive. A refund submission still has a single attempt and is recorded as uncertain after token rejection. [PayHere Retrieval API](https://support.payhere.lk/api-%26-mobile-sdk/retrieval-api).

The local regression used simulated Merchant API responses. Type checking, 150 unit tests and 61 integration tests passed. The generated API contracts matched. A read-only check of both Mac API containers found PayHere checkout, retrieval and refund execution unconfigured. A matching signed sandbox callback and retrieval record still require the merchant checkout settings and sandbox Merchant API credentials. [PayHere Checkout API](https://support.payhere.lk/api-%26-mobile-sdk/checkout-api).

## 20 December booking PDF migration and rollback verification

A network-isolated Mac rehearsal upgraded from backend commit `d3d5754` (schema `20261216185000_stripe_embedded_checkout`, fingerprint `fe6a401e43b97fb92d60996e308450fd3812c81e6e53fd08a7d2818a91365544`) to `36c89ce` (schema `20261220120000_booking_document_snapshot_integrity`, fingerprint `7ca6054864d59fee6448f1a6a5897d5f8ab104a5210f5aebf0e3ca4346396717`). The previous build issued a private receipt from a signed synthetic Stripe callback. After upgrade, the same receipt kept its bytes and reported `legacy_unverified` in the audit. A second signed synthetic capture produced a new private receipt with verified content. Changing its stored issuer caused the audit to report a mismatch and the customer download to return the integrity error.

Restoring the upgraded PostgreSQL and private object archives preserved both receipts byte for byte, including the fictional issuer, LKR 6,000.00 ledger amount and SGD 23.36 charge. The original customer and administrator sessions could download both files. Anonymous and unrelated account requests returned HTTP 401 and 404 respectively. Each receipt kept the audit status expected for its renderer.

The previous API and worker returned HTTP 503 against the upgraded schema. Restoring the matching pre-upgrade archives made both services ready and served the original receipt again. The receipt issued after upgrade was absent from the pre-upgrade snapshot. Reapplying the migration preserved the legacy receipt and verified a fresh render. Both disposable stacks and their private archives were removed. P13 still requires a confirmed live financial record and an authorized issuer. P18 still requires live financial reconciliation and production release sign-off.

## 20 December booking PDF content verification

StageLink now records a digest of the invoice, receipt or settlement data alongside the digest and byte length of each newly rendered PDF. If the document data changes during rendering, the worker discards the old render and releases the pending document for another attempt.

A local test changed only the issuer on saved LKR and SGD Stripe receipts while keeping their original PDFs. Both audits previously passed. The corrected audits report a mismatch, and the customer download reports the existing document integrity error. Legacy PDFs remain downloadable with the checks available at issuance. The audits report `legacy_unverified` when the rendered data digest is missing.

The migration applied to the disposable database and a second run found no pending migrations. Type checking, 149 unit tests, a full rerun of all 61 integration tests, and the PostgreSQL restore drill passed. The private-upload test initially rejected its sample PDF, then passed on its own and on the full rerun. The generated API contracts matched.

P13 still requires an authorized issuer and a confirmed live financial record.

## 20 December concurrent SMS verification receipts

Two local workers polled the same accepted verification. One recorded a pending provider response while an earlier failed response was delayed. The earlier response previously overwrote the newer check, marked the message failed and removed the still-valid code. The verification worker now applies a receipt only when the delivery state and check timestamp still match what it read before polling. A later eligible poll can still record a confirmed failure and clear the code and encrypted payload.

The regression uses PostgreSQL and simulated Text.lk responses. Type checking, 149 unit tests and 61 integration tests passed. The generated API contracts matched. The hosted handset verification gate remains open.

## 20 December local SMS sender and response verification

StageLink now rejects the Text.lk demo sender for verification codes in every environment. A provider response with an error flag and message data remains unknown even on HTTP 4xx. An explicit provider rejection without message data still marks the attempt failed. The existing worker checks verified contact enrollment, reminder and campaign dispatch, opt-out, and administrator reminder operations with simulated Text.lk responses. Type checking, 149 unit tests and 61 integration tests passed. Regenerating the API contracts produced no changes. [Text.lk sender rules](https://text.lk/docs/) · [Text.lk send responses](https://text.lk/docs/sms-api-endpoints/).

The running Mac preview worker has a Text.lk token and the demo sender. Verification, booking reminder and campaign sends were disabled when checked. The separate local development worker has neither a Text.lk token nor a sender, and both member SMS features were disabled. No messages were sent during these checks. A controlled handset test requires a live Text.lk account and an approved sender. [Text.lk demo limits](https://text.lk/demo/).

## 20 December local payout reserve reporting verification

Administrator and provider sandbox analytics now match each Stripe and manually reviewed payout to its original posted reserve. The report verifies the ledger entries for the booking, rental deduction or arbitration award before counting its payout, fee or reversal.

A local PostgreSQL regression linked otherwise valid Stripe and manual settlements to reserves with matching amounts credited from an unrelated booking. Both audits rejected the reserve, but the previous report still counted each payout. The corrected report excluded the payout and fee for both audiences. The focused tests also verified valid booking, rental deduction and arbitration settlements and reversals. Type checking, 149 unit tests and 61 integration tests passed. The generated API contracts matched, and PostgreSQL restored matching table contents, sequences, constraints, indexes, triggers and routines. Live bank reconciliation and production sign-off remain open.

## 20 December local Stripe transfer reporting verification

Administrator and provider sandbox analytics now require the linked Stripe transfer journal to debit the payout reserve and credit Stripe clearing for the exact payout amount before counting a bank payout or fee settlement. The same transfer evidence is required for the corresponding reversal.

In a disposable PostgreSQL rehearsal, the bank settlement retained its exact postings while its linked transfer debited an unrelated account. The settlement audit rejected the transfer, but the previous analytics still counted the payout. The corrected reports excluded both the payout and fee. The focused suite also verified valid booking, rental deduction and arbitration settlements and their reversals. Type checking, 149 unit tests and 61 integration tests passed. The generated API contracts had no changes. Live financial reconciliation still requires provider and bank evidence.

## 20 December local browser settlement verification

Chrome exercised the connected StageLink frontend from the local `feature-booking` working tree at `e9d062f` and the backend built from `b74d218`. The isolated Mac stack used backend fingerprint `dd689915a88fb555b852e7159c39bd360d4aff9a42fc424c4e6f924022854fe3` and schema `20261216185000_stripe_embedded_checkout`.

Two synthetic closed booking disputes used approved, independently reviewed PayHere-funded manual payouts. One had the exact settlement postings. The other used the expected reference with unrelated ledger accounts. In **Disputes → Closed cases**, the administrator saw **Settled** for the exact postings and **Review required** for the mismatched postings. Refreshing the exact case preserved **Settled**. In **My bookings → Booking dispute**, the customer saw the same two results under **Sandbox payment status**.

The administrator dashboard displayed its general preview banner while showing the connected dispute records. The browser check used the existing frontend and discarded the test records with the isolated database. P16 still requires real PayHere refund and bank settlement evidence.

## 20 December arbitration payout status verification

The arbitration detail now checks the approved payout reserve and exact settlement postings before reporting a Stripe or manual payout as settled. Stripe requires the matching transfer, bank settlement and fee postings. Manual settlement requires an independent review and the exact reserve debit, provider credit and fee credit. The status checks reuse the ledger checks in the administrator payout audits.

Local PostgreSQL regressions posted synthetic settlements with the expected references and unrelated accounts. The earlier endpoint reported the award as settled. The corrected endpoint reports that the award requires review, and a mismatched manual settlement is also marked for review in its own status field. Existing integration coverage verifies valid Stripe payouts, PayHere-funded manual payouts and reversals. Type checking, 149 unit tests and 61 integration tests passed. The generated API contracts matched the committed files. The required merchant and bank evidence remains open.

## 20 December current local PDF release verification

A network-isolated Docker image with fingerprint `b9a71f20c827bd23375100a1ca79608439f63dd6501cc4d8e20734846fdd7dd2` exported all 13 synthetic booking PDFs. Each passed veraPDF 1.30.4's PDF/UA-1 profile. The SHA-256 hashes match the samples previously read aloud in Preview with VoiceOver on macOS 26.6.2. Those walkthroughs covered the headings, all 147 label-and-value pairs and the sandbox notices. The repeatable export now includes the Stripe capture-review refund. Its PDF identifies the LKR 6,000.00 ledger amount, the SGD 23.34 refund and the capture-review context. The maximum-length invoice, review refund and bank reversal also passed a visual layout check. [Original spoken verification](#14-december-current-release-pdf-reader-verification) · [Stripe review refund spoken verification](#15-december-stripe-review-refund-release-audit).

The same image passed all 15 local HTTPS readiness and access checks in test and production profiles. Rolling back to the preceding local image with the same database schema preserved both generated private receipts, existing sessions, receipt access rules, photo selections and the single recorded capture after replay. Reinstating the candidate brought both routes back to its expected fingerprint. The production profile used an isolated network and placeholder storage settings.

All 149 unit tests and 61 integration tests passed on this candidate. Regenerating the API contracts produced no changes. This evidence covers local sandbox PDFs and release recovery. P13 still requires an authorized production document tied to a confirmed live financial record. P18 still requires current protected-preview verification, live settlement reconciliation and production sign-off.

## 20 December Text.lk rejection handling

The shared SMS transport now recognizes Text.lk's documented error response when it arrives with HTTP 200 and carries no message data. Verification and booking-reminder regressions reproduced an unknown outcome before the fix. The worker now marks those messages failed, clears the rejected verification challenge, and avoids submitting the same message again. Server errors and contradictory responses still leave the outcome unknown. [Text.lk queued and error response formats](https://text.lk/docs/sms-api-endpoints/) · [Text.lk send response examples](https://text.lk/docs/send-sms/).

The Mac preview worker used its existing credential for a read-only history check. Text.lk returned HTTP 200 and an empty first page. The configured sender is `TextLKDemo` and the three send settings are disabled. Live delivery still requires an approved sender and a controlled handset. [Text.lk message history](https://text.lk/docs/view-all-sms/) · [Text.lk demo delivery limits](https://text.lk/demo/).

Type checking, 149 unit tests and 61 integration tests passed. Regenerating the API contracts produced no changes.

## 20 December Mac preview readiness and connection reuse

The Mac API and worker, public frontend and protected Vercel readiness page reported deployed fingerprint `f04a064a15c460f53854120a818f541d35fe41ec29b422b233093f0251021b02` and schema `20261216185000_stripe_embedded_checkout`. The protected preview returned the StageLink 401 response for anonymous analytics, private PDFs, manual payout audits and SMS campaign receipts. One earlier analytics request returned 503. The 16-check Mac, relay and public frontend sweep passed on a later run. Earlier runs saw relay timeouts and HTTP 503s, including a readiness response from StageLink. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready) · [Public frontend readiness](https://stagelink-kohl.vercel.app/api/v1/health/ready).

The Mac API logged readiness failures after about three seconds. A bounded read-only PostgreSQL connection probe reproduced three timeouts in four attempts with the existing one-second idle limit. With a 30-second idle limit, the first connection attempt still timed out and the second connected. The same connection then handled both later queries in 316 and 141 ms. The local candidate now holds an idle connection for 30 seconds. Connection establishment and query execution still have separate three-second and five-second deadlines. The local integration regression shows that readiness probes reuse the same PostgreSQL backend process after an idle interval. Type checking, all 149 unit tests and all 61 integration tests passed. Generated API contracts matched the committed files. Verification of this fix under the deployed preview configuration is pending.

The running Mac preview has Stripe test checkout configured. Its test refunds and transfers are disabled, PayHere checkout and retrieval and the registered document issuer are unconfigured, and its email transport is Mailpit. Text.lk settings are present. Verification texts, reminder texts and SMS campaigns were disabled when checked. External provider and production evidence remains open.

## 20 December local HTTPS release verification

The previous image, built from `c5f9e5e`, returned only `no-store` for the administrator analytics denial. That failed the release checker on both local HTTPS origins. StageLink now sends `Cache-Control: private, no-store` on both administrator and provider analytics, including successful requests and authentication or role denials.

The corrected Docker image passed all 15 readiness and access checks with test settings and again with production settings on a private Mac network. The API, worker and both Caddy HTTPS routes reported build fingerprint `814edc946957b7af723f30e90291b11397037ffa73aa3fb4bfb39382dafd136e` and schema `20261216185000_stripe_embedded_checkout`. Both routes allowed credentialed requests from the configured frontend origin and rejected sign-in from an unrelated origin without setting cookies. The production settings phase checked readiness and routing with placeholder storage settings.

The test settings phase replayed a signed synthetic Stripe callback, recorded one capture and generated its private receipt. A rollback to the previous image reused the same PostgreSQL and object storage because both images use the same schema. Both receipts retained their hashes and authorized access, the original sessions remained usable, and the listing photo selections persisted. The candidate checker identified the old build on all four readiness paths even though the schema matched. Reinstating the corrected image returned all 15 checks to passing.

The rehearsal removed its disposable containers, network, synthetic records and certificates. Type checking, 149 unit tests and 60 integration tests passed. The generated API contracts matched the committed files. The protected Vercel preview still needs verification for this build, and production release sign-off and live settlement reporting remain open.

## 20 December local payout allocation verification

Stripe and PayHere payout eligibility now check the exact original booking capture and the amount debited from the approved customer refund reserve. Rental deductions and arbitration payouts require the refund credit to reach the correct clearing account. A recovered PayHere refund also needs the corresponding recovery record. Refund audits use the same posting check, while retaining their separate checks for the original reservation, receipt and provider evidence.

The isolated PostgreSQL tests exercise an oversized Stripe capture and otherwise correctly referenced Stripe and PayHere refunds funded by unrelated accounts. The corrected checks reject those records. The valid Stripe and PayHere rental and arbitration flows still pass, including independently reviewed PayHere partial refunds, payout statements and reversals. Type checking, 149 unit tests and 60 integration tests passed. The generated OpenAPI contracts matched the committed files. Merchant and bank settlement evidence remains open.

## 18 December local capture reconciliation

StageLink now requires the exact booking credit to agree with the Paid order before administrator reconciliation accepts a provider-confirmed capture. The release checkout check still requires a verified signed callback. A credit held for review needs a matching review status and recovery record. The receipt audit checks that the payment status agrees with where the ledger placed the funds.

The local PostgreSQL fixtures exercise an SGD Stripe capture with a signed callback and an LKR PayHere capture recovered through the administrator flow. They preserve the original journals, set the review-held orders to Paid, and check that reconciliation requests review. The Stripe receipt audit also rejects the mismatched capture. Both regression cases failed against the prior code. Type checking, all 149 unit tests and all 60 integration tests passed with the fix. The generated OpenAPI contracts matched the committed files. PayHere sandbox merchant evidence and authorized production documents remain open.

## 18 December local refund capture verification

Stripe and PayHere refund execution now use the same ledger validation as the refund audit. The original provider reference, payment purpose, currency, full amount, and both the booking credit and gateway clearing debit must match. The same PayHere check applies before recording, confirming, or auditing a manual partial refund. The API contracts are unchanged.

The PostgreSQL regression recorded approved refund reservations whose linked capture journals each posted one extra minor unit. The earlier code retrieved gateway evidence for these captures. The corrected endpoints returned 409 before making any provider request, preserved both reservations, and created no refund submissions. Existing coverage still verifies full refunds, Stripe and PayHere recovery, and the manual PayHere rental and arbitration paths. Type checking, all 149 unit tests and all 60 integration tests passed. The generated OpenAPI contracts matched the committed files.

PayHere's API reference shows a partial amount, and its refund guide describes handling partial refunds manually. P14 and P16 still require the sandbox merchant's exact partial settlement evidence, the linked deduction or arbitration allocations, and the matching payout and fee records. [PayHere Refund API](https://support.payhere.lk/api-%26-mobile-sdk/refund-api) · [PayHere refund process](https://support.payhere.lk/refund-process).

## 17 December local Stripe test captures and payout eligibility

A read-only audit matched all three paid LKR Stripe test advances in the local PostgreSQL database to their Stripe Checkout Sessions and completion events. Stripe returned HTTP 200 for each session and event. The attempt reference, charge currency, amount, expiry and paid state matched. Stripe reported custom checkout for the two payments entered in the flipping card and hosted checkout for the third. Each local capture linked exactly one signed event to a matching journal and a private receipt whose stored PDF hash verified.

The same Stripe test key returned a Singapore account with `charges_enabled=false`, zero connected accounts and no available LKR card balance. The country specification listed LKR as a payment currency and omitted it from bank account currencies. This provides evidence for local test payments. The payout check still requires an eligible connected account, a supported LKR bank route, and a matched transfer and bank settlement. [Stripe country specifications](https://docs.stripe.com/api/country_specs/object) · [Stripe account fields](https://docs.stripe.com/api/accounts/object).

The local database had no audited recovery actions, confirmed PayHere captures, settled Stripe refunds or Stripe bank payouts at the time of inspection. The audit read existing payments and receipts. It did not create a charge, trigger a payout, or change a deployment. [P11 and P12 evidence requirements](StageLink-Completion-Backlog.md#evidence-required-for-open-backend-checks).

## 17 December local capture reporting reconciliation

The administrator and provider reports now require a Stripe or PayHere capture to match the linked order, provider reference, order currency and payment purpose. The journal must contain the full order amount as a credit to the booking or capture-review account and a matching debit to the correct gateway clearing account. Foreign-currency Stripe captures retain the LKR ledger amount for reporting.

A PostgreSQL regression reproduced an overcount of 4,550,008 minor units for a provider whose valid service capture was 650,001. The fix excludes incorrect amounts, references, clearing accounts, payment purposes and postings with extra entries. The same fixture verifies valid service, deposit and review totals, daily and period agreement, administrator aggregation, and isolation from another provider. Type checking, 149 unit tests and 60 integration tests passed. The generated API contracts matched the existing contract files.

The local service inventory confirmed Stripe test checkout credentials and the signing secret are configured. Stripe test transfers are disabled. The local backend lacks PayHere sandbox checkout and retrieval credentials, a Text.lk token, and a registered document issuer. The worker uses Mailpit. The applicable merchant evidence, external email and handset receipts, and production release sign-off remain recorded in the [completion backlog](StageLink-Completion-Backlog.md#evidence-required-for-open-backend-checks).

## 17 December local checkout and listing photo recovery

An isolated Docker rehearsal used the previous backend image (schema `20261214204500_stripe_reviewed_capture_refunds`) and the image built from `50febcb` (schema `20261216185000_stripe_embedded_checkout`, fingerprint `f04a064a15c460f53854120a818f541d35fe41ec29b422b233093f0251021b02`). It backed up PostgreSQL and private object storage, applied all three new migrations, and confirmed that the second migration run had nothing pending. The original receipt and sessions survived the upgrade. Existing Stripe attempts kept hosted mode, and the existing gig and rental versions started with empty photo selections.

The updated backend accepted the same signed synthetic Stripe completion event twice, stored one event, marked the embedded advance paid, and rendered its private receipt with the SGD charge and LKR ledger amount. Restoring the upgraded database and object archive preserved both PDF hashes, the paid order, the original sessions, and the order of the selected gig and rental photos. The customer and verified administrator could download both receipts. Anonymous and unrelated signed-in requests returned 401 and 404 respectively.

Both previous-image health endpoints returned 503 against the upgraded schema. Restoring the matched pre-upgrade PostgreSQL and object archives brought the previous API and worker back to ready and recovered the original private receipt byte for byte. Reapplying the migrations preserved the original receipt, sessions and defaults. The pre-upgrade archives contain records through the snapshot time. Preserve upgraded records separately if writes occurred after that snapshot.

The rehearsal used private local networks and synthetic credentials. Cleanup removed both test stacks and their temporary archives. P18 still requires live settlement totals and production release sign-off. [Backend PR #251](https://github.com/Nezz77/StageLink-backend/pull/251) · [P18 evidence requirements](StageLink-Completion-Backlog.md#evidence-required-for-open-backend-checks).

## 15 December public frontend release verification

A disposable checker using the deployed Mac image passed 16 readiness and access checks. The private API, worker and FastAPI were healthy. The direct Mac HTTPS relay and public Vercel frontend returned schema `20261214204500_stripe_reviewed_capture_refunds` and fingerprint `ec0776c0b4c59e6c42d9be67d8a92635631bf349919e53e02a0cbee872475092`. Both routes denied anonymous requests for administrator analytics, private booking PDFs, manual payout audits and member SMS campaign receipts with `401 UNAUTHORIZED` and `Cache-Control: private, no-store`. The signed-in Vercel preview matched that Mac build and returned StageLink's unauthorized response for administrator analytics without a StageLink session. [Release checker](README.md#check-readiness-after-deployment-or-rollback) · [Public readiness](https://stagelink-kohl.vercel.app/api/v1/health/ready) · [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

The relay granted credentialed browser requests to the two configured StageLink frontend origins. It gave no CORS permission to an unrelated origin. The public frontend proxy and direct relay rejected three foreign-origin or cross-site sign-in requests with `403 ORIGIN_REJECTED` before account validation and issued no cookies.

The active Mac PostgreSQL database passed a snapshot restore into a temporary database. The drill matched row contents, sequences, constraints, indexes, triggers and routines. The same API and worker remained in service. The local integration stack now assigns its own SMTP and inbox ports, allowing it to run while the Mac preview inbox is active. On Node 24.22.1, both migration runs, 147 unit tests, 59 integration tests and the test database restore passed. Regenerating the API contracts produced no changes.

The current Mac configuration has Stripe test checkout and callbacks enabled. Its preflight reported that PayHere checkout and retrieval and a receipt issuer are unconfigured. Stripe refund execution and test payout transfers are disabled on this deployment. The worker uses Mailpit and has SMS delivery disabled. Existing provider verification and the eight open acceptance checks remain recorded in the backlog. [Required evidence](StageLink-Completion-Backlog.md#evidence-required-for-open-backend-checks).

## 15 December live Neon database restore

The restore drill matched the direct connection to the active Mac API and worker, exported a TLS-verified snapshot from Neon, and restored it into a disposable PostgreSQL 17.12 container on the Mac. Table contents, sequences, constraints, indexes, triggers and routines all matched. The disposable archive, database, container and network were removed. The same Mac API and worker stayed online throughout. The regular isolated local PostgreSQL restore check also passed. P18 still requires the remaining production release evidence. [Restore command](HOSTING.md#verify-the-mac-hosted-preview).

## 15 December refund PDF verification for rental and dispute payouts

The payout release check requires verified private refund PDFs for rental deductions and dispute awards. The manual PayHere read returns PDF integrity alongside its existing ledger result. In disposable PostgreSQL and object storage, the check passed for a synthetic rental deduction and dispute award. Replacing the rental refund PDF made the release check fail while the ledger audit still passed. The fixture used synthetic PayHere responses. All 146 unit tests, 59 PostgreSQL integration tests and both migration runs passed. [Payout verification procedure](README.md#verify-payout-statements-on-staging) · [PR #240](https://github.com/Nezz77/StageLink-backend/pull/240).

The Mac passed eleven release checks. Direct HTTPS and signed-in Vercel reported fingerprint `1d47b95dc1c1f01d0fd18d25cba38ea8392304bade04b0cd544e8ac3a1ab9d18` and schema `20261214204500_stripe_reviewed_capture_refunds`. The audit denied requests without a StageLink session on both paths. Direct HTTPS also confirmed `Cache-Control: private, no-store`. The previous Mac image is available for rollback. P14 and P16 still require hosted PayHere and payout evidence. [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 15 December Stripe review refund release audit

The payment release check now verifies the same capture-review refund in the current Stripe reconciliation and the private receipt audit. Both expected currency amounts must match. The receipt audit verifies the original capture, ledger, issuer snapshot and stored PDF. The regression rejected a mismatched amount and a mismatched PDF hash. All 146 unit tests, 59 PostgreSQL integration tests and both migration runs passed. A disposable Mac deployment matched the existing refunded Stripe test payment of SGD 23.34 to a LKR 6,000 ledger entry and returned verified private PDF integrity. The rehearsal retrieved the existing Stripe records and cleaned up its temporary services. [Payment release check](README.md#stripe-test-refund-execution) · [Refund audit PR #239](https://github.com/Nezz77/StageLink-backend/pull/239).

The Mac preview passed all eleven release checks after reconnecting its public relay. Direct HTTPS and signed-in Vercel reported fingerprint `04c87b79ecbd75faf4a480d1952dc361eaca726992aa90ef3d1aa142bf8ea651` and schema `20261214204500_stripe_reviewed_capture_refunds`. Direct HTTPS returned HTTP 401 for the private receipt audit without a StageLink session, with `Cache-Control: private, no-store`. Protected Vercel also returned HTTP 401. The previous Mac image is available for rollback. PayHere refund and an eligible LKR Stripe transfer remain open. [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December reviewed refund migration recovery

The current Mac release passed an isolated backup, restore and rollback rehearsal across migration `20261214204500_stripe_reviewed_capture_refunds`. The previous image generated two private capture receipts and saved one balance for review. A separate database and private object volume restored that earlier point, including the original sessions. The previous API and worker both returned HTTP 503 from readiness when started against the newer schema.

The current image reconciled a synthetic full Stripe refund, generated a third private PDF and saved the posted journal. Restoring the newer database and objects preserved all three PDFs byte for byte and the original access rules. The rehearsal retained the newer archive during rollback and used it to verify the same refund after reapplying the current release. Repeating reconciliation returned the original journal. The disposable services, volumes and archives were removed. The public Mac preview reported the same build before and after. [Current release PR](https://github.com/Nezz77/StageLink-backend/pull/232).

The Mac build’s twelve previously verified PDFs matched the recorded VoiceOver hashes. All thirteen PDFs passed automated PDF/UA-1 validation. On 15 December, VoiceOver in Preview on macOS 26.6.2 announced the new Stripe capture-review refund receipt’s heading, all twelve label-and-value pairs in order, and the closing sandbox notice. The spoken fields included the LKR 6,000.00 ledger amount, the SGD 23.34 refund amount and the payment capture review context. The transcript and PDF hash are saved locally in `local-preview/qa/voiceover-9c31aea/voiceover-stripe-review-refund.json`. [Original spoken verification](#14-december-current-release-pdf-reader-verification) · [PDF release procedure](README.md#booking-documents).

## 14 December Stripe review refund reconciliation status

The ordinary administrator reconciliation read reports a separately verified settlement for a Stripe refund of funds held in review. It requires the exact capture and compensating ledger entries, and fresh Stripe evidence for the original payment and full refund. The original order stays in `review` for booking and payout decisions. The integration test verified a settled refund and rejected evidence for a different charge or capture journal. The released image passed both migration checks, all 145 unit tests and all 59 PostgreSQL integration tests. A read-only replay of the existing hosted Stripe test refund in a disposable database returned `refunded`, `consistent` and `settlementVerified: true`. [Administrator reconciliation](README.md#stripe-test-refund-execution).

The Mac database restore drill and all eleven release checks passed. Direct Mac HTTPS and signed-in Vercel reported fingerprint `b2a36a4f7aec37d2eaf774db5c264312d4b6acd2b51694a8479deeab0d11fac1` and schema `20261214204500_stripe_reviewed_capture_refunds`. Both denied the reconciliation route without a StageLink session. [Protected Vercel readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December Stripe refund for a capture held in review

Verified administrators can reconcile an existing full Stripe test refund for money posted to a payment review account. StageLink matches the original signed or recovered capture and confirms the exact Stripe payment intent, charge, refund amount and currency. The transaction credits the gateway clearing account, consumes only the matching review balance and issues a private refund PDF. Repeated or concurrent requests return the same settlement. StageLink records the refund without applying the original capture to the booking. The finance report matches the refund to both ledger postings. [Reconciliation instructions](README.md#stripe-test-refund-execution).

The release image ran both migration commands, 145 unit tests and 59 PostgreSQL integration tests. A late signed capture after cancellation tested the review balance and a mismatched Stripe charge. The integration checks verified retries, independent administrator access, customer-only PDF access and ledger totals. Separately, the existing hosted SGD 23.34 Stripe test checkout for an LKR 6,000 advance received one full test refund. The first disposable run reached its rate limit after Stripe confirmed the refund. A fresh isolated database reconstructed the original review balance and confirmed the same refund through read-only Stripe requests. It posted one settlement, generated the correct private PDF and matched the finance report. The test services and local credentials were removed. The PayHere, Stripe bank settlement and production checks remain open. [Stripe test mode](https://docs.stripe.com/testing).

The Mac preview restored its active PostgreSQL database and migrated the copy. The existing table contents and sequences matched before and after. The previous database and image remain available for rollback. The Mac passed all eleven release checks. Both the public Mac gateway and signed-in Vercel reported fingerprint `d5ab614c0722f173f79bb9a5cd57a1c60b877eef3ee2e82a1642253c1eaff9a2` and schema `20261214204500_stripe_reviewed_capture_refunds`. Both denied the new reconciliation route with HTTP 401 without a StageLink session. [Protected Vercel readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready) · [Backend PR #236](https://github.com/Nezz77/StageLink-backend/pull/236).

## 14 December refund receipt PDF integrity check

The refund audit reports whether the stored private PDF matches its recorded byte length and SHA-256. When private receipts are required, the payment release check rejects a pending, missing, older unverified or altered refund PDF even if the provider refund and ledger agree. The PostgreSQL regression verified a rendered receipt and detected an altered PDF of the same size. It preserved the provider and ledger results while reporting the failed PDF check. Both migrations, all 145 unit tests and all 59 PostgreSQL integration tests passed from the release image. The temporary integration stack was removed. [Payment release check](README.md#sandbox-payment-reconciliation).

The Mac database passed its restore drill. The first deployment rolled back when the public documentation request timed out. The documentation route then returned HTTP 404, and the retry passed all eleven release checks. The public Mac gateway denied the anonymous refund audit with HTTP 401 and `private, no-store`. Signed-in Vercel reported fingerprint `248e8c54828f7b568cf05199b402536a41bf94310930d40001837c6a3001ea3b` on schema `20261214033000_booking_document_integrity` and denied the audit without a StageLink session. Provider and production gates remain open. [Protected Vercel readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December payment rehearsal preflight

The payment preflight checks the selected gateways in the staging API environment before creating a checkout. It requires the receipt issuer and gateway settings, including separate PayHere retrieval credentials. A refund rehearsal can also check the execution flags. Reports contain setting categories and pass or fail results. All 144 local unit tests passed. The current Mac environment passed Stripe checkout configuration and reported the missing receipt issuer, disabled Stripe refund execution and absent PayHere checkout, retrieval and refund settings. [Run the payment preflight](README.md#sandbox-payment-reconciliation).

A read-only Stripe test lookup confirmed that the Singapore account lists LKR for card payments. It lists no LKR bank settlement currency, has no connected account or positive available LKR card balance, and did not list Sri Lanka as a transfer destination. Stripe's Country Specs endpoint returned no Sri Lanka entry for this account. The P12 transfer gate still needs a supported destination and funding. [Stripe country specifications](https://docs.stripe.com/api/country_specs/object).

## 14 December hosted Stripe capture recovery and private receipt

Mac image `f317d38e874be7bd8d4b31200ab3441ad536587b7d4666bea933bb26365d09a9` opened an SGD 23.34 Stripe test Checkout session for an LKR 6,000 booking advance. Stripe confirmed the correct Vercel return URL and order. Starting checkout again reused the session, and the backend denied a modified quote, a provider account and an untrusted origin. The first paid session delivered a signed callback that matched Stripe retrieval and the posted capture. Its disposable environment had no configured issuer, so the receipt audit failed. The fresh browser reached Vercel sign-in after payment, leaving the signed-in return screen outside this rehearsal. [Earlier signed-in booking and Stripe refund](#13-december-protected-stripe-test-payment-and-refund) · [Stripe test mode](https://docs.stripe.com/testing).

Stripe also confirmed payment for the second session. A fresh isolated database reconstructed the pending order and its exact provider attempt for a missing-callback rehearsal. A verified administrator recovered the capture from Stripe retrieval. The ledger held LKR 6,000 in the review account, an exact retry returned the original recovery, and a second request key could not post it again. The worker issued the receipt with the synthetic issuer and both currencies. The capture audit matched the recovery record and private PDF digest. The customer could download the PDF, the artist was denied access, and the audit denied both anonymous and customer requests. This run exercised capture recovery and receipt audit only. The earlier refund evidence remains linked above.

The temporary Stripe test webhooks, routes and Docker fixtures were removed. Direct Mac HTTPS and signed-in Vercel reported the same original build and schema `20261214033000_booking_document_integrity` after cleanup. PayHere sandbox capture and recovery and Stripe Connect eligibility remain open under P11. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December current preview release and restore verification

The combined release for `main` includes the receipt, invoice and settlement audits through runtime commit `301022bcaa5ce6c0394d451099666f967c7ad3c8`. All 142 unit tests, 59 PostgreSQL integration tests, and both GitHub jobs passed for that commit. The Mac API and worker run fingerprint `f317d38e874be7bd8d4b31200ab3441ad536587b7d4666bea933bb26365d09a9` on schema `20261214033000_booking_document_integrity`. Both the usual Vercel readiness URL and a fresh signed-in request returned the same fingerprint, schema and healthy dependencies. Vercel denied the receipt audit with HTTP 401 without a StageLink session. [GitHub validation](https://github.com/Nezz77/StageLink-backend/actions/runs/49292783927) · [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

An isolated recovery rehearsal used the running image and its retained rollback image. The two releases processed synthetic signed LKR and SGD capture callbacks and each callback replay left one event. The worker issued both private receipts. A fresh PostgreSQL database and object volume restored the same receipt bytes, original sessions and member campaign delivery record. The current capture audit verified both restored receipts and denied customer, unverified administrator and anonymous access. Switching to the prior image preserved the PDFs, sessions and campaign access rules. Reapplying the current image restored the audit and verified both PDFs again. The rehearsal removed its containers, networks, volumes and archives. The public Mac preview returned the same build before and after. Live financial reconciliation and production sign-off remain open. [VoiceOver verification](#14-december-current-release-pdf-reader-verification).

## 14 December payment capture receipt audit

Verified administrators can check a sandbox receipt against its posted capture and the timestamp from a signed callback or audited recovery. The audit matches the order, payment purpose, amount, original Stripe charge currency and amount when applicable, and whether the funds were posted to the booking or held for review. It also checks issuer presence and the stored PDF's size and SHA-256. The payment release command can require this evidence for its checkout and recovery fixtures. Integration tests exercised signed LKR and SGD Stripe captures, a signed PayHere capture and both gateways' audited recoveries. The audit rejected an altered charge amount and a historical capture without a verified event link. Both migrations, all 142 unit tests and all 59 PostgreSQL integration tests passed. [Receipt audit instructions](README.md#booking-documents).

The Mac preview database passed its restore drill and the updated build passed all eleven release checks. The public Mac gateway rejected an anonymous receipt audit with HTTP 401 and `private, no-store`. The first Vercel check returned an upstream handshake error. Both public relay addresses then passed TLS and readiness, and fresh signed-in Vercel requests confirmed the Mac fingerprint `f317d38e874be7bd8d4b31200ab3441ad536587b7d4666bea933bb26365d09a9`, schema `20261214033000_booking_document_integrity`, and the denial without a StageLink session. Hosted merchant evidence and production issuance remain open. [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December refund and arbitration fee report reconciliation

The sandbox reports require manual PayHere refunds to match the approved rental or arbitration allocation, original reserve and exact journal debit and credit. Standalone Stripe test and manual arbitration fees must match their approved fee-only allocation and both posted entries. A reversal contributes only when it offsets the matching original. Integration fixtures excluded a manual refund with a mismatched approved amount and a Stripe arbitration fee with inconsistent evidence. A balanced manual fee reversal with the wrong debit left the legitimate fee total intact. Both migration runs, all 141 unit tests and all 59 PostgreSQL integration tests passed. The generated API contracts are unchanged. [Finance reporting rules](README.md#analytics).

The Mac database passed its restore drill and the updated preview passed all eleven release checks. The read-only 30-day report matched each sandbox settlement total to the daily series. Live totals remain unavailable. Signed-in Vercel returned the same fingerprint `eebd147f51354f14171e31c1cc2396e2c69b1890b62a06b0784a55ded3a4167c` and schema `20261214033000_booking_document_integrity` as the Mac. The finance report required a StageLink session on both HTTPS routes. [Protected Vercel readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December payout journal checks for finance reports

Administrator and provider sandbox totals require the exact posting for a Stripe test bank settlement or manual payout. The report checks the journal reference, currency, purpose, accounts and amounts, including the payout debit and any retained fee. A reversal also requires a matching original settlement and offsets that posting on its own date. The integration fixtures exercise payout, reversal and replacement flows, a balanced Stripe settlement missing its fee, and a manually reviewed payout with the wrong debit account. Live financial reconciliation remains open. [Finance reporting rules](README.md#analytics).

Both migration runs, all 141 unit tests and all 59 PostgreSQL integration tests passed. Both reports excluded the two incorrect postings, and regenerating API contracts produced no differences. The Mac preview database passed its restore drill and the updated build passed all eleven release checks. A read-only query verified that the 30-day payout totals matched the daily series and that live financial totals remained unavailable. Signed-in Vercel reported the same build fingerprint `95632c91e2c8a9d44f221eadbdfff0dd8873a6acf5fd9eb5101e99701b5c8f8b` and schema `20261214033000_booking_document_integrity` as the Mac. The financial report required a StageLink session on both HTTPS routes. [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December booking invoice agreement audit

A verified administrator can check whether a sandbox invoice matches its accepted quotation and agreement, contains saved issuer details, and has a private PDF matching its recorded size and SHA-256. The audit rejected an altered and rehashed agreement, a different invoice amount, missing issuer details and an incorrect source. It reported separate outcomes for damaged, missing, pending and older PDFs without a fingerprint. The test issued and downloaded the invoice through the normal rental booking and worker flow. Both migrations, all 141 unit tests and all 59 PostgreSQL integration tests passed. The active Mac database passed its restore drill. Production document issuance still requires an authorized issuer and a confirmed production transaction. [Invoice audit instructions](README.md#booking-documents).

All eleven Mac release checks passed. The Mac HTTPS gateway returned HTTP 401 and `private, no-store` for an anonymous audit. Signed-in Vercel reached the new route and rejected access without a StageLink session. Its readiness response matched the Mac fingerprint `532101f3bd59225a00c4b1956741c3fcebe1f52b41e5a48ce4fa687eb6bbdebb` and schema `20261214033000_booking_document_integrity`, with PostgreSQL and Redis healthy. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December Stripe rental and arbitration payout statement verification

The staging checker matches each Stripe bank settlement PDF to the document ID returned by the payout ledger audit. Active payouts require fresh Stripe evidence for the same paid bank payout, account, transfer and balance transaction. Historical reversals require both private PDFs and exact compensating ledger entries. Rental and arbitration checks also match the payout, retained fee and confirmed customer refunds to the approved allocation.

Both migration runs, all 141 unit tests and all 59 PostgreSQL integration tests passed. The isolated integration suite exercised the checker against rendered private PDFs, posted settlements and reversals for a rental claim and arbitration awards, using a simulated Stripe provider. The Mac preview database passed its restore drill. PayHere and Stripe Connect hosted settlement evidence remain open. [Staging verification command](README.md#verify-payout-statements-on-staging).

The Mac build passed all eleven release checks. Its HTTPS gateway denied an anonymous Stripe settlement audit with HTTP 401 and `private, no-store`. Signed-in Vercel and the Mac returned fingerprint `5a4cc1bcf6baac8cc46a3ee64d9e111deb5cf3514482c5768b7e752ce469c31d`, schema `20261214033000_booking_document_integrity`, and healthy PostgreSQL and Redis. [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December refund receipt amounts and issuer audit

Gateway and manually reviewed PayHere refund audits cross-check the refund issuer against the original capture receipt for that booking, order, amount and payment purpose. The Stripe audit requires the saved currency and provider amount for foreign-currency refunds. Regression tests reject missing currency evidence, a changed or missing issuer, and a Stripe amount on manual PayHere receipts. Historical downloads retain their issued bytes. Both migration runs, all 140 unit tests, all 59 PostgreSQL integration tests and the generated contract comparison passed. The active Mac preview database passed its restore drill. Production issuance still requires an authorized issuer and a verified live financial record. [Refund audit](README.md#sandbox-payment-reconciliation).

The deployed build passed all 11 Mac release checks, and the HTTPS gateway returned HTTP 401 with `private, no-store` on an anonymous refund audit. Signed-in Vercel and the Mac returned fingerprint `2ab100b58c129faf475b1a3daa453b98d4648e3bad08c50a3f377f49c7dc1b2d` on schema `20261214033000_booking_document_integrity`. [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December combined preview release for main

The release branch preserves the 24 verified commits from the current Mac build above main commit `1141091895364599df642aca20849a8fb1ad4844`. It includes PR #219 and all four follow-ups through the settlement audit. Both GitHub jobs passed for the deployed code commit `95639abd66ec27e6bb7d1d725fdf3e12ea3dde74`. The release branch adds the current documentation and leaves the runtime code identical to that commit. Direct Mac HTTPS and signed-in Vercel both returned fingerprint `b58f55ef4c22691ae75f39cb0bdef30a803b611c072f5b94c969894820d334db`, schema `20261214033000_booking_document_integrity`, and healthy PostgreSQL and Redis. [Verified code run](https://github.com/Nezz77/StageLink-backend/actions/runs/49225271942) · [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

The current Mac inventory confirmed Stripe test checkout, a local email inbox and a configured Text.lk demo sender. PayHere checkout and retrieval, Stripe test refunds and transfers, SMS delivery and production issuance are disabled or unconfigured. The read-only database snapshot contained no completed payment, payout, issued document or delivered SMS records for the current preview. Previous fixture evidence was collected separately. [Open release checks and required evidence](StageLink-Completion-Backlog.md#evidence-required-for-open-backend-checks).

## 14 December Stripe bank settlement journal audit

A verified administrator can audit the original payout reserve, Stripe transfer, bank settlement, fee postings and linked settlement statement in one database snapshot. A historical reversal also checks the exact compensating postings and reversal statement. The staging checker now requires this audit to match fresh Stripe evidence for the same account, transfer and balance transaction.

Both migration runs, 140 unit tests and 59 PostgreSQL integration tests passed, and the API contracts were regenerated. The integration suite verified the rehearsal's service payout, rental deduction and arbitration settlements, their reversals, and rejected a balanced journal that omitted the required fee. The release checker rejected missing evidence and mismatches. The active database passed its restore drill. All 11 Mac release checks passed and the new route refused anonymous requests with HTTP 401 and `private, no-store`. Signed-in Vercel returned fingerprint `b58f55ef4c22691ae75f39cb0bdef30a803b611c072f5b94c969894820d334db` and schema `20261214033000_booking_document_integrity`, matching the Mac. Provider-confirmed payouts and bank settlement remain open. [Stripe bank payout verification](README.md#sandbox-payment-reconciliation) · [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December signed reminder and campaign release evidence

The communications checker can require both original signed emails for the same controlled recipient. It verifies each message's signed address headers, Message-ID and body, plus the campaign's unsubscribe headers, then checks both accepted delivery records for the same member. The test required authenticated STARTTLS on an isolated Mailpit inbox, rejected invalid relay credentials, matched the two real worker messages to their records, and rejected missing signatures, a different recipient, changed reminder content and a substituted campaign message. The build fingerprint now includes the operator scripts. An isolated source check reproduced the fingerprint and confirmed that changing the communications checker changes it.

Both migrations, 139 unit tests, 59 PostgreSQL integration tests and the contract comparison passed. The active database passed a restore drill, and all 11 Mac release checks passed. Signed-in Vercel matched Mac fingerprint `594a6f8952cf0873b7bc0bcf59a0da6a7acaed8c576d452e11559bd0c28157bf` and schema `20261214033000_booking_document_integrity`. The Mac preview still uses its local inbox and has SMS sending disabled. P17 remains open pending a controlled external inbox and handset verification. [Email release evidence settings](README.md#communication-readiness) · [Protected readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December Stripe connected account release evidence

The release checker now uses the same bank eligibility rules as transfer submission. Preflight checks the connected account's automatic schedule and default standard LKR bank account. Historical bank payout evidence must identify the connected account under test and match the posted settlement. The regressions rejected a missing bank route, an unknown route and evidence from a different or unidentified account. A matching historical settlement could still verify after the account spent its available LKR card balance or changed bank settings.

Both migration runs, 139 unit tests, 59 PostgreSQL integration tests and API contract generation passed. The active database passed the restore drill. The Mac preview passed all 11 release checks on fingerprint `8a688a4801fe90fbe2c9f6cfff358917d04ed5b40debff91ca7e6b1b2c894b99` and schema `20261214033000_booking_document_integrity`. Signed-in Vercel returned the same fingerprint and schema. Anonymous Stripe eligibility requests returned HTTP 401 with `private, no-store`. Provider-confirmed Stripe payout and settlement evidence remains open. [Release checker](README.md#sandbox-payment-reconciliation) · [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December refund reservation funding

The refund reserve check now verifies that the posted debit came from the same booking. Rental claims and arbitration also check the full deposit or hold that funded each allocation. The shared check covers refund execution and audit, rental deductions, and new arbitration fee settlement. A PostgreSQL regression supplied a fully credited reserve funded by another booking. The API checked the Stripe capture, returned HTTP 409, left the reserve balance intact and created no refund execution. All 136 unit tests, 59 PostgreSQL integration tests, both migration runs and the generated contract comparison passed.

The Mac preview passed its database restore drill and all eleven release checks. Signed-in Vercel matched the Mac fingerprint `cec8c547f5854f4188bc21245230e4e6da0f39317bb447b25b4a3ca42eca1650` and schema `20261214033000_booking_document_integrity`, with PostgreSQL and Redis healthy. The public HTTPS relay returned HTTP 401 with `Cache-Control: private, no-store` for an anonymous arbitration read. The previous image remains available for rollback. Hosted payment-provider settlement evidence remains open. [Protected readiness route](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 14 December current protected Vercel verification

Signed-in Safari reached the protected StageLink readiness route and returned build `f00a2793d99fc48872fb4525de197dbbb64bf2e072549df5e16aeba376cef027`, schema `20261214033000_booking_document_integrity` and healthy PostgreSQL and Redis. These values matched the direct Mac HTTPS response. The unsigned Vercel request returned HTTP 302.

With access to the Vercel preview and without a StageLink session, the private booking PDF download and administrator Stripe transfer reads returned StageLink `UNAUTHORIZED` for synthetic identifiers. No booking records or provider accounts were needed for these two access checks. [Protected readiness route](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready) · [Combined release PR #219](https://github.com/Nezz77/StageLink-backend/pull/219).

## 14 December current release PDF reader verification

The exact Mac worker image on fingerprint `9c31aea789023b5cffc1d2b9b59399e27f4e3774ed88c1718b9648c3e3ebfdbd` rendered all twelve synthetic booking PDFs with networking disabled. All twelve passed veraPDF 1.30.4 PDF/UA-1 validation and Poppler's tagged heading and label/value order checks. The PDFs matched the earlier Safari accessibility tree samples byte for byte. A visual check reviewed the rendered pages, including the long issuer and address fields, two-currency Stripe receipts and both settlement reversals.

On macOS 26.6.2, VoiceOver in Preview announced the heading, all 135 label-and-value pairs in order, and the closing sandbox notice across twelve documents. The walkthrough captured the actual spoken phrases after VoiceOver navigation. It covered the different Stripe charge and refund currencies, the long issuer fields, and the original journal and status in both reversal statements. All twelve sample hashes also matched the files exported by Mac build `6f331a2b80087e1bcd3f5de0bb6bd621faba0e6db9b349776532f8e3883ff328`. The local synthetic transcripts and hashes are saved at `local-preview/qa/voiceover-9c31aea/voiceover-results.json`. P18 still requires live financial reconciliation and final production sign-off. [PDF validation and manual sign-off](README.md#booking-documents) · [Apple VoiceOver reading controls](https://support.apple.com/en-ie/guide/voiceover/vo2706/10/mac/27).

VoiceOver then repeated the spoken walkthrough in Preview for all twelve PDFs exported by the running Mac worker on fingerprint `2ab100b58c129faf475b1a3daa453b98d4648e3bad08c50a3f377f49c7dc1b2d`. The heading, all 135 label-and-value pairs, and the closing sandbox notice matched the earlier walkthrough in order. All twelve exports passed PDF/UA-1 and matched the earlier sample hashes. The local transcript and hashes are saved at `local-preview/qa/voiceover-9c31aea/voiceover-recheck-2ab100b.json`.

VoiceOver in Preview passed a fresh walkthrough of all twelve PDFs from Mac build `f317d38e874be7bd8d4b31200ab3441ad536587b7d4666bea933bb26365d09a9`. It announced each heading, all 135 label-and-value pairs in order, and each closing sandbox notice. A notification interrupted the Stripe charge receipt walkthrough, and a full reread passed. All twelve PDFs passed PDF/UA-1 and matched the earlier sample hashes. The local transcript and hashes are saved at `local-preview/qa/voiceover-9c31aea/voiceover-recheck-f317d38.json`. Production release sign-off remains open.

## 14 December current release financial rehearsal

The same Mac build passed a private HTTPS rehearsal using disposable services and synthetic records. A LKR 6,000 arbitration hold posted LKR 5,875 to the customer refund reserve and LKR 125 to the fee reserve. Administrator and provider reports matched the posted amounts by UTC day and reporting period. Private evidence access stayed within the permitted roles. Stale, mismatched and unauthorized requests failed, and concurrent retries produced one decision and one journal. The rehearsal made no payment provider calls, live financial totals remained unavailable, and cleanup removed the disposable services and network. The regular Mac release returned the same readiness fingerprint before and after. Live reconciliation and final release sign-off remain open.

## 14 December Stripe LKR payout eligibility

The payout branch checks that the connected account has automatic payouts and a default LKR bank account eligible for standard payouts before it can submit a Stripe test transfer. It also checks the country rules for LKR bank accounts and cross-border transfers. The isolated Docker build passed 134 unit tests and 58 PostgreSQL integration tests. The regression verified that an ineligible bank account left the reserve intact without creating a transfer attempt. An existing attempt could still reconcile after the bank account became ineligible. Both migration runs passed, the generated API contracts matched the repository, and cleanup removed the disposable stack. [Transfer submission requirements](README.md#stripe-test-payout-transfers) · [Payout branch PR #213](https://github.com/Nezz77/StageLink-backend/pull/213).

The active preview database passed a restore drill before deployment. The new API and worker passed all eleven release checks on fingerprint `9c31aea789023b5cffc1d2b9b59399e27f4e3774ed88c1718b9648c3e3ebfdbd` and schema `20261213234000_email_delivery_message_ids`. The HTTPS relay rejected an anonymous Stripe transfer read with HTTP 401 and `Cache-Control: private, no-store`. The previous image is retained for rollback. The project owner supplied the signed-in Vercel readiness response. Its fingerprint, schema and PostgreSQL and Redis status matched the current Mac release.

Both GitHub jobs passed for payout PR commit `6194f01`. The Node job also passed the PostgreSQL restore, generated contract comparison, Compose config check and backend image build. [GitHub Actions run](https://github.com/Nezz77/StageLink-backend/actions/runs/49201479247).

The last read-only check of the configured Singapore Stripe test platform listed LKR as a payment currency. There was no connected destination or positive available LKR balance, and the Mac transfer flag was disabled. Hosted transfer evidence still requires an eligible connected test account, an available LKR card balance, and Stripe confirmation of the transfer and bank settlement. No transfer was submitted. [Stripe country specifications](https://docs.stripe.com/api/country_specs/object) · [Stripe balance](https://docs.stripe.com/api/balance/balance_object).

## 14 December payout reservation funding

Transfer and settlement checks now match both sides of the original reserve journal. They require the service booking's available account, the rental claim's provider reserve, or the arbitration decision's exact provider and fee allocations. A fully credited reserve funded by another booking returned HTTP 409 without submitting a transfer, creating an attempt or changing the reserve. An arbitration regression also rejected a changed provider and fee split with the same gross amount. All 136 unit tests and 59 PostgreSQL integration tests passed. Both migration commands and the generated contract comparison passed. [Backend PR #218](https://github.com/Nezz77/StageLink-backend/pull/218).

The active Mac database passed a restore drill. The new release passed all eleven Mac HTTPS checks on fingerprint `f00a2793d99fc48872fb4525de197dbbb64bf2e072549df5e16aeba376cef027` and schema `20261214033000_booking_document_integrity`. An isolated HTTPS rehearsal on this exact image matched the arbitration reserves to the ledger and reporting period, rejected stale or unauthorized decisions, and created one journal under concurrent replay. It removed the disposable services and made no provider calls. Signed-in Vercel readiness matched this build. Hosted transfers and bank settlement remain open. [Protected preview evidence](#14-december-current-protected-vercel-verification).

## 13 December encrypted reminder and campaign receipt rehearsal

An isolated deployment of Mac build `3982a5845c2472af0caff198e3dc1cf7978e8865a409aaeb731406a46abc4731` sent one synthetic booking reminder and one synthetic single-recipient campaign through authenticated STARTTLS to Ethereal. Both provider captures showed the expected subjects and Message-IDs. The administration check matched each captured header to the same member's accepted delivery record and passed all eight checks. Repeating the worker scans issued no duplicate messages. Cleanup removed the disposable database, Redis and local configuration. The normal Mac preview stayed ready on the same build. Production inbox and handset delivery remain open. [Ethereal test relay documentation](https://nodemailer.com/guides/testing-with-ethereal).

## 14 December one-click unsubscribe signing

The email worker can optionally DKIM-sign both one-click unsubscribe headers for campaign messages. It uses the domain in the configured sender address and requires a paired selector and RSA key. The default relay and Mailpit configuration keep their existing behavior. An offline test verified the signature with an ephemeral key and checked that changing either header invalidates it. No external message was sent.

The isolated Mac candidate `6f331a2b80087e1bcd3f5de0bb6bd621faba0e6db9b349776532f8e3883ff328` passed both migration runs, 136 unit tests, 58 PostgreSQL integration tests and generated contract comparison. In the same image, the production mail client negotiated STARTTLS with TLS 1.3 and sent one authenticated synthetic message to an isolated loopback relay. The relay rejected invalid credentials and saw no plaintext authentication. The signature and body hash verified on the received message, and changing either unsubscribe header invalidated the signature. The container had no external network.

The active preview database passed its restore drill. The Mac API, worker and public HTTPS relay passed eleven release checks on this fingerprint and schema `20261213234000_email_delivery_message_ids`. The preview worker still uses Mailpit with app signing disabled. Signed-in Vercel readiness for this build and actual delivery with a verified external sender and controlled inbox remain open, along with SMS provider and handset evidence for P17. [Backend PR #215](https://github.com/Nezz77/StageLink-backend/pull/215) · [SMTP relay settings](HOSTING.md#use-an-smtp-relay-on-the-mac-preview).

An isolated rehearsal restored the database and private objects together. The current image, rollback image and reapplied release served both synthetic financial PDFs with the original authorized sessions and kept the private campaign receipt and three SMS records available. The public Mac readiness response matched before and after. The rehearsal removed the disposable services, volumes and archives.

## 14 December signed campaign receipt verification

The worker signs the campaign Message-ID alongside the sender, recipient and both unsubscribe headers. The communications checker can verify the original signed campaign email against an independently configured public key. It checks the full body hash and matches the authenticated ID to the accepted delivery record. The isolated test read the original email from Mailpit after actual worker delivery and matched it to the controlled member. Offline regressions rejected an altered body, Message-ID, recipient or unsubscribe header, along with an unsupported partial-body signature, a duplicate Message-ID, a wrong key and an unsigned authentication claim. [Backend PR #217](https://github.com/Nezz77/StageLink-backend/pull/217) · [Operator settings](README.md#communication-readiness).

The exact build passed 136 unit tests, 58 PostgreSQL integration tests and both migration runs. An active preview database restore check passed before the image update. All eleven Mac release checks passed on fingerprint `5ad4b67d753fc68752d670f300327f57acfa1ca7d186a57f46e51113f1f7ae64` and schema `20261214033000_booking_document_integrity`. Signed-in Vercel readiness and P17 delivery to a controlled external inbox and handset remain open.

## 13 December recipient-specific email delivery evidence

The reminder and campaign workers save the exact Message-ID when SMTP accepts the message. The staging checker compares original inbox headers against the saved IDs and the same member's reminder and campaign delivery records. Earlier accepted records keep their status but require fresh messages to supply evidence. The migration and generated API contracts passed locally. The isolated suite passed 133 unit and 58 integration tests, including matches against Mailpit headers, denial for a wrong member, and rejection of a fabricated sender domain or a legacy record without a saved ID.

The Mac preview restored its database into a fresh copy and applied schema `20261213234000_email_delivery_message_ids`. The migration preserved existing values and sequences, left both new columns empty on earlier records, and was a no-op on repeat. The previous image and database remain available for rollback. After correcting the gateway configuration path, all eleven release checks passed on fingerprint `3982a5845c2472af0caff198e3dc1cf7978e8865a409aaeb731406a46abc4731`. The new administrator delivery route returned HTTP 401 with `private, no-store` without authentication. Signed-in Vercel verification for this build, external inbox delivery and handset delivery remain open.

## 13 December release restore and provider evidence

The exact Mac build `6c34b10e0ebb1e844c1e69726d065bf27431f9395095ff2e0cbfc61482d96474` restored one PostgreSQL snapshot and the corresponding private object archive into fresh volumes. The current API and worker, the preceding build `d554c56c5126c5882959566e23bb4d1c2148d180bcb1f3a9b015965f575f1845`, and the reapplied update all served the same two booking receipts byte for byte with the original sessions. The rehearsal also checked verified administrator access rules, three synthetic SMS delivery records and the member's private campaign receipt. Cleanup removed the test stack and archives. The regular preview's readiness response matched before and after.

The public Mac HTTPS relay rejected anonymous requests to fifteen private endpoints on the same build. These covered administrator and member live analytics, booking document list and preview, PDF download, Stripe and PayHere refund audits, payment reconciliation and recovery history, dispute and arbitration reads, both arbitration fee audits, the manual payout audit and a member campaign receipt. Each returned HTTP 401 with StageLink `UNAUTHORIZED` and `Cache-Control: private, no-store`. Checks used synthetic IDs, and the release readiness response matched before and after.

A read-only check of the running API and worker confirmed Stripe test checkout is configured, PayHere checkout and retrieval are unconfigured, and there is no registered document issuer. Mail still routes to the local Mailpit inbox. Text.lk uses the demo sender, and verification, reminder and campaign SMS are disabled on this preview. The rehearsal made no provider calls. The protected Vercel endpoint redirects unsigned clients to sign-in. The project owner opened the signed-in readiness route and supplied its JSON. It matched the direct Mac HTTPS response field for field, including the current fingerprint, schema version and PostgreSQL and Redis status. The manual screen-reader walkthrough and real provider or production evidence remain open.

## 14 December booking PDF download integrity

For new renders, the worker saves the SHA-256 digest and byte length when publishing the PDF under its current claim. The authorized download checks both values before sending bytes. The isolated regression rejected a same-length replacement and a truncated file, distinguished missing storage, rejected an unrelated account and accepted the original bytes after restoration. It also verified that earlier documents without a digest still download. Both migration runs, all 136 unit tests and all 58 PostgreSQL integration tests passed. The generated contracts matched the repository. [Backend PR #216](https://github.com/Nezz77/StageLink-backend/pull/216).

The free Mac preview runs schema `20261214033000_booking_document_integrity` on fingerprint `5d7583e9c1e3d0cc97f6b77bddd05509c03a591d5a4362ade32ea2e7aa33761d`. It restored and migrated a copy of the preview database. Existing values and sequences matched, and the new fields were empty on earlier rows. The original database and image are retained. The HTTPS gateway failed to start with the original Compose base path and recovered after resolving the Caddy file from the repository. All eleven release checks then passed. The twelve PDFs from the deployed worker passed PDF/UA-1 and matched the previous VoiceOver samples byte for byte. Signed-in Vercel readiness and live production issuance remain open.

## 13 December booking PDF upload recovery

An object storage upload error now leaves a valid invoice, receipt or settlement statement pending. A worker retries after the existing PostgreSQL lease expires. The regression simulated a lost response after the object was stored. The worker removed that attempt's object, kept the PDF unavailable during the wait, and published exactly one replacement when two workers tried to recover it. The isolated build passed all 133 unit and 58 integration tests. The twelve PDFs generated by the exact image passed PDF/UA-1 and matched the earlier Safari accessibility samples byte for byte.

The active preview database passed its restore drill. The new Mac API and worker passed all eleven release checks on fingerprint `6c34b10e0ebb1e844c1e69726d065bf27431f9395095ff2e0cbfc61482d96474` and schema `20261213160000_refund_receipt_issuer`. Vercel redirects unsigned requests to sign-in. The project owner confirmed the same build from the signed-in readiness route. The manual screen-reader walkthrough remains open.

## 13 December signed Stripe arbitration settlement and reversal

The Mac ran the Stripe test arbitration rehearsal in an isolated deployment on fingerprint `d554c56c5126c5882959566e23bb4d1c2148d180bcb1f3a9b015965f575f1845` and schema `20261213160000_refund_receipt_issuer`. Hosted Checkout charged SGD 23.36 in test mode and returned to protected Vercel. The signed Stripe callback posted the LKR 6,000 booking advance. StageLink independently retrieved the matching capture.

The customer opened a dispute and was denied access to the decision command. A verified administrator approved LKR 5,900 for the customer and LKR 100 in platform fees, with zero for the artist. Repeating the decision returned the same award. Fee settlement was denied before the refund. Stripe confirmed one SGD 22.97 refund, and the retry returned the same execution. The administrator audit matched the refund to the posting and receipt. The customer could download the private refund PDF and the artist received HTTP 404. StageLink posted and audited the LKR 100 fee, showed the award as settled and reported the refund and fee in the artist's analytics.

A separate SGD 0.39 test refund at Stripe fully refunded the charge. Reconciliation detected the changed Stripe balance, reversed the fee once, restored the reserve and put the award in review. The reversal audit passed and net fee revenue returned to zero. Cleanup removed the temporary webhook, gateway route and disposable services. The regular Mac preview returned the same readiness response before and after. P16 still requires the partial PayHere refund, provider payout and fee settlement evidence. [Stripe sandbox testing](https://docs.stripe.com/testing).

## 13 December signed Stripe rental deposit capture and claim refund

The Mac ran an isolated Stripe test rehearsal on fingerprint `d554c56c5126c5882959566e23bb4d1c2148d180bcb1f3a9b015965f575f1845` and schema `20261213160000_refund_receipt_issuer`. Chrome completed the LKR 1,500 rental deposit in hosted Stripe Checkout and returned to the protected Vercel site. Stripe delivered a signed capture callback to the isolated API. StageLink posted the deposit and independently retrieved the matching paid Checkout Session.

The fixture's customer accepted a damage claim and a verified administrator reserved LKR 1,200 for the customer and LKR 300 for the renter. Stripe confirmed one LKR 1,200 refund, a retry returned the same execution, and StageLink's provider, ledger and receipt audit passed. The customer downloaded both private PDFs. An unrelated account received HTTP 404 and an anonymous request received HTTP 401. The renter's daily and period analytics reported LKR 1,200 refunded and zero payout. P14 still requires evidence of a settled renter deduction and the corresponding PayHere routes.

After the check, cleanup refunded the remaining LKR 300 in Stripe test mode and verified the original test charge was fully refunded. The temporary webhook, gateway route, services and fixture records were removed. The regular Mac preview returned the same readiness response before and after the rehearsal. [Stripe sandbox testing](https://docs.stripe.com/testing).

## 13 December refund reporting journal reconciliation

Administrator and provider analytics count a gateway refund when the posted journal matches its provider reference or audited PayHere recovery, the original refund reserve debit and the corresponding gateway clearing credit. A regression shows that an execution amount that differs from the posting is excluded and that restoring the match restores the total. A valid recovery contributed its exact LKR amount. All 133 unit tests and 58 PostgreSQL integration tests passed in an isolated stack.

The Mac API and worker passed all eleven readiness and gateway checks on fingerprint `d554c56c5126c5882959566e23bb4d1c2148d180bcb1f3a9b015965f575f1845` and schema `20261213160000_refund_receipt_issuer`. The signed-in Vercel readiness page matched the build. The preceding worker build's twelve PDF samples passed PDF/UA-1 and matched the earlier Safari accessibility samples byte for byte. Native viewer access was unavailable for the manual screen-reader walkthrough. Live settlement evidence and manual accessibility sign-off remain open.

## 13 December protected Vercel booking invoice verification

Signed-in Chrome reached the protected Vercel readiness route and reported fingerprint `0ea17dedac96cf246d9558563421fc41ec5948009ae737d1307e1584446d608a`, schema `20261213160000_refund_receipt_issuer`, and PostgreSQL and Redis available. The response matched the direct Mac relay. An unsigned request to Vercel returned HTTP 302. With access to Vercel but no StageLink session, Chrome received StageLink's HTTP 401 from the arbitration route.

A disposable customer signed in, opened a seeded unpaid rental booking and saw its LKR 12,000 invoice and LKR 6,000 advance requirement. The Mac worker rendered the private sandbox invoice, and the booking drawer displayed the PDF and download link. Reload restored the customer session. An unrelated test customer signed in and saw an empty booking list. Cleanup removed all three fixture accounts, StageLink sessions, booking records and the stored invoice. The test created no payment orders. Provider settlement, production document issuance and screen-reader sign-off remain open. [Protected Vercel preview](https://stagelink-git-frontend-nezz77.vercel.app).

## 13 December arbitration settlement status

The arbitration read now uses a single database snapshot to compare the approved allocations with their posted settlement records. It verifies the exact debit and credit for each awarded customer refund and standalone fee. A provider award needs the matching payout order and a valid bank or independently reviewed manual settlement posting. Invalid or conflicting settlement evidence reports `review_required`. The read does not ask a provider to execute or reconcile a payment. [Arbitration workflow](README.md#booking-disputes).

The isolated build passed 133 unit and 58 integration tests. Regressions covered a changed refund amount, the wrong bank settlement journal and a mismatched fee. Valid refund and payout fixtures remained settled, and reversed payments still required review. The active PostgreSQL preview restore passed. All eleven Mac preview checks passed on fingerprint `0ea17dedac96cf246d9558563421fc41ec5948009ae737d1307e1584446d608a` and schema `20261213160000_refund_receipt_issuer`. The public HTTPS relay returned a private, non-cacheable HTTP 401 for an anonymous arbitration read. External settlement for P16 remains open. [Signed-in Vercel verification for this build](#13-december-protected-vercel-booking-invoice-verification).

## 13 December gateway refund capture and receipt audit

The administrator audit now requires a posted capture for the original booking and a customer receipt snapshot that matches the same order, refund execution, refund amount and settlement journal. A Stripe audit checks that the original Checkout Session resolves to the saved PaymentIntent. It also compares the charge's total refunded amount with StageLink's posted refunds and checks the individual refund. The payment and payout verification commands require the new receipt check. The audit only retrieves records. [Audit requirements](README.md#sandbox-payment-reconciliation).

The isolated build passed all 133 unit and 58 integration tests. The regression verified a matching rental refund and rejected a mismatched PaymentIntent, an extra provider refund and a receipt with the wrong amount. The active Mac database passed the restore drill. The Mac API and worker passed all eleven release checks on build `066e7c0e662b34663fb1f99d92219e07896d49ba991f6906a5bda80071a535d9` and schema `20261213160000_refund_receipt_issuer`. An anonymous request to the deployed audit returned HTTP 401 with `private, no-store`. This rollout used no provider transactions. Vercel redirected the unsigned readiness request to sign-in. Verification in a signed-in browser and the real provider release checks remain open.

## 13 December Stripe refund submission balance check

Stripe test refunds for cancellations, rental claims and arbitration now compare the captured charge's refunded amount with StageLink's posted refunds in the charge currency before submitting. New submissions require an undisputed charge, sufficient remaining balance and no other open refund on the same order. An existing refund can still be retrieved and reconciled. A retry that would send a new request checks the charge balance again. [Stripe Charge object](https://docs.stripe.com/api/charges/object).

The isolated candidate passed 133 unit tests, 58 integration tests and PostgreSQL restore. The tests blocked a rental refund when another refund appeared in Stripe and kept both the customer refund and renter deduction reserved. They also blocked a repeat submission when the provider and ledger totals differed, and recovered the original execution when its matching provider receipt became visible. Generated API contracts matched the previous versions.

The active Mac database passed its restore drill. The API and worker passed eleven release checks on fingerprint `b25fbf7cf22cfce9fe4269cead6e23227f3d7ee8feb5cfcd789e2f3fb515b232` and schema `20261213160000_refund_receipt_issuer`. The rental refund route rejected an unsigned request with HTTP 401, and refund submission stayed disabled on the regular preview. This release check sent no refund. P14 still requires signed rental capture and settlement evidence.

## 13 December Stripe test rental refund adapter

The current Mac worker ran its Stripe refund adapter against a LKR 1,500 PaymentIntent created with Stripe's documented sandbox payment method. Stripe confirmed one LKR 1,200 partial refund and showed LKR 300 still captured. StageLink recovered the same refund on retry and rejected a mismatched amount. Cleanup refunded the remaining LKR 300 in test mode. This check exercised the provider adapter without posting to the StageLink ledger. [Stripe sandbox testing](https://docs.stripe.com/testing).

In a separate rental rehearsal, StageLink created an LKR 1,500 deposit Checkout Session. Stripe presented an hCaptcha challenge in the automated browser, so the session stayed unpaid. The test closed the session and removed its webhook and disposable services. The Mac preview's configuration and readiness matched before and after. P14 still requires a signed capture for the rental and a verified claim refund, deduction payout and applicable PayHere settlement. [Rental refund and payout procedures](README.md#deposit-claims).

## 13 December receipt recovery on the current Mac build

An isolated rehearsal restored PostgreSQL and private object storage to fresh volumes. The running Mac image `7a12277fe37539ee6b6f211aebe4177c202f351bdd52be22f64caa2f87f3cab1` and its rollback image `a26d6fd5671815ee9d6c19e53e66211e74cfed376150ca30be6340b405cd5a95` used schema `20261213160000_refund_receipt_issuer`. Both served the original LKR receipt and the two-currency receipt byte for byte to the original customer and verified administrator sessions. The regional receipt preserved the fictional issuer snapshot, the LKR ledger amount and the SGD charge. Anonymous, unrelated and unverified viewers were denied as expected.

The restored SMS verification, reminder and campaign records retained their receipt identifiers and timestamps. The member campaign receipt stayed private on both images. Reapplying the current image passed all eight SMS audit checks with simulated provider responses. The original Mac preview returned identical readiness before and after the rehearsal. Cleanup removed the temporary services, volumes and archives.

The current Mac worker generated twelve synthetic PDFs in a network-isolated container. All twelve passed veraPDF 1.30.4's PDF/UA-1 profile and the Poppler heading and field order check. The files matched the earlier Safari accessibility-tree samples byte for byte. Actual screen-reader output still needs a manual walkthrough. The combined review's Node and Python jobs passed at runtime commit `ff7bf21`. [GitHub checks](https://github.com/Nezz77/StageLink-backend/actions/runs/49131287509).

A read-only inventory of the running Mac API, worker and database confirmed Stripe test checkout configuration, no PayHere checkout or retrieval configuration, no registered document issuer and no confirmed SMS, payment or settlement fixtures in the active preview. Email still goes to Mailpit. Text.lk still uses the demo sender and all SMS sending flags are disabled. The rehearsal contacted no payment or SMS provider. The protected Vercel route still redirects unsigned requests to sign-in. Signed-in verification of this build, real provider settlement evidence and final P18 sign-off remain open. [Combined backend review](https://github.com/Nezz77/StageLink-backend/pull/197).

## 13 December Text.lk receipt audit

The staging worker can check existing Text.lk receipts for a controlled member's completed OTP verification, booking reminder and promotional campaign. The audit requires locally delivered records for the same recipient and three distinct provider IDs before requesting any receipts. It uses GET requests, works with delivery disabled and returns check results without recipient or provider identifiers.

The isolated candidate passed 133 unit tests, 58 integration tests and the PostgreSQL restore check. Simulated Text.lk responses verified receipt matching and rejected a mismatched recipient. The active preview database passed its restore drill before the API and worker were updated. All eleven Mac preview checks passed on fingerprint `7a12277fe37539ee6b6f211aebe4177c202f351bdd52be22f64caa2f87f3cab1` and schema `20261213160000_refund_receipt_issuer`. The deployed audit rejected missing fixture records before requesting provider receipts. This run sent no messages. P17 still requires delivery to a controlled real inbox and handset. [Audit command](README.md#staging-sms-delivery-evidence).

## 13 December payout and SMS gateway privacy checks

The release verifier now checks the manual payout audit and member SMS campaign receipt through the direct public Mac HTTPS relay. Both routes must return StageLink's HTTP 401 response with `Cache-Control: private, no-store` for an anonymous request. Tests rejected exposed results, proxy-generated sign-in responses and cacheable denials.

All eleven release checks passed against the Mac preview on fingerprint `a26d6fd5671815ee9d6c19e53e66211e74cfed376150ca30be6340b405cd5a95` and schema `20261213160000_refund_receipt_issuer`. Requests used synthetic IDs and supplied no credentials. The signed-in Vercel check still requires browser access. The combined backend review passed both GitHub checks. [GitHub workflow](https://github.com/Nezz77/StageLink-backend/actions/runs/49103010339).

## 13 December combined backend review

The integration branch includes all 18 review heads from backend PRs #179–#196. Its server build matches the running Mac payout audit fingerprint `a26d6fd5671815ee9d6c19e53e66211e74cfed376150ca30be6340b405cd5a95` on schema `20261213160000_refund_receipt_issuer`. The combined review brings the provider checks, private documents, communications evidence and release verification together against `main`. The open checklist items still require provider, production or manual release evidence.

## 13 December payout statement verification against the ledger

When a payout order is supplied, the statement verifier now requires the matching manual payout ledger audit as well as the review record and private PDF. Missing audits, a mismatched order or amount, an unverified reserve and inconsistent reversal evidence fail the check. The provider, administrator and customer PDF access checks still run.

The isolated Mac test image passed 133 unit tests and twelve payout and refund integration tests. Those tests exercised the actual audit and PDF endpoints for a service payout reversal, a rental deduction and a dispute award. External bank and payment-provider evidence remains required. [Payout statement command](README.md#verify-payout-statements-on-staging).

## 13 December manual payout ledger audit

The administrator can audit a specific manual sandbox payout revision. The read-only check matches the original reserve, independent review, settlement debits and credits, and the private statement snapshot. For a reversal it verifies that the same accounts and amounts were offset and that a separate statement references the original journal.

The isolated Mac candidate passed 132 unit tests and twelve focused payout and refund integration tests. Pending reviews, unrelated actors and a statement with a mismatched amount failed their checks. Production banking still requires an authorized payout route and independent bank evidence. [Manual payout audit](README.md#verify-payout-statements-on-staging).

The exact Mac candidate passed all 132 unit tests and 58 integration tests. The active database passed its restore drill before deployment. The API and worker reused schema `20261213160000_refund_receipt_issuer` and the public HTTPS relay returned fingerprint `a26d6fd5671815ee9d6c19e53e66211e74cfed376150ca30be6340b405cd5a95`. All nine release checks passed. An unsigned request to the new audit returned HTTP 401 with `private, no-store`. The previous image is retained as `stagelink-backend:rollback-before-manual-ledger-audit`. Vercel continued to require sign-in. Browser access was unavailable for signed-in verification of this build. [Backend PR #195](https://github.com/Nezz77/StageLink-backend/pull/195).

## 13 December email delivery evidence matching

The communications verifier can match the original inbox Message-IDs for a booking reminder and a one-recipient campaign to their accepted administrator records. The isolated test used the real SMTP worker functions, a private Mailpit inbox and the administrator APIs. Both messages matched, and substituted Message-IDs were rejected. The verifier returns check results without exposing inbox headers or credentials.

The current Mac preview passed the no-send SMTP connection check and both administrator reminder queue reads. Mailpit is reachable in development mode, so the encrypted SMTP check failed as expected. Email and SMS reminders were disabled. Text.lk was configured. The diagnostic sent no messages. The temporary administrator and session were removed. P17 still requires external inbox and handset delivery. [Email evidence settings](README.md#communication-readiness).

## 13 December hosted verification PDF access and revocation

All ten verification PDF checks passed through the public HTTPS relay to Mac build `067a58e439e5ebce61beb9fabf5a77f82f60ee60f4f8a44686a20b429e92cb6c` on schema `20261213160000_refund_receipt_issuer`. The owner downloaded ready synthetic PDFs for both pending and closed cases. A verified administrator received the same bytes as the owner for the pending case. An unverified administrator, an unrelated user and unsigned download requests were denied. Successful downloads had private, non-cacheable attachment headers.

After the fictional case was closed, the existing administrator URL returned HTTP 401 and a new grant returned HTTP 404. The existing owner URL still returned the same PDF bytes until its session was revoked. It then returned HTTP 401. The rehearsal seeded ready synthetic files to verify hosted delivery and access transitions. Cleanup verified that the fixture accounts, sessions, cases and stored objects were removed. P16 still requires settlement evidence for the hosted arbitration flow. [Verification PDF smoke check](README.md#provider-verification).

## 13 December checkout recovery verification for both gateways

The read-only payment verifier can require separate recovery orders for Stripe and PayHere alongside their signed-callback checkout orders. It checks each recovery's history and current gateway evidence and rejects a fixture assigned to the wrong gateway. The earlier single-order check is still available when working with one fixture.

The isolated Mac test image passed 132 unit tests and six payment reconciliation and recovery integration tests. Tests used simulated providers and the same API build and schema as the Mac preview. The Mac relay remained ready on fingerprint `067a58e439e5ebce61beb9fabf5a77f82f60ee60f4f8a44686a20b429e92cb6c`. This update changes the verifier only. P11 still needs the actual PayHere capture and recovery evidence and a supported Stripe Connect account. [Payment verification settings](README.md#sandbox-payment-reconciliation).

## 13 December refund receipt issuer continuity

New Stripe and PayHere sandbox refund receipts inherit the registered issuer snapshot from the exact original capture receipt. This also covers independently reviewed manual PayHere refunds. The PostgreSQL migration adds the snapshot when a new refund receipt is inserted. Existing records keep their stored snapshots and PDF files. The API contract exposes the optional issuer on the refund snapshot.

The isolated Mac test image applied the migration twice, with the second run reporting no pending migration. All 130 unit tests and the refund execution integration suite passed. Fixtures verified that the customer PDF retained the original issuer after configuration changed and that a different payment on the same booking did not inherit it. The tests used simulated providers and a disposable database. P13 still requires an authorized issuer and a confirmed live financial record.

The full candidate passed 130 unit tests and 58 integration tests. The active Mac database passed its restore drill before cutover. Application rows and sequences matched across the database copy and the new migration. The gateway initially resolved its Caddy configuration outside the repository, then restarted with the correct Compose base path. All nine release checks passed on fingerprint `067a58e439e5ebce61beb9fabf5a77f82f60ee60f4f8a44686a20b429e92cb6c` and schema `20261213160000_refund_receipt_issuer`. The previous database and image are retained as the pre-cutover recovery point. The image is tagged `stagelink-backend:rollback-before-refund-issuer-20261213_161925`.

The deployed worker image produced separate Stripe, PayHere and manual refund samples with maximum-length issuer fields. All three passed automated PDF/UA-1 validation. The protected Vercel preview still redirects unsigned requests to sign-in. Signed-in verification for this new build remains open because local browser access was unavailable. [Backend PR #191](https://github.com/Nezz77/StageLink-backend/pull/191).

## 13 December current booking PDF accessibility

The exact running worker image, fingerprint `0077950c751dab695488c3f2901c5ea11356289f16dbb410e81650d2feb06616`, generated all twelve synthetic booking PDFs with networking disabled. All twelve passed the automated veraPDF 1.30.4 PDF/UA-1 profile and matched the files from the preceding Safari accessibility tree review byte for byte. This includes the two-currency Stripe charge and refund receipts, rental and manual refund receipts, and bank and manual settlement reversals. The Mac denied native screen capture, so VoiceOver output remains unverified. [VoiceOver text navigation](https://support.apple.com/guide/voiceover/vo2706/mac) · [Earlier Safari review](#13-december-booking-pdf-reader-verification).

## 13 December protected preview access verification

The signed-in Chrome session reached the protected Vercel readiness route. It returned `ready`, with PostgreSQL and Redis up, schema `20261213120000_stripe_receipt_currency` and build fingerprint `0077950c751dab695488c3f2901c5ea11356289f16dbb410e81650d2feb06616`. All four values matched the public Mac relay. An unsigned request to the Vercel readiness route returned HTTP 302.

With Vercel access and no StageLink session, Chrome received StageLink's 401 response from administrator analytics and the member campaign receipt route. The direct Mac receipt request returned HTTP 401 with `Cache-Control: private, no-store`. The verified Vercel connection supports the current release. External inbox and handset delivery and production sign-off remain open. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 13 December current preview restore and rollback

An isolated Mac rehearsal upgraded from fingerprint `5b65f99524f3838892607456eadaf810336ae91a32bd5d57df45105f935fa7df` to the current preview fingerprint `0077950c751dab695488c3f2901c5ea11356289f16dbb410e81650d2feb06616`. Restoring PostgreSQL and private object storage into fresh volumes preserved a synthetic LKR payment receipt and a synthetic receipt for an SGD charge on an LKR booking byte for byte. Both releases served the PDFs to the original customer and verified administrator sessions, denied anonymous and unauthorized actors, and marked authorized responses `private, no-store`.

The member's synthetic campaign delivery receipt survived the restore. The prior release returned 404 for the campaign receipt route and retained its database record. Reapplying the current release recovered the same receipt for its owner and denied unrelated and anonymous requests. The public Mac readiness response matched before and after the rehearsal. Cleanup removed the isolated services, volumes and temporary archives. The rehearsal used no live payments or SMS. Final release sign-off remains open.

## 13 December current provider gate inventory

The public Mac relay, API and worker matched fingerprint `0077950c751dab695488c3f2901c5ea11356289f16dbb410e81650d2feb06616` and schema `20261213120000_stripe_receipt_currency`. A read-only inventory compared the two services' configuration and counted evidence in the active preview database without reading individual records. The active database contained no posted checkout captures, capture recoveries, settled refunds, Stripe bank settlement journals, ready booking documents or confirmed SMS delivery records. The earlier rehearsals ran on separate fixtures.

| Checklist | Current evidence | Required next evidence |
| --- | --- | --- |
| P11 checkout and recovery | Stripe test checkout is configured. PayHere checkout and retrieval are unconfigured. Stripe's Singapore test account lists LKR for charges, reports charges disabled, and has no positive LKR card balance or connected account. | Configure the PayHere sandbox checkout and retrieval for one merchant and verify a signed capture and recovery. Confirm a supported Stripe Connect route with a connected account. |
| P12 refunds and transfers | Stripe test refund and transfer execution and PayHere sandbox refund execution are disabled in the running preview. | Verify refund settlement in each test provider and a test transfer and settlement over the supported LKR route. |
| P12 manual bank payout | Manual sandbox payout reconciliation is disabled in this preview. Production bank execution is unavailable. | Confirm an authorized bank payout route and reconcile independently reviewed execution to its original reservation. |
| P13 production documents | Registered issuer configuration is absent. Production document issuance is unavailable. | Use the authorized issuer and confirm private delivery of a production document linked to a verified live financial record. |
| P14 rental deductions | The simulated and independently reviewed refund checks passed in isolated rehearsals. This preview has no reviewed PayHere refund settlement. | Match a hosted claim's customer refund and provider deduction against provider and bank evidence, the posted journals and private documents. |
| P16 arbitration | Private evidence access and synthetic awards passed in earlier rehearsals. External settlement evidence remains outstanding. | Match a hosted award's refund, provider payout and fee records to the settled amounts and the ledger. |
| P17 hosted delivery | The worker uses Mailpit without SMTP authentication. Text.lk is configured with the demo sender. Verification, reminder and campaign SMS are disabled. | Verify controlled external inbox and handset delivery and match the receipts to the member and administrator records. |
| P18 release sign-off | The sandbox ledger and analytics matched in the isolated HTTPS rehearsal. Live financial totals and live money movement are disabled. | Reconcile live settlements, finish the screen-reader walkthrough and record final release sign-off. |

The Stripe check used read-only account, balance, country and connected-account requests. It created no transactions. [Stripe account list](https://docs.stripe.com/api/accounts/list) · [Stripe balance](https://docs.stripe.com/api/balance/balance_object).

## 13 December gateway refund verification for payouts

The payout statement checker now binds each gateway refund execution to the same claim or arbitration item, payment order and approved amount. It requires the current provider and posted journal audit before passing. The simulated PayHere arbitration passed with a confirmed refund and failed when that payment returned to processing. The Stripe rental test passed with a matching audit and rejected an unconfirmed refund or a different amount. The verification reads provider records through the existing API and makes no refund submissions. Hosted provider settlement remains open.

## 13 December PayHere partial refund evidence

The sandbox probe now saves its request and normalized outcome in the same exclusive local attempt record. A follow-up observation verifies that the payment, capture and requested refund match the original fixture. Legacy and interrupted records keep the duplicate-submission guard. Simulated provider tests verified exact amounts, response loss, concurrent submissions and the read-only repeat check. The Mac preview stayed ready on its existing fingerprint because the update only changes the verification command. No PayHere call was made for this rehearsal. The documented payment status alone cannot verify the exact settled partial amount, so P14 and P16 still need the sandbox merchant evidence. [PayHere Retrieval API](https://support.payhere.lk/api-%26-mobile-sdk/retrieval-api).

## 13 December current release financial rehearsal

The exact Mac preview image with fingerprint `0077950c751dab695488c3f2901c5ea11356289f16dbb410e81650d2feb06616` ran in a disposable private HTTPS stack. A synthetic LKR 6,000 Stripe capture funded an arbitration reserve of LKR 5,875 for the customer and LKR 125 in fees. The ledger and administrator and provider reports agreed for the posting day and the entire period. A second provider saw zero amounts for that booking. The live report withheld all financial totals and preserved the operational booking counts, both for each day and for the full period. The payment capabilities response kept live money movement, production documents and manual bank payouts disabled.

The rehearsal verified private dispute evidence, rejected unauthorized, stale and mismatched-capture decisions, and produced one decision and journal on concurrent replay. The synthetic award remained awaiting the gateway. The check made zero provider calls, and cleanup removed all isolated services. The active preview stayed ready on the same fingerprint. Production financial reporting still needs confirmed live settlement evidence.

## 13 December member campaign delivery verification

The staging SMS check now matches the controlled member's campaign receipt to the administrator's campaign, schedule and delivery totals. The member API returns only that account's delivery status and timestamps. Isolated PostgreSQL and simulated provider responses verified queued, delivered and skipped states, access denial for accounts outside the audience, and continued access to past delivery after opt-out. The exact image for `72ffc72` passed 127 unit tests, 58 integration tests and both migration runs. [Backend PR #183](https://github.com/Nezz77/StageLink-backend/pull/183).

The active preview database passed its restore drill. The Mac API and worker passed all nine release checks on fingerprint `0077950c751dab695488c3f2901c5ea11356289f16dbb410e81650d2feb06616`. An anonymous campaign receipt request returned HTTP 401 with `private, no-store`. The previous image is retained as `stagelink-backend:rollback-before-member-campaign-delivery`. The signed-in Vercel readiness route matched this image and rejected a campaign receipt request without a StageLink session. Delivery to a controlled external handset and inbox remains open. [Protected preview evidence](#13-december-protected-preview-access-verification).

## 13 December booking PDF reader verification

The exact running Mac worker build, fingerprint `5b65f99524f3838892607456eadaf810336ae91a32bd5d57df45105f935fa7df`, generated twelve synthetic booking PDFs. All passed veraPDF 1.30.4's PDF/UA-1 profile and Poppler's heading and label/value order check. Safari exposed the heading, ordered financial fields and final sandbox label in its accessibility tree for all twelve. The capture and refund examples exposed the LKR ledger and foreign-currency amounts separately. The rendered maximum-length issuer invoice and manual refund receipt had legible fields with no overlap. The reproducible exporter shares fixtures with the unit test. A manual screen-reader walkthrough and live financial sign-off are still open. [Reading order technique](https://www.w3.org/WAI/WCAG22/Techniques/pdf/PDF3).

## 13 December payout release check

The payout statement smoke check reads the latest manual PayHere refund review for each rental deduction or arbitration refund. It matches the audit to the same order, booking, allocation and amount before accepting the settlement. The isolated StageLink API verified both allocation types and rejected an audit that reported the wrong amount while the provider and administrator still received matching private payout PDFs. The check uses existing staging credentials. The Mac readiness fingerprint still matches the [manual refund audit release](#13-december-manual-payhere-refund-audit). External bank settlement evidence remains open.

## 13 December manual PayHere refund audit

The manual refund audit matches the approved rental or arbitration allocation to the independent review, original reserve, exact settlement journal and receipt snapshot. The isolated gateway fixtures passed for rental and arbitration refunds. Pending reviews, evidence for a different order, unauthorised users and a receipt with the wrong amount were rejected. The audit reads StageLink's evidence. The release criteria still require external proof for an actual bank transfer. [Backend PR #180](https://github.com/Nezz77/StageLink-backend/pull/180).

The exact Mac image for `1e4b3fc` passed 126 unit tests, 58 PostgreSQL integration tests and two isolated migrations. The active database passed a restore drill before rollout. The Mac API, worker, private services and HTTPS relay passed all nine release checks. The unsigned refund audit returned HTTP 401 with `private, no-store`. The signed-in Vercel readiness route and the Mac relay both returned fingerprint `5b65f99524f3838892607456eadaf810336ae91a32bd5d57df45105f935fa7df`. The previous image is retained as `stagelink-backend:rollback-before-manual-refund-audit`.

## 13 December payment recovery release verification

The Mac API and worker ran build `79a9c15` with schema `20261213120000_stripe_receipt_currency`. The exact image passed 126 unit tests, 58 PostgreSQL integration tests and two isolated migration runs. The payment release check now requires the recovery history, the original posted capture and fresh provider evidence. Simulated Stripe and PayHere responses verified that the check flags a refunded charge, a changed PayHere payment reference and missing proof. The recovered payment stays in administrator review. [Backend PR #179](https://github.com/Nezz77/StageLink-backend/pull/179).

The public Mac relay and signed-in Safari on the protected Vercel readiness route both returned fingerprint `17c43604b0c043499368008d605639498dacd499f39be63b826f004f4fa84aef`, with PostgreSQL and Redis up. The Mac passed all nine readiness and gateway checks. Anonymous reconciliation returned HTTP 401 with `private, no-store`. The active preview database passed a restore before rollout, and the preceding image is retained as `stagelink-backend:rollback-before-current-payment-recovery`. The active preview has no captured payment recovery fixture. PayHere sandbox and Stripe Connect release evidence remain open. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 13 December PDF accessibility rollout

The Mac API and worker ran build `f2e2044` on the existing `20261213120000_stripe_receipt_currency` schema. Six synthetic documents exported by the exact image passed veraPDF's automated PDF/UA-1 profile, including the accented issuer samples. The exact image passed 125 unit tests, 58 PostgreSQL integration tests and two isolated migration runs. A restore of the active preview database matched its rows and schema before deployment.

The public HTTPS relay returned fingerprint `0db2de879dddc2b430f9e062006ecaed9dacc1a87290d76e28128ad5ee7df53e`. All nine readiness and gateway checks passed after cutover. The previous Mac image is available as `stagelink-backend:rollback-before-pdfua-f2e2044`. The protected Vercel preview still redirects unsigned requests to sign-in. Signed-in Vercel verification and screen-reader sign-off remain open. [Release PR](https://github.com/Nezz77/StageLink-backend/pull/178) · [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 13 December tagged booking PDF and Stripe release

The Mac API and worker ran build `feb3ce7` on the existing `20261213120000_stripe_receipt_currency` schema. The exact image passed 125 unit tests, 58 PostgreSQL integration tests, and two migration runs on a disposable database. The API contracts regenerated without drift. Before cutover, a restore of the active preview database matched rows, sequences, constraints, indexes, triggers and routines.

In an isolated upgrade and rollback, the previous worker issued a fictional LKR receipt and the new worker issued a tagged receipt with an LKR ledger amount and SGD charge. Restoring the database and private object store preserved both PDFs byte for byte. Both builds served the same documents to the original customer and verified administrator sessions and rejected the other actors. The tagged receipt kept its heading and the two currency fields in reading order through the restore, rollback and reapplication. The disposable databases, services and archives were removed. [Tagged PDFs](https://github.com/Nezz77/StageLink-backend/pull/177).

The Mac relay reported fingerprint `5f4a9498ec7f4c4232dacec91b86c92a32a2d7209652eaedab36c906d469329b` and passed all nine readiness and gateway checks after cutover. The previous image is retained as `stagelink-backend:rollback-before-tagged-pdf-stripe-feb3ce7`. The deployed Stripe test diagnostic confirmed LKR presentment appeared in the Singapore platform country specification. The account reported charges disabled and no LKR card balance entry. The signed-in Vercel check, screen-reader sign-off, and provider settlement remain open. [Stripe test diagnostic](https://github.com/Nezz77/StageLink-backend/pull/175) · [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 13 December SMS verification and gateway release

The Mac API and worker ran candidate `077b0d0` on the existing schema `20261213120000_stripe_receipt_currency`. A confirmed Text.lk delivery failure clears the pending verification code and encrypted payload while retaining the masked failure in history. The worker also clears previously retained payloads for failed deliveries. The exact image passed 123 unit tests, 58 PostgreSQL integration tests, and two migration runs on an isolated database. The restore drill on the active preview database matched its rows, sequences, constraints, indexes, triggers and routines before the cutover. [SMS fix](https://github.com/Nezz77/StageLink-backend/pull/173).

The API, worker, FastAPI and public relay passed the expanded release check. The relay returned fingerprint `736442faaa99570876d965dce72bcb5f66c56f5fa24e561a10fdb493b34bb89e`, denied anonymous analytics, PDF download and fee audit requests with `private, no-store`, and returned HTTP 404 for the internal readiness and API documentation routes. The previous image is retained as `stagelink-backend:rollback-before-sms-receipts-077b0d0`. Vercel continued to redirect unsigned requests to sign-in. Verified delivery to a real handset, deployment of a real SMTP relay and the signed-in Vercel check for this candidate remain open. The Mac preview uses Mailpit with Text.lk sending disabled. [Gateway checks](https://github.com/Nezz77/StageLink-backend/pull/172) · [Protected preview](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

### Signed-in booking chat through the Mac relay

The direct Mac HTTPS relay reported the deployed fingerprint for `077b0d0` and passed all 14 conversation checks. A synthetic customer and renter signed in through the normal endpoint and each opened the same private booking. Both connected over WebSocket. After one participant disconnected, the other sent a message. The returning participant rejoined, recovered the missed message in REST history, and received the next live update. The other participant saw the saved read receipt, and an exact retry returned the same message ID with one row written.

The relay returned HTTP 404 to the unrelated account and HTTP 401 to an unsigned request with private, non-cacheable responses. Logout revoked the renter's session and denied a subsequent history request. The three accounts, sessions, booking, messages and read receipts were removed and verified absent from PostgreSQL. This rehearsal used the configured Vercel origin against the direct Mac backend. Signed-in verification through the Vercel deployment remains open.

## 13 December Stripe and communications release candidate

The Mac API and worker ran candidate `9032b5e` on schema `20261213120000_stripe_receipt_currency`. The exact image passed 123 unit and 58 PostgreSQL integration tests. The API, worker, FastAPI, HTTPS relay and anonymous administrator access checks passed. The relay returned fingerprint `40cab0f54cb0d24abc00b4bb4fafd10f3c6fa22b3f474e3f8d4f3a9bb41d9381`. The restore of the active preview database matched table contents, sequences, constraints, indexes, triggers and routines. The preceding image is available under `stagelink-backend:rollback-before-external-smtp-9032b5e`. The Vercel readiness route redirected anonymous requests to sign-in. [Tested source](https://github.com/Nezz77/StageLink-backend/commit/9032b5e).

The Stripe reconciliation report now reads the charge as well as the Checkout Session. It compares refunds in the original charge currency and requires a clean charge for missed-callback recovery. In the Stripe test rehearsal, the earlier SGD 23.36 payment still reported paid at checkout but its charge was fully refunded. The isolated recovery request returned HTTP 409 and created neither a journal nor a receipt. A fresh read of the configured Singapore test account found no connected account or positive LKR balance. Stripe lists LKR as a payment currency and the Singapore country specification omits it from bank settlement currencies. The account response reported `charges_enabled=false`; the earlier test charges and refund remain verified historical results. [Stripe reconciliation PR #169](https://github.com/Nezz77/StageLink-backend/pull/169) · [Stripe currencies](https://docs.stripe.com/currencies).

A disposable account received its registration verification email in the free Ethereal test inbox over authenticated STARTTLS. The worker stayed ready through six checks during a 6.5-second delay before the relay send and recorded one send attempt. The current Mac preview still uses Mailpit and keeps SMS off with the Text.lk demo sender. P17 still requires an external real inbox and handset, plus provider evidence for reminders and campaigns. [SMTP PR #167](https://github.com/Nezz77/StageLink-backend/pull/167) · [Text.lk PR #166](https://github.com/Nezz77/StageLink-backend/pull/166) · [Ethereal testing](https://nodemailer.com/guides/testing-with-ethereal).

### Release candidate rollback and production-profile routing

The isolated rollback run started with the retained image, which issued a fictional LKR receipt. The current Mac release issued a second private receipt with its LKR and SGD amounts. A restore into fresh PostgreSQL and private object storage preserved both PDFs byte for byte. Rolling back the API and worker, then reapplying the current image, preserved the PDFs and existing session permissions. The customer and verified administrator retained access. Other actors received the expected denials. The running Mac preview returned the same readiness response before and after the rehearsal.

The exact current image also ran in production mode behind the hosted Caddy configuration on a private Docker network. The test used a locally trusted TLS certificate and published no host ports. API documentation returned HTTP 404. Financial routes denied anonymous access and the administrator analytics route denied a customer. Sign-in rejected a mismatched origin and set a secure, HTTP-only refresh cookie with `SameSite=Strict`. A refresh required a CSRF token and rotated the cookie. Caddy returned HTTP 503 after the fixture API stopped and served the original build after it restarted. The two rehearsals removed their disposable services, volumes and archives. External object storage, live financial reconciliation, and the current signed-in Vercel check remain open.

### Merged release booking contention

After PR #170 merged at `06db348`, the backend, infrastructure and API contracts matched the source of the Mac release image at `9032b5e`. Two replicas of that exact image shared disposable PostgreSQL and Redis on a private Docker network. With 48 synthetic published equipment listings, both replicas served 160 browse, search and category-filter requests at eight concurrent requests. Every response was HTTP 200 and omitted stock counts and serial numbers. Median response time was 8.8 ms, p95 was 79.4 ms, and the slowest response took 85.2 ms. These timings cover the isolated Mac rehearsal. [Merged release](https://github.com/Nezz77/StageLink-backend/pull/170).

Twelve signed-in customers attempted to reserve the same last unit. One received HTTP 200 and the other eleven received HTTP 409 with `RESERVATION_UNAVAILABLE`. PostgreSQL stored one booking and one reservation line. Both replicas returned the same booking on replay. After the winning customer cancelled through the other replica, both replicas showed the unit available. A previously rejected customer retried and reserved it, leaving exactly one active reservation. The test removed its database, containers and private network. The protected Vercel readiness route returned HTTP 302 without sign-in. The signed-in check, hosted capacity and production release sign-off remain open.

## 13 December communications preview and recovery

The Mac API and worker ran candidate `e1a2a5a` with the Text.lk tracking fix and mandatory encryption for authenticated SMTP. The combined Docker image passed 123 unit tests, five communication integration tests and five service and relay readiness checks. The Mac relay returned fingerprint `3ba39da257b18f77975efea6701adf574d67ebceb9372e53d986c8434817a202` on schema `20261213120000_stripe_receipt_currency`. Vercel redirected the anonymous readiness request to sign-in. [Combined candidate](https://github.com/Nezz77/StageLink-backend/commit/e1a2a5a) · [SMS tracking PR #166](https://github.com/Nezz77/StageLink-backend/pull/166) · [SMTP encryption PR #167](https://github.com/Nezz77/StageLink-backend/pull/167).

A fresh restore of the active preview database matched its table contents, sequences, constraints, indexes, triggers and routines. In a separate isolated rehearsal, the previous worker issued an LKR receipt from fictional payment data. The current worker issued a second receipt showing its LKR booking amount and SGD charge. Restoring the database and private objects, rolling back the image and reapplying the candidate preserved both PDFs byte for byte. The original sessions retained the expected access rules for the customer, the verified administrator and the other actors. Anonymous financial audit requests returned HTTP 401 on both images.

The rollback used the retained image `stagelink-backend:rollback-before-communications-e1a2a5a` and removed the disposable databases, object storage, networks and archives. The final public relay request timed out once. A follow-up matched the known release fingerprint and schema, and both preview services reported healthy. The recovery rehearsals made no provider calls.

The Mac worker uses Mailpit and has a Text.lk demo sender with all SMS delivery disabled. Stripe test checkout is configured. Stripe test transfers, PayHere sandbox checkout and retrieval, and the registered document issuer are unconfigured or disabled. External delivery and production settlement still require provider evidence. [Remaining acceptance evidence](StageLink-Completion-Backlog.md#evidence-required-for-open-backend-checks).

## 13 December preview dependency update

The Mac API and worker ran the patched candidate `7f67691` on Node.js 24. The exact Docker image passed 121 Node unit tests and 55 PostgreSQL integration tests. npm audit reported zero advisories in the lockfile and installed image, and OSV found no matches for the 19 packages installed in the running FastAPI container. [Runtime dependency PR #165](https://github.com/Nezz77/StageLink-backend/pull/165).

The protected Vercel browser returned the Mac fingerprint `30df1243bb01a92e415419ae6b88d70b9daa20ec8f967c72d6b121980f986446` on schema `20261213120000_stripe_receipt_currency`. The public relay upgraded WebSocket connections from the configured Vercel origin and rejected upgrades from an untrusted origin. Socket.IO rejected anonymous access, and the Stripe fee audit returned HTTP 401 with `Cache-Control: private, no-store` for an anonymous request. The preceding API and worker image is retained as `stagelink-backend:rollback-before-dec13-deps-7f67691`. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 13 December combined backend preview

The Mac API and worker ran the combined candidate `44c43a8`, which includes the release gateway check, financial document administrator verification, the Stripe fee audit and the SMS reminder evidence check. The exact Docker build passed 121 Node unit tests and 55 PostgreSQL integration tests. All 26 FastAPI tests passed. A second migration found no pending changes, and regenerating the API contracts produced no diff. The separate restore of the active preview database matched table contents, sequences, constraints, indexes, triggers and routines. [Combined backend PR #164](https://github.com/Nezz77/StageLink-backend/pull/164).

The deployed API, worker, FastAPI and public HTTPS relay passed readiness. A signed-in browser saw the same build through protected Vercel, with fingerprint `ded682106481f67e9bee3380e9a55e0099d0e07876f1e02d15c635530b6c95a5` and schema `20261213120000_stripe_receipt_currency`. Anonymous administrator analytics and Stripe arbitration fee audit requests returned HTTP 401 with `Cache-Control: private, no-store`. The deployment reused the active preview database. The previous API and worker image is retained as `stagelink-backend:rollback-before-dec13-combined-44c43a8`. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

### Rollback of the combined preview

In isolation, the retained image issued a fictional LKR receipt through its actual worker. The combined image read that receipt and issued a second receipt showing the LKR booking amount and the SGD charge. The rehearsal archived the test PostgreSQL database and private storage, restored both to a fresh stack, and read both PDFs with the original sessions. It then switched the restored API and worker to the retained image and reapplied the combined release on the same schema and data. Both PDFs matched their original SHA-256 hashes at every step. The customer and verified administrator retained access. The provider, unrelated customer, anonymous caller and unverified administrator received their expected denials.

The Stripe fee audit route returned HTTP 404 on the retained image and returned its expected HTTP 401 for an anonymous request after reapplication. The API and worker passed readiness on both images. The rehearsal made no provider calls and removed the test databases, private storage, networks and archives. The live Mac preview readiness response matched before and after the exercise.

## 13 December protected Stripe test payment and refund

The signed-in Vercel preview reported Mac build `a087ccbaeb6b7b1e3887ed333cbb630e9b45dfe5c227e5c2af4f1e3273fe9895` and schema `20261213120000_stripe_receipt_currency`. A disposable customer selected SGD for an LKR 6,000 booking advance. The browser opened Stripe Checkout, completed the SGD 23.36 test payment and returned to the same payment order on the protected preview. The booking showed the advance as paid, and the customer opened its private PDF receipt in the booking drawer. The preview rendered the PDF and exposed its download link. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready) · [Stripe test mode](https://docs.stripe.com/testing).

The isolated backend matched the signed capture callback and Stripe retrieval result to the original order, charge and currency. An independent administrator approved the full test refund. Stripe confirmed SGD 23.36, and the StageLink journal settled the corresponding LKR 6,000 and left the refund reserve at zero. A repeated submission produced no duplicate refund. Authenticated PDF downloads passed for both the payment and refund receipts, and the booked artist was denied access to the customer’s receipts.

The rehearsal used a separate database, Redis instance and private object store. The temporary Stripe test webhook, gateway route, containers, network and fixture data were removed. The normal preview returned the original readiness response after cleanup. PayHere verification, Stripe Connect transfers and production document issuance remain open.

## 13 December hosted Stripe checkout link fix

In the protected currency preview, a disposable customer signed in, opened a private booking and selected SGD. The API created a test Checkout Session for SGD 23.36, but the page rejected the `/g/pay/` URL Stripe returned. Frontend commit `c801451` accepts `/c/pay/` and `/g/pay/` under the exact HTTPS Stripe Checkout origin and still requires a test session ID. The regression failed before the fix and passed after it. All 259 frontend tests, type checking, the frontend build, and the GitHub and Vercel checks passed. [Frontend PR #61](https://github.com/Nezz77/StageLink/pull/61) · [Vercel deployment](https://vercel.com/nezz77/stagelink/9P1ns3hLqhXnaQoQzKDDUEhKzBdW)

The combined Mac candidate created a fresh SGD 23.36 test session against an isolated database. Stripe returned `/g/pay/` again. Its retrieval API confirmed the quoted amount and the protected Vercel origin with the exact order ID in both return URLs. Retrying reused the session. The API denied the provider role, the wrong origin and a changed quote. The session was expired unpaid, and the temporary webhook and fixture stack were removed. The [subsequent browser rehearsal](#13-december-protected-stripe-test-payment-and-refund) verified payment and return. [Stripe Checkout Session URL](https://docs.stripe.com/api/checkout/sessions/object#checkout_session_object-url)

## 12 December financial reporting and release checks

The combined build `5521c06a0cdca506b5bd8be3d8329d8b68115c47ceb4730275ddd272a5f4aebd` ran in an isolated Mac stack behind a private HTTPS gateway. A fictional arbitration began with a posted LKR 6,000 Stripe test capture and produced one reservation journal despite concurrent submissions. The journal moved LKR 5,875 to the customer reserve and LKR 125 to the fee reserve. Administrator and provider reports matched the journal on the relevant UTC days and across the full period. Each report showed zero settled refunds, payouts and fee revenue while the award awaited the gateway. A second provider saw neither the booking nor its financial activity. Anonymous and customer requests were rejected by the administrator route. The live report preserved booking counts and returned unavailable financial totals at both day and period level. All disposable services and the isolated network were removed. The rehearsal made no provider calls.

A read-only audit of the running Mac preview found zero paid orders, posted journals, confirmed refunds, posted bank or manual settlements, and booking documents. Stripe test checkout is configured. PayHere checkout and retrieval are unconfigured. Live execution, manual bank payouts and production documents are disabled, and email still routes to Mailpit. The protected Vercel browser matched the Mac build and received HTTP 401 from administrator analytics without a StageLink session. On the SMS settings sign-in form, keyboard focus reached the back link, email, password and sign-in button in order. These checks verify preview isolation and sandbox reporting. Production reconciliation and full release sign-off remain open. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready)

### 13 December public release gateway check

The updated verifier ran from a temporary container using the same image as the running Mac API. The API, worker, FastAPI and public relay each returned HTTP 200. The relayed API and the two Node services matched schema `20261213120000_stripe_receipt_currency` and fingerprint `a087ccbaeb6b7b1e3887ed333cbb630e9b45dfe5c227e5c2af4f1e3273fe9895`. FastAPI advertised prompt preview and listing embeddings. The public relay returned the expected StageLink HTTP 401 with `Cache-Control: private, no-store` for anonymous administrator analytics. The verifier used no account credentials and required no configuration changes to the running deployment. [Run the release check](README.md#check-readiness-after-deployment-or-rollback) · [Backend PR #158](https://github.com/Nezz77/StageLink-backend/pull/158).

Using the protected Vercel frontend as the direct API origin made both ingress checks fail while the private services remained healthy. Vercel returned HTTP 401 on readiness and its administrator denial lacked the expected cache policy. The protected frontend has its own signed-in verification path. Production financial reconciliation and full release sign-off remain open.

Read-only Stripe test requests confirmed that the Singapore account still has no connected accounts and no positive LKR balance. Its country specification lists LKR for payments and omits it from bank settlement currencies. A successful LKR test charge establishes card presentment. A Stripe Connect destination and a supported payout currency are still required for the hosted transfer check. [Stripe connected accounts](https://docs.stripe.com/api/accounts/list) · [Stripe presentment and settlement currencies](https://docs.stripe.com/currencies).

## 12 December combined backend release candidate

The release branch combines the regional Stripe checkout, reservation capture validation, SMS queue safeguards and the 12 December verification records. The exact image built from the branch passed 119 unit tests and 55 PostgreSQL integration tests. Regenerating the API contracts produced no diff. Before the deployment, a restore of the active preview database matched table contents, sequences, constraints, indexes, triggers and routines.

The first cutover hit a relative path error in the verification script. The previous API and worker were restored, and the Mac HTTPS endpoint returned the previous fingerprint. With the path corrected, the new API, worker and FastAPI each returned HTTP 200 to the release check. The Mac HTTPS endpoint and the signed-in Vercel browser reported build `5521c06a0cdca506b5bd8be3d8329d8b68115c47ceb4730275ddd272a5f4aebd` and schema `20261212120000_stripe_checkout_currencies`. The SMS preferences route displayed its StageLink sign-in form. The existing database schema and preview environment were reused. The previous image is available on the Mac as `stagelink-backend:rollback-before-dec12-integrated-20261212-172425`. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready)

The running preview worker used the configured key for a read-only Text.lk request. The provider returned HTTP 200 and `success`. The worker reported the demo sender and confirmed that verification, reminder and promotional SMS delivery were all disabled. The request sent zero messages. Handset delivery and external SMTP evidence remain open. Production financial reconciliation and release sign-off remain open. [Text.lk credential verification](SMS-Contact-Verification.md#provider-and-worker) · [Completion checklist](StageLink-Completion-Backlog.md)

## 13 December Mac receipt currency deployment

The Mac deployed the Stripe receipt build `d3d84f0`. It restored the active preview into a separate database, then applied `20261213120000_stripe_receipt_currency`. Row counts and row digests for every application table, plus sequence states, matched before and after the migration. A repeat found no pending migrations. The original database, its backup and the previous image were retained. The rollback image is `stagelink-backend:rollback-before-receipt-20261213_005632`.

The API, worker and FastAPI returned HTTP 200 in the release check. The Mac HTTPS API returned build `a087ccbaeb6b7b1e3887ed333cbb630e9b45dfe5c227e5c2af4f1e3273fe9895`. A fresh backup of the running database restored with matching tables, sequences, constraints, indexes, triggers and routines. Both protected Vercel previews redirected anonymous readiness requests to sign-in, and the Mac administrator analytics route returned HTTP 401 without a StageLink session. The [subsequent browser rehearsal](#13-december-protected-stripe-test-payment-and-refund) verified signed-in readiness, payment return and receipt preview. [Receipt release PR #155](https://github.com/Nezz77/StageLink-backend/pull/155)

### Private receipt restore and rollback

The retained image issued a fictional LKR receipt through the worker. The receipt release restored its PostgreSQL and private storage backups, applied the migration and issued a second receipt from a fictional capture. The second PDF showed LKR 6,000.00 and SGD 23.36. A fresh isolated stack restored both backups and returned both original PDF hashes through the authenticated download route. The saved customer session still worked. The provider and unrelated customer received HTTP 404, and requests without a session received HTTP 401. Each successful download used `Cache-Control: private, no-store`.

Both older services returned HTTP 503 on the newer schema. Restoring their original database and object archive brought both services back to readiness and preserved the original PDF and access rules. The rehearsal used fictional sandbox records on private networks and made no provider calls. Its containers, volumes and temporary archives were removed. The active Mac preview kept fingerprint `a087ccbaeb6b7b1e3887ed333cbb630e9b45dfe5c227e5c2af4f1e3273fe9895`.

### 13 December financial document administrator access

The booking document list, detail, PDF download and render retry now apply the same verified-email requirement as payment administration when a session acts as an administrator. The integration suite verified that an active verified administrator received the same private invoice bytes as the customer. The same administrator session received HTTP 403 on all four routes after the test removed email verification. Both booking participants retained invoice access.

The change passed 119 unit tests and 13 targeted PostgreSQL integration tests across the rental, refund and payout suites. Regenerating the API contracts produced no diff. The disposable database was removed. Production document issuance still requires an authorized issuer and a confirmed live financial record. [Booking document access](README.md#booking-documents).

The exact Mac image built from `fa6756c` passed the same 13 integration tests on a separate PostgreSQL database. The preview then replaced the API and worker using the existing schema `20261213120000_stripe_receipt_currency`. The API, worker and FastAPI each passed readiness. The public relay briefly returned HTTP 503 during the restart, then reported fingerprint `cfa90f0eb8be2402a7f4c3f5f978ff4e182f3e2b363cccf18fe6101131ce589d`. A signed-in browser confirmed the same fingerprint through protected Vercel. An anonymous download request through the Mac relay returned HTTP 401 with `Cache-Control: private, no-store`. The previous image is retained as `stagelink-backend:rollback-before-document-admin-fa6756c`. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready).

## 12 December hosted Gemini verification

The Mac HTTPS preview returned build fingerprint `acc570924a65c24ebbc14b854f4a95e901c1800f059d75a69f6ff4e45469aa26` on schema `20261210111500_event_brief_details`. The hosted administrator smoke generated a fictional artist biography with `gemini-3.1-flash-lite` and recorded successful usage on the first attempt. The test used the owner-confirmed Free tier. [Gemini pricing](https://aistudio.google.com/docs/pricing).

The paired capture used the existing [14 fictional artist listings and five pre-judged briefs](../../backend/tests/representative-ranking.integration.ts). The preview recorded 14 listing embeddings and five brief embeddings using `gemini-embedding-2` with 256 dimensions. All ten saved runs were reread. The five paired comparisons used matching weights revision 1, brief revision 1 and a semantic weight of 30%. No cases fell back or were excluded.

| Rank-three metric | Weighted ranking | Semantic reranking |
| --- | ---: | ---: |
| Mean reciprocal rank | 1.000 | 1.000 |
| Mean graded nDCG | 0.914 | 0.914 |
| Mean judged recall | 1.000 | 1.000 |

All five cases had equal nDCG across the two methods. This sample showed no ranking lift. Cleanup verified zero fixture accounts, sessions, profiles, briefs, saved recommendation runs, listings and embeddings. The HTTPS catalog also returned zero listings after cleanup. [Completion checklist](StageLink-Completion-Backlog.md).

## 12 December hosted communications rehearsal

The isolated candidate reached through the public Mac HTTPS relay verified authenticated STARTTLS against a private test inbox. The administrator connection check sent no mail. The running worker delivered one booking reminder and one promotional email to the opted-in inbox. The accepted records in the administrator API matched the test deliveries. The SMS adapter received simulated Text.lk responses. Three read-only smoke checks verified delivery history for contact verification, a booking reminder and a one-recipient campaign. Confirming a replacement number cancelled a queued reminder and skipped a queued campaign recipient while preserving submitted history. The candidate fingerprint was `01793176c24f9c1c980bb14aea3fb1275f10d96fcda53220d170ef0f74270366`. The test contacted no SMS provider, and the temporary route and services were removed.

The signed-in protected Vercel SMS settings page used the normal Mac candidate with fingerprint `140c64f0bd188545d0dc07ebd8db020e8327fd891cae5910c4ac2b2ca9f298f5`. A disposable member saw a masked number and two seeded delivery entries, stopped promotional texts while keeping booking texts enabled, and reloaded to confirm that preference. Removing the verified number turned both preferences off and preserved the two entries. A second account saw an empty history. The backend persisted the consent and removal records, and the test accounts and data were removed. [Protected SMS preferences](https://stagelink-git-frontend-nezz77.vercel.app/account/sms-preferences)

The protected Vercel page also passed enrollment and replacement against the isolated SMS candidate with fingerprint `01793176c24f9c1c980bb14aea3fb1275f10d96fcda53220d170ef0f74270366`. Only the rehearsal browser was routed to that candidate. Its worker had no internet access and supplied two simulated verification codes. The member verified the first number, enabled booking and promotional texts separately, waited through the configured cooldown, and verified a replacement. Both preferences reset. The replacement persisted after reload and both masked verification entries remained visible. The member removed the contact and signed out. PostgreSQL confirmed both verification records, the independent opt-ins, the consent reset, and the removal. The rehearsal route, account and services were removed, and the preview returned to its normal fingerprint. External inbox and handset delivery and administrator verification against real provider delivery remain open.

### 13 December member and administrator reminder evidence

The updated SMS check reads the administrator's reminder detail and compares it with the member's history for the same reminder, booking, offset and provider check time. Its unit tests reject an accepted or inconsistent administrator record and an administrator access denial. All 120 backend unit tests passed.

A private HTTPS rehearsal used the running Mac preview image, build `a087ccbaeb6b7b1e3887ed333cbb630e9b45dfe5c227e5c2af4f1e3273fe9895`, with the updated checker and disposable services. All four evidence checks passed. The worker reconciled simulated Text.lk receipts, and the checker matched the same delivered reminder across the member and administrator views. A private inbox received two messages over authenticated STARTTLS. The disposable services were removed and Mac readiness matched before and after the rehearsal. External inbox and handset delivery remain open. [SMS delivery check](README.md#staging-sms-delivery-evidence).

## 12 December Stripe regional checkout on the Mac

The Mac API and worker passed readiness on schema `20261212120000_stripe_checkout_currencies` and API fingerprint `140c64f0bd188545d0dc07ebd8db020e8327fd891cae5910c4ac2b2ca9f298f5`. The database upgrade was rehearsed on a copy, and the preview retained the source database and prior images. The source and upgraded database had matching account, booking, payment order, Stripe attempt, Stripe event and booking document row counts at cutover. The isolated backend suite passed 118 unit tests, 55 integration tests, and a PostgreSQL restore comparison.

A disposable customer used the HTTPS relay to retrieve LKR, SGD and USD choices and start an SGD Stripe test checkout. Stripe's retrieval API returned the exact saved amount in SGD. The order's booking amount remained LKR 6,000, and the quote endpoint returned the locked SGD choice on retry. Stripe expired the session unpaid, sent a signed notification, and StageLink recorded the event and moved the order to Cancelled. The disposable order, booking, accounts and related test records were removed. Stripe also accepted a separate USD test session, which was expired unpaid. The later rehearsals covered [signed capture](#12-december-signed-stripe-test-capture-and-refund) and [audited recovery](#12-december-audited-stripe-recovery-and-lkr-eligibility). [Backend PR #142](https://github.com/Nezz77/StageLink-backend/pull/142) · [Frontend PR #61](https://github.com/Nezz77/StageLink/pull/61).

## 12 December signed Stripe test capture and refund

The Mac ran the currency checkout build `2800182` against a disposable PostgreSQL database and private object store. Stripe Checkout showed **SGD 23.36** in test mode for a StageLink advance of **LKR 6,000**. The test card completed the payment. Stripe sent a signed `checkout.session.completed` event over HTTPS, linked to the capture journal, and its retrieval API returned the same paid session, currency and amount. StageLink's administrator reconciliation marked the order as paid with consistent signed callback evidence. The isolated checkout redirected to localhost, so the protected Vercel return journey was outside this verification.

The customer requested a refund and an independent administrator approved it through StageLink. Stripe confirmed exactly one successful SGD 23.36 refund against the original PaymentIntent. Repeating the execution returned the same refund. The administrator audit matched provider evidence, the original reserve, and the posted LKR settlement. The refund reserve returned to zero. Both the capture and refund receipts were downloadable as private PDFs by the customer. The other booking participant received HTTP 404 for those downloads.

The temporary Stripe webhook, route, credentials, database and test storage were removed. The regular Mac preview passed readiness afterward. The follow-up rehearsal below verified hosted audited recovery. P11 still requires the PayHere payment and Connect checks. P12 still requires a PayHere sandbox refund and Stripe Connect transfer evidence for a supported LKR destination. [Stripe test mode](https://docs.stripe.com/testing).

## 12 December audited Stripe recovery and LKR eligibility

Stripe Checkout captured **LKR 6,000** in test mode on the Singapore account. The isolated callback route deliberately returned HTTP 503, so StageLink still showed the order as pending while Stripe's retrieval API showed the exact order, currency and amount as paid. A verified administrator recovered the payment over the Mac HTTPS relay. StageLink denied the same action to the customer and to the administrator without a CSRF token. The same request key returned the original recovery, and a different reason with the same key returned HTTP 409.

The recovery history recorded the administrator, original order state, provider observation and LKR journal. StageLink held the recovered amount in its review balance and issued a receipt with review status. After the route was restored, Stripe resent the original signed event. StageLink recorded the event, retained the `audited_recovery` classification, and kept one capture journal. The original charge was refunded directly in Stripe test mode as fixture cleanup. The separate [StageLink refund check](#12-december-signed-stripe-test-capture-and-refund) covers the customer request, approval, refund settlement and receipt workflow.

Stripe's Singapore country specification included LKR for card charges. The account returned no positive LKR available balance and no connected accounts. The Singapore specification did not list LKR as a bank settlement currency. Stripe's account API returned `charges_enabled: false`. The successful sandbox capture verifies test-mode presentment in LKR. Live charging and LKR bank settlement remain unverified. The temporary webhook endpoint, routes and isolated services were removed, and the regular Mac preview passed readiness. [Stripe currency support](https://docs.stripe.com/currencies) · [Stripe webhook delivery and retries](https://docs.stripe.com/webhooks).

## 12 December protected currency checkout preview

The currency selector branch had no Vercel backend settings. Its branch-specific preview now sets `VITE_STAGELINK_API_ORIGIN=same-origin` and uses the Mac HTTPS relay as its upstream. Vercel rebuilt frontend commit `6afb993` as deployment `dpl_8P6Hy51fwksMjHuiFw8qLYUtdif1`. The protected readiness page opened in the browser and returned the Mac build fingerprint `140c64f0bd188545d0dc07ebd8db020e8327fd891cae5910c4ac2b2ca9f298f5`. The production deployment was outside this change.

A separate check sent customer requests directly to the Mac HTTPS API with the exact currency preview origin temporarily configured. Sign-in issued a `Secure`, `HttpOnly`, `SameSite=Strict` refresh cookie. The LKR 6,000 order offered LKR, SGD and USD. A changed SGD amount returned HTTP 409. The accepted quote opened an unpaid SGD 23.36 Stripe test checkout. Stripe's retrieval API confirmed the amount and the currency branch return origin. Reopening the quote returned the locked SGD amount. The session was expired unpaid, the disposable booking and accounts were removed, and the regular frontend origin was restored.

The follow-up rehearsal verified the deployed selector and authenticated checkout creation through the Vercel rewrite. The protected stable frontend then passed the paid return and private receipt check. The Mac requires the exact configured web origin. [Checkout follow-up](#13-december-hosted-stripe-checkout-link-fix) · [Protected payment and refund](#13-december-protected-stripe-test-payment-and-refund) · [Original currency deployment](https://vercel.com/nezz77/stagelink/8P6Hy51fwksMjHuiFw8qLYUtdif1).

## 11 December stable Mac HTTPS relay

The owner approved Tailscale Funnel for the Mac preview device. The relay returned API readiness over HTTPS with fingerprint `acc570924a65c24ebbc14b854f4a95e901c1800f059d75a69f6ff4e45469aa26`, matching the running Mac API. The root returned HTTP 404. An anonymous request to `/api/v1/admin/analytics` returned HTTP 401 and `Cache-Control: private, no-store`.

Vercel deployment `dpl_4gP4UDHoXAYBHjbvW3inbHcTZExe` rebuilt frontend commit `38f96fc` with the stable Mac relay configured for the `frontend` Preview branch. The branch alias points to the ready deployment and redirects anonymous API requests to Vercel sign-in. The Mac API and worker are healthy with the branch alias as the allowed origin. Through the relay, an empty test login from that origin reached input validation and the former preview origin received HTTP 403. After Vercel authentication the branch readiness URL returned HTTP 200 twice with cache misses, at 18:03:52.975 and 18:04:25.901 UTC. The Mac API logged successful GET requests within one second of both responses. The signed-in Safari response contained `status: ready` and the same build fingerprint as the direct Mac relay check. The protected Chrome preview passed a two-account rental booking with disposable records. A customer requested two speakers, and the API persisted the correct hold, Sri Lanka start time, LKR 12,000 subtotal and LKR 1,800 refundable deposit. The renter accepted the request, sent a chat message and issued a quotation. The customer read the message, accepted the quote, prepared the LKR 6,000 advance and previewed the private PDF produced by the Mac worker. The browser sent StageLink API requests through the same Vercel origin. An unrelated account was denied access to the booking and invoice, and an unauthenticated PDF request returned HTTP 401. Keyboard checks verified invoice focus return and booking drawer dismissal. The fixture accounts, sessions, booking, listing, test payment order and stored PDF were removed. Both payment gateways remained unavailable in the preview. [Protected preview](https://stagelink-git-frontend-nezz77.vercel.app) · [Vercel deployment](https://vercel.com/nezz77/stagelink/4gP4UDHoXAYBHjbvW3inbHcTZExe) · [Relay runbook](HOSTING.md#keep-a-stable-https-address-for-the-mac-preview).

## 12 December Mac HTTPS rental deposit rehearsal

Five disposable accounts exercised a rental damage claim through the public Mac HTTPS relay. The renter proposed a deduction from a fictional LKR 4,500 deposit after an acknowledged return, the customer responded, and an administrator approved the allocation. A second administrator independently confirmed the LKR 3,650 customer refund and the LKR 850 renter payout. Attempts to review one's own recorded refund or payout were rejected. The service checked a simulated PayHere retrieval response for the original capture and made zero external payment provider calls.

The refund and payout posted balanced journals and left all three reservation accounts at zero. The worker rendered the customer's private refund receipt and the renter's private payout statement. Unrelated accounts and the opposite booking party were denied both downloads. The candidate fingerprint was `42f4d6149f1fe64f340922632c0ecadd10cb7e2c435adea3797f78923a8e3264`. The temporary route returned 404 after cleanup, the fixture services and data were removed, and the normal Mac preview returned its original readiness fingerprint. Provider-confirmed partial refund and deduction settlement remain open.

## 12 December Mac HTTPS arbitration rehearsal

Four disposable accounts signed in through an isolated HTTPS gateway on the Mac and repeated the workflow through the public Mac relay after it recovered from connection timeouts. The customer opened a dispute, the administrator could review the evidence reference, and the provider received the case without the private attachment reference. An unrelated account could read neither the case nor the decision. Invalid origins, missing CSRF tokens, stale amounts and a mismatched Checkout reference blocked the decision.

With matching synthetic capture evidence, two concurrent submissions returned one saved decision and one posted reservation journal. Of LKR 6,000 in fictional held funds, LKR 5,875 moved to the customer reserve and LKR 125 to the platform fee reserve. The customer and provider each received one in-app notification. The decision remained `awaiting_gateway`. The rehearsal used the currency-enabled candidate with fingerprint `f817defd1a95c7d112741d4ae36d0ce658bf097928fff8344db9ab1e10bc4f00`. The test made zero calls to payment providers. The temporary route returned 404 after cleanup, the disposable services and database were removed, and the normal Mac preview returned its original readiness fingerprint. Protected Vercel and provider settlement verification remain open.

### 13 December Stripe arbitration fee audit

Verified administrators can read a fee-only Stripe test award's recorded capture, refund, settlement and reversal checks without running the settlement command. The read compares the decision, original reserve and fee journal, verifies a zero provider allocation, and checks any reversal against the original ledger entries. The response is private and the audit makes no calls to Stripe. The backend passed 119 unit tests and 12 targeted database tests, including an inconsistent fee record, access restrictions and the manual fee flow. [Arbitration fee audit](README.md#reconcile-payhere-provider-allocations-in-sandbox).

The protected preview opened a disposable LKR 6,000 Stripe test checkout for the hosted arbitration rehearsal. Stripe confirmed the session expired unpaid, so it produced no signed capture or arbitration settlement evidence. The temporary webhook, relay rule and test services were removed. The normal Mac readiness response matched the pre-test response.

## 11 December release branch and protected preview

Rental ranking PR #136 merged into the backend integration branch as `abef638`. Its files match `d872fef`, the image running on the Mac. The prior `main` at `4b3de9c` and the candidate passed the GitHub Node and Python checks before release PR #135 merged. The resulting `main` at `4dc20b6` has the same backend runtime, infrastructure and API contracts as the candidate. [Backend release](https://github.com/Nezz77/StageLink-backend/pull/135) · [Release checks](https://github.com/Nezz77/StageLink-backend/actions/runs/48539142433) · [Prior main checks](https://github.com/Nezz77/StageLink-backend/actions/runs/48539318787).

Frontend PR #60 merged into `frontend` as `38f96fc`. Its files match `345c8a9`, the build used in the local browser rehearsal. Vercel reported a successful build for `38f96fc`. An anonymous readiness request to the PR's protected preview returned HTTP 302, and the public demo readiness path returned HTTP 404. The Mac returned the expected `acc5709` build fingerprint. Tailscale still reports that its owner needs to sign in. The protected route remains open for a signed-in fingerprint match and booking check after the [stable HTTPS relay setup](HOSTING.md#keep-a-stable-https-address-for-the-mac-preview). [Frontend PR #60](https://github.com/Nezz77/StageLink/pull/60) · [Merged frontend deployment](https://vercel.com/nezz77/stagelink/Ezvpvgaz7rMPktFP6qpTvYRhokmp).

## 10 December customer event briefs and recommendations

The signed-in customer can create, edit and delete a private event brief over the existing API. The browser verified reload persistence, precise LKR minor units, typed equipment requirements, and the handoff from a current ranked artist to the existing booking panel. A second customer saw an empty workspace. Direct API checks also verified cross-account denials, stale revision rejection, and recommendation replay without duplicate runs. All 252 frontend tests and both builds passed. The test accounts and catalog were isolated from staging and removed with the test stack. [Frontend PR #58](https://github.com/Nezz77/StageLink/pull/58).

Event briefs also store an optional event type and Sri Lanka start time. The backend returns up to three published equipment or bundle alternatives with a one-day price estimate and suggested quantity. The connected booking form rechecks the listing version and exact availability. Chromium verified both artist and rental booking handoffs, saved and cleared the start time, checked two rental units, and reopened the brief at mobile width. A second customer could not access the owner's briefs. [Backend PR #127](https://github.com/Nezz77/StageLink-backend/pull/127) · [Frontend PR #59](https://github.com/Nezz77/StageLink/pull/59).

Backend PR #128 added artist availability at the proposed start time. The PostgreSQL suite covered time-zone boundaries, full and partial daily coverage, active holds and expiry under clock skew. All 111 unit and 54 integration tests passed in the combined local build. PR #128 merged into the feature branch after its parent PR merged. PR #130 brings the same tested backend source directly to `main`. Live Gemini and the paired ranking evaluation require provider access. [Backend PR #130](https://github.com/Nezz77/StageLink-backend/pull/130).

An isolated Mac rehearsal upgraded the booking-alert build to the event briefs candidate. Both additive migrations applied on the first run. A repeat found no pending migrations. The original API and worker returned HTTP 503 against the upgraded schema. The candidate passed readiness and served a legacy private brief and saved recommendation with the same ranking, empty rental results, and null event metadata. Restoring the original archive separately brought both original services back and preserved the signed-in read. The rehearsal removed its synthetic data and services.

## 10 December Mac event briefs release

The Mac preview deployed merged backend `7b8acd5` before the artist availability update. The release image repeated the isolated upgrade and rollback before deployment. The Mac applied both migrations to a copy of its preview database and retained the prior image, database and private object archive. Existing row and sequence digests matched after migration when compared on the original fields. The API, worker and FastAPI passed readiness on schema `20261210111500_event_brief_details`. The loopback gateway returned fingerprint `88f0bde19be7acc76eb5ba61a22ef7b5051576bbb67382693458066b8bf9f416`. A published rental detail returned HTTP 200 without its private stock quantity, and an anonymous request to list event briefs returned HTTP 401.

Two disposable customer accounts exercised the deployed API through the Mac's private gateway. The gateway rejected an untrusted origin and a write without a CSRF token. The brief stored the requested start time, and the equipment match returned the expected quantity and LKR estimate. Replaying the request key returned the same run. The second customer could access neither the brief nor the run. Deleting the brief removed its runs. The fixture accounts, sessions, briefs and listing were removed and their absence was verified.

The recorded temporary HTTPS route did not return this fingerprint, and the stable tunnel requires sign-in. The protected Vercel readiness URL returned HTTP 302, so authenticated verification of the frontend's API rewrite remains open. [Protected Vercel preview](https://stagelink-8j6xjaebj-nezz77.vercel.app).

## 10 December Mac artist availability release

The Mac API and worker now run merged backend `7a2ddfd` on the existing preview database. The API, worker and FastAPI passed readiness on the same schema. The Mac gateway returned fingerprint `4631fa5920cd71e88e6045067b491a231f3868f5337d3d45803178c7274d7dc9`. The previous API and worker image is retained under `stagelink-backend:rollback-before-artist-matches-7b8acd5`. [Backend PR #130](https://github.com/Nezz77/StageLink-backend/pull/130).

Through the private Mac gateway, a signed-in customer found an artist during opening hours, lost the match when a hold covered the start, and found it again at the hold boundary and after expiry. A date-only brief still matched the artist during remaining open hours. The original saved run remained readable and unchanged. The disposable accounts, session, listing, brief records and booking hold were removed. Rental calendar filtering is a separate change pending review. [Backend PR #131](https://github.com/Nezz77/StageLink-backend/pull/131).

## Mac recommendation candidate release

The Mac preview first deployed the GitHub-tested candidate `868c60c` from PR #135. The API, worker and FastAPI passed readiness with the existing preview database and schema `20261210111500_event_brief_details`. The gateway and the private tunnel relay returned fingerprint `54b18916e146c530ca70eceaa5742efa207b1565c985e406f9ebd5ef35877aef`. The preceding image is retained as `stagelink-backend:rollback-before-recommendation-release-7a2ddfd`. [Backend PR #135](https://github.com/Nezz77/StageLink-backend/pull/135) · [GitHub checks](https://github.com/Nezz77/StageLink-backend/actions/runs/48527200964).

With disposable accounts on the Mac, a brief asking for wireless lapel mics returned the expected wireless lavalier microphone listing and quoted two units. A partial blackout kept the listing eligible. Two adjacent blocks covering all operating hours excluded it from new runs. The saved recommendation retained its original result. Verified customers received a null AI provider with the integration disabled, and unauthenticated requests were denied. The fixture accounts, sessions, briefs, listing and calendar records were removed.

The public tunnel still requires owner sign-in. Verification through the protected Vercel frontend remains open.

### Provider and settlement evidence on the Mac

A read-only audit of the running `868c60c` candidate confirmed that Stripe test checkout, PayHere sandbox checkout and retrieval, and Text.lk were unconfigured. Email was routed to the private Mailpit inbox. FastAPI reported ready with only its health capability, and semantic recommendations were disabled.

The preview database contained zero paid orders, posted journals, Stripe bank payout settlements, successful PayHere gateway refunds, confirmed manual PayHere refunds, and recorded manual sandbox payouts. This check covered the preview database. Production reconciliation and external provider delivery still require their own evidence. [Open checklist items](StageLink-Completion-Backlog.md#evidence-required-for-open-backend-checks).

### Same-origin browser release check

The frontend used a temporary HTTPS reverse proxy on the Mac with the exact `868c60c` backend image. The first browser run refreshed the session successfully but stayed on the splash screen after reload. The frontend fix bounded the splash wait, handled already-loaded images, and skipped the wait for reduced-motion users.

After the fix, Chromium passed the flow with both normal and reduced motion. The same-origin browser kept an HttpOnly, Secure, SameSite=Strict refresh cookie and reopened the private brief without a second login. At 320 CSS pixels, Tab reached the consent control, Space selected it, and its associated text named Gemini and the brief fields the customer could share. A fake provider received one request per explicit opt-in. The local browser stack and fixtures were removed. [Frontend PR #60](https://github.com/Nezz77/StageLink/pull/60).

### Recommendation concurrency across two replicas

Two private API containers ran candidate `868c60c` on the same isolated PostgreSQL and Redis services. Six customer fixtures searched 30 equipment and bundle publications. Sixty weighted requests ran in five batches of 12, with each request key submitted to both replicas. The matching responses were identical and PostgreSQL stored exactly 30 runs. The ranked results respected the rental provider blackout and matched the requested microphone and mixer. An unrelated customer received HTTP 404 when reading a saved run.

The measured HTTP round trips were 52 ms median, 166 ms p95, and 169 ms maximum on the Mac's private Docker network. These measurements cover the local fixture and exclude the public tunnel, Vercel and live providers. The disposable containers and databases were removed.

### Weighted rental ranking baseline

The built-in capture command scored five pre-judged rental briefs against 14 fictional equipment and bundle publications in Colombo, Kandy and Galle on the `868c60c` image. Judgments considered requirement coverage, location, budget and availability. The evaluation used the default weights and averaged 1.000 reciprocal rank, 0.915 nDCG and 0.800 judged recall at rank three. All five cases scored, five runs persisted, and zero model calls were recorded.

| Fixture | Top-ranked result | nDCG@3 |
| --- | --- | --- |
| Colombo conference with lavalier microphones and mixer | Local speech audio package | 0.866 |
| Kandy concert with LED wash lights and DMX controller | Local stage lighting package | 0.972 |
| Galle concert with two PA speakers and a wired microphone | Local wired microphone, followed by the complete PA package | 0.736 |
| Colombo conference while the local provider was closed | Kandy speech audio package | 1.000 |
| Two-speaker hire while two of three local units were held | In-budget Colombo PA speakers | 1.000 |

The Galle case showed how the original price weighting could put a lower-cost partial match ahead of a complete package. The evaluation ran through the private Docker API. The fixtures and services were removed. The staged paired artist evaluation still needs a configured live model.

### Staging ranking capture verification

Backend PR #137 verifies that a saved recommendation has the same ranked listings, listing versions, weights revision and model provenance as its creation response. The evaluator excludes a case if either response marks a ranked publication stale. Regression tests reproduced both false passes on the earlier evaluator. The latest commit passed 114 local unit tests and the full GitHub backend workflow, including PostgreSQL integration, restore, API contracts and both container builds. The new evidence check can be used when the hosted model is configured. [Evaluator PR #137](https://github.com/Nezz77/StageLink-backend/pull/137) · [GitHub checks](https://github.com/Nezz77/StageLink-backend/actions/runs/48812477886).

PR #137 merged as `9ce3bdb`. The Mac built `stagelink-backend:verified-main-9ce3bdb` from that exact revision. It passed nine evaluator unit tests and three PostgreSQL integration tests against fictional artist and rental listings with simulated model responses. The new image and the running preview returned the same API and worker build fingerprint. The updated evaluator can run separately while the Mac preview stays online. [Merged main workflow](https://github.com/Nezz77/StageLink-backend/actions/runs/48814139212).

### Recommendation and private document recovery

The exact running `868c60c` image created a private customer event brief, a saved rental recommendation, two provider verification PDFs, and a booking invoice in an isolated stack. The source application and object store stopped before PostgreSQL and the private object volume were archived. A fresh stack restored both archives with the same test keys. The API and worker passed readiness with the expected build and schema.

The original sessions retained their access. The original and processed verification files and the rendered invoice matched all five pre-restore SHA-256 digests. Signed-out and unrelated requests were denied. The brief and its two-unit rental estimate returned the same response data. Replaying the request key returned the saved run, with exactly one stored run. Republishing the fixture rental at a new price kept the old estimate and marked its publication as outdated.

Both test stacks, their volumes and the temporary archives were removed. The active Mac services kept running on the same image. Production storage, keys and live financial reconciliation remain open.

### Rental coverage release

The Mac preview now runs backend `d872fef`. Available rentals covering all equipment requirements rank before partial matches. The existing weights determine order within each group. The regression reproduced the old order on `868c60c`, then passed alongside all 112 unit tests and 54 PostgreSQL integration tests on the fix. The generated OpenAPI document matched the committed contract.

The same five rental briefs improved from 0.915 to 0.989 mean nDCG@3, with judged recall still at 0.800. The complete Galle PA package moved to first. Blackout and stock-hold rankings stayed the same. The private Mac gateway then verified the package order with a fresh fictional brief and preserved the saved order after the provider's calendar was blocked. An unrelated account was denied, and the test accounts, sessions, listings, briefs and calendar records were removed.

The API, worker, FastAPI and private relay passed readiness on the existing preview database with fingerprint `acc570924a65c24ebbc14b854f4a95e901c1800f059d75a69f6ff4e45469aa26`. The preceding image is retained as `stagelink-backend:rollback-before-rental-coverage-868c60c`. Tailscale still requires owner sign-in for the protected Vercel route. [Backend PR #136](https://github.com/Nezz77/StageLink-backend/pull/136) · [GitHub checks](https://github.com/Nezz77/StageLink-backend/actions/runs/48537930396).

### Active Mac backup and rollback check

The PostgreSQL restore drill detected the database used by the running `d872fef` API and worker. A scratch restore matched table contents, sequences, constraints, indexes, triggers and routines. The scratch database and archive were removed, and the same running services continued using their original database.

In a separate test, `d872fef` saved a fictional event brief and rental recommendation and generated a booking invoice and normalized verification PDFs. The retained `868c60c` rollback image passed API and worker readiness on the restored database and private object volume. It preserved the saved recommendation, request replay, access controls and five original PDF digests. Starting `d872fef` again on the same restored data passed readiness and the same checks. All test containers, volumes and archives were removed. Production storage and live settlement reconciliation remain open.

### 12 December currency release backup and rollback

The active Mac preview database for `2800182` passed the snapshot restore drill. The restored copy matched table contents, sequences, constraints, indexes, triggers and routines. The drill removed its scratch database and archive. The active API kept its database and continued to report schema `20261212120000_stripe_checkout_currencies` and build fingerprint `140c64f0bd188545d0dc07ebd8db020e8327fd891cae5910c4ac2b2ca9f298f5` over HTTPS.

In a separate rehearsal, the retained pre-currency release issued a fictional booking invoice and two private verification PDFs, then saved a customer event brief and rental recommendation. A clean stack restored the database and object volume and applied the currency migration. The updated API and worker reached readiness. Five file digests, original sessions, private download permissions, and the saved recommendation matched the baseline. The prior API and worker returned HTTP 503 on the newer database schema. Restoring their original database snapshot returned both services to readiness and reproduced the same checks. The isolated services, volumes and archives were removed.

The regular Mac HTTPS gateway returned HTTP 401 with private cache headers for signed-out administrator requests and HTTP 403 for a login from an untrusted origin. The protected Vercel preview still redirected an anonymous request to sign-in. This rehearsal covered Mac preview backup, restore and rollback. P18 still requires production settlement and release evidence. [Regional checkout build](https://github.com/Nezz77/StageLink-backend/pull/142).

### Hosted gateway security and outage rehearsal

An isolated stack ran the exact `d872fef` backend image in production mode using the hosted Compose overlay and its pinned Caddy image. Caddy used an internal test certificate that the test client explicitly trusted. PostgreSQL, Redis, the API, the worker and Caddy had no host ports. The gateway reported the expected build fingerprint and schema. The production API documentation paths returned HTTP 404.

The gateway rejected a login from an untrusted origin. A valid login issued a host-only `Secure`, `HttpOnly`, `SameSite=Strict` refresh cookie. Refresh required a CSRF token and rotated the cookie. Signed-out and customer requests to administrator analytics returned HTTP 401 and 403 respectively, with `Cache-Control: no-store`. After the API stopped, Caddy returned HTTP 503 for login. It resumed routing to the original fingerprint after the API restarted.

The isolated network used fictional SMTP and object-store settings. The test exercised neither external delivery nor external storage. All fixture services, volumes and certificates were removed. The active Mac preview stayed healthy. [Hosted configuration](HOSTING.md#small-deployment-on-an-always-free-vm).

### Two-account rental booking through local HTTPS

Chromium used the connected frontend `345c8a9` and the exact Mac backend image `d872fef` over a private same-origin HTTPS gateway. In separate signed-in browser sessions, a customer requested two speakers from an event brief and a renter accepted the request, sent a message and issued a quotation. The customer read the message and accepted the LKR 12,000 quote. The API persisted the Sri Lanka pickup time, two-unit hold and the agreed booking.

StageLink computed a LKR 6,000 advance and a LKR 1,800 refundable deposit. The customer prepared the advance in the browser, and the server recorded one open order with both checkout providers unavailable. The worker generated the booking invoice. Its authenticated download returned a non-cacheable PDF, and the browser showed the preview and download link. A third account received HTTP 404 for the booking and invoice. The signed-out invoice request returned HTTP 401.

Chromium exposed the booking drawer as a named dialog. Closing the invoice preview returned focus to its action. At 320 CSS pixels, Escape closed the booking drawer and restored focus to the booking row. All synthetic data, services, storage and test browser profiles were removed. The GitHub Node and Python jobs for `d872fef` passed. [GitHub run](https://github.com/Nezz77/StageLink-backend/actions/runs/48537930396).

## 10 December current Mac recovery checks

The restore drill read the database configuration from both running services. A scratch restore of the active preview database matched its rows, sequences, constraints, indexes, triggers, and routines. The drill removed the archive and scratch database. Both services continued using the original database.

In a separate isolated rehearsal, the exact `7a2ddfd` image issued a fictional booking invoice and processed two fictional verification uploads. A fresh environment restored the PostgreSQL archive and private object volume with the test keys. The invoice and both original and processed verification PDFs matched their five original SHA-256 digests. Existing sessions kept their authorized access and an unrelated account was denied. The rehearsal removed both environments, their volumes, and the temporary archives. Production storage and keys remain a separate verification item. [Restore command](HOSTING.md#verify-the-mac-hosted-preview).

## 6 December Mac booking alert release and rollback

The Mac API and worker were upgraded to merged backend `f6e316b`. The old services stopped while PostgreSQL was copied to a separate preview database and the local media volume was archived. Row digests and sequence state matched the source after restore and migration. Both notification kinds are present, and repeating the migration applied no further changes. The API, worker and FastAPI passed readiness, and the Mac HTTPS gateway reported schema `20261206141000_booking_quotation_notifications` with fingerprint `ea42cb3b88f17c93f4157194443b207d40ef5c13d010dab8db46884b9ccf1cf7`. [Backend PR #124](https://github.com/Nezz77/StageLink-backend/pull/124) · [Merged build checks](https://github.com/Nezz77/StageLink-backend/actions/runs/47669779277).

The active worker delivered five distinct request, decision and quotation alerts to their intended recipients. Signed-in HTTPS requests verified offer, counter-offer and decline, replay deduplication, outsider denial, CSRF protection, persistent read state after another sign-in, and a bulk-read cutoff that left newer alerts unread. The test removed its accounts, sessions, listing, booking and related rows.

In an isolated stack, the old API and worker returned HTTP 503 on the migrated database. The new build reached readiness there. The original build then reached readiness against a fresh restore of the retained pre-upgrade archive.

Vercel built frontend `2f3eeda`. Anonymous preview requests redirect to Vercel sign-in. The new frontend deployment's API rewrite and signed-in inbox still need verification against this Mac fingerprint. [Frontend PR #56](https://github.com/Nezz77/StageLink/pull/56) · [Protected Vercel preview](https://stagelink-pm607yq0w-nezz77.vercel.app).

## 6 December active preview restore and HTTPS session checks

At this checkpoint the Mac API and worker used `stagelink_preview_checkout_20261206_075939` from the checkout rollout. PostgreSQL was originally initialized with `stagelink_vercel`. The updated restore command obtains the source from both running services. The archive and the source comparison use one PostgreSQL snapshot. The restore matched rows, sequence state, constraints, indexes, triggers and routines. The scratch database and archive were removed, and the API and worker continued using the verified database. [Restore command](HOSTING.md#verify-the-mac-hosted-preview).

The current Mac release passed signed-in checks through its temporary public HTTPS gateway. The API rejected requests from an untrusted origin. Refresh cookies were Secure, HttpOnly and SameSite=Strict. Financial analytics allowed only the verified administrator. Session restore required the CSRF token, rotated the cookie and revoked access on logout. The test accounts and their sessions were removed. The protected Vercel path, live settlement totals and wider hosted release checks still need verification.

## 6 December keyboard fixes and preview release evidence

Chromium tested frontend `c166af2` with an isolated copy of Mac backend `0e0667b`. Both sign-in buttons opened the dialog and regained focus when it closed. Tab and Shift+Tab wrapped inside recovery. Closing recovery restored focus to its link in sign-in. Submitting a support case moved focus to the selected case and announced success. The support view fit at 320 CSS pixels without horizontal overflow. PostgreSQL confirmed one saved test case. The test services and records were removed. The frontend build and 242 tests passed, and Vercel built a protected preview for the fix. [Frontend PR #55](https://github.com/Nezz77/StageLink/pull/55) · [Vercel deployment](https://vercel.com/nezz77/stagelink/4GNzUJErsKu9AEeRz3trt2JxPujD).

The running Mac release returned the expected API fingerprint over HTTPS. Anonymous access to financial analytics returned HTTP 401 with `Cache-Control: private, no-store`. A read-only database check found zero paid orders, zero posted journals, zero recorded Stripe test transfer journals and zero settled PayHere refund journals. P18 still requires reconciled live financial totals and the wider hosted accessibility and release checks. [Backend release PR #117](https://github.com/Nezz77/StageLink-backend/pull/117).

## 6 December private document recovery rehearsal

The current Mac release `0e0667b` ran in an isolated Docker stack. An artist uploaded two fictional verification PDFs and submitted a case for staff review. The worker normalized both PDFs and generated a private invoice from a synthetic booking. The application services and object store stopped before PostgreSQL and the S3Mock volume were archived together.

A fresh stack restored both archives and loaded the matching test configuration. Both uploaded originals, both normalized PDFs and the invoice matched their original SHA-256 checksums. The existing sessions still worked. The artist and verified reviewer could read the pending verification evidence, and both booking participants could download the invoice. Unrelated and signed-out requests were denied. The test containers, volumes and archives were removed.

The active preview had zero private asset or booking document records when the rehearsal ran. P18 still requires recovery evidence for the production object store and its keys, the wider hosted release checks and reconciled live financial totals. [Mac release PR #117](https://github.com/Nezz77/StageLink-backend/pull/117) · [Active database restore PR #120](https://github.com/Nezz77/StageLink-backend/pull/120).

## 6 December booking and quotation alerts

New booking requests and quotation changes now create private inbox alerts through the existing worker. The PostgreSQL integration test covered a rental request retry, an offer, a counter-offer, a decline, a replacement and an acceptance. It confirmed exact recipients, replay deduplication, and an empty inbox for an unrelated account. The focused checks passed as part of 111 unit and 52 integration tests.

## 5 December local keyboard and reflow verification

The local release candidate ran frontend `963aa76` against Mac backend image `c2d8bc2` with an isolated PostgreSQL database. Enter opened sign-in and focused the email field. Tab stayed inside the sign-in dialog and wrapped from the last control to the first. Escape closed the dialog. The customer then opened Help & disputes by keyboard, submitted a fictional case, and received a live status message. The saved case had a named history log and fit within a 320 CSS pixel viewport without document-level horizontal overflow. Sign-out returned to the public page after reload, and PostgreSQL confirmed one saved support case and revocation of the account’s only session. The disposable stack and its records were removed.

The 5 December run found lost focus after closing sign-in, reverse Tab escaping recovery, and focus returning to the page body after case submission. The [6 December checks](#6-december-keyboard-fixes-and-preview-release-evidence) record the fixes. [W3C modal dialog keyboard behavior](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) · [W3C reflow guidance](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html).

## 5 December access and recovery checks

The current protected preview redirects anonymous visitors to Vercel sign-in. The Mac gateway exposes the API paths, rejects anonymous staff requests with a non-cacheable response, and permits browser requests from the configured preview origin. An attempted sign-in from a different origin was rejected. The fresh PostgreSQL restore drill matched the preview database's table contents, sequences, constraints, indexes, triggers and routines. The isolated upgrade and rollback and the private support smoke are recorded below. P18 still needs the full production release evidence, including reconciled live financial totals.

## 5 December HTTPS ranking baseline

The current Mac release evaluated the fixed set of 14 fictional listings and five judged briefs through its HTTPS gateway. All five scored, with reciprocal rank 1.000, graded nDCG@3 0.914 and judged recall 1.000. The disposable accounts, listings, briefs and runs were removed. The [12 December verification](#12-december-hosted-gemini-verification) subsequently completed the hosted model smoke and paired ranking.

An isolated rehearsal used the release's NestJS and FastAPI images with simulated Gemini responses. It passed model readiness, biography generation, usage recording and all five paired comparisons across 14 fictional listings. The Google model metadata checks passed for both configured models. Live generation and embedding followed after the owner confirmed the Google project’s Free tier. [Gemini verification](#12-december-hosted-gemini-verification).

## 5 December protected Vercel preview

The protected `integration/live-support-cases` deployment at `963aa76` reached the Mac release `c2d8bc2` through a temporary HTTPS gateway. Anonymous access redirected to Vercel sign-in. The signed-in health page reported the expected Mac fingerprint. A browser session verified the real catalog, administrator public reply, private note and case resolution, then restored the member session and confirmed that the member saw the reply and resolution. The member view withheld the private note. The worker recorded one support notification, and the disposable accounts and case were removed. The Vercel path used periodic HTTP refresh. [Vercel deployment](https://vercel.com/nezz77/stagelink/F3HY8qYYGQgiHy2pFyex8nNjSLt3).

That tunnel address later stopped resolving. Its replacement reached the same Mac build and returned HTTP 401 for anonymous AI operations requests. The new upstream was saved for `integration/live-support-cases`. The redeploy was still waiting for Vercel identity verification at the checkpoint. A persistent free gateway still depends on Tailscale device sign-in.

## 5 December combined Mac release

The Mac API, worker and AI service now run `c2d8bc2`. The build retains the previous release's booking and payment features and adds reviewed sandbox payout controls, the opt-in Gemini option, and verified staff case detail. The release image passed 104 unit tests, 17 integration tests and contract regeneration. An isolated upgrade and rollback both accepted an existing test session and preserved its saved profile. The Mac gateway returned the new fingerprint, and the staff case detail rejected an unauthenticated request. The same schema is in use, and the previous images remain available. [Release branch](https://github.com/Nezz77/StageLink-backend/tree/backend/december-preview-integration).

## 5 December live support cases

The open support case now receives authenticated update signals. A local browser showed the public reply within 308 ms and the resolution within 223 ms of the saves. The member view omitted staff notes and assignment information, and the administrator saw the stored note and current assignment. The backend verified staff-only detail, cross-replica signaling, assignment and private PDF access. Both pull requests passed GitHub checks. The frontend PR links the Figma design, wireframe and prototype. The protected Vercel preview needs a reachable HTTPS gateway for the combined build. [Backend #106](https://github.com/Nezz77/StageLink-backend/pull/106) · [Frontend #54](https://github.com/Nezz77/StageLink/pull/54).

## 5 December live booking messages

The booking conversation uses authenticated Socket.IO signals to refresh stored messages through HTTP. The artist received a synthetic customer's message within 266 ms of the save in a timed local browser test, replied, and found both messages after reopening. An unrelated renter's read was denied. The same-origin HTTP-only proxy displayed the periodic-refresh state and loaded the stored history. TypeScript, 241 frontend tests, both build configurations and GitHub checks passed. The PR links the updated Figma design, wireframe and prototype. WebSocket delivery through the current protected Vercel preview still needs verification. [Frontend #53](https://github.com/Nezz77/StageLink/pull/53) · [GitHub checks](https://github.com/Nezz77/StageLink/actions/runs/47461943768).

## 5 December provider earnings

The artist and renter Earnings tab now loads the account's stored payments and payout records. The browser displayed a sandbox reservation with LKR 1,000 gross, LKR 50 platform fee and LKR 950 net. It opened the authenticated booking PDF and refreshed the history. API verification confirmed the rendered PDF and denied access to an unrelated renter. The local test stack was removed. TypeScript, 241 frontend tests, the connected build and GitHub checks passed. The pull request links the Figma design, wireframe and prototype. [Frontend #52](https://github.com/Nezz77/StageLink/pull/52) · [GitHub checks](https://github.com/Nezz77/StageLink/actions/runs/47398132993).

## 4 December provider overview

The artist and renter overviews load stored booking activity, clearly labeled sandbox payouts, upcoming bookings, and outstanding requests. The local browser showed two requests and LKR 0.00 in posted sandbox payouts for the artist. Accepting the pending request moved it to the upcoming list. The unrelated rental provider's lists were empty. TypeScript, 240 frontend tests and the connected build passed, and the test stack was removed. The pull request links the Figma design, wireframe, and prototype. [Frontend #51](https://github.com/Nezz77/StageLink/pull/51).

## 4 December private provider verification

The connected verification pages use the existing provider history and administrator case APIs. The local browser attached a validated synthetic PDF and image, submitted the rental provider's case, confirmed the reviewer could open both previews, recorded an approval, and returned to the provider's saved decision and file. The local API and worker also verified PDF sanitization, denial for an unrelated account, revocation of a reviewer grant after case closure, rejection and versioned resubmission. TypeScript, 240 frontend tests and the connected build passed. Disposable cases and assets were removed. The PR includes the Figma design, wireframe and both prototype journeys. P16 still needs the open arbitration and settlement evidence. [Frontend #50](https://github.com/Nezz77/StageLink/pull/50).

## 4 December Gemini ranking option

The backend can use Gemini Embedding 2 for listing indexing and semantic ranking while retaining OpenAI support. A new Gemini request requires explicit provider consent. The local tests checked private brief fields, model-specific listing vectors, matching weights, fallback, and Gemini usage attribution. The pinned Node runtime passed 103 unit tests and four PostgreSQL-backed tests, and FastAPI passed 26 tests with controlled provider responses. Both GitHub jobs passed after restarting the Node job that was cancelled during package setup. The Mac's AI service currently reports health-only. P15 still requires a live provider call and paired ranking evidence from staging. [Backend #105](https://github.com/Nezz77/StageLink-backend/pull/105) · [GitHub checks](https://github.com/Nezz77/StageLink-backend/actions/runs/47386073564).

## 4 December connected inbox and support desk

The connected Messages inbox reads saved booking conversations and pre-booking enquiries. Browser verification covered customer and artist replies, a renter with no access to the enquiry, unsent reply protection and the same persistent booking message for both participants. The isolated database contained one enquiry, two enquiry replies and one booking message before cleanup. TypeScript, 234 frontend tests, the connected build and GitHub checks passed. [Frontend #48](https://github.com/Nezz77/StageLink/pull/48) · [GitHub checks](https://github.com/Nezz77/StageLink/actions/runs/47354690728).

The connected Help & disputes page and administrator queue use the existing support API. The local browser opened the case form. The file chooser connection dropped, and direct API verification covered the worker's sanitized PDF, owner and administrator access, outsider denial, duplicate submission, stale staff edits, assignment, private notes, public replies, resolution and reopening. TypeScript, 237 frontend tests and the connected build passed. The isolated test stack was removed. The PR includes editable design, wireframe and clickable member and staff flows. End-to-end browser attachment and live refresh verification are pending. [Frontend #49](https://github.com/Nezz77/StageLink/pull/49).

## 4 December public catalog and guest booking

The connected landing page loads published artist and rental listings with their counts. The local browser hid an unpublished listing, resumed a guest's selected rental after sign-in, checked availability, submitted a request, and opened it in the connected My bookings list. The test database was removed. TypeScript, 231 frontend tests, the connected build, and GitHub verification passed. The pull request includes the editable Figma design, wireframe, and clickable prototype. [Frontend #47](https://github.com/Nezz77/StageLink/pull/47) · [GitHub checks](https://github.com/Nezz77/StageLink/actions/runs/47349040566).

## 4 December sandbox payout controls

Two disposable administrators used the connected Payments tab to record sandbox evidence, flag it, save a corrected revision, confirm it, and reverse the posted journal. The browser showed both revisions and blocked the recorder's review and the reviewer's reversal. PostgreSQL confirmed that the reversal restored LKR 1,000 to the original reserve. The typed client verified customer denial and stale revision rejection. The test database was removed. The pull request links the Figma design, wireframe, and clickable prototype. Live bank payout evidence remains open. [Frontend #45](https://github.com/Nezz77/StageLink/pull/45).

The service payout preparation screen reads the live hold, approved destination and gross, fee and net amounts. The local browser placed and released the hold, then reserved LKR 1,000 once and opened the settlement history. PostgreSQL matched two hold revisions and the exact reserve. The payout suite checked access denial, stale decisions and retry behavior. [Backend #104](https://github.com/Nezz77/StageLink-backend/pull/104) · [Frontend #46](https://github.com/Nezz77/StageLink/pull/46).

## 4 December protected booking preview

The protected Vercel preview was redeployed after updating its Mac HTTPS upstream. The readiness route returned build `56bb54c` and schema `20261129020000_event_brief_matching_radius`. The browser restored the customer session after reload, opened the agreed LKR 60,000 quotation and private PDF, showed the LKR 30,000 advance, and sent a message the artist could read. The first booking-list request recovered on retry. The HTTPS API verified an unrelated account could not access the PDF, a stale quote could not be accepted, and a repeat advance request returned the same order. Both sandbox gateways reported setup pending. The test accounts, booking, messages, order and stored PDF were removed. [Protected preview](https://stagelink-git-integration-connected-booking-conversation-nezz77.vercel.app) · [Vercel deployment](https://vercel.com/nezz77/stagelink/E2nUFUw8P1jbo2vyU6dWfCFNmZ2r).

## 4 December communication operations

- System reads the configured mail transport and SMS delivery settings, and can check the mail relay without sending a message. The browser reached the local relay and checked a saved SMS draft, its empty audience, and the paused delivery state. GitHub's frontend verification passed. [Frontend #43](https://github.com/Nezz77/StageLink/pull/43) · [GitHub checks](https://github.com/Nezz77/StageLink/actions/runs/47262941447).
- Members saved and revoked promotional email consent from Email settings. The admin browser created a draft, reviewed one opted-in sample recipient, scheduled it for Sri Lanka time, and cancelled it. The delivery count changed from Queued to Skipped, and the local mail relay received zero messages. Local API checks covered access control, stale consent, audience changes and scheduling retries. TypeScript, 231 frontend tests, the connected build and GitHub verification passed. The PR links the editable screens, wireframes and clickable prototypes for both roles. [Frontend #44](https://github.com/Nezz77/StageLink/pull/44).
- The newest protected frontend at `25cd3fc` uses the Mac backend. On Vercel, the member saved email consent and the administrator checked the local relay, drafted a campaign, reviewed one eligible recipient, and cancelled it. The disposable accounts and campaign were removed. Anonymous requests redirected to Vercel sign-in. The public demo homepage returned 200. [Active preview](https://stagelink-git-integration-connected-email-campaigns-nezz77.vercel.app) · [Vercel deployment](https://vercel.com/nezz77/stagelink/FLDNZV3cT9Wv71LAESVTQBmNwfrG)
- The running Mac worker delivered a disposable registration's verification message to its local Mailpit inbox. The message contained the active protected preview link. Through the Mac gateway, the code worked once, a repeat received `TOKEN_INVALID`, and sign-in returned a verified account with a secure session cookie. The disposable account and exact inbox message were removed.
- The temporary HTTPS address later stopped resolving. The Mac API remained ready. The browser evidence above records the earlier successful deployment; connecting a fixed HTTPS address is pending.
- The P17 hosted check still needs delivery evidence from a controlled inbox and handset, plus member SMS enrollment and history in the connected Vercel preview. [Completion criteria](StageLink-Completion-Backlog.md#evidence-required-for-open-backend-checks).

### 6 December booking and campaign email delivery

An isolated Mac run exercised the booking reminder and promotional email worker routines with PostgreSQL and Mailpit over SMTP. The test member received one 24-hour reminder, one 2-hour reminder and one scheduled campaign. The message IDs matched the accepted records in the administrator API, repeated scans produced no duplicates, and the artist who opted out received zero messages. The campaign's delivered one-click header revoked the member's promotional consent. The test removed its messages and records. P17 still needs an external inbox with relay signing, confirmed SMS provider delivery to a controlled handset and the hosted member checks.

## 4 December administrator analytics

The connected administrator report uses booking events and posted sandbox journals for UTC date ranges. Local tests confirmed three agreed bookings, LKR 2,000 in captured service payments, restricted access, and unavailable live financial totals. The browser checked an empty date range, the live mode, and CSV export. The 30 exported daily rows reconciled with the API totals. The 228 frontend tests and the connected build passed. [Frontend #42](https://github.com/Nezz77/StageLink/pull/42).

## 4 December Mac preview release

The Mac preview upgraded from `3fd54bf` to `56bb54c` using the repository Dockerfile. The PostgreSQL restore drill matched data, sequences, constraints, indexes, triggers and routines. An isolated upgrade and rollback used the same schema and preserved a disposable session and a profile edit. The API, worker, FastAPI and HTTPS gateway passed release readiness. The public tunnel returned HTTP 401 for administrator analytics without a session and HTTP 404 at its root. The protected Vercel preview was subsequently redeployed and passed the browser checks above. [Backend #101](https://github.com/Nezz77/StageLink-backend/pull/101) · [GitHub checks](https://github.com/Nezz77/StageLink-backend/actions/runs/47172870898).

## 3 December AI operations and booking disputes

- Administrator Model Ops reads the configured provider and model health, token totals, prompt revisions, and match weights. A local FastAPI readiness responder and Redis verified the separate latency and lookup counters. Local tests covered administrator access, prompt revision conflicts, publication and restoration, and opt-in model previews using a controlled responder. [Frontend #37](https://github.com/Nezz77/StageLink/pull/37) · [Frontend #38](https://github.com/Nezz77/StageLink/pull/38) · [Backend #99](https://github.com/Nezz77/StageLink-backend/pull/99).
- Administrator arbitration reads the eligible held amount, saved fee limit, and approved payout destination revision. The API rejected a stale fee, recorded exact split and refund amounts, and returned the existing decision on repeat submission. Focused PostgreSQL tests and the shared client verified the reservation and pending execution status. The local browser verified case selection, private evidence preview and closure. [Backend #100](https://github.com/Nezz77/StageLink-backend/pull/100) · [Backend checks](https://github.com/Nezz77/StageLink-backend/actions/runs/47153009480) · [Frontend #39](https://github.com/Nezz77/StageLink/pull/39).
- Customers and providers use the booking drawer to open cases and see decisions. The local API verified shared case history, private evidence access and outsider denial. The browser verified evidence attachment and preview, case submission, and the recorded split awaiting execution. The disposable records and evidence store were removed. Design, wireframe and prototype links are in the member pull request. [Frontend #40](https://github.com/Nezz77/StageLink/pull/40).
- Administrator System now shows real readiness, reminders, maintenance, announcements, cache refresh and audit history. The local browser verified read-only mode, the global banner, announcement publication and withdrawal, and scoped cache refresh. API tests confirmed stale revision protection and recipient-scoped session revocation. [Frontend #41](https://github.com/Nezz77/StageLink/pull/41) · [GitHub checks](https://github.com/Nezz77/StageLink/actions/runs/47171047205).
- The weighted evaluation used 14 fictional listings and five labeled Sri Lankan event briefs. All five were scored. Mean reciprocal rank@3 and judged recall@3 were 1.000, and mean nDCG@3 was 0.914. The jazz gala and baila wedding favored cheaper solo acts over the preferred ensembles. The hosted paired evaluation followed on 12 December. [Gemini verification](#12-december-hosted-gemini-verification) · [Backend #101](https://github.com/Nezz77/StageLink-backend/pull/101).
- The signed-in Vercel preview reached the API rewrite and returned a DNS error for the expired tunnel address. A replacement free HTTPS tunnel returned a ready response from the Mac. This was resolved in the 4 December protected preview redeploy.

## 3 December artist and provider integrations

- Artist gig drafts support Standard, Deluxe and VIP packages and separately priced add-ons. Browser checks confirmed saving across reloads, versioned publication, pausing, owner-only gig lists, and review and use of suggested gig and biography text. The existing backend processed writing requests using a controlled responder. [Frontend PR #34](https://github.com/Nezz77/StageLink/pull/34) · [GitHub checks](https://github.com/Nezz77/StageLink/actions/runs/47041596013).
- Provider calendar and weekly-hours screens use the signed-in account. Browser checks confirmed all-day and timed blocks, reload persistence, removal, rejection over an accepted booking, permitted adjacent time, and owner isolation. An edit to a time field alone can be saved. Unit tests cover Colombo and clock changes. [Frontend PR #35](https://github.com/Nezz77/StageLink/pull/35) · [GitHub checks](https://github.com/Nezz77/StageLink/actions/runs/47044178817).
- Artist portfolios use stored uploads, draft editing, moderation and approved customer media. The shared upload client passed against the local API and media worker after the browser file picker timed out. Browser checks confirmed the private admin preview, customer playback and the 30-second seek limit, a reel returned for changes, resubmission, approval, and the customer player prompt. Third-party video playback and hosted uploads remain to be verified. [Frontend PR #36](https://github.com/Nezz77/StageLink/pull/36) · [GitHub checks](https://github.com/Nezz77/StageLink/actions/runs/47050732190).
- The latest frontend stack passed 223 local tests, TypeScript, the production build, and GitHub CI and Vercel deployment checks. Each pull request includes editable Figma designs, wireframes, and linked prototypes.
- The Mac readiness route returned 200 with migration `20261129020000_event_brief_matching_radius`. The protected preview initially redirected anonymous requests to sign-in. The authenticated booking and invoice checks passed after redeploy. At that checkpoint, 118 of the 127 backend checks were complete. [Evidence requirements](StageLink-Completion-Backlog.md#evidence-required-for-open-backend-checks).

## 3 December payment desk integrations

| Workflow | Verified evidence |
| --- | --- |
| Rental deposit claims | The renter proposed LKR 1,250 on a simulated LKR 3,000 deposit, the customer disputed it, and an administrator reviewed the private return evidence. PostgreSQL recorded balanced reservations of LKR 1,250 and LKR 1,750. Admin evidence access closed after resolution. Both GitHub workflows passed. [Backend #97](https://github.com/Nezz77/StageLink-backend/pull/97) · [Frontend #31](https://github.com/Nezz77/StageLink/pull/31) |
| Administrator payment desk | The local browser verified LKR payment records, a revisioned payout hold, the recorded reservation, provider reconciliation, and the saved recovery reason. The customer received HTTP 403 on the admin endpoint. [Frontend #32](https://github.com/Nezz77/StageLink/pull/32) · [GitHub checks](https://github.com/Nezz77/StageLink/actions/runs/46998741485) |
| Customer payment history and PDFs | PostgreSQL and the local browser verified invoice-only bookings, a captured test deposit, private invoice download and receipt preview, PDF retry, and an empty view for a separate customer. The worker issued two invoices and one receipt. [Backend #98](https://github.com/Nezz77/StageLink-backend/pull/98) · [Frontend #33](https://github.com/Nezz77/StageLink/pull/33) |

The Mac API reported ready on 3 December with PostgreSQL and Redis available. The protected Vercel readiness request redirected to authentication. The full protected-preview browser check and hosted provider evidence remain open.

## 2 December payment and communications integration

| Workflow | Verified evidence |
| --- | --- |
| Server-priced amounts due | An isolated PostgreSQL test verified advance, deposit and final balance amounts, no duplicate order options, expiry and access denial for other accounts. GitHub Node and Python checks passed. [Backend PR #94](https://github.com/Nezz77/StageLink-backend/pull/94) |
| Customer payment drawer | Local browser tests verified gateway availability and retry, requests to both sandbox session endpoints, server-confirmed payment status on return, and creation of a prepared advance order. The frontend changes are in separate branches. [Payment options #16](https://github.com/Nezz77/StageLink/pull/16) · [Sandbox checkout #17](https://github.com/Nezz77/StageLink/pull/17) · [Order preparation #18](https://github.com/Nezz77/StageLink/pull/18) |
| Private booking PDFs | The local browser downloaded a disposable invoice through the authenticated PDF action, retried a failed receipt, and returned focus after closing the preview. [Frontend PR #19](https://github.com/Nezz77/StageLink/pull/19) |
| Booking chat and quotations | Customer and provider browser fixtures verified itemized quotes, stale decision handling and the handoff to the prepared advance. The Mac preview at `3fd54bf` passed booking, message, quotation, counter-offer, LKR 30,000 advance and worker-issued PDF checks through the HTTPS API. Both participants received the same PDF. An unrelated account was denied. The test accounts, booking and stored PDF were removed. [Frontend PR #24](https://github.com/Nezz77/StageLink/pull/24) · [Figma prototype](https://www.figma.com/proto/T5OZJHgSNwPIXYwHnM85yj/StageLINK?page-id=60%3A1117&node-id=858-183460&starting-point-node-id=858%3A183460) |
| Booking milestones and final balance | Local browser fixtures verified provider check-in, customer acceptance of 30 minutes of overtime, provider completion reporting and the server-priced LKR 36,000 final balance. GitHub and Vercel checks passed. [Frontend PR #26](https://github.com/Nezz77/StageLink/pull/26) |
| Administrator completion review | The PostgreSQL integration test verified administrator access, pending and verified reports, a blocked booking, and the audit reason. The browser verified the review and history controls with sample reports. Both repository workflows passed. [Backend PR #96](https://github.com/Nezz77/StageLink-backend/pull/96) · [Backend checks](https://github.com/Nezz77/StageLink-backend/actions/runs/46932528440) · [Frontend PR #27](https://github.com/Nezz77/StageLink/pull/27) · [Frontend checks](https://github.com/Nezz77/StageLink/actions/runs/46933283476) |
| Renter inventory and approved specifications | The browser used the actual StageLink API and an isolated PostgreSQL database. It verified the first-generation Yamaha DXR15 reference, preserved manually entered inclusions, saved and reloaded a 15% deposit, published equipment and a two-unit bundle, and saved an 80-guest venue draft. Pausing the equipment paused the dependent bundle. All three records were checked in PostgreSQL and the test services were removed. [Frontend PR #28](https://github.com/Nezz77/StageLink/pull/28) |
| Equipment serial inventory | Browser and database checks verified serial normalization, duplicate protection, custody and return timestamps, safe release back to available stock, and four recorded movements. [Frontend PR #29](https://github.com/Nezz77/StageLink/pull/29) · [Frontend checks](https://github.com/Nezz77/StageLink/actions/runs/46934405322) |
| Booking equipment inspections | An isolated browser, API, worker, PostgreSQL and storage stack verified dispatch drafts, image validation and private viewing, customer corrections and acknowledgment, a damaged return, quarantine and documented clearance. The final database state had four reports, one correction and a released serial. An unrelated account received 404 for the inspection, history and photo. [Frontend PR #30](https://github.com/Nezz77/StageLink/pull/30) · [Figma prototype](https://www.figma.com/proto/T5OZJHgSNwPIXYwHnM85yj/StageLINK?page-id=60%3A1117&node-id=958-227563&starting-point-node-id=958%3A227563) |
| Administrator email and SMS reminders | Local browser checks covered queue counts and filters, email retry, and the saved reason for SMS cancellation. [Frontend PR #20](https://github.com/Nezz77/StageLink/pull/20) |
| Administrator promotional SMS | Local browser checks covered paused delivery, draft creation, a new audience review after consent changed, scheduling in Sri Lanka time, and audited cancellation. [Frontend PR #21](https://github.com/Nezz77/StageLink/pull/21) |
| Member SMS settings | The settings page restores the existing StageLink account. Local browser checks with two sample members covered replacement, separate consent, opt-out, delivery history, removal and account isolation after reload. The protected Vercel deployment opened the direct settings URL and reported that its SMS API was unavailable. [Frontend PR #25](https://github.com/Nezz77/StageLink/pull/25) |

Each frontend PR links to Figma designs, wireframes, and prototype states. The Mac API and worker still pass readiness locally. The expired temporary tunnel was replaced and the protected booking browser run passed on 4 December. Both sandbox gateways reported that provider setup was pending during the Mac preview check. Provider callbacks, delivery receipts, and live settlement evidence remain open.

## 1 December staging equipment reference coverage

The Mac preview at `736254e` approved all 23 existing bundle entries. A staging storefront published eight labeled equipment samples with zero bookable stock. The coverage report found two missing exact models. After approving the Yamaha MG10XU and Shure BETA 58A sources, it reported eight covered listings and zero gaps. All eight renter lookups returned manufacturer citations. The expanded bundle passed the local API and PostgreSQL integration test. [Staging coverage evidence](Equipment-Reference-Bundle.md#1-december-staging-coverage)

## 1 December database migration rollback rehearsal

The upgrade from `bae02d5` to `e5b8af5` confirmed that the old API and worker reported unready on the migrated database. Restoring the pre-upgrade archive recovered the old build, the original event brief and a pending outbox event. The pinned hosted Caddy image also passed a separate routing test. It blocked a write while a fixture API reported unready and resumed forwarding when readiness recovered. Both checks ran in isolated Docker environments. [Local recovery](README.md#local-recovery-rehearsal) · [Hosted routing](HOSTING.md#small-deployment-on-an-always-free-vm)

## 1 December hosted WebSocket verification

The Mac-hosted preview at `a177d6b` passed all seven booking chat checks through the public Cloudflare HTTPS tunnel and Caddy. Two authenticated booking participants connected by WebSocket, joined the booking, and received the first message signal. One participant disconnected while the other sent a message. After reconnecting and rejoining, the returning participant retrieved the missed message over the authenticated history endpoint and received the next live signal.

The test used the preview's configured Vercel origin and the backend ingress directly. The temporary users, booking and messages were removed after the run. Browser integration for booking chat remains open. [Smoke command](../../backend/scripts/chat-websocket-smoke.ts).

## 1 December hosted verification PDF check

All ten PDF smoke checks passed through the Mac preview's HTTPS ingress. The provider could download both synthetic PDFs. The verified administrator could download the pending case PDF and received the same bytes as the provider. The closed case was unavailable to the administrator. Unrelated, anonymous and unsigned requests were denied. Downloads carried the expected private attachment headers.

The test used ready synthetic PDFs in the preview's local object store. It verified delivery and access. The fixture database records and both stored objects were removed. The P16 checklist item remains open for hosted arbitration and PayHere settlement. [Smoke command](../../backend/scripts/verification-pdf-smoke.ts).

## 30 November backend build

Backend PRs #65–#72 merged into `main`, including the free-tier hosting configuration. The merged build at `baf6d57` passed the backend workflow. [GitHub run 46247641374](https://github.com/Nezz77/StageLink-backend/actions/runs/46247641374).

The booking document worker claims pending PDF renders atomically using PostgreSQL time. The rental integration suite reproduced premature rendering under a fast worker clock and now verifies that an active claim survives, an expired claim is recovered under a slow clock, and concurrent workers write one PDF.

## 29 November frontend connection

The backend main build at `bae02d5` passed the updated Node 24 workflow. [GitHub run 46184188932](https://github.com/Nezz77/StageLink-backend/actions/runs/46184188932).

The customer dashboard now reads published artist gigs and equipment from the API and persists saved items on the signed-in account. Local Chrome checks against the real API verified search, refresh persistence, removal, unavailable states, and separate customer accounts. GitHub and Vercel preview builds passed. [Catalog and saved items](https://github.com/Nezz77/StageLink/pull/13).

The Vercel connection now supports forwarding API requests through the frontend origin. Local browser checks verified the readiness response, session restore and protected writes through the same origin. The public site still serves its standalone build and returned 404 on the API readiness route. The hosted API upstream and connected staging validation remain open. [Vercel routing](https://github.com/Nezz77/StageLink/pull/14) · [Hosting guide](HOSTING.md#connect-to-vercel).

The Figma file has editable catalog and shortlist screens, matching wireframes, and a clickable save and remove flow. [StageLink prototype](https://www.figma.com/proto/T5OZJHgSNwPIXYwHnM85yj/StageLINK?page-id=60%3A1117&node-id=711-148053&starting-point-node-id=711%3A148053&scaling=scale-down).

My Bookings loads customer booking records and server-confirmed milestone details. Local Chrome checks covered status filtering, opening the drawer, returning keyboard focus and a second account with an empty booking desk. The GitHub and Vercel preview checks passed. [Booking integration](https://github.com/Nezz77/StageLink/pull/15) · [Booking prototype](https://www.figma.com/proto/T5OZJHgSNwPIXYwHnM85yj/StageLINK?page-id=60%3A1117&node-id=713-226714&starting-point-node-id=713%3A226714&scaling=scale-down).

## 28 November verified build

`main` at `b5abf9a` passed 90 Node unit tests, 44 PostgreSQL-backed integration tests, 21 Python tests, the PostgreSQL restore drill, API contract consistency, and both container builds. Payment and model tests use controlled provider responses. Hosted provider and release checks are still open. [Build 46133760621](https://github.com/Nezz77/StageLink-backend/actions/runs/46133760621)

| Merged work | What the build includes |
| --- | --- |
| [#45](https://github.com/Nezz77/StageLink-backend/pull/45), [#46](https://github.com/Nezz77/StageLink-backend/pull/46), [#47](https://github.com/Nezz77/StageLink-backend/pull/47) | Date-specific rental stock, database-clock hold and quote expiry, and blackouts that respect existing bookings |
| [#48](https://github.com/Nezz77/StageLink-backend/pull/48), [#49](https://github.com/Nezz77/StageLink-backend/pull/49), [#54](https://github.com/Nezz77/StageLink-backend/pull/54) | Independently reviewed replacement of reversed sandbox payouts, destination repair with explicit revision verification, and database-clock Stripe test transfer retries |
| [#50](https://github.com/Nezz77/StageLink-backend/pull/50) | Published review averages and counts returned with artist and rental browse results |
| [#51](https://github.com/Nezz77/StageLink-backend/pull/51), [#52](https://github.com/Nezz77/StageLink-backend/pull/52), [#53](https://github.com/Nezz77/StageLink-backend/pull/53) | Database-clock deadlines for semantic recommendations, listing embeddings and artist writing suggestions, plus rolling artist request quotas |
| [#42](https://github.com/Nezz77/StageLink-backend/pull/42), [#43](https://github.com/Nezz77/StageLink-backend/pull/43), [#44](https://github.com/Nezz77/StageLink-backend/pull/44) | Release and rollback readiness check, Node and FastAPI dependency patches, and worker deferral during incompatible migrations |

The commits from the older draft migration-readiness PR #32 and sandbox refund PDF PR #34 are already reachable from `main`. Their corresponding build items are complete. [PR #32](https://github.com/Nezz77/StageLink-backend/pull/32) · [PR #34](https://github.com/Nezz77/StageLink-backend/pull/34)

## Earlier checkpoints

These entries record the state at each phase. Use the current build and completion backlog above for today's status.

The PayHere refund recovery build at `52e0102` includes full sandbox recovery and matching audit evidence constraints. The Node and Python jobs passed, including integration tests, API contract consistency and both container builds. [GitHub run 44688362522](https://github.com/Nezz77/StageLink-backend/actions/runs/44688362522).

P15 expanded the six starter references through Yamaha and CHAUVET DJ additions. The current bundle has 18 cited models and uses a digest of the reviewed measurements and citations. Approval records the acting administrator and preserves existing approvals. Staging approval, broader catalog coverage, and frontend and Figma wiring remain open. [Manufacturer reference bundle](Equipment-Reference-Bundle.md).

The combined backend release at `205953a` includes account-scoped sandbox payment capabilities, sanitized support PDFs, case-scoped live refresh, assignee alerts and CORS exposure for download filenames and request IDs. GitHub CI passed Node and Python checks, contract regeneration and both container builds. [Integration PR](https://github.com/Nezz77/StageLink-backend/pull/25). [GitHub run](https://github.com/Nezz77/StageLink-backend/actions/runs/44980820024).

The member SMS page now connects phone verification and replacement, separate booking and marketing opt-ins, maintenance-safe opt-out and removal, and masked delivery history. Local checks used the real API and a simulated SMS transport. Hosted browser, provider and Figma verification remain pending. [Enrollment](https://github.com/Nezz77/StageLink/pull/4). [Delivery history](https://github.com/Nezz77/StageLink/pull/5).

The marketplace frontend now connects registration, sign-in, cookie refresh, assigned roles, sign-out, email verification and password recovery to the account API. It also handles email-change confirmation links. The signed-in workspace labels its bookings and payments as sample activity. Configured email and account flows passed local HTTP checks using the real API and simulated mail transport. Hosted browser checks and Figma updates remain pending. [Connected account PR](https://github.com/Nezz77/StageLink/pull/6).

## Completed

P00: whole-backend plan, 65-ticket backlog, 55-feature coverage inventory, separate branch and baseline validation.

P01: NestJS/Prisma/PostgreSQL API, Redis/BullMQ worker with recoverable transactional outbox, FastAPI health shell, migrations, contracts, Docker and CI. The local API/worker/AI/web images build and all services boot. A committed CLI event produced exactly one worker receipt. The corrected GitHub foundation run [41389043819](https://github.com/Nezz77/StageLink/actions/runs/41389043819) passed all three jobs at `0b41611`.

P02: persistent public account registration, login, assigned-role selection, email verification, password recovery, refresh rotation/replay protection and sign-out. Administrator creation is an operator-only, create-only CLI; ordinary signup cannot request admin. PostgreSQL stores identity, hashed credentials/tokens and revocable sessions. The mail worker delivers transactionally queued, encrypted payloads to a local Mailpit inbox. No external email provider is enabled.

At P02, the account API served authenticated account data and assigned roles while the demo supplied sample bookings, balances and messages. Later phases added booking, chat and payment APIs and persistent profiles and payout metadata. Artist and renter approval is handled by the provider review flow.


P03: current-account contact details, separate confirmed email changes, artist/renter onboarding, approved public snapshots, encrypted and versioned payout destinations, and revision-safe administrator reviews. Provider profile review remains separate from KYC and real payout eligibility. Full bank numbers never enter API responses. See ADR 003 for the exact authorization and versioning boundaries.


P04 added the durable private media library, profile-photo binding, image/audio/video validation and derivatives, artist and renter portfolios, allowlisted video embeds, publication review and expiring read capabilities. PostgreSQL stores processing, lease and revision state. The S3 adapter stores media bytes with a persistent local emulator for development. Later phases added bounded private PDF uploads for verification and support.


## Validation

See `foundation-validation.json` for P01 and `auth-validation.json` for P02. Local P02 checks passed: six backend unit tests, two real dependency integration scenarios, 163 frontend tests, both TypeScript checks, generated contracts, website/API/worker/AI container builds and healthy Compose boot. Runtime backend dependencies have zero audit findings; three moderate development-only findings remain in the OpenAPI generator dependency chain, as documented in ADR 001.

Integration verifies two independent accounts, attempted privilege escalation, token expiry/single use, actual SMTP capture, refresh replay revocation, real password replacement, revoked sessions and controlled admin bootstrap. It also retains the existing outbox recovery/restart tests. Browser QA verifies sign-in/reload, role persistence, sign-out, incorrect-password feedback, recovery email feedback, responsive account layouts at actual CSS widths 312/375/1440, and dark/light themes. Credential mutation is verified through HTTP integration rather than automated browser password entry.


P03 local checks passed: seven backend unit tests, three real dependency integration scenarios, 166 frontend tests, both TypeScript checks, regenerated contracts, API/worker/web builds and healthy Compose services. Browser checks cover saved contact reload, provider submissions, keyboard-edited opening hours, account separation, unsaved guards, masked payout details, admin queue rendering, light/dark themes and CSS widths 375/1440. Sensitive mutations were tested through isolated HTTP integration, not automated browser credential entry or approval clicks. Disposable QA accounts were removed after verification. See `profiles-validation.json`.

P03 implementation was committed separately before P04. Its remote run 41556410593 passed all three jobs at 06ed822. The GitHub Actions history for the backend branch records remote results. No deployment is performed.

P04 local validation passed: nine backend unit tests, four real dependency integration scenarios, 168 frontend tests, both TypeScript checks and generated contracts. Real browser checks covered account separation, stored image loading, measured 30-second audio playback, avatar loading, portfolio save/submission/reload, unsaved mobile edits, review queue/forms, light/dark themes and CSS widths 375/1440. Browser approval and upload-file entry were not automated; binary upload/approval are covered by real HTTP integration. Runtime dependency audit remains zero. See `media-validation.json` for the final runtime/remote handoff.

P02 remote CI is recorded in `auth-validation.json`; local completion is separate from remote verification. No production readiness or deployment is claimed.

## Current phase

P05 started on 13 November 2026. **Manage gigs** now connects the artist account to persistent gig drafts, revisions, publishing, pausing and archiving. Public gig detail reads the explicitly published version. API-mode artist browse now reads published gigs and approved artist profile summaries. The gig detail shows the published package revision and lets visitors compare tiers and add-ons in LKR. Artists can save Standard, Deluxe and VIP tiers with duration, performer count, LKR prices and add-ons. Packages are stored with the gig revision and become public when that revision is published. PostgreSQL and HTTP integration verification, persisted booking snapshots, inventory, and listing media remain open. See the [completion backlog](StageLink-Completion-Backlog.md).

P10/BE-041 explicitly retains the socket-security follow-through: authenticate socket connections/messages using persisted sessions and disconnect revoked sessions. There are no sockets to disconnect in P02. Provider approvals, hosted SMTP, payment/model providers, final retention/security/load checks and deployment remain later work.

BE-029 equipment listings are implemented in API mode. Renters can manage drafts with a daily LKR rate, stock quantity and optional technical specs, then publish through an approved storefront. Public equipment browse reads published versions. Stock quantity records catalog capacity. Date-specific stock availability and reservations are scheduled in P08. TypeScript, Prisma schema, frontend build and frontend tests passed. Database integration was blocked by the unavailable Docker daemon.

BE-030 extends the existing rental API with venue and bundle types. Venue listings store guest capacity and represent one exclusive space. Bundles reference versioned published equipment owned by the same renter. Publishing a changed component revision or taking it offline pauses dependent bundles. Daily rates remain required, with optional hourly and weekly rates. The public estimator multiplies one selected rate by the number of whole periods. Reservation overlap enforcement and booking price snapshots follow in the booking phases.

The backend branch now contains server code, database migrations, API contracts, backend documentation, and backend infrastructure. The combined integration snapshot is preserved locally at `frontend-integration`.

BE-032 adds versioned refundable deposit policies through `PUT /api/v1/me/rentals/:id/deposit-policy`. The owner supplies the current listing revision and chooses none, a fixed LKR amount in minor units, or basis points of the rental subtotal. Fixed and percentage policies require refund terms. Owner reads return draft policy and public reads return published policy. Existing listings default to no deposit. Booking snapshots, collection, and settlement follow in the booking and payment phases.

BE-034 adds a renter-owned serial registry, overdue custody tracking, return inspection, maintenance, quarantine and retirement. Every status change appends a movement in the same transaction. Concurrent dispatch attempts for a single serial serialize under the owner lock and require the current revision. Date-specific reservation capacity and booking-linked dispatch remain in P08 and P14.

BE-065 adds rental gallery endpoints. Renters can link, caption, reorder and detach their reviewed equipment photos and videos. Public galleries require a published listing and current media approval. The response includes the portfolio item ID used by the existing public media access endpoint. Detaching a gallery item leaves its source asset and retention records intact.

BE-011 adds a public feed of approved, published gigs and rentals, live listing counts, and scheduled announcements. The API excludes unpublished, future and expired announcements. Announcement authoring and campaign delivery remain in P17.

BE-022 adds private customer event briefs with a date, city, LKR budget and typed artist, equipment or venue requirements. Customers can create, list, read, update and delete their own briefs. Revision checks protect edits and deletion. Briefs can be used as input for later recommendations and inquiries.

BE-012 adds cursor-paginated discovery by listing or provider name, city, advertised LKR price, artist genre, rental category or type, and distance from an input coordinate. Distance uses approximate coordinates saved with the last approved provider revision. API responses omit coordinates. Rating filters depend on verified review data in P13.

BE-063 adds featured package previews derived from published gig versions with configured package tiers. It returns the same LKR pricing and artist summary as the published gig and has an empty result when no listings qualify.

BE-020 adds an owner-scoped archive for saved artists, gigs and rentals, with category filters and cursor pagination. Repeated saves deduplicate. An unpublished or archived target remains removable without exposing its private title or details.

BE-021 adds private, revision-checked drafts for event briefs and message text. The API accepts typed fields and caps draft count per account. Event brief submission can consume the exact draft in the same database transaction. Message-draft consumption follows with inquiry and chat submission.

BE-040 persists member-only inquiries and text replies with idempotent request keys and optional message-draft consumption. A thread records its published listing version at creation and remains readable to its members after a listing is archived. Linking the inquiry to a booking follows with booking submission.

BE-028 adds provider-wide recurring hours and blackout periods with IANA timezone, overlap checks and optimistic revision checks. Public reads require an approved provider and show time windows without blackout reasons. Booking and stock holds will use this calendar in P08.

BE-033 and BE-037 add booking request submission, member-only reads, inquiry conversion, and date-specific availability and 15-minute holds. An expired hold stops consuming capacity immediately. Renewals recheck publication, calendar and stock. Artist slots share provider capacity, venues reserve one space, and bundles share the inventory of their component listings. The booking record keeps the submitted package, selected add-ons, rates, deposit policy and calculated amount. Provider decisions, confirmed reservations and payment handling remain in later phases.

BE-038 adds provider acceptance and rejection, booking history filters, and a provider calendar projection. Accepting requires the assigned verified provider, the current booking revision, and a live, revalidated reservation. Acceptance extends the negotiation hold for up to 24 hours, bounded by the booking start. Rejected bookings release capacity immediately.

BE-042 and BE-043 add versioned LKR quotations and counteroffers, participant-only history, and recipient acceptance or decline of the latest pending offer. Acceptance rechecks capacity, preserves the reservation, and stores the exact agreement artifact with its SHA-256 digest in one transaction. The artifact captures the offer and acceptance identities, terms, listing snapshot, 50% service advance and separate deposit. PostgreSQL integration and client wiring are pending.

BE-041 is in progress. Booking participants can save text messages, fetch paginated history or catch up by cursor, and advance a read receipt. Request keys deduplicate message retries, and message submission can consume an exact draft. Socket.IO, typing, authorized attachments and revocation handling remain pending.

BE-041 now accepts up to four validated JPEG, PNG, or WebP attachments per booking message through the existing private upload pipeline. Text-only messages remain supported. Sent attachments appear in history and catch-up, and their owner or a booking participant can request a short-lived display capability. Delivery rechecks session and access. Attachment references protect stored files from library removal and cleanup. Socket.IO, typing, socket revocation, and live storage verification are pending.

BE-006 adds an internal financial journal. Each posting balances in one currency and purpose, and PostgreSQL prevents edits to posted records. Exact command replays return the original transaction. An available-to-reserved transfer checks funds while holding the account rows and posts atomically. Balance reads use only posted entries. The full migration chain and journal SQL behavior passed on embedded PostgreSQL after correcting two invalid ALTER TABLE statements. Prisma integration and concurrent checks on the deployed PostgreSQL version remain pending. Gateway orders, webhooks and live money movement remain open.

BE-044 payment order foundation is implemented. The customer can open an advance or deposit order using the amount captured by the accepted agreement. Each booking and purpose has one order, and only booking participants can read its status. Balance orders require the future completion workflow.

BE-044 adds PayHere sandbox hosted checkout for agreed advance and deposit orders. Signed form notifications must match merchant, checkout attempt, amount and currency before state or journal writes. Each attempt and callback status is deduplicated. A late capture is recorded in a separate review account, and chargebacks require review. Expired or failed attempts require reconciliation before replacement. Real PayHere sandbox verification, balance collection after completion, and full reconciliation remain open.

BE-045 implements Stripe test-mode hosted Checkout for agreed LKR advance and deposit orders. Retrying session creation reuses the same Stripe idempotency key derived from the stored attempt ID. Both gateways lock the payment order before selecting a gateway. The callback verifies the raw request, binds it to the stored attempt and deduplicates events and capture postings. Captures after expiry or cancellation post to a review account. Payment and config tests, type checking and the embedded PostgreSQL migration chain passed. Docker socket access blocked the integration suite. Stripe account LKR support, real Checkout and webhook verification, and eligible Connect transfers remain open.

BE-039 and BE-046 persist provider check-in during the scheduled window, gig overtime proposals with counterparty approval, and provider completion after the scheduled and approved overtime end. Check-in and completion require a paid advance. Pending overtime blocks completion. The completion record fixes the final balance and the 5% fee on the original service price. Sandbox balance checkout opens after the report. Admin verification is recorded independently for later settlement. PostgreSQL API integration and frontend/Figma wiring remain pending.

BE-047 allows customers to cancel unpaid upcoming bookings or request review of captured upcoming payments. Cancellation closes outstanding orders and releases future booking capacity. A refund request blocks further collection and completion until declined. Approval reserves each captured payment in its own journal account. A verified late capture during cancellation or refund review is recorded for reconciliation. Gateway refund submission, confirmed outcome handling and the isolated PostgreSQL API suite remain open.

BE-048 adds provider earnings and administrator payment views, revisioned payout holds, and one sandbox payout reservation per booking. Reservation requires admin-verified completion, all service payments, an approved destination revision, and available journal funds. Gross service funds are reserved atomically. The original-price fee and provider net are recorded once. Destination changes, payment review or a later hold flag the reservation for review. Gateway submission, recovery and reconciliation remain open.

BE-049 issues sandbox invoices from accepted agreements, receipts per journal capture, and provider statements from payout reservations. The migration backfills those sources. A worker renders private PDFs from persisted snapshots, and the API enforces document-specific access and supports render retry. PDF generation and embedded migration checks passed. Isolated storage and authenticated HTTP verification, issuer details for production documents and frontend integration remain pending.

BE-023 adds one customer review per admin-verified completed booking. Reviews can attach up to four validated event photos and enter an admin moderation queue. Only published reviews contribute to the listing average and minimum-rating browse filter. Public photos use validated derivatives and publication is rechecked at access. Isolated API and storage verification and frontend/Figma integration remain pending.

BE-035 adds serialized equipment allocation, provider draft and submission, customer acknowledgment or correction, private photo evidence and dispatch-to-return comparison. The same serial cannot be allocated to two active inspections. Return discrepancies quarantine stock until the provider documents clearance. Equipment completion requires an acknowledged return. Automated image comparison, PostgreSQL/S3 integration and frontend/Figma wiring remain pending.

BE-036 links damage claims to acknowledged return reports. A positive deduction requires a documented discrepancy, real photos and a matching captured deposit. The customer accepts or disputes the proposal and an administrator records the decision. One journal posting reserves the reviewed refund and deduction against the deposit balance. A zero-deposit decision records zero without a journal posting. Gateway execution and reconciliation remain open.

BE-055 adds administrator status, configuration and metrics endpoints. Status reports the internal service response and exposes its actual capabilities. Matching weight changes are revisioned and audited. Metrics aggregate persisted model-call observations, with zero requests and unavailable token and latency values until calls exist. Provider-call recording and recommendation wiring remain open.

BE-056 persists administrator prompt drafts and published versions for artist biographies and equipment summaries. Preview validates and substitutes only the required fields. Publish and rollback append audited versions under a revision check. Preview reports model output unavailable until provider integration is enabled.

BE-057 returns up to three published artist gigs within an event brief budget. Ranking uses versioned genre, budget, city and published review weights and excludes full-day provider blackouts. Each run records the brief and weight revisions, genre inputs, and result snapshots. The API flags results whose publication version has changed. Embeddings, semantic evaluation and frontend/Figma integration remain open.

BE-052 adds provider-owned verification submissions, private validated image evidence and reasoned administrator approval or rejection. A rejected provider can submit a new version while prior cases remain available to the provider. Administrator media access is scoped to pending evidence. PDF evidence support, policy linkage, integration and frontend/Figma wiring remain pending.

P16 adds private PDF attachments to support cases using the existing sanitized evidence pipeline. Files are limited to 5 MiB and one to eight unencrypted pages, rendered and rebuilt before binding, and downloadable only as safe derivatives. Case attachment, owner access and verified active-administrator access preserve the existing image policy. Download grants recheck session revocation, verification and active role. HTTP tests cover real PDF processing, active-content removal, malformed/over-limit rejection and fixture cleanup. Frontend/Figma controls and hosted storage checks remain pending.

P16 adds case-scoped support conversation refresh over the existing authenticated WebSocket. Replies and status updates invalidate member and staff views; private notes and assignments only invalidate authorized staff views. Signals carry only the case ID, publish after commit and cross API replicas through Redis. Every delivery rechecks the session and case authorization, while REST remains the recovery source after reconnect. Frontend/Figma controls and hosted proxy verification remain pending. See [support protocol](Support-Realtime.md).

BE-053 adds member-owned support cases with optional booking and private image evidence, durable member and staff replies, staff-only notes, assignment, and audited resolution or reopening. The member conversation query only selects replies. Realtime delivery, PDF attachments, API integration and frontend/Figma wiring remain open.

BE-054 adds booking dispute intake, private image evidence, admin review and audited dismissal. Opening a dispute pauses competing payment actions. A full refund, provider release or custom split reserves the eligible service balance in one journal posting, snapshots any approved payout destination revision and apportions refunds to their captured orders. Equipment deposit claims and physical custody stay in their own workflow. Gateway submission, retries and verified outcome reconciliation remain open.

BE-058 schedules 24-hour and 2-hour email reminders from agreed, advance-paid bookings. The worker deduplicates schedule rows and rechecks booking and recipient eligibility before SMTP submission. Admin counters, retry and cancellation are DB-backed. SMTP acceptance and unknown outcomes are distinct. Delivery is opt-in through deployment settings. SMS, provider reconciliation and end-to-end SMTP verification remain open.

P17 adds support assignee inbox alerts for assignment to another administrator and subsequent member replies. Recipient checks exclude disabled, unverified and role-revoked assignees. Saved entry IDs and case revisions identify transactional outbox events, preserving command and worker deduplication. Notes and message text remain absent from alerts. Existing public staff reply notifications are unchanged. Frontend/Figma wiring and hosted queue verification remain pending. See [assignee alerts](Support-Assignee-Notifications.md).

BE-059 adds durable recipient-scoped notification rows through the outbox for booking decisions, agreements, payment status, completion, arbitration decisions and visible staff replies. The API exposes unread counts, idempotent read state and revisioned email preferences checked by the reminder worker. Realtime delivery and frontend/Figma integration remain open.

BE-060 adds revisioned maintenance mode for new API business writes, persisted announcement publication and withdrawal, a versioned public announcement cache, user or session revocation, and an administrator-only audit log. Administrative changes require a verified recent session, CSRF and a reason. Read routes, authentication recovery, media access and signed payment callbacks remain available in maintenance mode. Full HTTP integration and frontend/Figma wiring remain open.

BE-061 adds separate promotional email preferences with explicit opt-in for the current verified address, campaign drafts, bounded audience previews, scheduling and cancellation. Audience previews expose counts and a fingerprint. Scheduling rechecks the fingerprint and retains consent revisions for delivery-time validation. The delivery worker, aggregate send limits, SMS consent and delivery, and client integration remain open.

BE-062 adds admin and provider analytics with bounded UTC date ranges, daily series and exact LKR minor-unit totals. Booking activity uses the recorded milestone timestamps. Sandbox financial activity comes from posted capture and reservation journals. Live financial activity and settled refund, payout and fee totals are unavailable until verified gateway settlements are recorded.


BE-061 now includes the promotional email worker, disabled by default (`PROMOTIONAL_EMAIL_DELIVERY=false`). The shared rolling hourly limit (`PROMOTIONAL_EMAIL_HOURLY_LIMIT`, default 100) counts claimed sends, including uncertain outcomes. The worker checks the original consent revision and current account eligibility at claim time. Cancellation skips queued recipients. A message already claimed for SMTP may still be sent. SMTP acceptance counts measure acceptance by the configured relay. Uncertain attempts require reconciliation and are never retried automatically. Emails point recipients to their account preferences for opt-out. Promotional SMS, provider delivery reconciliation and live SMTP verification remain open.


Promotional email supports the [RFC 8058](https://www.rfc-editor.org/rfc/rfc8058.html) one-click POST at `/api/v1/marketing/unsubscribe`. To emit the headers, set `PROMOTIONAL_UNSUBSCRIBE_ORIGIN` on the worker to the public HTTPS API origin. The mail relay must DKIM-sign both unsubscribe headers for mail clients to offer the action. The API accepts either form encoding, including during maintenance, and matches the encrypted token to the consent email and revision. Replaying a link after the member opts in again leaves the new preference in effect. Keep the unsubscribe token out of proxy access logs. Rotation of `AUTH_MAIL_KEY` invalidates previously issued links. The email footer points to account preferences for browsers. Verify the signed headers and POST against the deployed mail relay before enabling campaign delivery.

BE-064 adds `POST /api/v1/discovery/intent` for public artist discovery. It parses common English phrases such as “Jazz singer in Colombo up to LKR 15,000” into genre, performer category, city and maximum base price. Users can quote a listing or artist name. Unsupported text is returned for review, and clients submit confirmed filters to `GET /api/v1/listings`. The preview is stateless, has a 240-character input limit and uses no model. City and genre are exact case-insensitive matches. Event date, distance, availability and rental search require their respective workflows. The frontend confirmation flow and its Figma screens remain open.

BE-048, BE-052 and BE-054 now enforce provider identity review at the sandbox service payout boundary. A new standard payout or an arbitration award with a positive provider payout requires the current approved destination revision, an active provider role and the latest approved verification case for the booking's role. Gig bookings use artist verification. Rental bookings use renter verification. Verification decisions and reservations serialize on the provider account row. Existing standard payout reservations show review required when role verification is missing. Customer-only arbitration refunds and booking completion remain available under their existing checks. Deposit claims reserve adjudicated amounts for review. Future gateway execution must recheck payout eligibility before releasing funds.

The previous CI run exposed three payment test failures. The first payout hold now accepts revision zero and the payment read contract documents zero for bookings without a hold. Journal callers recognize PostgreSQL SQLSTATE values surfaced by the Prisma PostgreSQL adapter. The checkout integration distinguishes a renter without customer membership from an unrelated customer.

BE-041 adds participant-only Socket.IO rooms, realtime change signals, typing events, acknowledged message and read commands, and session revocation. REST and socket writes share booking transactions and respect maintenance mode. The socket checks the persisted session before handling events or delivering signals, and idle sockets are checked every 15 seconds. Messages, attachments and read states remain recoverable via REST history, including after reconnect. The current fanout is local to a single API process. Hosted WebSocket upgrades and frontend/Figma wiring remain open.

Integration fixtures use a complete catalog snapshot for the cancelled booking and restore the original rental slot after simulating inspection dates. This keeps the hold-expiry check inside the booking date constraint and tests whether agreed bookings still consume their original capacity.

BE-059 streams account-scoped inbox changes over the existing Socket.IO connection. Newly persisted notifications and unread-to-read transitions publish refresh signals after commit through Redis. Signals contain no notification details in the browser. The socket checks the persisted session before delivering, and the inbox remains available from the existing REST endpoint if a signal is missed. The two-instance integration test verifies recipient isolation, duplicate outbox consumption, read-state sync and revoked sessions. Frontend and Figma wiring remain open.

BE-055 and BE-056 support opt-in model previews through the private FastAPI service with an OpenAI Responses API adapter. The service separates template instructions from field values, validates the structured result and distinguishes generated output, refusal and failure. The API enforces a shared request limit and records reported provider usage and template source. The adapter is disabled until credentials and a model are configured. Work remaining includes a live provider check, Gemini failover, provider-facing drafts, sourced factual equipment data and frontend/Figma wiring.

BE-056 adds a Gemini GenerateContent adapter and explicit primary selection. If fallback is enabled and the primary returns HTTP 429, the FastAPI service can try the other configured provider within the original eight-second deadline. Refusals, incomplete output and uncertain transport outcomes end the preview. The API records each attempt with the same template trace and separate measured latency and token usage. A migration allows unknown usage on failed attempts while preserving bounds on reported cached tokens. Both providers were exercised with mocked responses. Live account validation and provider-facing generation remain open.

BE-027 adds authenticated artist biography and structured gig suggestions with owner-scoped retrieval. Jobs pin published prompt versions, record model attempts and deduplicate repeated request keys. The database enforces the shared rolling quota during concurrent submissions. Suggestions are stored privately for review, separate from profiles and gigs. The input fields are kept out of job storage. Live provider verification and the frontend/Figma handoff remain open.

BE-031 adds administrator-approved equipment specification references, exact model lookup for verified renters, and owner-scoped suggestion history. Unknown and ambiguous matches leave measurements empty. Retiring a source withdraws the measurements from past suggestions while preserving their citation. Suggestions use curated references with a separate lookup quota. The source catalog starts empty, and manufacturer reference entry and frontend/Figma wiring remain open.

BE-057 adds administrator-triggered indexing for the current published gig version. The private FastAPI adapter sends its title and description to the configured embedding model. PostgreSQL stores the normalized vector by gig version, model and input format. The API keeps repeat and concurrent requests for the same version from starting duplicate work, retries failed or expired attempts and reports provider usage without exposing vectors. Semantic reranking, evaluation, live provider verification and frontend/Figma integration remain open.

BE-057 now supports opt-in semantic reranking for a customer's current event brief. The API keeps the existing eligibility gates and weighted fallback. It records the model, input formats, listing embedding versions and component scores for semantic runs. It sends only the brief title and description after opt-in. Synthetic ranking fixtures and mocked HTTP integration exercise ranking, privacy, retries, provenance and fallback. Live provider verification, representative evaluation and frontend/Figma integration remain open.

P11 adds a verified-administrator reconciliation endpoint for sandbox checkout. It compares a stored payment order and local capture with Stripe test Checkout or PayHere sandbox retrieval evidence. It flags discrepancies, uncertain outcomes and repeated provider payments for review. Provider lookups have mocked coverage. Hosted callbacks and retrieval, audited repairs and gateway settlement remain open.

BE-041 now relays booking message and read references and transient typing signals between API replicas via Redis. The publishing replica delivers to its own rooms and filters its own Redis copies. Every replica rechecks the socket session before delivery. Messages and read receipts remain in PostgreSQL, where clients recover them after a missed relay signal. The two-replica integration test covers authorization, signal delivery, replay protection and revocation. Hosted WebSocket verification and frontend/Figma wiring remain open.

P11 adds audited recovery for confirmed missing Stripe test and PayHere sandbox captures and confirmed Stripe Checkout expirations. Capture recovery posts into the existing sandbox review balance and recorded receipts. Recovery checks the current gateway reference under booking and order locks, deduplicates retries and preserves the canonical record for signed webhook delivery. Hosted checks still require sandbox merchant settings.

P12 adds execution for a reserved refund item captured through Stripe test Checkout. The API confirms the approved amount and capture reference, stores one execution per item, deduplicates Stripe submissions under the same idempotency key, and reconciles pending or uncertain outcomes. A confirmed success consumes the reserved balance once and publishes a payment update. Failed or uncertain funds remain reserved. The feature defaults off and the hosted test account check remains open.

P18 now reports posted Stripe test refund settlements as LKR minor units for each UTC day and for the requested period. Reserved refunds continue to appear as reservation activity. Provider analytics are scoped to the provider's own bookings. Live financial, settled payout and earned fee data require the corresponding verified execution flows.

P12 adds full PayHere sandbox refund submission for a reserved cancellation item. It requires a single matching captured payment and records the returned refund number. After an accepted request, the API polls authenticated payment retrieval and settles the reservation when the same payment is confirmed refunded. A lost submission response retains the reservation in uncertain state for review. P18 includes confirmed PayHere sandbox refunds in posted settlement totals.

P11 adds an authenticated, uncached payment configuration capability read for clients. Checkout flags combine configured sandbox credentials with customer membership and email verification, while booking and merchant eligibility remain unchecked. Only a verified active administrator sees execution settings. Unsupported partial PayHere refunds, provider or manual bank payouts, production documents and live totals remain disabled. Tests make no gateway calls and leave payment orders unchanged. Frontend/Figma wiring and hosted merchant verification remain pending. See [contract guide](Payment-Capabilities.md).

P11 adds a read-only Stripe test capability check for verified administrators. It reports the platform's account country, LKR payment listing and available LKR balance along with the supplied Connect account's control, transfer capability, payout status and country information. Hosted account and transfer-route verification remain open.

P16 adds private verification PDFs. The worker renders up to eight pages and reconstructs a download from those images. Verification cases accept the derivative alongside private images. Access checks use the owner's session or a verified administrator's pending-case grant. PDFs stay outside the public portfolio and other upload purposes.

P12 adds a verified administrator’s Stripe test account link for a specific reviewed provider payout destination revision. The link records the test platform and review reason, rejects duplicate active assignments, and retains replacement and revocation history. A changed destination revision makes the previous link stale. Hosted account verification and payout execution remain open.

P12 adds opt-in Stripe test transfers from eligible payout reservations to linked connected accounts. A verified administrator can reconcile an uncertain attempt without submitting a second transfer. The API posts the provider net once after Stripe confirms the exact transfer and flags reversals for review. Hosted LKR transfer verification, bank payouts and fee and reversal accounting remain open.

P12 now posts confirmed Stripe test transfer reversals back into the payout reserve. Each reconciliation applies only the increase in the cumulative reversed amount, including when Stripe has already reversed part of the transfer at first confirmation. The original transfer stays in the journal and reversed funds remain held for review.

P12 adds administrator repair for a payout held against a stale destination revision. The repair rechecks the verified booking, captures, holds, provider approval and original journal reserve under the booking lock. It records both revisions and the reviewer, issues a new reservation statement and keeps the original reserve. A recorded transfer attempt blocks the repair.

P12 adds audited retry authorization after a fully reversed Stripe test transfer. The original gross reserve must be intact. A later attempt uses an explicit reference to the approval and its own Stripe idempotency key. The history preserves prior destinations, provider references and posted journals. Uncertain and partially reversed attempts keep their existing review requirements.

P12 now records a definite first-submission Stripe test balance rejection with its provider request ID. The full reserve remains available for an audited retry. An uncertain transfer keeps its existing idempotency key and reconciliation flow.

P12 reconciles existing Stripe test payout attempts from signed platform transfer events. The webhook confirms the Stripe object and platform, then records each event with the same journal logic as administrator reconciliation. Duplicate deliveries and older reversal totals preserve the posted balance.

P12 adds an administrator read to match a recorded transfer's exact connected-account balance credit to a paid automatic LKR bank payout. The check reports pending reconciliation and later payout failures. Bank payout execution and financial posting remain open.

P12 adds audited sandbox journal and fee settlement for a confirmed automatic Stripe test bank payout. The reconciliation command reuses one settlement per transfer and payout, blocks competing active payouts, and posts compensating entries on a bank payout failure or transfer reversal.

P18 now reports net sandbox bank payouts and platform fee revenue from posted Stripe test settlement journals. Compensating entries reduce the totals on the reversal posting date. Administrator reports include all bookings and provider reports include their own bookings. Live financial projections remain unavailable.

P14 adds Stripe test refunds for the customer amount on resolved rental deposit claims. Administrator submission verifies the matching captured payment and reservation. Reconciliation uses the saved execution reference, and a confirmed refund settles the customer share once. The provider's deduction remains reserved. Booking participants can read the recorded Stripe refund state. Hosted Stripe test verification, PayHere deposit refunds and deduction settlement remain open.

P14 adds full PayHere sandbox card refunds for resolved rental deposit claims with a zero deduction. StageLink submits once using the full captured amount and reconciles the customer reserve after authenticated payment retrieval confirms the refund. Booking participants can read the recorded PayHere refund state. Hosted verification, partial PayHere deposit refunds and deduction settlement remain open.

P14 routes approved rental deposit deductions through the existing Stripe test transfer and bank payout flows. StageLink verifies the renter, destination and booking controls, requires evidence of any approved customer refund, and uses a deposit-only payout reserve without a platform fee. Confirmed reversals restore the deduction reserve and compensate posted bank settlements. Provider earnings and administrator payments list the deduction separately from the service payout.

P16 adds Stripe test customer refunds for saved arbitration payment allocations. Each source payment has one execution reference with the existing lease, retry window and reconciliation behavior. Exact provider confirmation settles its approved amount from the shared customer reserve. Booking participants can read each payment's recorded refund state. Hosted verification, PayHere refunds and provider and fee execution remain open.

P16 adds Stripe test payouts for arbitration awards with a positive provider amount. The administrator reserves the saved provider and fee allocations after customer refunds are confirmed. Provider identity, the current destination and payout controls are rechecked. Transfers use the provider amount, and confirmed bank settlement posts the fee. Reversals compensate both amounts. Hosted verification, PayHere execution and fee settlement for awards with no provider payment remain open.

P16 adds Stripe test fee settlement for arbitration awards with no provider payment. Fresh matching capture evidence and confirmed customer refunds allow a verified independent administrator to post the saved fee once. Reconciliation preserves the recorded journal during provider outages. Confirmed charge disputes or changed refund totals compensate the fee and restore its reserve for review. Participant status and sandbox analytics include the settlement and reversal. Hosted verification and PayHere execution remain open.

P16 adds PayHere sandbox customer arbitration refunds for allocations equal to the full captured card payment. Independent verified administrators submit each saved allocation once and reconcile accepted pending refunds using authenticated payment retrieval. Confirmed refunds settle the shared customer reserve once and appear in participant status and sandbox analytics. Partial allocations and non-card payments are rejected before submission. Lost responses remain uncertain with funds reserved and no automatic resubmission. The migration preserves one reservation target per execution and binds each arbitration execution to its saved source payment. Hosted verification, partial PayHere refund reconciliation, and PayHere provider payout and fee execution remain open.

P12–P16 adds audited recovery for uncertain full PayHere sandbox card refunds after a lost submission response. A recently signed-in independent verified administrator supplies the execution timestamp, request key and review reason. Fresh retrieval must confirm the matching captured card payment as refunded. Recovery rechecks the original approved reservation under booking and payment locks, settles it once, and records the reviewer, observed payment and journal without inventing a provider refund number. PostgreSQL requires matching recovery evidence for any successful execution without that number and rejects mismatched or removed evidence. Duplicate commands return the audit record. Late submission responses preserve recovered settlements. Cancellation items, resolved rental deposits and arbitration allocations share the flow. Hosted verification, partial PayHere refund reconciliation, and PayHere provider payout and fee execution remain open.

P17 SMS contact foundation adds private number verification, independent booking/marketing SMS consent, encrypted number and OTP payload storage, masked member delivery history and append-only consent records. The opt-in text.lk worker distinguishes accepted, delivered, failed and uncertain sends and reconciles known message IDs without resubmitting uncertain sends. SMS verification defaults off. Booking SMS scheduling, promotional SMS, frontend/Figma controls and hosted provider checks remain open. See [SMS contact flow](SMS-Contact-Verification.md).

P17 keeps existing email reminder and email/SMS campaign cancellation available during read-only maintenance. Only cancellation bypasses the maintenance write block; administrator verification, Origin/CSRF checks, audit reasons, worker locking and submitted-message evidence are preserved. New scheduling and retry actions remain blocked. An isolated HTTP regression covers these boundaries without sending messages.

P17 adds consent-based promotional SMS campaign drafts, opaque audience previews, revision-bound scheduling, audited cancellation and delivery counts. The worker shares the verification/booking SMS budget, uses database time, rechecks current consent and account eligibility, distinguishes accepted/delivered/unknown, and never retries ambiguous submissions. Messages include account opt-out instructions and fit one basic-alphabet SMS. Delivery defaults off. Hosted provider checks and frontend/Figma controls remain pending. See [Promotional SMS](Promotional-SMS.md).

P17 adds an authenticated off-only SMS action for booking, marketing or all SMS during maintenance, immediate invalidation of ineligible queued reminders/campaigns, and previously missing revocation consent records. The action is idempotent, independent of email preferences, and cannot enable consent. Verified contact removal also works during maintenance and preserves submitted delivery evidence while erasing OTP payloads. Corrupt encrypted contact data cannot prevent opt-out. Frontend/Figma controls and hosted delivery checks remain pending.

P17 uses PostgreSQL time for booking email/SMS due windows, reminder claim and completion timestamps, send recovery, SMS receipt polling and verification creation/expiry/confirmation. The verification worker rechecks expiry after waiting for the shared submission budget. A regression moves the application clock and Date constructor ten hours ahead/behind and exercises real API/worker paths with mocked transports and a locked budget. Hosted communication and authentication/TLS time synchronization remain separate release checks.

P17 adds sanitized communication configuration reads and a recent-admin SMTP connection check that sends no message, is rate limited and works during maintenance. The staging communications check validates API readiness, secure transport configuration and reminder queue reads using protected stdin credentials. A real local SMTP fixture verifies that no message submission commands occur. Hosted deliverability and client/Figma wiring remain pending.

P17 adds verified-administrator booking SMS queue reads with seven-state counts, UUID pagination, booking/window/status filters, masked operational projections and atomic cancellation evidence for unsent reminders. Cancellation and worker submission use the same reminder row lock; identical retries return the recorded review and a claimed message cannot be falsely confirmed as cancelled. Delivery remains disabled by default. Frontend/Figma wiring and hosted provider checks remain pending. See [SMS reminder operations](SMS-Reminder-Operations.md).
