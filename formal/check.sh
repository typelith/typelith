#!/usr/bin/env bash
# The formal gate. Cold build with warnings as errors and the generators, then stamp, axiom audit and poison canaries in one pool.
set -euo pipefail
cd "$(dirname "$0")"
here=$PWD
fail=0
budget_not_run=0
red() { echo "FAIL: $*"; fail=1; }

# 1. Cold build with every warning an error (no warning ratchet: a Lean warning fails the gate) and a CPU-time budget (F8). The budget is on
#    the CPU seconds of the build's process tree, not wall-clock time (budget.mjs): wall time depends on the box load, CPU time on the proofs.
#    Over budget on a loaded box is inconclusive, reported as NOT-RUN (the script then exits 2), never as PASS.
LAKE_BUILD_BUDGET_CPU_S=${LAKE_BUILD_BUDGET_CPU_S:-400}
rm -rf .lake/build
build_log=$(mktemp)
budget_rc=0
node budget.mjs --budget-cpu "$LAKE_BUILD_BUDGET_CPU_S" --log "$build_log" -- lake build --wfail || budget_rc=$?
case "$budget_rc" in
  0) ;;
  10) red "cold lake build is over its CPU budget of ${LAKE_BUILD_BUDGET_CPU_S} s (override with LAKE_BUILD_BUDGET_CPU_S)" ;;
  11) budget_not_run=1 ;;
  *) cat "$build_log"; rm -f "$build_log"; echo "FAIL: lake build --wfail"; exit 1 ;;
esac
rm -f "$build_log"

# 2. The generator regenerates every output and compares. It runs before the build directory is copied and shared.
lake exe lith-formal-gen --check

# 3. Everything below reads the finished build and is independent, so it runs as groups in one pool. The cold build and
# the `audit` group are the unmodified Lean controls. A failed setup, an unrelated diagnostic or a crash must fail the gate.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
copy() { mkdir "$1"; cp -R "$here/." "$1/"; }
loader=(node --no-warnings --import "$here/../packages/host-node/src/ts-loader.mjs")
source canaries/lean.sh
# The stamp only catches accidental edits.
seals() { node stamp.mjs --check; }
# Every export has a safety theorem, every reviewed theorem keeps its fingerprint, and no declaration uses `sorryAx` or an axiom
# beyond the standard three. Group `poison` proves that a `sorry` fails both the build and this audit.
audit() { lake env lean -DwarningAsError=true Audit.lean; }
boundary() { lake env node canaries/boundary.mjs "$tmp"; }
tables() {
  "${loader[@]}" canaries/numeric.mjs
  "${loader[@]}" canaries/manifest.mjs
}
emit_rs() { source canaries/emit-rs.sh; }
translation_checks() { source canaries/translation.sh; }
regenerated() { source canaries/regenerated.sh; }
production_calls() { source canaries/production-calls.sh; }
poison() {
  copy "$tmp/c0"
  cd "$tmp/c0"
  printf 'theorem poisoned : 1 = 2 := by exact (sorry)\n' >LithFormal/Poison.lean
  printf 'import LithFormal.Poison\n' >>LithFormal.lean
  reject 0-build "warning: LithFormal/Poison.lean:1:" "declaration uses 'sorry'" lake build --wfail
  lake build
  # The axiom walk comes first in Audit.lean. The rest of the file cannot change its verdict.
  sed '/^audit_all_axioms$/q' Audit.lean >"$tmp/Axioms.lean"
  grep -qx audit_all_axioms "$tmp/Axioms.lean"
  reject 0-audit "Axioms.lean:.*audit: axioms .*sorryAx" "used by .*poisoned" lake env lean "$tmp/Axioms.lean"
}
subtype1() {
  copy "$tmp/c1"
  cd "$tmp/c1"
  lean_canary 1 'unsolved goals' '^case string\.number$'
}
subtype2() {
  copy "$tmp/c2"
  cd "$tmp/c2"
  lean_canary 2 'Application type mismatch' '^  r arm Y = true$'
}

# Only the independent mutations fan out. Each needs its own reject.log and
# scratch directory. Keep errexit active inside each child and reap all of
# them before the EXIT trap removes their files, even when one fails.
audit_line=$(grep -n '^audit_exports$' Audit.lean | cut -d: -f1)
deletion() {
  reject deletion "Removed.lean:$audit_line:0: error: required theorem manifest mismatch" 'expected: .*checker_denotes_sound' bash canaries/negative.sh checker_denotes_sound
}
weaken() {
  reject weaken "Audit.lean:$audit_line:0: error: required theorem manifest mismatch" 'expected: .*binopRange_mul' bash canaries/negative.sh weaken
}
definition() {
  reject definition "Audit.lean:$audit_line:0: error: required theorem manifest mismatch" 'LithFormal.EngineMirCert.certFailureWith_names_rule' bash canaries/negative.sh definition
}
cert_throw() {
  local line
  line=$(grep -n 'return certifyFunc' canaries/cert-canaries.mjs | cut -d: -f1)
  reject throw '^Error: injected certifier exception' "cert-canaries.mjs:$line:" bash canaries/negative.sh throw
}
certificates() {
  (cd .. && "${loader[@]}" formal/canaries/cert-canaries.mjs) | tee "$tmp/cert"
  node canaries/results.mjs "$tmp/cert"
}
# Longest first. `regenerated` rebuilds the whole library from a changed emitter: with one thread it alone took as long as
# all other groups together, so it holds half of the workers. The held threads never exceed the job budget.
groups=(regenerated definition production_calls weaken emit_rs translation_checks audit poison deletion subtype1 subtype2 seals boundary tables certificates cert_throw)
workers=${LITH_MAX_JOBS:-1}
[[ $workers =~ ^[1-9][0-9]*$ ]] || { echo "invalid LITH_MAX_JOBS: $workers"; exit 1; }
held=0
declare -A running threads_of
logs=()
reap() { # one finished group
  local pid status=0
  wait -n -p pid "${!running[@]}" || status=$?
  local group=${running[$pid]}
  unset "running[$pid]"
  held=$((held - threads_of[$group]))
  cat "$tmp/$group.log"
  [ "$status" = 0 ] || red "canary group $group exited $status"
}
for group in "${groups[@]}"; do
  threads=1
  if [ "$group" = regenerated ] && (( workers > 1 )); then threads=$((workers / 2)); fi
  while (( held + threads > workers )); do reap; done
  threads_of[$group]=$threads
  held=$((held + threads))
  logs+=("$tmp/$group.log")
  (
    tmp="$tmp/$group"
    mkdir "$tmp"
    export LEAN_NUM_THREADS=$threads LITH_MAX_JOBS=$threads RUST_TEST_THREADS=$threads
    "$group"
  ) >"$tmp/$group.log" 2>&1 &
  running[$!]=$group
done
while (( ${#running[@]} > 0 )); do reap; done

[ "$fail" = 0 ] || { echo "formal/check.sh: FAILED"; exit 1; }
# Exit 2 = every check ran and passed except the cold-build budget, which could not be judged (NOT-RUN, see above): never green.
if [ "$budget_not_run" = 1 ]; then echo "formal/check.sh: NOT-RUN (the cold-build CPU budget was inconclusive; all other checks passed)"; exit 2; fi
dead=$(awk '/^canary .* DEAD / { n++ } END { print n+0 }' "${logs[@]}")
echo "formal/check.sh: green ($dead mutations, $(wc -l < "$tmp/certificates/cert") certificates)"
