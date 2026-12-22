# StageLink backend hosting

## Small deployment on an Always Free VM

An OCI Ampere A1 Always Free VM can run the StageLink API, worker, FastAPI service, PostgreSQL and Redis together. Use an Always Free-eligible image in the account's home region and allocate up to 2 OCPUs and 12 GB of memory. Availability depends on regional capacity. Oracle can reclaim idle instances, so keep recoverable backups. [Oracle Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm).

Use a Linux VM with Docker and Docker Compose v2.24.4 or newer. Point the API hostname at the VM and allow HTTPS and HTTP for automatic certificate issuance. Restrict SSH access to the people operating the instance. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https).

Configure a private Cloudflare R2 Standard bucket and bucket-scoped credentials. Use an SMTP provider with a verified sender. R2 and SMTP have usage limits independent of the VM. Leave optional AI, SMS and payment integrations disabled until the provider accounts and their limits are configured. [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/) · [Resend free plan](https://resend.com/pricing).

On the VM, check out the approved StageLink backend release and place its configuration in an owner-readable `infra/.env.hosted` file. Use these values as a template.

```dotenv
STAGELINK_API_HOST=api.example.com
WEB_ORIGIN=https://stagelink-kohl.vercel.app
POSTGRES_USER=stagelink
POSTGRES_DB=stagelink
POSTGRES_PASSWORD=<random hex password>
AUTH_JWT_SECRET=<unique 32-byte hex secret>
AUTH_MAIL_KEY=<unique 32-byte hex secret>
PAYOUT_DATA_KEY=<unique 32-byte hex secret>
S3_BUCKET=<private standard R2 bucket>
S3_ENDPOINT=https://<cloudflare-account-id>.r2.cloudflarestorage.com
AWS_ACCESS_KEY_ID=<bucket-scoped R2 access key ID>
AWS_SECRET_ACCESS_KEY=<bucket-scoped R2 secret access key>
SMTP_HOST=<SMTP host>
SMTP_PORT=465
SMTP_SECURE=true
SMTP_FROM=<verified sender email>
SMTP_USER=<SMTP username>
SMTP_PASSWORD=<SMTP password>
```

Generate each hex secret separately with `openssl rand -hex 32`. Retain the database credentials and encryption keys across deployments. Keep the config and backups out of Git.

```sh
docker compose --env-file infra/.env.hosted -f infra/compose.backend.yml -f infra/compose.hosted.yml config --quiet
docker compose --env-file infra/.env.hosted -f infra/compose.backend.yml -f infra/compose.hosted.yml up -d --build --wait
```

The database and Redis remain on the private container network. Caddy exposes only the API. Check the API's public `/api/v1/health/ready`, worker readiness, email delivery, and private storage before connecting Vercel. Run the hosted WebSocket check from the frontend address after deployment.

Caddy checks API readiness every 10 seconds and removes an unready API from routing after a failed check. With one API configured, requests return HTTP 503 until it passes another check. Stop incoming traffic and drain the API and worker before applying or restoring migrations. The periodic check can take one interval plus its timeout to detect an outage. Use the [release readiness check](README.md#check-readiness-after-deployment-or-rollback) before reopening traffic. [Caddy active health checks](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#active-health-checks)

## Your stack needs

| Service | Used for |
|---|---|
| NestJS API (Node) | REST API on port 4000 |
| BullMQ Worker (Node) | Background jobs |
| PostgreSQL 17 | Main database |
| Redis 7 | Queue + rate limiting |
| S3-compatible storage | Media uploads |
| SMTP | Email (verification, recovery) |

---

## Managed deployment on Railway

Railway supports the existing Docker builds, PostgreSQL and Redis. Review the plan and projected service usage before choosing this path. The free plan's credit is limited. [Railway plans](https://railway.com/pricing).

### Step-by-step: Deploy to Railway

#### 1. Sign up & create project
- Go to [railway.app](https://railway.app) → sign up with GitHub (free, no card needed)
- New Project → **Deploy from GitHub repo** → select your repo

#### 2. Add PostgreSQL and Redis
In your Railway project dashboard:
- **+ New** → **Database** → **Add PostgreSQL**
- **+ New** → **Database** → **Add Redis**

Railway auto-injects `DATABASE_URL` and `REDIS_URL` as env vars.

#### 3. Add the API service
- **+ New** → **GitHub Repo** → pick your repo
- Set **Root Directory**: leave blank (uses repo root)
- Set **Dockerfile Path**: `backend/Dockerfile`

#### 4. Set environment variables

In the API service **Variables** tab, add:

```
NODE_ENV=production
AUTH_JWT_SECRET=<generate a strong random secret>
AUTH_MAIL_KEY=<generate a 32-byte hex key>
PAYOUT_DATA_KEY=<generate a 32-byte hex key>
WEB_ORIGIN=https://your-app.vercel.app

# PostgreSQL — copy from Railway's Postgres service variables
DATABASE_URL=${{Postgres.DATABASE_URL}}

# Redis — copy from Railway's Redis service variables
REDIS_URL=${{Redis.REDIS_URL}}

# Media — use a private Cloudflare R2 Standard bucket
MEDIA_DRIVER=r2
S3_BUCKET=stagelink-media
S3_REGION=auto
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
AWS_ACCESS_KEY_ID=<r2-access-key>
AWS_SECRET_ACCESS_KEY=<r2-secret-key>

# SMTP — use Resend free tier (see below)
SMTP_HOST=smtp.resend.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_FROM=noreply@yourdomain.com
SMTP_USER=resend
SMTP_PASSWORD=<resend-api-key>
```

#### 5. Run migrations before the API starts
- In the API service → **Settings** → **Deploy** → **Start Command**:
  ```
  node dist/api/src/main.js
  ```
- Add a **Pre-deploy command** (or separate Railway service for migrate):
  ```
  npm run db:migrate
  ```

Alternatively, add a one-off **Migrate service** in Railway:
- Same Dockerfile, same env vars
- Start Command: `npm run db:migrate`
- Set **Restart Policy**: Never (run once)

#### 6. Add the Worker service
- **+ New** → **GitHub Repo** → same repo
- Same Dockerfile, same env vars
- **Start Command**: `node dist/worker/src/main.js`

#### 7. Get your public API URL
Railway gives each service a public URL like `https://stagelink-api-production.up.railway.app`.

---

## Free supporting services

### S3 Media — Cloudflare R2 (Free)
- [dash.cloudflare.com](https://dash.cloudflare.com) → R2 → Create bucket `stagelink-media`
- Free: 10 GB storage, 1M Class-A ops/month, 10M Class-B ops/month
- Get API token → use as `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`
- Set `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`

### SMTP Email — Resend (Free)
- [resend.com](https://resend.com) → free tier: 3,000 emails/month
- Get API key → use as `SMTP_PASSWORD=re_xxxxx`, `SMTP_USER=resend`
- `SMTP_HOST=smtp.resend.com`, `SMTP_PORT=465`

---

## Connect to Vercel

Deploy the API and worker first, run the migrations, and confirm the API and worker are ready. Use the API's public HTTPS origin as the frontend upstream.

1. Set `WEB_ORIGIN` to the canonical frontend HTTPS origin. If the free Mac backend also serves the protected preview, set `WEB_ADDITIONAL_ORIGIN` to the preview's exact HTTPS origin. For StageLink these are `https://stagelink-kohl.vercel.app` and `https://stagelink-git-frontend-nezz77.vercel.app` respectively. Account email links and new checkout returns use the origin where the request started. The two hosts use separate host-only browser cookies.
2. Use the frontend branch with StageLink's [same-origin Vercel routing](https://github.com/Nezz77/StageLink/pull/14). In the Vercel project's environment settings, set `VITE_STAGELINK_API_ORIGIN=same-origin` and `STAGELINK_API_UPSTREAM` to the API's HTTPS origin without a route suffix.
3. Redeploy the API and frontend. Request `/api/v1/health/ready` through the frontend and confirm it returns the API's JSON readiness response. Sign in, reload the page, and change a saved item to verify that strict session cookies and protected writes work through the frontend's own origin.

Keep provider webhook URLs pointed at the configured backend endpoints. Run the separate hosted WebSocket checks for booking and support chat. Successful REST routing verifies the account and catalog connection. [Booking chat](README.md#realtime-booking-chat) · [Support WebSockets](Support-Realtime.md#verify-support-websockets-through-the-https-gateway).

### Forward client addresses for rate limits

On a deployment with a known reverse-proxy chain, set `TRUSTED_PROXY_IPS` to the comma-separated IP addresses of the forwarding proxies you control. Configure the ingress to replace client-supplied `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto` with values it has verified. Expose the API through that proxy and verify the client address from the deployed route. An empty setting uses the socket peer for rate limiting.

For the Mac tunnel and Vercel setup, verify the forwarding behavior at both services and Caddy before filling this setting. Changes to a proxy address require updating the list and recreating the API. [Express proxy configuration](https://expressjs.com/en/guide/behind-proxies/)

### Keep a stable HTTPS address for the Mac preview

Tailscale Funnel can give the free student preview a stable HTTPS hostname while the Mac and Docker are running. The tunnel uses a separate Compose project and relays requests to the Mac preview gateway by its Docker service name, `gateway`. This keeps the tunnel attached when a backend rollout replaces the gateway container. The gateway controls the exposed API routes and sends private, non-cacheable responses. [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) · [Free plans](https://tailscale.com/docs/account/manage-plans/free-plans-discounts).

Start the Mac preview gateway before running these commands from the backend repository root. When converting an earlier tunnel, stop the old Tailscale container that mounts `stagelink-preview-tailscale-state` before attaching the new one.

```sh
docker volume create stagelink-preview-tailscale-state
docker compose -p stagelink-preview-funnel -f infra/compose.preview-funnel.yml up -d --wait
docker compose -p stagelink-preview-funnel -f infra/compose.preview-funnel.yml exec tailscale tailscale status
```

For a new device, run the following command to get an account sign-in link. Complete the device sign-in on the free Tailscale network.

```sh
docker compose -p stagelink-preview-funnel -f infra/compose.preview-funnel.yml \
  exec tailscale tailscale up --hostname=stagelink-preview --accept-dns=false
```

Enable HTTPS and Funnel for the device when prompted. Then publish the loopback relay.

```sh
docker compose -p stagelink-preview-funnel -f infra/compose.preview-funnel.yml \
  exec tailscale tailscale funnel --bg http://127.0.0.1:8081
```

Verify `/api/v1/health/ready` on the printed HTTPS origin and compare its build fingerprint to the Mac. The root should return 404, and an anonymous financial analytics request should return 401 with `Cache-Control: private, no-store`. Save the origin as `STAGELINK_API_UPSTREAM` for the protected Vercel preview branch, redeploy that preview, and repeat the signed-in readiness and workflow checks. [Funnel command reference](https://tailscale.com/docs/reference/tailscale-cli/funnel).

The `stagelink-preview-tailscale-state` volume stores the device identity. For a preview project with a different network, set `STAGELINK_PREVIEW_NETWORK` in the shell used to start the tunnel.

## Use an SMTP relay on the Mac preview

The regular local Compose setup delivers email to Mailpit. To test delivery through an SMTP provider, append `-f infra/compose.smtp-relay.yml` to the Compose file list in the Mac preview runbook. Add `SMTP_HOST`, `SMTP_FROM`, `SMTP_USER` and `SMTP_PASSWORD` to the preview environment file. Use a dedicated staging sender and recipient inboxes you control.

The relay override uses implicit TLS on port 465 by default. If the provider specifies STARTTLS, set `SMTP_SECURE=false` and its SMTP port, typically 587. With SMTP credentials configured, the API and worker require STARTTLS unless implicit TLS is selected. Rebuild and recreate the API and worker with the updated backend and the override. The worker uses the configured relay for queued email. [Nodemailer SMTP transport](https://nodemailer.com/smtp).

For StageLink-signed email, give the worker both `SMTP_DKIM_SELECTOR` and `SMTP_DKIM_PRIVATE_KEY_BASE64`. Use a single-line Base64 encoding of an unencrypted RSA private key in PEM format. Keep the key in your secret store. StageLink signs with the domain in `SMTP_FROM`. Publish the corresponding public key at `<selector>._domainkey.<sender-domain>` and prefer a 2048-bit or stronger key. Leave both settings empty if the relay signs the required headers. In the controlled inbox, check that a passing signature covers both one-click unsubscribe headers. [Nodemailer DKIM](https://nodemailer.com/dkim) · [RFC 8058](https://www.rfc-editor.org/rfc/rfc8058.html#section-4).

First run the [administrator communication check](README.md#communication-readiness) to verify TLS and authentication without sending a message. Then use the existing [SMTP smoke command](README.md#booking-reminders) for one controlled inbox and confirm receipt. Recreate the API and worker without the override to return to Mailpit.

## Configure Text.lk on the preview

Keep `SMS_VERIFICATION_ENABLED`, `BOOKING_SMS_REMINDERS` and `PROMOTIONAL_SMS_DELIVERY` off for a preview that only checks Text.lk credentials. An approved sender is required for verification in every environment and for all three send flags in production. Startup rejects `TextLKDemo` for those settings. Text.lk describes the demo as a testing environment. Live handset delivery requires a paid account and an approved sender. The free Mac preview keeps all three sending flags off. [Text.lk demo and sender rules](https://text.lk/faq/).

## Connect the Mac deployment to Neon PostgreSQL

Create a StageLink project on Neon's Free plan and use PostgreSQL 17 to match the current Mac database. From the linked backend checkout, `neon deploy` pulls `DATABASE_URL` and `DATABASE_URL_UNPOOLED` into the Git-ignored `.env.local` when there is no root `.env`. Both URLs should use SSL and target the same database, branch and role. [Neon connection settings](https://neon.com/docs/connect/connect-from-any-app).

Add `--env-file .env.local` after the usual environment file and `-f infra/compose.neon.yml` after the Mac preview Compose files. The API and worker use `DATABASE_URL`, which is pooled. The migration job uses the direct `DATABASE_URL_UNPOOLED`. You can also use the earlier private file `local-preview/.env.neon.local` with `STAGELINK_NEON_DATABASE_URL` and `STAGELINK_NEON_DIRECT_URL`. Keep these URLs on the backend. Vercel keeps its existing HTTPS upstream to the Mac API. The Mac still runs the API, worker, mail relay, media store and FastAPI.

Before a cutover, rehearse a full dump and restore from the Mac database used by the running API into a dedicated Neon database. Use PostgreSQL 17 or newer client tools. Restore through the direct URL with `--no-owner --no-privileges --exit-on-error --single-transaction`. Preserve the Prisma migration history. Compare the schema and representative counts for accounts, bookings and financial records, then check API and worker readiness with the rehearsal database in isolation. [Neon migration instructions](https://neon.com/docs/import/migrate-from-postgres).

For the final copy, pause writes and stop the Mac API and worker before the dump. Restore into an empty target and run the migration job through the direct URL. Start only the API and worker with the Neon override, then check direct Mac and Vercel readiness, sign-in, a persisted test write, and worker health. Keep the original database and pre-cutover configuration until verification passes. Before reopening writes, you can roll back by removing the override and the Neon environment file from the Compose command and recreating the API and worker. After Neon accepts writes, reconcile or transfer those writes before switching back.

On 15 December 2026, Neon CLI 9.16.2 linked the StageLink project and deployed its Postgres-only policy. An expiring test branch applied all 99 migrations directly, then reported no pending migrations on a second run. The isolated API and worker passed readiness through the pooler. Registration, confirmation, sign-in and sign-out returned HTTP 202, 200, 200 and 204.

The authorized cutover restored the Mac database into Neon PostgreSQL 17 and matched all 113 table counts and 99 completed migrations before reopening traffic. The public Vercel site and signed-in preview both returned healthy PostgreSQL and Redis for the same backend build. A new demo customer and verified administrator signed in through the public API. The administrator opened the support queue and wrote a staff-only note, and the customer received HTTP 403 from the administrator access endpoint. [Admin demo](../../README.md#admin-demo).

When recreating the running API and worker on the Mac, include the Neon settings and override.

```sh
docker compose -p stagelink-local-vercel \
  --env-file local-preview/.env.local-preview --env-file .env.local \
  -f infra/compose.backend.yml -f local-preview/compose.local-preview.yml \
  -f infra/compose.neon.yml up -d --no-deps --no-build --wait api worker
```

The Mac PostgreSQL container still holds the pre-cutover data. The active database is Neon. Reconcile any new Neon writes before reversing the switch.

## Verify the Mac-hosted preview

Run the PostgreSQL restore drill from the backend repository root. Choose a quiet window for the sequence checks and run it between deployments. The live Mac deployment uses Neon.

```sh
bash backend/scripts/check-preview-postgres-restore.sh --neon
```

The Neon check matches the direct URL in the private `.env.local` to the database selected by both running services. It opens a TLS-verified direct connection to take the snapshot, then restores it on the Mac inside a disposable PostgreSQL 17.12 container. The temporary archive, database, container and network are removed when the check finishes. The drill compares table contents, column definitions, ordered enum labels, sequences, constraints, indexes, triggers and routines. It also confirms the original services are still running.

Run the same command without `--neon` when the Mac preview uses the local PostgreSQL container. The CI command uses `stagelink_test`. The dump and row checks use one exported PostgreSQL snapshot, so commits after the snapshot are excluded from both. Sequence counters can advance outside the snapshot. If a sequence differs, pause writes that advance it and repeat the drill. Private media, encryption keys and deployment rollback require their own recovery checks. [PostgreSQL snapshot synchronization](https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-SNAPSHOT-SYNCHRONIZATION) · [PostgreSQL sequence behavior](https://www.postgresql.org/docs/17/transaction-iso.html)

### 4 December 2026 protected booking preview

The preview deployment uses an HTTPS tunnel to the Mac gateway. The authenticated browser verified customer session restore, the booking drawer, the quote and advance amounts, private invoice access, and chat across the customer and artist accounts. The HTTPS API verified outsider denial and cleanup. The tunnel requires the Mac, Docker and the tunnel container to stay online. [Protected preview](https://stagelink-git-integration-connected-booking-conversation-nezz77.vercel.app) · [Verification record](PROGRESS.md#4-december-protected-booking-preview).

### 1 December 2026 preview checks

- The public HTTPS API and the private worker passed the readiness check for build `a177d6b`.
- A temporary renter published one equipment unit. A customer held it, retried the request successfully, and exchanged a quotation and counteroffer with the renter. The hold prevented a competing booking. Both participants could read the accepted agreement, and its artifact matched its recorded digest. A separate account was denied access.
- The worker generated the sandbox invoice. Both participants downloaded the same uncached PDF through the HTTPS ingress. The other account was denied.
- All 23 bundled equipment references passed the initial approval and repeat-approval rehearsal. A later run approved the references and covered every published sample in the staging equipment storefront. [Staging coverage evidence](Equipment-Reference-Bundle.md#1-december-staging-coverage)
- The temporary accounts, listing, booking, approved fixture references and invoice were removed. The restore drill matched the preview's table contents, sequences, constraints, indexes, triggers and routines. The scratch database was removed.

The booking checks used real API requests through the Mac preview ingress with disposable participants. Browser booking and payment provider verification remain open.
