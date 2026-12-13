# StageLink completion backlog

Updated 13 December 2026. Scope comes from the final proposal, sections 4, 5 and 7, and the [interim report](https://chatgpt.com/library?file_id=libfile_52b19e94cb7c8191abf03766b2de8ca8&account_id=personal), sections 5.11, 6.4–6.8 and 7.6.

## Completed backend work

**119 of 127 backend build checklist items are complete (93.7%).** The count uses the checkboxes in [Backend build order](#backend-build-order), excluding four frontend-only entries. Each item counts once. Hosted and release gates retain their own acceptance criteria.

The current Mac preview saves exact SMTP delivery records. The API and worker passed eleven checks, including the public HTTPS relay. The migration preserved the restored preview data and sequences. The project owner matched signed-in Vercel readiness to the preceding PDF retry build. An earlier browser test restored a disposable customer's session after reload and opened the private invoice for an unpaid rental. An unrelated account saw an empty booking list. [Current Mac build](PROGRESS.md#13-december-recipient-specific-email-delivery-evidence) · [Protected Vercel booking invoice](PROGRESS.md#13-december-protected-vercel-booking-invoice-verification).

Full PayHere sandbox arbitration refunds and audited recovery are on `main`. Recovery covers uncertain full card refunds for cancellations, rental deposits and arbitration. It checks fresh payment evidence, settles the original reservation once, and records the administrator and journal. Hosted verification and partial PayHere refunds remain open.

| Area | Implemented |
| --- | --- |
| Accounts and onboarding | Registration, email verification, recovery, role-scoped sessions, provider profiles and approvals, and private media with publication review |
| Marketplace and discovery | Published artist gigs and packages, equipment, venues and bundles, serialized inventory, galleries, deposit policies, filtered search, public feed, saved items, private event briefs, drafts and inquiries |
| Booking and communication | Availability calendars, renewable holds, booking and quote revisions, authenticated agreements, persistent chat and attachments, cross-replica chat signals, completion, and verified reviews |
| Payments and rentals | Sandbox checkout and signed notification handlers, administrator checkout reconciliation and audited recovery, immutable financial journal, refund and payout reservations, approved Stripe test and PayHere sandbox refund execution, sandbox invoices and receipts, inspections, deposit claims and arbitration reservations |
| AI | Weighted top-three recommendations, matching weight and prompt versioning, model usage, private artist writing suggestions, approved-source equipment lookups, versioned gig embeddings, and opt-in semantic reranking |
| Administration and operations | Provider verification history, support, dispute review, in-app notifications, email reminder queues, consent-based email campaigns, announcements, maintenance controls and sandbox analytics |

## Remaining work in order

The Mac-hosted API and worker pass readiness. An earlier protected Vercel preview used the Mac API for sign-in, a saved booking, an invoice and participant chat. The current frontend passed the two-account booking flow over local HTTPS. The Mac tunnel passed direct HTTPS checks and the protected preview redeployed with the new upstream. The signed-in readiness route returned the Mac build fingerprint in Safari. The protected Chrome preview passed the two-account rental booking, chat, quotation, advance preparation and private invoice checks. [Current release status](PROGRESS.md#11-december-stable-mac-https-relay) · [Prior hosted booking evidence](PROGRESS.md#4-december-protected-booking-preview) · [Hosted chat evidence](PROGRESS.md#1-december-hosted-websocket-verification).

| Order | Task | Completion criteria |
| --- | --- | --- |
| 1 | Hosted payment verification, P11–P16 | Verify PayHere and Stripe test callbacks, retrieval and audited recovery with merchant accounts. Confirm Stripe LKR and Connect eligibility. Verify sandbox refunds, transfers, rental deductions and arbitration settlements with the supported routes. |
| 2 | Remaining payment implementation, P12–P16 | Establish exact provider evidence for partial PayHere refunds, then implement supported reconciliation. Complete PayHere deduction, provider payout and fee settlement and manual bank payouts. Issue production documents and report live financial totals after confirming live settlements. |
| 3 | Hosted arbitration, P16 | Verify dispute awards and settlement evidence against the decision and ledger. |
| 4 | Hosted communication, P17 | Verify SMTP and SMS delivery. Verify member SMS enrollment, replacement, consent, opt-out and delivery history on the hosted frontend. Update the corresponding Figma flows. |
| 5 | Frontend and release, all phases | Connect account settings, marketplace bookings, support, payments and staff operations to the API. Update their Figma flows. Run staging end-to-end, access control, accessibility, load, backup restore and rollback checks. |

## Evidence required for open backend checks

| Check | Evidence required |
| --- | --- |
| P11 sandbox checkout | Successful signed Stripe and PayHere callbacks matched to the same order, amount and currency in each provider's retrieval API. Verify an audited recovery per provider and merchant evidence for Stripe LKR and Connect eligibility. The [payment smoke check](README.md#sandbox-payment-reconciliation) requires a posted capture for each checkout fixture and checks the journal and current provider record for each recovery. |
| P12 refunds and transfers | Confirmed Stripe and PayHere sandbox refunds and a Stripe test transfer for a supported LKR destination. Use the [payment smoke check](README.md#sandbox-payment-reconciliation) to match settled refunds and the Stripe bank payout to current provider results and posted journals. |
| P12 manual bank payout | An authorized bank payout route, independently reviewed execution evidence, and a matched settlement entry for the original reservation. The sandbox ledger audit verifies the original reserve, postings, and statement snapshots. [Manual payout audit evidence](PROGRESS.md#13-december-manual-payout-ledger-audit). |
| P13 production document issuance | A production booking with an authorized invoice or receipt, generated from its confirmed financial record. Verify its content and authenticated download on the production configuration. The sandbox gateway refund audit verifies that the saved customer receipt agrees with the original capture and settlement record. [Current Mac receipt audit](PROGRESS.md#13-december-gateway-refund-capture-and-receipt-audit). |
| P14 rental deductions | Hosted refund and deduction evidence for a rental claim, including the Stripe payout and the supported PayHere partial refund and deduction routes. Match each amount to its provider result and ledger entry. An isolated Mac rehearsal matched a signed rental capture, Stripe test partial refund, private receipts and renter analytics. The LKR 300 renter deduction stayed reserved. [Stripe rental claim rehearsal](PROGRESS.md#13-december-signed-stripe-rental-deposit-capture-and-claim-refund). The [manual refund audit](PROGRESS.md#13-december-manual-payhere-refund-audit) matches the reviewed refund to its reserve and receipt. The [payout statement check](README.md#verify-payout-statements-on-staging) compares the PayHere deduction, reviewed payout, audited manual and gateway refunds, and private PDF. |
| P16 private evidence and arbitration | Hosted private PDF access has passed. The arbitration read now requires matching settlement postings before reporting a settled award. The isolated Mac verified Stripe arbitration against a signed Checkout capture, including the approved customer refund, private PDF, fee posting and audited reversal. [Stripe arbitration rehearsal](PROGRESS.md#13-december-signed-stripe-arbitration-settlement-and-reversal). P16 still needs reconciled partial PayHere refunds and PayHere payout and fee evidence matched to the dispute decision and ledger. Use the [settlement status evidence](PROGRESS.md#13-december-arbitration-settlement-status), [manual refund audit](PROGRESS.md#13-december-manual-payhere-refund-audit), [payout statement check](README.md#verify-payout-statements-on-staging) and [PayHere and Stripe fee audits](README.md#reconcile-payhere-provider-allocations-in-sandbox). |
| P17 SMTP and SMS | Confirmed delivery to a controlled real inbox and handset, along with hosted member enrollment, replacement, consent, opt-out and history checks. Verify administrator reminder and campaign outcomes against provider delivery status. The worker passed external encrypted SMTP to a disposable inbox that captures test messages. The email checker now matches inbox Message-IDs to each member's saved reminder and campaign delivery records. [Email delivery evidence](PROGRESS.md#13-december-recipient-specific-email-delivery-evidence). The staging worker audit can match existing Text.lk verification, reminder and campaign receipts to the controlled member's records. [Email evidence settings](README.md#communication-readiness) · [Text.lk receipt audit](PROGRESS.md#13-december-textlk-receipt-audit). |
| P18 production release | Live financial totals that reconcile with the supported settlement workflows, plus signed-off security, accessibility, backup restore and rollback checks for the release candidate. The active database passed its restore drill before cutover, and the current Mac build passed readiness and public gateway checks. The preceding PDF retry image passed an isolated restore, rollback and reapplication with both private PDFs, the original sessions and the member campaign receipt preserved. The current Mac relay also rejected anonymous requests to fifteen financial, PDF and campaign receipt endpoints. [Release restore and gateway evidence](PROGRESS.md#13-december-release-restore-and-provider-evidence). The preceding PDF retry worker's twelve PDFs passed automated PDF/UA-1 validation and matched the samples from the Safari accessibility tree review byte for byte. A manual screen-reader walkthrough remains open. An earlier production-profile gateway rehearsal denied private financial routes and recovered after the fixture API restarted. The signed-in Vercel readiness route matched the preceding PDF retry release. On the preceding build, the booking invoice opened for the customer and the unrelated account saw no bookings. The arbitration route returned HTTP 401 without a StageLink session. An isolated rehearsal matched sandbox arbitration reserves to the administrator and provider reports. The current integration suite checks that live financial totals stay unavailable. [Protected Vercel booking invoice](PROGRESS.md#13-december-protected-vercel-booking-invoice-verification) · [Current preview restore and rollback](PROGRESS.md#13-december-current-preview-restore-and-rollback) · [Current financial rehearsal](PROGRESS.md#13-december-current-release-financial-rehearsal) [Current Mac release](PROGRESS.md#13-december-member-campaign-delivery-verification) · [Current PDF accessibility evidence](PROGRESS.md#13-december-current-booking-pdf-accessibility) · [Private PDF recovery and routing](PROGRESS.md#release-candidate-rollback-and-production-profile-routing) · [Financial reporting checks](PROGRESS.md#12-december-financial-reporting-and-release-checks). |

### Provider requirements checked against the Mac candidate

- The [current Mac inventory](PROGRESS.md#13-december-release-restore-and-provider-evidence) verifies the running API and worker configuration. The [earlier provider inventory](PROGRESS.md#13-december-current-provider-gate-inventory) also checked Stripe test account capabilities.
- The earlier Mac candidate used a private Mailpit inbox. Stripe test, PayHere checkout and retrieval, and Text.lk were unconfigured during that audit. The preview then had no paid orders or posted journals to reconcile. [Read-only candidate audit](PROGRESS.md#provider-and-settlement-evidence-on-the-mac).
- The current Mac candidate has Stripe test checkout enabled. Stripe test transfers, PayHere checkout and retrieval, and the registered document issuer are unavailable on this preview. Its current email transport is Mailpit. The earlier audit also found no settlements or documents in the preview database. [Current preview configuration](PROGRESS.md#13-december-communications-preview-and-recovery) · [Earlier settlement audit](PROGRESS.md#12-december-financial-reporting-and-release-checks).
- PayHere Sandbox simulates card payments. Checkout requires its own sandbox merchant configuration, and retrieved payment and refund evidence must belong to the same sandbox merchant. [PayHere Sandbox](https://support.payhere.lk/sandbox-and-testing).
- PayHere's Refund API documents a partial amount, while its refund guide describes a manual bank transfer for partial refunds. P14 and P16 still require evidence of the supported route and an independent match of the exact amount, reservation and settlement. The sandbox probe retains the requested amount and submission response for that comparison. [Probe verification](PROGRESS.md#13-december-payhere-partial-refund-evidence) [PayHere Refund API](https://support.payhere.lk/api-%26-mobile-sdk/refund-api) · [PayHere refund guide](https://support.payhere.lk/refund-process).
- The earlier LKR test payment verified card presentment. The current Singapore test account has no Connect destination or positive LKR balance, and its country specification omits LKR from bank settlement currencies. The supported transfer route still requires merchant and connected-account evidence. [Current provider check](PROGRESS.md#13-december-stripe-and-communications-release-candidate) · [Stripe availability](https://stripe.com/global).
- Text.lk accepted the configured Mac preview key in a read-only credential check. The demo sender is configured and sending is disabled. Delivery evidence requires a controlled handset and a provider receipt. [Credential verification](SMS-Contact-Verification.md#provider-and-worker).

## Backend build order

Checked boxes mark completed repository work. Hosted checks and remaining client integration have separate entries.

- [x] P00–P04 foundation, accounts, profiles and reviewed media.
- [x] P02 Main frontend uses real registration, sign-in, session restore, assigned roles, verification and recovery when configured with the backend. [Frontend PR](https://github.com/Nezz77/StageLink/pull/6).
- [x] P05 catalog. Versioned gigs and packages, equipment, venues, bundles, rate plans, refundable deposit policies, serialized inventory and rental galleries.
- [x] P06 published feed, scheduled announcements, featured package previews, private event briefs and catalog search by name, price, city, radius, genre, rental type and category.
- [x] P06 minimum-rating filter from published verified booking reviews.
- [x] P06 Artist and rental browse responses include the rating average and review count from published reviews. The minimum-rating filter uses the same average. [PR #50](https://github.com/Nezz77/StageLink-backend/pull/50).
- [x] P07 private saved items, resumable drafts and pre-booking inquiries. Booking submission links an inquiry to the resulting booking.
- [x] P08 provider calendars, blackouts, date-specific stock, booking requests, captured terms and renewable holds.
- [x] P08 Equipment availability returns effective inventory capacity, peak reserved units, and remaining units for the requested date range.
- [x] P09 provider decisions and calendar/history projections.
- [x] P09 quotation revisions, counteroffers, authenticated acceptance and SHA-256 agreement evidence.
- [x] P08–P09 Booking holds, capacity checks, and quotation expiry use PostgreSQL time across API instances.
- [x] P08–P09 Provider blackouts and booking decisions serialize under the same lock and prevent overlapping accepted or agreed bookings.
- [x] P10 booking text persistence, retry deduplication, read receipts, and history catch-up.
- [x] P10 private image attachments with validated derivatives, participant-only access, and retention while referenced.
- [x] P10 Participant-scoped Socket.IO booking chat across API replicas, including typing signals, read receipts and socket session revocation.
- [x] P10 Staging smoke command for WebSocket upgrade, reconnect, missed-message recovery and resumed delivery.
- [x] P10 Hosted booking chat WebSocket upgrade, reconnect and missed-message recovery verified through the Mac preview ingress. [Evidence](PROGRESS.md#1-december-hosted-websocket-verification).
- [x] P11 financial journal foundation. Balanced immutable postings, duplicate command protection, and atomic available-to-reserved fund transfers.
- [x] P11 server-priced advance and deposit orders with participant-only status reads.
- [x] P11 Account-scoped payment configuration capabilities, explicit sandbox and unsupported-route flags, and sanitized administrator execution settings. [Contract guide](Payment-Capabilities.md).
- [x] P11 PayHere sandbox hosted checkout and signed notification intake for advances and deposits.
- [x] P11 Stripe test-mode hosted Checkout and signed notification intake for advances and deposits.
- [x] P11 Administrator read-only checkout reconciliation using Stripe test Checkout retrieval and PayHere sandbox Merchant API evidence.
- [x] P11 Verified-administrator recovery for confirmed missing sandbox captures and expired Stripe Checkout sessions. Recovery preserves the audit record and deduplicates later webhooks.
- [x] P11 Read-only Stripe test capability checks for platform LKR and candidate connected destinations.
- [x] P11 Read-only staging payment smoke command for Stripe and PayHere capture reconciliation, LKR and Connect capability evidence, and recorded checkout recovery.
- [ ] P11 Verify real PayHere and Stripe sandbox payment capture, retrieval and audited recovery. Confirm Stripe merchant LKR support and Connect eligibility. Stripe passed signed capture, retrieval, expiration, LKR test payment and audited recovery with late signed callback delivery. The protected preview also passed an SGD payment and returned to the original order. PayHere payment and Connect eligibility remain open. [Evidence verifier for both gateways](PROGRESS.md#13-december-checkout-recovery-verification-for-both-gateways) · [Stripe capture evidence](PROGRESS.md#12-december-signed-stripe-test-capture-and-refund) · [Stripe recovery evidence](PROGRESS.md#12-december-audited-stripe-recovery-and-lkr-eligibility) · [Protected preview evidence](PROGRESS.md#13-december-protected-stripe-test-payment-and-refund).
- [x] P12 provider check-in, counterparty overtime decisions, completion reporting and admin verification.
- [x] P12 final balance from the accepted agreement and approved overtime, with sandbox checkout after reported completion.
- [x] P12 cancellation, refund request review and atomic refund fund reservation.
- [x] P12 provider earnings and admin payment views, audited payout holds, and atomic payout reservations against reviewed destinations.
- [x] P12 Execution, reconciliation and journal settlement for approved Stripe test refund items. Failed or uncertain executions retain the reservation for review.
- [x] P12 Full PayHere sandbox refunds for approved cancellation items, with provider confirmation before journal settlement.
- [x] P12–P16 Audited recovery of uncertain full PayHere sandbox card refunds from fresh retrieval evidence, covering cancellation items, rental deposits and arbitration allocations without resubmission.
- [x] P12 Audited Stripe test account links tied to reviewed payout destination revisions.
- [x] P12 Stripe test transfers and reconciliation for eligible payout reservations, with journal posting after provider confirmation.
- [ ] P12 Hosted Stripe and PayHere refund verification and Stripe test transfer verification with a supported LKR route. The Mac verified the full SGD Stripe test refund for a booking paid through the protected preview, matching LKR settlement, duplicate prevention and authorized PDF download. PayHere refund and Stripe Connect transfer evidence remain open. [Stripe refund evidence](PROGRESS.md#13-december-protected-stripe-test-payment-and-refund).
- [x] P12 Stripe test transfer reversal accounting credits partial and full reversals to held payout funds during reconciliation.
- [x] P12 Audited repair of stale payout destination revisions before transfer submission, keeping the original reserve and fee.
- [x] P12 Audited Stripe test transfer retry after a confirmed full reversal restores the original reserve.
- [x] P12 Audited Stripe test transfer retry after a confirmed first-submission `balance_insufficient` rejection.
- [x] P12 Signed Stripe test transfer creation and reversal events reconcile existing attempts and recover a lost submission response when Stripe confirms the transfer.
- [x] P12 Stripe test transfer leases and the 23-hour replay cutoff use PostgreSQL time. Older attempts stay eligible for reconciliation from provider evidence. [PR #54](https://github.com/Nezz77/StageLink-backend/pull/54).
- [x] P12 Read-only Stripe test confirmation of transfer inclusion in a reconciled automatic LKR bank payout, with fresh failure status.
- [x] P12 Stripe test journal and fee settlement for confirmed automatic LKR bank payouts, with compensating entries when the payout fails or the transfer reverses.
- [x] P12 Verified-admin investigation of uncertain Stripe test transfer attempts using stored webhook and ledger evidence.
- [x] P12 Read-only staging checks for audited PayHere full refund recovery and matching Stripe test bank payout settlement evidence.
- [x] P12 Manual sandbox payout recording, independent review and ledger settlement with Stripe route exclusion.
- [x] P12 Versioned corrections for flagged sandbox payout references with independent review and preserved audit history.
- [x] P12 Audited reversals for posted manual sandbox payouts with exact compensating ledger entries and restored reserves.
- [x] P12 Reversed manual sandbox payouts can be replaced through an independently reviewed revision with preserved reversal and statement history.
- [x] P12 Audited destination repair for reversed manual sandbox payouts and explicit destination verification when recording the replacement.
- [ ] P12 Manual bank payout execution.
- [x] P13 Sandbox invoice, per-capture receipt and payout reservation statement with private server-rendered PDFs.
- [x] P13 Private sandbox statements for posted Stripe test bank settlements and reversals, including backfill from historical journals.
- [x] P13 Private statements for manual sandbox payouts and reversals, including evidence revision and historical journal backfill.
- [x] P13 Read-only staging check for linked manual payout PDFs, private downloads and role-based access.
- [x] P13 Private customer PDF receipts for posted Stripe test and PayHere sandbox refunds, including recovered and historical refunds.
- [x] P13 Verified customer reviews, moderated event photos and public rating aggregates.
- [x] P14 Serialized equipment allocation, private dispatch and return reports, correction history, comparison and stock clearance.
- [x] P14 Damage claims, customer responses and admin-reviewed reservation of collected deposits.
- [x] P14 Stripe test execution and reconciliation of the approved customer share of a rental deposit.
- [x] P14 PayHere sandbox execution and reconciliation of full rental card deposit refunds for resolved claims with a zero deduction.
- [x] P14 Separate Stripe test payout reservations, transfers, bank settlement and reversal accounting for approved rental deductions.
- [ ] P13 Production document issuance. Sandbox rendering and download passed on the Mac preview. The customer PDF controls passed local browser checks. Local tests verified issuer snapshots and Stripe receipts with both the actual charge or refund currency and the LKR ledger amount. The Mac preview runs the receipt currency and refund issuer updates. Isolated tests verified that new refunds inherit the issuer from the original capture receipt, including independently reviewed manual PayHere refunds. An authorized issuer and a confirmed live booking financial record are required for production verification. [Refund issuer validation](PROGRESS.md#13-december-refund-receipt-issuer-continuity) [Booking documents](README.md#booking-documents) · [Receipt deployment](PROGRESS.md#13-december-mac-receipt-currency-deployment) · [Frontend PR #19](https://github.com/Nezz77/StageLink/pull/19).
- [ ] P14 Hosted rental deposit refund and deduction payout verification, including manual PayHere partial refund and provider settlement evidence. In an isolated Mac deployment, a signed Stripe test callback captured a LKR 1,500 deposit. The rental claim refunded LKR 1,200 exactly once and passed provider retrieval, ledger audit, private receipt download and renter analytics. The LKR 300 renter deduction stayed reserved. The Stripe deduction payout and PayHere partial refund and payout evidence remain open. [Stripe rental claim rehearsal](PROGRESS.md#13-december-signed-stripe-rental-deposit-capture-and-claim-refund) · [Mac HTTPS rental deposit rehearsal](PROGRESS.md#12-december-mac-https-rental-deposit-rehearsal).
- [x] P14 Dedicated PayHere sandbox probe for a partial refund request and sanitized payment status evidence.
- [x] P15 AI service status, revisioned matching weights and persisted usage queries.
- [x] P15 Prompt drafts, placeholder validation, preview, published history and rollback.
- [x] P15 Opt-in OpenAI and Gemini administrator previews, with bounded fallback and persisted usage per attempt.
- [x] P15 Private artist biography and gig suggestions with published prompt versions, quotas and replay-safe retrieval.
- [x] P15 PostgreSQL time governs artist biography and gig draft deadlines and rolling quotas. Expired drafts remain unavailable and late responses record usage. [PR #53](https://github.com/Nezz77/StageLink-backend/pull/53).
- [x] P15 Equipment suggestions from approved manufacturer references with citation history and withdrawal.
- [x] P15 Top-three event-brief artist recommendations using published listings and versioned catalog weights.
- [x] P15 Natural-language artist search preview with confirmable catalog filters.
- [x] P15 Administrator indexing and status checks for versioned public gig embeddings.
- [x] P15 PostgreSQL time governs listing embedding claims and retries. Expired replies leave the saved vector intact. [PR #52](https://github.com/Nezz77/StageLink-backend/pull/52).
- [x] P15 Opt-in semantic reranking, weighted fallback, embedding provenance and repeatable synthetic ranking evaluation.
- [x] P15 Semantic recommendation deadlines use PostgreSQL time. Same-key retries return the saved weighted ranking after expiry. [PR #51](https://github.com/Nezz77/StageLink-backend/pull/51).
- [x] P15 Offline paired ranking evaluator with graded relevance, fallback counts and snapshot compatibility checks.
- [x] P15 Staging command to capture and score paired runs using the same briefs, explicit semantic opt-in and replay-safe request keys.
- [x] P15 Staging smoke command for hosted model readiness, a synthetic prompt preview and recorded usage.
- [x] P15 Hosted Gemini smoke and paired ranking evaluation. The Mac preview generated a biography and recorded model usage. Five paired comparisons evaluated 14 pre-graded fictional listings with live embeddings, no fallbacks or exclusions, and equal ranking metrics. [Gemini verification](PROGRESS.md#12-december-hosted-gemini-verification).
- [x] P15 Manufacturer reference bundle with original and mkII Yamaha DXS and DXR references, QSC K.2 speakers, administrator preview, digest-based approval and safeguards for duplicate, conflicting and retired entries. [Bundle guide](Equipment-Reference-Bundle.md).
- [x] P15 Read-only equipment reference coverage report for published rental listings and versioned manufacturer/model reviews.
- [x] P15 Approve the bundled references on staging and expand coverage against the rental catalog. The Mac preview approved all 23 existing references and added two manufacturer sources to cover all eight published staging samples. [Staging coverage evidence](Equipment-Reference-Bundle.md#1-december-staging-coverage).
- [x] P16 Private provider verification submissions, administrative review and resubmission history.
- [x] P16 Role-specific provider identity approval for sandbox payout and arbitration reservations.
- [x] P16 Support tickets, member/staff replies, private notes, assignments and reopen history.
- [x] P16 Bounded private support PDF attachments with rendered derivatives, case-bound staff access and revocable download capabilities.
- [x] P16 Case-scoped live support refresh across API replicas, with private staff-event filtering and REST reconnect recovery. [Protocol](Support-Realtime.md).
- [x] P16 Booking disputes, private evidence, audited dismissal and atomic arbitration reservations.
- [x] P17 Durable 24-hour and 2-hour booking email reminder queue with audited controls.
- [x] P17 In-app notifications, unread counts, read state and email reminder preferences. Signed-in checks through the Mac HTTPS gateway confirmed booking and quotation alerts and read state after a fresh sign-in. [Mac booking alert evidence](PROGRESS.md#6-december-mac-booking-alert-release-and-rollback).
- [x] P17 Durable support assignment and member-reply alerts for the eligible current assignee, with duplicate and confidential-content protection. [Workflow](Support-Assignee-Notifications.md).
- [x] P17 Account-scoped realtime inbox refresh signals after notification creation or read-state changes.
- [x] P17 Read-only maintenance mode, public announcement controls, scoped cache invalidation, session revocation and operations audit.
- [x] P17 Promotional email opt-in, campaign drafts, verified audience preview, scheduling and cancellation.
- [x] P17 Opt-in promotional email worker, rolling hourly cap, and administrator delivery counts.
- [x] P17 One-click promotional email opt-out from supported mail clients.
- [x] P16 Private verification PDF upload, rendered derivatives, and owner and pending-case administrator access.
- [x] P16 Staging smoke command for private PDF downloads, case-bound administrator access, outsider denial and private response headers.
- [x] P16 Stripe test execution and reconciliation of customer arbitration refunds from saved payment allocations, with participant-visible status.
- [x] P16 Stripe test provider arbitration payouts and associated fees, including destination repair, bank settlement and reversal accounting.
- [x] P16 Stripe test fee settlement for awards with no provider payment, with provider evidence checks, reversal accounting, participant status and analytics.
- [x] P16 PayHere sandbox customer arbitration refunds for full captured card-payment allocations, with reconciliation, shared reserve settlement and participant status.
- [ ] P16 Hosted verification PDF access, hosted arbitration execution, hosted partial PayHere refund evidence, and PayHere provider and fee settlement. Hosted private evidence access and revocation passed. A Mac rehearsal passed signed Stripe test capture on an artist booking, the arbitration decision, customer refund, the private receipt, fee settlement and audited reversal. Local PostgreSQL also verified manual provider payout and fee postings using fixtures. Partial PayHere refund, provider payout and fee settlement evidence remains open. [Hosted PDF access and revocation](PROGRESS.md#13-december-hosted-verification-pdf-access-and-revocation) · [Stripe arbitration rehearsal](PROGRESS.md#13-december-signed-stripe-arbitration-settlement-and-reversal) · [Sandbox provider and fee settlement](README.md#reconcile-payhere-provider-allocations-in-sandbox).
- [x] P17 Maintenance-safe member SMS opt-out, transactional queue invalidation and consent audit records for number revocation.
- [x] P17 Member web SMS preferences with backend sign-in and maintenance-safe opt-out. [Frontend PR](https://github.com/Nezz77/StageLink/pull/1).
- [x] P17 Member web SMS enrollment, replacement, separate booking and promotional opt-ins, and contact removal. [Frontend PR](https://github.com/Nezz77/StageLink/pull/4).
- [x] P17 Member web delivery history for masked verification attempts and booking SMS reminders. [Frontend PR](https://github.com/Nezz77/StageLink/pull/5).
- [x] P17 Database-clock reminder claims, recovery and SMS expiry/receipt timing, with forward/backward clock and lock-wait regressions.
- [x] P17 SMS contact foundation: encrypted phone verification, explicit revisioned booking/marketing SMS consent, delivery status/reconciliation and masked history. Provider delivery defaults off.
- [x] P17 Booking SMS reminder scheduling at 24 and 2 hours with current consent checks, a shared hourly send limit, delivery reconciliation and member history.
- [x] P17 Administrator SMS reminder monitoring, real delivery counts and audited cancellation before submission. [Operations guide](SMS-Reminder-Operations.md).
- [x] P17 Audited cancellation of email reminders and email/SMS campaigns remains available during maintenance while new work stays blocked.
- [x] P17 Consent-based promotional SMS drafts, audience review, revision-bound scheduling, cancellation, shared send cap and delivery counts. [Workflow](Promotional-SMS.md).
- [x] P17 Administrator SMTP connection readiness and staging communication checks without sending messages.
- [x] P17 SMTP transport smoke command with test inbox receipt verified against Mailpit.
- [x] P17 Read-only staging SMS evidence checker for contact verification, booking reminders and promotional campaign delivery.
- [ ] P17 Hosted SMTP and SMS delivery, hosted member SMS browser checks, and administrator reminder and campaign integration. The Mac HTTPS rehearsals matched administrator records to a private SMTP inbox and simulated SMS receipts, including the same delivered reminder in the member and administrator views. The protected Vercel browser verified enrollment and replacement with simulated codes, separate opt-ins and their reset, masked history, persistent opt-out, contact removal and account isolation. External inbox and handset delivery and administrator checks against real provider delivery remain open. [Hosted communication evidence](PROGRESS.md#12-december-hosted-communications-rehearsal) · [Reminder evidence](PROGRESS.md#13-december-member-and-administrator-reminder-evidence) · [Relay setup](HOSTING.md#use-an-smtp-relay-on-the-mac-preview) · [Reminders #20](https://github.com/Nezz77/StageLink/pull/20) · [SMS campaigns #21](https://github.com/Nezz77/StageLink/pull/21).
- [x] P18 Administrator and provider analytics from booking records and posted sandbox journals.
- [x] P18 Stripe test and PayHere sandbox refund settlements in administrator and provider analytics, with daily totals.
- [x] P18 Net Stripe test bank payout and platform fee analytics by UTC day and period, scoped by role and inclusive of posted reversals.
- [x] P18 PostgreSQL test backup and restore drill compares data, sequences, constraints, indexes, triggers and routines in CI.
- [x] P18 Dependency patches for Node and FastAPI runtime packages are merged and covered by the current test and container builds. [PR #43](https://github.com/Nezz77/StageLink-backend/pull/43).
- [x] P18 Worker scans and queued outbox jobs defer processing while the database has an incompatible or unfinished migration.
- [ ] P18 Live financial totals for supported workflows and release verification for security, accessibility, backup and rollback. The current Mac image passed isolated PostgreSQL and private object recovery, preserved both booking PDFs byte for byte, and recovered the member campaign receipt after rollback and reapplication. [Current release restore](PROGRESS.md#13-december-release-restore-and-provider-evidence). The current release verifier matched the public HTTPS relay to the private services and confirmed non-cacheable denials for anonymous requests to financial analytics, booking PDFs, the payout audit and member SMS campaign receipts. [Current gateway privacy evidence](PROGRESS.md#13-december-payout-and-sms-gateway-privacy-checks) Earlier preview builds passed HTTPS booking alert and session checks. Signed-in Vercel matched the preceding PDF retry build. That worker passed private PDF upload recovery and automated PDF/UA-1. [PDF upload recovery](PROGRESS.md#13-december-booking-pdf-upload-recovery). The new refund reporting regression verified the exact sandbox journal amount and preserved valid PayHere recovery. [Refund reporting evidence](PROGRESS.md#13-december-refund-reporting-journal-reconciliation). The preceding build verified session restoration and the private rental invoice. [Protected Vercel booking invoice](PROGRESS.md#13-december-protected-vercel-booking-invoice-verification). The current Mac image passed two-replica catalog load, last-unit contention, idempotent replay and rebooking after cancellation on a private network. Chromium verified the local sign-in, recovery and support focus fixes with the preview backend. [Public gateway check](PROGRESS.md#13-december-public-release-gateway-check) · [Current preview restore and rollback](PROGRESS.md#13-december-current-preview-restore-and-rollback) · [Candidate verification](https://github.com/Nezz77/StageLink-backend/pull/135) · [Current booking contention rehearsal](PROGRESS.md#merged-release-booking-contention) · [Keyboard and release evidence](PROGRESS.md#6-december-keyboard-fixes-and-preview-release-evidence).
- [x] P18 API and worker readiness use the build's migration version and reject unfinished migrations or a different database version.
- [x] P18 Deployment and rollback readiness check verifies both services against the expected build and exercises the live endpoints in integration tests.

## Verification and client integration

- [x] The 28 November `main` checkpoint passed Node and Python tests, migrations, PostgreSQL restore, OpenAPI consistency, and both container builds. [Run 46133760621](https://github.com/Nezz77/StageLink-backend/actions/runs/46133760621).
- [x] The refund receipt and migration-readiness commits are present on `main`. The older draft PRs [#34](https://github.com/Nezz77/StageLink-backend/pull/34) and [#32](https://github.com/Nezz77/StageLink-backend/pull/32) represent those same commits.
- [x] Combined backend payment capabilities, private support PDFs, case-scoped live refresh, assignee alerts and browser response headers passed Node and Python CI, including integration, contract and container checks. [Backend run](https://github.com/Nezz77/StageLink-backend/actions/runs/44980820024).
- [x] Member SMS enrollment and delivery history passed frontend tests, TypeScript and production builds. Local HTTP checks exercised real PostgreSQL and Redis with a simulated SMS provider and confirmed account isolation, maintenance-safe controls and session revocation.
- [x] The connected rental listing and serial register passed local API, browser and PostgreSQL checks for listing policy, physical stock and custody. [Listings #28](https://github.com/Nezz77/StageLink/pull/28) · [Serial inventory #29](https://github.com/Nezz77/StageLink/pull/29).
- [x] The connected rental inspection passed local checks for private image validation, dispatch and return acknowledgment, correction, quarantine, and physical stock release. [Inspections #30](https://github.com/Nezz77/StageLink/pull/30).
- [x] The connected deposit claim passed local checks across renter, customer and administrator roles, including a balanced test reservation and expiry of administrator evidence access on resolution. [Backend #97](https://github.com/Nezz77/StageLink-backend/pull/97) · [Frontend #31](https://github.com/Nezz77/StageLink/pull/31).
- [x] The administrator service payout preparation flow passed local browser and ledger checks for current eligibility, hold placement and release, stale review rejection, and a single reservation. [Backend #104](https://github.com/Nezz77/StageLink-backend/pull/104) · [Frontend #46](https://github.com/Nezz77/StageLink/pull/46).
- [x] The administrator sandbox payout workflow passed two-account browser checks for audited evidence, independent review, corrections and reversal. PostgreSQL confirmed the original sandbox reserve balance. [Frontend #45](https://github.com/Nezz77/StageLink/pull/45).
- [x] Connected payment records passed local administrator reconciliation and customer PDF checks. [Administrator Payments #32](https://github.com/Nezz77/StageLink/pull/32) · [Customer payment history #33](https://github.com/Nezz77/StageLink/pull/33).
- [x] Artist gigs, provider calendars and artist media passed local integration, browser, GitHub and Figma checks. [Gig editor #34](https://github.com/Nezz77/StageLink/pull/34) · [Calendar #35](https://github.com/Nezz77/StageLink/pull/35) · [Portfolio #36](https://github.com/Nezz77/StageLink/pull/36).
- [x] Members saved and revoked promotional email consent. The administrator tested relay readiness, SMS drafts, and email campaign audience review, scheduling and cancellation against the local API. The pull requests include the Figma designs, wireframes and clickable prototypes. [Communication operations #43](https://github.com/Nezz77/StageLink/pull/43) · [Email campaigns #44](https://github.com/Nezz77/StageLink/pull/44).
- [x] Verify the connected member SMS workflows in a hosted browser using simulated verification messages. Real delivery remains part of P17. [Protected browser evidence](PROGRESS.md#12-december-hosted-communications-rehearsal) · [Frontend PR #25](https://github.com/Nezz77/StageLink/pull/25).

- [x] GitHub CI passed for uncertain PayHere refund recovery and matching database audit evidence at `52e0102`. See [run 44688362522](https://github.com/Nezz77/StageLink-backend/actions/runs/44688362522).

- [x] GitHub CI passed through `78705a3` using PostgreSQL, Redis, Mailpit and S3Mock. See [run 43754928062](https://github.com/Nezz77/StageLink-backend/actions/runs/43754928062).
- [x] Local listing-embedding checks passed with all migrations applied to isolated PGlite, Redis, mocked model calls, 37 Node unit tests and 21 FastAPI tests.
- [x] GitHub CI passed for listing embeddings at `0abecf3`. It applied the migrations twice and passed PostgreSQL, Redis, Mailpit and S3Mock integration, contract regeneration and both container builds. See [run 43807860434](https://github.com/Nezz77/StageLink-backend/actions/runs/43807860434).
- [x] GitHub CI passed for semantic recommendations at `564940c`. See [run 43809837950](https://github.com/Nezz77/StageLink-backend/actions/runs/43809837950).
- [x] GitHub CI passed for sandbox reconciliation at `0d26c4e` and cross-replica chat at `678ec3c`. See [run 43811076875](https://github.com/Nezz77/StageLink-backend/actions/runs/43811076875).
- [x] GitHub CI passed for audited checkout recovery at `e451baa`, including the PostgreSQL journal suite. See [run 43812388181](https://github.com/Nezz77/StageLink-backend/actions/runs/43812388181).
- [x] GitHub CI passed for Stripe test refund execution at `329f025`. See [run 43813265782](https://github.com/Nezz77/StageLink-backend/actions/runs/43813265782).
- [x] GitHub CI passed for sandbox refund analytics at `276b20f` and PayHere sandbox refund execution at `1608785`. See [run 43814251179](https://github.com/Nezz77/StageLink-backend/actions/runs/43814251179).
- [x] GitHub CI passed for private verification PDFs at `85ffe0e`. See [run 43815321146](https://github.com/Nezz77/StageLink-backend/actions/runs/43815321146).
- [x] GitHub CI passed for Stripe test connected-account transfers at `9b06fa1`. See [run 43913024522](https://github.com/Nezz77/StageLink-backend/actions/runs/43913024522).
- [x] GitHub CI passed for Stripe test transfer reversal accounting at `735d69e`. See [run 43914122080](https://github.com/Nezz77/StageLink-backend/actions/runs/43914122080).
- [x] GitHub CI passed for payout destination repair at `6b6817b`. See [run 43925286920](https://github.com/Nezz77/StageLink-backend/actions/runs/43925286920).
- [x] GitHub CI passed for retries after full Stripe test transfer reversals at `b25970b`. See [run 43928323258](https://github.com/Nezz77/StageLink-backend/actions/runs/43928323258).
- [x] GitHub CI passed for confirmed Stripe test balance rejection recovery at `5cd50f4`. See [run 43933131668](https://github.com/Nezz77/StageLink-backend/actions/runs/43933131668).
- [x] GitHub CI passed for signed Stripe test transfer creation and reversal events at `a5f1a97`. See [run 43954240039](https://github.com/Nezz77/StageLink-backend/actions/runs/43954240039).
- [x] GitHub CI passed for Stripe test bank payout inclusion at `d5e43ee`. See [run 44044430909](https://github.com/Nezz77/StageLink-backend/actions/runs/44044430909).
- [x] GitHub CI passed for Stripe test bank payout and fee settlement through `a54fb29`. See [run 44047480446](https://github.com/Nezz77/StageLink-backend/actions/runs/44047480446).
- [x] GitHub CI passed for net sandbox bank payout and fee analytics at `0fa0aac`. See [run 44055209767](https://github.com/Nezz77/StageLink-backend/actions/runs/44055209767).
- [x] GitHub CI passed for Stripe test rental deposit refunds at `b388b88`. See [run 44065258482](https://github.com/Nezz77/StageLink-backend/actions/runs/44065258482).
- [x] GitHub CI passed for full PayHere sandbox rental deposit refunds at `76fbd21`. See [run 44074808321](https://github.com/Nezz77/StageLink-backend/actions/runs/44074808321).
- [x] GitHub CI passed for Stripe test rental deduction payouts at `5326542`. See [run 44569402153](https://github.com/Nezz77/StageLink-backend/actions/runs/44569402153).
- [x] GitHub CI passed for Stripe test customer arbitration refunds through `5db6176`. See [run 44573229698](https://github.com/Nezz77/StageLink-backend/actions/runs/44573229698).
- [x] GitHub CI passed for Stripe test provider arbitration payouts and fees at `84b8c40`. See [run 44576771413](https://github.com/Nezz77/StageLink-backend/actions/runs/44576771413).
- [x] GitHub CI passed for Stripe test fee settlement without a provider payment through `6085ea4`. See [run 44683400682](https://github.com/Nezz77/StageLink-backend/actions/runs/44683400682).
- [x] GitHub CI passed for full PayHere sandbox customer arbitration refunds at `f8114f6`. See [run 44685259243](https://github.com/Nezz77/StageLink-backend/actions/runs/44685259243).
- [ ] Reconcile the [team frontend](https://github.com/Nezz77/StageLink) with the current backend contracts. Update the corresponding StageLink Figma screens and flows during each UI task.
- [ ] Verify signed sandbox payment callbacks and gateway reconciliation in staging. The Mac and protected Vercel preview passed the customer and renter quotation flow. An isolated deployment of the same Mac build then passed signed Stripe test capture, payment return, refund and private receipts. PayHere verification remains open. [Protected booking verification](PROGRESS.md#11-december-stable-mac-https-relay) · [Protected Stripe verification](PROGRESS.md#13-december-protected-stripe-test-payment-and-refund).

See [backend-backlog.json](backend-backlog.json) for ticket acceptance criteria and [PROGRESS.md](PROGRESS.md) for implementation details.
