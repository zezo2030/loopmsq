#!/usr/bin/env bash
# Copies production data into the demo (replaces all demo data). Run on the server.
set -euo pipefail
DEMO=/opt/loopmsq-demo
PROD=/opt/loopmsq
cd "$DEMO"
C="docker compose -f docker-compose.demo.yml"

$C stop api
$C up -d postgres redis
until $C exec -T postgres pg_isready -U postgres -q; do sleep 1; done

echo "Copying the production database..."
$C exec -T postgres psql -U postgres -qc "DROP DATABASE IF EXISTS booking_platform WITH (FORCE)" -c "CREATE DATABASE booking_platform"
docker exec booking-postgres pg_dump -U postgres -Fc booking_platform \
  | $C exec -T postgres pg_restore -U postgres -d booking_platform --no-owner
# Production phones must not get pushes from the demo.
$C exec -T postgres psql -U postgres -d booking_platform -qc "TRUNCATE device_tokens"

echo "Copying uploads and app settings..."
rsync -a --delete "$PROD/uploads/" "$DEMO/uploads/"
# Only settings: SMS stays off, queued production jobs are not copied.
for key in config:app-version config:private-event-terms config:otp; do
  if [ "$(docker exec booking-redis redis-cli exists "$key")" = "1" ]; then
    docker exec booking-redis redis-cli --raw get "$key" \
      | head -c -1 | $C exec -T redis redis-cli -x set "$key" >/dev/null
  fi
done

$C up -d
echo "Done."
