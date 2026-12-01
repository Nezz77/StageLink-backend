# StageLink backend checkpoint

Updated 2 December 2026 against `main` and the pull requests below. The [completion backlog](StageLink-Completion-Backlog.md) tracks **118 of 127 backend checklist items complete (92.9%)**. The [implementation plan](StageLink-Backend-Implementation-Plan.md#current-implementation-and-remaining-gates) maps the verified build to each phase.

## 2 December payment and communications integration

| Workflow | Verified evidence |
| --- | --- |
| Server-priced amounts due | An isolated PostgreSQL test verified advance, deposit and final balance amounts, no duplicate order options, expiry and access denial for other accounts. GitHub Node and Python checks passed. [Backend PR #94](https://github.com/Nezz77/StageLink-backend/pull/94) |
| Customer payment drawer | Local browser tests verified gateway availability and retry, requests to both sandbox session endpoints, server-confirmed payment status on return, and creation of a prepared advance order. The frontend changes are in separate branches. [Payment options #16](https://github.com/Nezz77/StageLink/pull/16) · [Sandbox checkout #17](https://github.com/Nezz77/StageLink/pull/17) · [Order preparation #18](https://github.com/Nezz77/StageLink/pull/18) |
| Private booking PDFs | The local browser downloaded a disposable invoice through the authenticated PDF action, retried a failed receipt, and returned focus after closing the preview. [Frontend PR #19](https://github.com/Nezz77/StageLink/pull/19) |
| Administrator email and SMS reminders | Local browser checks covered queue counts and filters, email retry, and the saved reason for SMS cancellation. [Frontend PR #20](https://github.com/Nezz77/StageLink/pull/20) |
| Administrator promotional SMS | Local browser checks covered paused delivery, draft creation, a new audience review after consent changed, scheduling in Sri Lanka time, and audited cancellation. [Frontend PR #21](https://github.com/Nezz77/StageLink/pull/21) |

Each frontend PR links to Figma designs, wireframes, and prototype states. The protected preview still needs an integrated run with the relevant branches. Payment and communication browser tests used disposable responses. Provider callbacks, delivery receipts, and live settlement evidence remain open.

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
