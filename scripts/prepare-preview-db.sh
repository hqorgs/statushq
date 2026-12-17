#!/usr/bin/env bash
# Prepare only the ephemeral runner. Never migrate against the deploy environment.
set -eu
if [[ "${GITHUB_ACTIONS:-}" != true ]] || ! cmp -s .env.example .env || ! grep -qx 'DB_CONNECTION=sqlite' .env; then
  echo "Expected the CI runner's example SQLite environment" >&2
  exit 1
fi

# Buddy regenerates migration files. Keep the release's SQL history intact
# for the production server's preStart migration and schema audit.
backup=$(mktemp -d)
cp -R database/migrations "$backup/original"
restore_history() {
  if [[ -d database/migrations ]]; then
    mv database/migrations "$backup/generated"
  fi
  mv "$backup/original" database/migrations
}
trap restore_history EXIT
DB_CONNECTION=sqlite APP_ENV=development bun buddy migrate
