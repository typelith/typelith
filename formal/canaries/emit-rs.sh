# Sourced from check.sh. Compile the same surface definitions exercised by Lean #guard.
lake env lean -DwarningAsError=true --run canaries/EmitRs.lean >"$tmp/kernel.rs"
grep -Fxq '#![forbid(unsafe_code)]' "$tmp/kernel.rs"
cat >>"$tmp/kernel.rs" <<'RS'
#[test]
fn values() {
    assert_eq!(lower(0), 0);
    assert_eq!(choose(true, cell(5)), Status::Ready);
    assert_eq!(choose(false, cell(5)), Status::Done);
    assert_eq!(debit(1, 2), None);
    assert_eq!(debit(u64::MAX, 2), Some(u64::MAX - 2));
    assert_eq!(shift(i32::MAX, -1), i32::MAX);
    assert_eq!(shift(i32::MIN, 1), i32::MIN);
}
RS
rustc --edition=2021 -Dwarnings --test "$tmp/kernel.rs" -o "$tmp/kernel"
"$tmp/kernel"
# Surface spelling alone cannot justify replacing an arbitrary OfNat dictionary.
cat >"$tmp/Literal.lean" <<'LEAN'
import LithFormal.EmitRs
open LithFormal.EmitRs
local instance : OfNat UInt32 1 := ⟨UInt32.ofNat 42⟩
#guard (1 : UInt32).toNat == 42
rs_def altered : UInt32 := 1
LEAN
reject literal 'Literal.lean:.*error:' 'rs: nonstandard literal instance' lake env lean "$tmp/Literal.lean"

# Only the emitters own their registries. A client cannot append raw code.
for emitter in EmitRs EmitTs; do
  printf "import LithFormal.%s\n#check LithFormal.%s.exports.addEntry\n" "$emitter" "$emitter" >"$tmp/Registry.lean"
  reject "registry-$emitter" "Registry.lean:2:7: error\\(lean.unknownIdentifier\\):" "Unknown identifier .*LithFormal.$emitter.exports.addEntry" lake env lean "$tmp/Registry.lean"
done

# Production kernel. Each poison needs both a successful unmodified compile
# and the specific failed proof obligation (not merely a nonzero exit).
# The standalone module must build without std or an allocator crate.
{ echo '#![no_std]'; cat ../crates/lith-runtime/src/gc/gc_kernel.gen.rs; } >"$tmp/core.rs"
rustc --edition=2021 -Dwarnings --crate-name gc_kernel --crate-type lib "$tmp/core.rs" -o "$tmp/kernel.rlib"
printf '#![no_std]\n#[path = "%s/gc_kernel.gen.rs"] pub mod kernel;\n#[path = "%s/solver.rs"] pub mod solver;\n' "$PWD/../crates/lith-runtime/src/gc" "$PWD/../crates/lith-runtime/src/gc" >"$tmp/shell.rs"
rustc --edition=2021 -Dwarnings --crate-type lib "$tmp/shell.rs" -o "$tmp/shell.rlib"
rustc --edition=2021 -Dwarnings --test canaries/gc.rs -o "$tmp/gc"
lake env lean -DwarningAsError=true --run canaries/Workspace.lean >"$tmp/oracle"
GC_ORACLE="$tmp/oracle" "$tmp/gc"
node canaries/gc.mjs "$tmp"
for module in Closure Counts Header DrcPlan FirstStore; do
  lake env lean -DwarningAsError=true "$tmp/$module.lean"
done
gc_reject() {
  reject "G$1" "G$1.lean:[0-9]+:[0-9]+: error: $2" "$3" lake env lean "$tmp/G$1.lean"
}
gc_reject 1 'omega could not prove' 'possible counterexample'
gc_reject 2 'unsolved goals' '^⊢ f.pending = true ∨ ¬l f.target$'
gc_reject 3 'unsolved goals' '^⊢ h.rc = 1 → h.in_zct = false$'
gc_reject 4 'Tactic .decide. proved' 'weak_drop false false'
gc_reject 5 'unsolved goals' '^⊢ .*saved.toNat.*updated.toNat|^⊢ .*updated.toNat.*saved.toNat'
gc_reject 6 'unsolved goals' '^⊢ roots u$'
gc_reject 7 'Application type mismatch' 'extraAt b .* = extraAt b .*instB b i'
gc_reject 8 'Type mismatch' 'subopOf .*orderAt b .*k - 2.* = 3'
gc_reject 9 'Type mismatch' 'rowTouches b fixed listed kind .* = false$'
gc_reject 10 'Type mismatch' '^  blockOf b q = blockOf b k ∧$'
node --no-warnings --import ../packages/host-node/src/ts-loader.mjs --test canaries/gc-mir.mjs
