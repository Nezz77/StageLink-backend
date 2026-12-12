# StageLink backend checkpoint

Updated 12 December 2026 against `main`, the pull requests below and the current Mac preview. The [completion backlog](StageLink-Completion-Backlog.md) tracks **119 of 127 backend checklist items complete (93.7%)**. The [implementation plan](StageLink-Backend-Implementation-Plan.md#current-implementation-and-remaining-gates) maps the verified build to each phase.

## 12 December combined backend release candidate

The release branch combines the regional Stripe checkout, reservation capture validation, SMS queue safeguards and the 12 December verification records. The exact image built from the branch passed 119 unit tests and 55 PostgreSQL integration tests. Regenerating the API contracts produced no diff. Before the deployment, a restore of the active preview database matched table contents, sequences, constraints, indexes, triggers and routines.

The first cutover hit a relative path error in the verification script. The previous API and worker were restored, and the Mac HTTPS endpoint returned the previous fingerprint. With the path corrected, the new API, worker and FastAPI each returned HTTP 200 to the release check. The Mac HTTPS endpoint and the signed-in Vercel browser reported build `5521c06a0cdca506b5bd8be3d8329d8b68115c47ceb4730275ddd272a5f4aebd` and schema `20261212120000_stripe_checkout_currencies`. The SMS preferences route displayed its StageLink sign-in form. The existing database schema and preview environment were reused. The previous image is available on the Mac as `stagelink-backend:rollback-before-dec12-integrated-20261212-172425`. [Protected preview readiness](https://stagelink-git-frontend-nezz77.vercel.app/api/v1/health/ready)

The running preview worker used the configured key for a read-only Text.lk request. The provider returned HTTP 200 and `success`. The worker reported the demo sender and confirmed that verification, reminder and promotional SMS delivery were all disabled. The request sent zero messages. Handset delivery and external SMTP evidence remain open. Production financial reconciliation and release sign-off remain open. [Text.lk credential verification](SMS-Contact-Verification.md#provider-and-worker) · [Completion checklist](StageLink-Completion-Backlog.md)

## 13 December Mac receipt currency deployment

The Mac deployed the Stripe receipt build `d3d84f0`. It restored the active preview into a separate database, then applied `20261213120000_stripe_receipt_currency`. Row counts and row digests for every application table, plus sequence states, matched before and after the migration. A repeat found no pending migrations. The original database, its backup and the previous image were retained. The rollback image is `stagelink-backend:rollback-before-receipt-20261213_005632`.

The API, worker and FastAPI returned HTTP 200 in the release check. The Mac HTTPS API returned build `a087ccbaeb6b7b1e3887ed333cbb630e9b45dfe5c227e5c2af4f1e3273fe9895`. A fresh backup of the running database restored with matching tables, sequences, constraints, indexes, triggers and routines. Both protected Vercel previews redirected anonymous readiness requests to sign-in, and the Mac administrator analytics route returned HTTP 401 without a StageLink session. The authenticated Vercel path and paid browser return still need verification. [Receipt release PR #155](https://github.com/Nezz77/StageLink-backend/pull/155)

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

## 12 December Stripe regional checkout on the Mac

The Mac API and worker passed readiness on schema `20261212120000_stripe_checkout_currencies` and API fingerprint `140c64f0bd188545d0dc07ebd8db020e8327fd891cae5910c4ac2b2ca9f298f5`. The database upgrade was rehearsed on a copy, and the preview retained the source database and prior images. The source and upgraded database had matching account, booking, payment order, Stripe attempt, Stripe event and booking document row counts at cutover. The isolated backend suite passed 118 unit tests, 55 integration tests, and a PostgreSQL restore comparison.

A disposable customer used the HTTPS relay to retrieve LKR, SGD and USD choices and start an SGD Stripe test checkout. Stripe's retrieval API returned the exact saved amount in SGD. The order's booking amount remained LKR 6,000, and the quote endpoint returned the locked SGD choice on retry. Stripe expired the session unpaid, sent a signed notification, and StageLink recorded the event and moved the order to Cancelled. The disposable order, booking, accounts and related test records were removed. Stripe also accepted a separate USD test session, which was expired unpaid. P11 still requires a successful signed payment capture, audited hosted recovery, PayHere and Connect evidence. [Backend PR #142](https://github.com/Nezz77/StageLink-backend/pull/142) · [Frontend PR #61](https://github.com/Nezz77/StageLink/pull/61).

## 12 December signed Stripe test capture and refund

The Mac ran the currency checkout build `2800182` against a disposable PostgreSQL database and private object store. Stripe Checkout showed **SGD 23.36** in test mode for a StageLink advance of **LKR 6,000**. The test card completed the payment. Stripe sent a signed `checkout.session.completed` event over HTTPS, linked to the capture journal, and its retrieval API returned the same paid session, currency and amount. StageLink's administrator reconciliation marked the order as paid with consistent signed callback evidence. The isolated checkout redirected to localhost, so the protected Vercel return journey was outside this verification.

The customer requested a refund and an independent administrator approved it through StageLink. Stripe confirmed exactly one successful SGD 23.36 refund against the original PaymentIntent. Repeating the execution returned the same refund. The administrator audit matched provider evidence, the original reserve, and the posted LKR settlement. The refund reserve returned to zero. Both the capture and refund receipts were downloadable as private PDFs by the customer. The other booking participant received HTTP 404 for those downloads.

The temporary Stripe webhook, route, credentials, database and test storage were removed. The regular Mac preview passed readiness afterward. P11 still requires hosted audited recovery, PayHere payment and Connect checks. P12 still requires a PayHere sandbox refund and Stripe Connect transfer evidence for a supported LKR destination. [Stripe test mode](https://docs.stripe.com/testing).

## 12 December audited Stripe recovery and LKR eligibility

Stripe Checkout captured **LKR 6,000** in test mode on the Singapore account. The isolated callback route deliberately returned HTTP 503, so StageLink still showed the order as pending while Stripe's retrieval API showed the exact order, currency and amount as paid. A verified administrator recovered the payment over the Mac HTTPS relay. StageLink denied the same action to the customer and to the administrator without a CSRF token. The same request key returned the original recovery, and a different reason with the same key returned HTTP 409.

The recovery history recorded the administrator, original order state, provider observation and LKR journal. StageLink held the recovered amount in its review balance and issued a receipt with review status. After the route was restored, Stripe resent the original signed event. StageLink recorded the event, retained the `audited_recovery` classification, and kept one capture journal. The original charge was refunded directly in Stripe test mode as fixture cleanup. The separate [StageLink refund check](#12-december-signed-stripe-test-capture-and-refund) covers the customer request, approval, refund settlement and receipt workflow.

Stripe's Singapore country specification included LKR for card charges. The account returned no positive LKR available balance and no connected accounts. The Singapore specification did not list LKR as a bank settlement currency. Stripe's account API returned `charges_enabled: false`. The successful sandbox capture verifies test-mode presentment in LKR. Live charging and LKR bank settlement remain unverified. The temporary webhook endpoint, routes and isolated services were removed, and the regular Mac preview passed readiness. [Stripe currency support](https://docs.stripe.com/currencies) · [Stripe webhook delivery and retries](https://docs.stripe.com/webhooks).

## 12 December protected currency checkout preview

The currency selector branch had no Vercel backend settings. Its branch-specific preview now sets `VITE_STAGELINK_API_ORIGIN=same-origin` and uses the Mac HTTPS relay as its upstream. Vercel rebuilt frontend commit `6afb993` as deployment `dpl_8P6Hy51fwksMjHuiFw8qLYUtdif1`. The protected readiness page opened in the browser and returned the Mac build fingerprint `140c64f0bd188545d0dc07ebd8db020e8327fd891cae5910c4ac2b2ca9f298f5`. The production deployment was outside this change.

A separate check sent customer requests directly to the Mac HTTPS API with the exact currency preview origin temporarily configured. Sign-in issued a `Secure`, `HttpOnly`, `SameSite=Strict` refresh cookie. The LKR 6,000 order offered LKR, SGD and USD. A changed SGD amount returned HTTP 409. The accepted quote opened an unpaid SGD 23.36 Stripe test checkout. Stripe's retrieval API confirmed the amount and the currency branch return origin. Reopening the quote returned the locked SGD amount. The session was expired unpaid, the disposable booking and accounts were removed, and the regular frontend origin was restored.

The deployed selector, authenticated writes through the Vercel rewrite, and the checkout return in the protected browser still require verification. The Mac requires an exact configured web origin. The stable frontend branch is the current allowed origin. [Currency preview](https://stagelink-git-integration-stripe-checkout-currencies-nezz77.vercel.app) · [Vercel deployment](https://vercel.com/nezz77/stagelink/8P6Hy51fwksMjHuiFw8qLYUtdif1) · [Frontend PR #61](https://github.com/Nezz77/StageLink/pull/61).

## 11 December stable Mac HTTPS relay

The owner approved Tailscale Funnel for the Mac preview device. The relay returned API readiness over HTTPS with fingerprint `acc570924a65c24ebbc14b854f4a95e901c1800f059d75a69f6ff4e45469aa26`, matching the running Mac API. The root returned HTTP 404. An anonymous request to `/api/v1/admin/analytics` returned HTTP 401 and `Cache-Control: private, no-store`.

Vercel deployment `dpl_4gP4UDHoXAYBHjbvW3inbHcTZExe` rebuilt frontend commit `38f96fc` with the stable Mac relay configured for the `frontend` Preview branch. The branch alias points to the ready deployment and redirects anonymous API requests to Vercel sign-in. The Mac API and worker are healthy with the branch alias as the allowed origin. Through the relay, an empty test login from that origin reached input validation and the former preview origin received HTTP 403. After Vercel authentication the branch readiness URL returned HTTP 200 twice with cache misses, at 18:03:52.975 and 18:04:25.901 UTC. The Mac API logged successful GET requests within one second of both responses. The signed-in Safari response contained `status: ready` and the same build fingerprint as the direct Mac relay check. The protected Chrome preview passed a two-account rental booking with disposable records. A customer requested two speakers, and the API persisted the correct hold, Sri Lanka start time, LKR 12,000 subtotal and LKR 1,800 refundable deposit. The renter accepted the request, sent a chat message and issued a quotation. The customer read the message, accepted the quote, prepared the LKR 6,000 advance and previewed the private PDF produced by the Mac worker. The browser sent StageLink API requests through the same Vercel origin. An unrelated account was denied access to the booking and invoice, and an unauthenticated PDF request returned HTTP 401. Keyboard checks verified invoice focus return and booking drawer dismissal. The fixture accounts, sessions, booking, listing, test payment order and stored PDF were removed. Both payment gateways remained unavailable in the preview. [Protected preview](https://stagelink-git-frontend-nezz77.vercel.app) · [Vercel deployment](https://vercel.com/nezz77/stagelink/4gP4UDHoXAYBHjbvW3inbHcTZExe) · [Relay runbook](HOSTING.md#keep-a-stable-https-address-for-the-mac-preview).

## 12 December Mac HTTPS rental deposit rehearsal

Five disposable accounts exercised a rental damage claim through the public Mac HTTPS relay. The renter proposed a deduction from a fictional LKR 4,500 deposit after an acknowledged return, the customer responded, and an administrator approved the allocation. A second administrator independently confirmed the LKR 3,650 customer refund and the LKR 850 renter payout. Attempts to review one's own recorded refund or payout were rejected. The service checked a simulated PayHere retrieval response for the original capture and made zero external payment provider calls.

The refund and payout posted balanced journals and left all three reservation accounts at zero. The worker rendered the customer's private refund receipt and the renter's private payout statement. Unrelated accounts and the opposite booking party were denied both downloads. The candidate fingerprint was `42f4d6149f1fe64f340922632c0ecadd10cb7e2c435adea3797f78923a8e3264`. The temporary route returned 404 after cleanup, the fixture services and data were removed, and the normal Mac preview returned its original readiness fingerprint. Provider-confirmed partial refund and deduction settlement remain open.

## 12 December Mac HTTPS arbitration rehearsal

Four disposable accounts signed in through an isolated HTTPS gateway on the Mac and repeated the workflow through the public Mac relay after it recovered from connection timeouts. The customer opened a dispute, the administrator could review the evidence reference, and the provider received the case without the private attachment reference. An unrelated account could read neither the case nor the decision. Invalid origins, missing CSRF tokens, stale amounts and a mismatched Checkout reference blocked the decision.

With matching synthetic capture evidence, two concurrent submissions returned one saved decision and one posted reservation journal. Of LKR 6,000 in fictional held funds, LKR 5,875 moved to the customer reserve and LKR 125 to the platform fee reserve. The customer and provider each received one in-app notification. The decision remained `awaiting_gateway`. The rehearsal used the currency-enabled candidate with fingerprint `f817defd1a95c7d112741d4ae36d0ce658bf097928fff8344db9ab1e10bc4f00`. The test made zero calls to payment providers. The temporary route returned 404 after cleanup, the disposable services and database were removed, and the normal Mac preview returned its original readiness fingerprint. Protected Vercel and provider settlement verification remain open.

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
