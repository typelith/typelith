import LithFormal.EngineTypes.SubtypeSem

/-! The program-type exemption used by a closure return certificate. The subtype checker's
`entryOf` follows delayed links and leaves unions intact. MIR-internal types are handled
separately by `rawType`. -/

namespace LithFormal.EngineMirCert
open LithFormal.EmitTs LithFormal.EngineTypes LithFormal.Subtype LithFormal.Subtype.Sem LithFormal.Spec

set_option lith.tsFile "mir/verification/mir-cert-verify.gen.ts"

/-- A positive program type whose resolved entry is void or unknown accepts every proper return word. -/
ts_def returnTypeUnconstrained (ctx : Subtype.Ctx) (id : TypeId) : Bool :=
  if id > 0 then
    let entry := entryOf ctx id
    match entry with
    | some e =>
      match e with
      | TypeEntry.void => true
      | TypeEntry.unknown => true
      | _ => false
    | none => false
  else false

private theorem returnTypeUnconstrained_entry {ctx id} :
    returnTypeUnconstrained ctx id = true ↔
      0 < id ∧ (entryOf ctx id = some .void ∨ entryOf ctx id = some .unknown) := by
  unfold returnTypeUnconstrained
  split
  · next hp =>
    simp only [hp, true_and]
    cases he : entryOf ctx id with
    | none => simp
    | some e => cases e <;> simp
  · next hp => simp [hp]

theorem returnTypeUnconstrained_exact {id : TypeId} (A : Agree c ctx) (Ac : Acyclic ctx rank) :
    returnTypeUnconstrained ctx id = true ↔
      0 < id ∧ (ResolvesTo c id .void ∨ ResolvesTo c id .unknown) := by
  rw [returnTypeUnconstrained_entry]
  exact and_congr_right fun _ => or_congr
    ⟨resolvesTo_of_entryOf A Ac, entryOf_of_resolvesTo A Ac⟩
    ⟨resolvesTo_of_entryOf A Ac, entryOf_of_resolvesTo A Ac⟩

theorem returnTypeUnconstrained_fits {id : TypeId} (A : Agree c ctx) (Ac : Acyclic ctx rank)
    (h : returnTypeUnconstrained ctx id = true) (hp : Proper w) : ReturnFits c (Denotes c) id w := by
  refine ⟨hp, ?_⟩
  rcases (returnTypeUnconstrained_entry.mp h).2 with hv | hu
  · exact .inl (resolvesTo_of_entryOf A Ac hv)
  · exact .inr fun _ => isUnknown_denotesK A (by simp [isUnknown, hu]) hp

end LithFormal.EngineMirCert
