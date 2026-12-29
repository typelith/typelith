node --test canaries/diagnostic.test.mjs
node --test canaries/gc-consumers.test.mjs
node --test canaries/stamp.test.mjs
source canaries/value-epoch.sh
# Sourced by check.sh. regenerated.sh runs the same oracle against a completely regenerated
# copy. Keep compiler imports relative so the mutant cannot load clean kernels.
translation=("${loader[@]}" differential.mjs)
"${translation[@]}"
(
  # Use the production classifier directly, without the unrelated manifest mismatch.
  sed '/^audit_exports$/,$d' Audit.lean >"$tmp/Polarity.lean"
  cat >>"$tmp/Polarity.lean" <<'LEAN'
theorem premiseOnly {c t w} (_h : LithFormal.Spec.Denotes c t w) : w = w := rfl
theorem nestedOnly {c t w} : True ∧ (LithFormal.Spec.Denotes c t w → True) := ⟨trivial, fun _ => trivial⟩
theorem existsOnly {c t w} : ∃ n : Nat, n = 0 ∧ (LithFormal.Spec.Denotes c t w → True) := ⟨0, rfl, fun _ => trivial⟩
theorem letOnly {c t w} : True ∧ (let p := LithFormal.Spec.Denotes c t w → True; p) := ⟨trivial, fun _ => trivial⟩
theorem verdict {c t w} (h : LithFormal.Spec.Denotes c t w) : True ∧ (True → LithFormal.Spec.Denotes c t w) :=
  ⟨trivial, fun _ => h⟩
run_cmd do
  let env ← Lean.getEnv
  let ok (n : Lean.Name) : Bool :=
    (LithFormal.Audit.checkSafetyList env #[("EngineTypes/", #[``LithFormal.Spec.Denotes])] #[n]).isOk
  let refused := #[``premiseOnly, ``nestedOnly, ``existsOnly, ``letOnly, ``verdict].filter (!ok ·)
  unless refused.isEmpty do throwError "refused {refused.toList}"
LEAN
  reject polarity 'Polarity.lean:.*error:' 'refused \[premiseOnly, nestedOnly, existsOnly, letOnly\]' lake env lean "$tmp/Polarity.lean"
)
