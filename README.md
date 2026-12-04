# StageLink backend

Backend changes go through feature branches and pull requests into `main` in [Nezz77/StageLink-backend](https://github.com/Nezz77/StageLink-backend). Frontend development lives in [Nezz77/StageLink](https://github.com/Nezz77/StageLink).

## Current status

As of 4 December 2026, **118 of 127 backend build checklist items are complete (92.9%)**. The protected Vercel preview passed sign-in, booking chat and private sandbox invoice checks. All eight staging equipment samples have approved manufacturer references. The payment-order options branch passed GitHub's Node and Python checks. Customer sandbox checkout, private PDFs, and administrator email and SMS controls are available for review in frontend pull requests with matching Figma flows. Hosted provider checks and release sign-off are open. [Backend checks](https://github.com/Nezz77/StageLink-backend/pull/94/checks) · [Integration evidence](docs/backend/PROGRESS.md#2-december-payment-and-communications-integration) · [Completion checklist](docs/backend/StageLink-Completion-Backlog.md)

The 4 December local checks covered mail relay readiness, member email preferences, and administrator email and SMS campaigns. [Communication evidence](docs/backend/PROGRESS.md#4-december-communication-operations)

The 3 December checkpoint includes browser and PostgreSQL evidence for renter custody and inspections, rental deposit claims, administrator reconciliation, and customer invoice downloads. [Payment desk evidence](docs/backend/PROGRESS.md#3-december-payment-desk-integrations)

Artist gig packages and writing suggestions, provider calendars, and moderated artist portfolios passed local browser verification. [Artist integration evidence](docs/backend/PROGRESS.md#3-december-artist-and-provider-integrations)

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
