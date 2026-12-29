# Sourced by check.sh and the isolated missing-anchor regression.
# Run in a disposable formal/ copy with $tmp owned by the caller.
reject() { # id, diagnostic location and reason, command...
  local id=$1 location=$2 reason=$3 status=0 log="$tmp/reject.log"
  shift 3
  "$@" >"$log" 2>&1 || status=$?
  # Lake prefixes diagnostics with severity, standalone Lean puts it after the position.
  if [ "$status" != 1 ] || ! LOCATION="$location" REASON="$reason" awk '
    /^(error|warning|info|trace):|^[^ ]+:[0-9]+:[0-9]+: (error|warning|info|trace):/ { active = 0 }
    $0 ~ ENVIRON["LOCATION"] { active = 1 }
    active && $0 ~ ENVIRON["REASON"] { found = 1 }
    END { exit !found }
  ' "$log"; then
    cat "$log"; echo "FAIL: canary $id expected rejection ($location, $reason), rc=$status"; exit 1
  fi
  echo "canary $id DEAD ($reason)"
}

lean_canary() {
  local id=$1
  node canaries/mutate.mjs "$id" .
  reject "$id" "^error: LithFormal/EngineTypes/SubtypeSem.lean:[0-9]+:[0-9]+: $2" "$3" lake build
}
