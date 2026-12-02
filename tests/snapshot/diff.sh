#!/bin/bash
#
# Compares two snapshot runs. Exits 0 only if every response is byte-identical.
#
# Usage:
#   tests/snapshot/diff.sh <label-a> <label-b>          # summary
#   tests/snapshot/diff.sh <label-a> <label-b> --full   # summary plus full diffs

set -uo pipefail

cd "$(dirname "$0")/../.."

A="tests/snapshot/out/${1:?usage: diff.sh <label-a> <label-b> [--full]}"
B="tests/snapshot/out/${2:?usage: diff.sh <label-a> <label-b> [--full]}"

TOTAL_A=$(find "$A" -name '*.html' -type f | wc -l | tr -d ' ')
TOTAL_B=$(find "$B" -name '*.html' -type f | wc -l | tr -d ' ')

CHANGES=$(diff -rq -x server.log "$A" "$B")

if [ -z "$CHANGES" ]; then
	echo "$TOTAL_A responses checked, 0 changed"
	exit 0
fi

echo "$CHANGES"
echo
echo "$(echo "$CHANGES" | wc -l | tr -d ' ') of $TOTAL_A responses differ ($TOTAL_B in $2)"

if [ "${3:-}" = "--full" ]; then
	diff -r -x server.log "$A" "$B"
fi

exit 1
