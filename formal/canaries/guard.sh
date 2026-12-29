#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
# GuardCases.lean imports the library: build it here, so that the step also runs in a tree where formal-lean has not.
(cd formal && lake build --wfail)
guard=(node --no-warnings --import ./packages/host-node/src/ts-loader.mjs formal/canaries/guard-admission.mjs)
"${guard[@]}"
log=$(mktemp)
trap 'rm -f "$log"' EXIT
for mutation in any tuple class mask i64 capture; do
  rc=0
  "${guard[@]}" "$mutation" >"$log" 2>&1 || rc=$?
  if [[ $rc != 1 ]] || ! grep -Fq "AssertionError [ERR_ASSERTION]: semantic mismatch $mutation t=" "$log"; then
    cat "$log"
    echo "FAIL guard $mutation rc=$rc"
    exit 1
  fi
  echo "canary $mutation DEAD (semantic mismatch)"
done
