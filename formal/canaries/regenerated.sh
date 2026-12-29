# Sourced from check.sh. A9: a changed emitter regenerates and restamps cleanly, so only the differential can reject it.
source canaries/tree.sh
translation=("${loader[@]}" differential.mjs)
"${translation[@]}"
node canaries/mutate.mjs A9 .
lake build --wfail
lake exe lith-formal-gen
lake exe lith-formal-gen --check
# The mutated source is not sealed by the audit. An author who re-seals it by hand still faces the differential.
reject unsealed 'Error: Stale audit.digest' 'review its result' node stamp.mjs --check
node stamp.mjs --seal-audit
node stamp.mjs --check
grep -Fq 'for (let k = 1; k < n; k++) if (!p(k))' ../packages/compiler/src/mir/verification/mir-cert-verify.gen.ts
echo "A9 mutant regenerated and restamped, both freshness checks passed"
reject A9 'AssertionError \[ERR_ASSERTION\]' 'translation mismatch bodies\[1\]' "${translation[@]}"
