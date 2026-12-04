#!/bin/bash
#
# Renders every page of the site into tests/snapshot/out/<label>/ so two
# versions of the code can be compared with tests/snapshot/diff.sh.
#
# Usage:
#   tests/snapshot/run.sh <label>
#
# The first run freezes a copy of the dev database to tests/snapshot/out/base.archive;
# every run restores that copy into the pso_snapshot database, so cron jobs and
# GET-side writes never leak between runs. Delete the archive to re-freeze.
#
# The site is served by a separate container (pso-web-snapshot) running the
# working tree with the clock pinned per phase (see config.js). The regular
# pso-web container and the pso database are never touched.

set -euo pipefail

cd "$(dirname "$0")/../.."

LABEL="${1:?usage: tests/snapshot/run.sh <label>}"
OUT=tests/snapshot/out
ARCHIVE="$OUT/base.archive"
CONTAINER=pso-web-snapshot
NETWORK=pso_default
IMAGE=node:22-alpine
SNAPSHOT_DB=$(node -p "require('./tests/snapshot/config').snapshotDb")
WEB_PORT=$(node -p "require('./tests/snapshot/config').webPort")
AUTH_PORT=$(node -p "require('./tests/snapshot/config').authPort")

mkdir -p "$OUT"

if [ ! -s "$ARCHIVE" ]; then
	echo "Freezing a copy of the pso database to $ARCHIVE"
	docker exec pso-mongo mongodump --db pso --archive --quiet > "$ARCHIVE"
fi

rm -rf "${OUT:?}/$LABEL"

PHASES=$(node -e "require('./tests/snapshot/config').phases.forEach(function(p) { console.log(p.name, p.now, p.full ? 'full' : 'phase'); })")

while read -r NAME NOW MODE; do
	echo "== $NAME ($NOW, $MODE)"

	docker exec -i pso-mongo mongorestore --archive --quiet --drop \
		--nsFrom='pso.*' --nsTo="$SNAPSHOT_DB.*" < "$ARCHIVE"

	ENV_ARGS=(
		-e NODE_ENV=dev
		-e PORT="$WEB_PORT"
		-e MONGODB_URI="mongodb://pso-mongo:27017/$SNAPSHOT_DB"
		-e LOGIN_SERVICE_PUBLIC="http://127.0.0.1:$AUTH_PORT"
		-e SNAPSHOT_NOW="$NOW"
	)

	docker run --rm --network "$NETWORK" -v "$PWD":/app -w /app "${ENV_ARGS[@]}" "$IMAGE" \
		node tests/snapshot/seed-fixtures.js

	docker rm -f "$CONTAINER" > /dev/null 2>&1 || true
	docker run -d --name "$CONTAINER" --network "$NETWORK" -v "$PWD":/app -w /app "${ENV_ARGS[@]}" "$IMAGE" \
		node -r ./tests/snapshot/preload.js index.js > /dev/null

	for i in $(seq 1 60); do
		if docker exec "$CONTAINER" node -e "
			process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
			fetch('https://127.0.0.1:$WEB_PORT/login').then(function(r) { process.exit(r.ok ? 0 : 1); }, function() { process.exit(1); });
		" 2> /dev/null; then
			break
		fi
		if [ "$i" = 60 ]; then
			echo "Snapshot server did not start:"
			docker logs "$CONTAINER"
			exit 1
		fi
		sleep 1
	done

	if ! docker exec -e NODE_NO_WARNINGS=1 "$CONTAINER" node tests/snapshot/crawl.js "$OUT/$LABEL/$NAME" "$MODE"; then
		echo "Crawl failed. Server log:"
		docker logs "$CONTAINER" 2>&1 | tail -40
		exit 1
	fi
done <<< "$PHASES"

docker logs "$CONTAINER" > "$OUT/$LABEL/server.log" 2>&1
docker rm -f "$CONTAINER" > /dev/null

echo "Done: $OUT/$LABEL"
