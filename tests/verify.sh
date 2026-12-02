#!/bin/bash
#
# Everything that has to pass before a refactoring commit:
#   1. smoke check (templates compile, modules load, routes wired)
#   2. view helper characterization test
#   3. trade/budget tests (against the separate "test" database)
#   4. full HTML snapshot crawl, diffed against a baseline run
#
# Usage:
#   tests/verify.sh <label> [baseline-label]    # baseline defaults to "baseline"

set -euo pipefail

cd "$(dirname "$0")/.."

LABEL="${1:?usage: tests/verify.sh <label> [baseline-label]}"
BASELINE="${2:-baseline}"
NODE=(docker run --rm --network pso_default -v "$PWD":/app -w /app -e MONGODB_URI=mongodb://pso-mongo:27017/pso node:22-alpine)

echo "== smoke"
"${NODE[@]}" node tests/smoke.js

echo "== view helpers"
"${NODE[@]}" node tests/view-helpers.test.js

echo "== trade tests"
"${NODE[@]}" node tests/trade.js > /tmp/pso-trade-tests.log 2>&1 || { tail -30 /tmp/pso-trade-tests.log; exit 1; }
tail -1 /tmp/pso-trade-tests.log

echo "== snapshot crawl"
tests/snapshot/run.sh "$LABEL" > /tmp/pso-snapshot-run.log 2>&1 || { tail -40 /tmp/pso-snapshot-run.log; exit 1; }

echo "== snapshot diff vs $BASELINE"
tests/snapshot/diff.sh "$BASELINE" "$LABEL"
