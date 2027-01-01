# Sourced from check.sh. Mutations of the production call sites, of the generated inventory and of one kernel. The Lean
# sources stay as reviewed, so nothing here waits for a library build.
source canaries/tree.sh
cp "$here/../crates/lith-abi/src/abi.gen.rs" ../crates/lith-abi/src/
cp "$here/../crates/lith-runtime/src/gc/gc_kernel.gen.rs" ../crates/lith-runtime/src/gc/
# The clean control in this same copy.
node stamp.mjs --check
# Inventory must reject even a correctly stamped duplicate and a missing
# hot module. A retained import without a call must not satisfy the gate.
graph=../crates/lith-runtime/src/gc/graph.rs
sed 's/s\.verify(heap);/\/\* s.verify(heap); \*\//' "$here/$graph" > "$graph"
reject gc-full-verify 'Missing production call' 'graph.rs#full -> graph.rs#verify' node stamp.mjs --check
sed 's/super::kernel::valid_candidate(ticket, current)/true \/\* valid_candidate(ticket, current) \*\//' "$here/$graph" > "$graph"
echo '#[cfg(test)] fn fake() { super::kernel::valid_candidate(ticket, current); }' >> "$graph"
reject gc-consumer 'Missing production call' 'graph.rs#verify -> gc_kernel.gen.rs#valid_candidate' node stamp.mjs --check
cp "$here/$graph" "$graph"
src=../packages/compiler/src
cp "$src/driver/hot-reload/hot-admit.gen.ts" "$src/extra.gen.ts"
reject extra 'Generated inventory mismatch' 'extra.gen.ts' node stamp.mjs --check
reject extra-gen 'Generated inventory mismatch' 'extra.gen.ts' lake exe lith-formal-gen --check
rm "$src/extra.gen.ts"
mv "$src/emit/hot-reload/hot-commit-plan.gen.ts" "$tmp/plan"
reject missing 'Generated inventory mismatch' 'hot-commit-plan.gen.ts' node stamp.mjs --check
mv "$tmp/plan" "$src/emit/hot-reload/hot-commit-plan.gen.ts"
cp "$src/mir/verification/verify.ts" "$tmp/control"
sed 's/if (gcVerifyMirInstanceCertWith(/if (void gcVerifyMirInstanceCertWith(/' "$tmp/control" > "$src/mir/verification/verify.ts"
reject discarded 'Discarded production result:' 'mir-cert-verify.gen.ts#gcVerifyMirInstanceCertWith' node stamp.mjs --check
cp "$tmp/control" "$src/mir/verification/verify.ts"
sed 's/if (gcVerifyMirInstanceCertWith(/const _unread = gcVerifyMirInstanceCertWith(/; s/const _unread = \(.*\)) {$/const _unread = \1; if (true) {/' "$tmp/control" > "$src/mir/verification/verify.ts"
reject unread 'Discarded production result:' 'mir-cert-verify.gen.ts#gcVerifyMirInstanceCertWith' node stamp.mjs --check
cp "$tmp/control" "$src/mir/verification/verify.ts"
sed 's/if (gcVerifyMirInstanceCertWith(/if (replacement(/' "$src/mir/verification/verify.ts" > "$tmp/verify"
mv "$tmp/verify" "$src/mir/verification/verify.ts"
reject consumer 'Missing production call:' 'mir-cert-verify.gen.ts#gcVerifyMirInstanceCertWith' node stamp.mjs --check
cp "$tmp/control" "$src/mir/verification/verify.ts"
macro=../packages/std/macros/serde/union.ts
sed 's/!checkUnionDisjoint(/!replacement(/' "$here/$macro" > "$macro"
reject macro 'Missing production call:' 'macros/serde/union.ts -> hir/types/subtype.gen.ts#checkUnionDisjoint' node stamp.mjs --check
cp "$here/$macro" "$macro"
drc="$src/mir/legalization/m4-insert-drc.ts"
sed 's/fieldWriteTier(stack, fixed, fixed && ([^)]*)/fieldWriteTier(true, false, true/' "$here/$drc" > "$drc"
reject constant 'Majority literal arguments:' 'drc-plan.gen.ts#fieldWriteTier' node stamp.mjs --check
cp "$here/$drc" "$drc"
# A refinement whose Rust implementation stopped inheriting the predecessor interval must be rejected.
units=../crates/lith-runtime/src/isolate/units.rs
sed 's@row.preorder = old.preorder;@// row.preorder = old.preorder;@' "$here/$units" > "$units"
reject commented 'Refinement LithFormal.EngineHotReload.slowPath.hotInstanceOf: anchor missing' 'row.preorder = old.preorder;' node stamp.mjs --check
sed 's/row.preorder = old.preorder;/row.preorder = row.preorder;/' "$here/$units" > "$units"
reject refinement 'Refinement LithFormal.EngineHotReload.slowPath.hotInstanceOf: anchor missing' 'row.preorder = old.preorder;' node stamp.mjs --check
cp "$here/$units" "$units"

# The clean control and both mutations load the same disposable generated file.
union=("${loader[@]}" canaries/union.mjs)
file=../packages/compiler/src/hir/types/subtype.gen.ts
cp "$here/$file" "$file"
"${union[@]}"
sed 's/(field.flags \& MEM_OPTIONAL) === 0/true/' "$here/$file" > "$file"
reject union-optional 'AssertionError \[ERR_ASSERTION\]' 'optional discriminant admitted' "${union[@]}"
sed 's/differentKind(k, unionKind(b))/true/' "$here/$file" > "$file"
reject union-array 'AssertionError \[ERR_ASSERTION\]' 'array union split by kind' "${union[@]}"

# Even a correctly stamped Rust file must have a corresponding Lean export.
gc=../crates/lith-runtime/src/gc
cp "$gc/gc_kernel.gen.rs" "$gc/extra.gen.rs"
reject extra-rust 'Generated inventory mismatch' 'extra.gen.rs' node stamp.mjs --check
rm "$gc/extra.gen.rs"
mv "$gc/gc_kernel.gen.rs" "$tmp/kernel-missing"
reject missing-rust 'Generated inventory mismatch' 'gc_kernel.gen.rs' node stamp.mjs --check
