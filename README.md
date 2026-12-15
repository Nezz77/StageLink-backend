# StageLink backend

Backend changes go through feature branches and pull requests into `main` in [Nezz77/StageLink-backend](https://github.com/Nezz77/StageLink-backend). Frontend development lives in [Nezz77/StageLink](https://github.com/Nezz77/StageLink).

## Current status

The [public StageLink site](https://stagelink-kohl.vercel.app/) and [protected preview](https://stagelink-git-frontend-nezz77.vercel.app/) use the Mac API and worker with Neon PostgreSQL. The 15 December 2026 cutover preserved all 113 table counts and 99 applied migrations. Both Vercel routes reported healthy PostgreSQL and Redis with the same backend build. [Deployment and restart steps](docs/backend/HOSTING.md#connect-the-mac-deployment-to-neon-postgresql).

**119 of 127 backend build checklist items are complete (93.7%)** as of 15 December 2026. The Mac API, public Vercel frontend and signed-in Vercel preview reported the same backend build. The public release check passed all 16 probes, including the private API checks, and the active PostgreSQL database passed a restore drill. Eight checklist items still require provider or production evidence. [Release verification](docs/backend/PROGRESS.md#15-december-public-frontend-release-verification) · [Completion checklist](docs/backend/StageLink-Completion-Backlog.md)

The 12 December hosted verification confirmed the protected preview's signed-in readiness fingerprint, the two-account rental flow and private invoice access controls, hosted Gemini generation, and all five paired ranking cases. [Hosted verification](docs/backend/PROGRESS.md#11-december-stable-mac-https-relay) · [Gemini verification](docs/backend/PROGRESS.md#12-december-hosted-gemini-verification)

The 4 December local checks covered mail relay readiness, member email preferences, and administrator email and SMS campaigns. [Communication evidence](docs/backend/PROGRESS.md#4-december-communication-operations)

The 3 December checkpoint includes browser and PostgreSQL evidence for renter custody and inspections, rental deposit claims, administrator reconciliation, and customer invoice downloads. [Payment desk evidence](docs/backend/PROGRESS.md#3-december-payment-desk-integrations)

Artist gig packages and writing suggestions, provider calendars, and moderated artist portfolios passed local browser verification. [Artist integration evidence](docs/backend/PROGRESS.md#3-december-artist-and-provider-integrations)

## Admin demo

Sign in at [StageLink](https://stagelink-kohl.vercel.app/) with the demo administrator saved on the Mac in `local-preview/.env.demo-accounts.local`. The private, Git-ignored file also contains a demo customer for testing member access. The administrator can open **Support** to see **[Demo] Venue setup question** (open) and **[Demo] Payment receipt question** (resolved). The resolved case contains a staff-only note. Both cases are synthetic and do not represent real bookings or payments. [Create another administrator](docs/backend/README.md#controlled-administrator-creation).

## Backend layout

StageLink uses a layered architecture. The core is a modular NestJS REST API, with a separate BullMQ worker process and an internal FastAPI service. Prisma connects the Node services to PostgreSQL, Redis backs the queue and rate limiting, and an S3 adapter stores media. The private FastAPI service exposes health checks and supports opt-in model previews, artist writing suggestions and public gig embeddings.

| Path | Responsibility |
| --- | --- |
| `backend/api/` | REST and Socket.IO for accounts, listings, bookings, payments, support, and administration |
| `backend/worker/` | Background jobs and transactional outbox dispatch |
| `backend/shared/` | Configuration, database and Redis access, mail, and storage |
| `backend/prisma/` | PostgreSQL schema and migrations |
| `backend/ai/` | Internal FastAPI service |
| `contracts/`, `packages/contracts/` | OpenAPI schema and generated transport types |
| `infra/` | Local backend and integration-test services |

From the repository root, using the Node version in `backend/.node-version` and Docker Compose:

```sh
node backend/scripts/setup-env.mjs
docker compose --env-file infra/.env -f infra/compose.backend.yml up --build -d --wait
```

The API listens on [port 4000](http://localhost:4000/api/v1/health/ready). Open [API documentation](http://localhost:4000/api/docs) or the [local test inbox](http://127.0.0.1:8025).

See the [backend setup guide](docs/backend/README.md), [implementation plan](docs/backend/StageLink-Backend-Implementation-Plan.md), [build history](docs/backend/PROGRESS.md), and [architecture decisions](docs/backend/ADR-001-foundation.md).
