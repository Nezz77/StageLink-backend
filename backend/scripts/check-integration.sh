#!/bin/sh
# Run from repository root. Explicit isolated test infrastructure only.
set -eu
export NODE_ENV=test
export AUTH_JWT_SECRET=0101010101010101010101010101010101010101010101010101010101010101
export AUTH_MAIL_KEY=0202020202020202020202020202020202020202020202020202020202020202
export PAYOUT_DATA_KEY=0303030303030303030303030303030303030303030303030303030303030303
export S3_ENDPOINT=http://127.0.0.1:59091
export S3_BUCKET=stagelink-media-test
export SMTP_HOST=127.0.0.1
export DATABASE_URL='postgresql://stagelink:local-test-only@127.0.0.1:55433/stagelink_test?connect_timeout=3'
export REDIS_URL='redis://127.0.0.1:56380'
docker compose -f infra/compose.test.yml up -d --wait
smtp_endpoint=$(docker compose -f infra/compose.test.yml port mailpit 1025)
mailpit_endpoint=$(docker compose -f infra/compose.test.yml port mailpit 8025)
export SMTP_PORT="${smtp_endpoint##*:}"
export MAILPIT_API_URL="http://$mailpit_endpoint"
npm --prefix backend run db:generate
npm --prefix backend run db:migrate
npm --prefix backend run db:migrate
npm --prefix backend run test:integration
docker compose -f infra/compose.test.yml exec -T postgres bash -s < backend/scripts/check-postgres-restore.sh
# Leave services available for inspection. Stop them with compose down when done.
