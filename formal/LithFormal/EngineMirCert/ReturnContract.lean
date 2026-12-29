import LithFormal.EngineMirCert.MirCertChecker
import LithFormal.EngineMirCert.ReturnType

/-! What a closure call's result type promises about the returned word, including the MIR-internal types that
`Denotes` has no entry for. `rawType` (the guard exemption of m4-legalize-rep) is measured against this contract. -/

namespace LithFormal.EngineMirCert
open LithFormal.EngineTypes LithFormal.Spec

/-- The program type a negative MIR type id (`mir/ir/ops.ts` `MTY_*`) stands for at a boxed boundary, where
`MTY_INT` crosses as a JS number. -/
def internalEntry (t : Int) : Option TypeEntry :=
  if t = -1 then some .boolean
  else if t = -2 then some .number
  else if t = -3 then some .string
  else if t = -4 then some .unknown
  else if t = -5 then some .void
  else if t = -6 then some .undefined
  else if t = -7 then some .null
  else if t = -8 then some (.machine 1)
  else if t = -9 then some .number
  else none

/-- Return word `w` fits result type `t`. A program type uses the closure-call contract `ReturnFits`, `0` states no
type, and an internal type uses its entry, with a `void` return dropping the word as in `ReturnFits`. -/
def ResultFits (c : Ctx) (t : Int) (w : Word) : Prop :=
  Proper w ∧ (t = 0 ∨ (0 < t ∧ ReturnFits c (Denotes c) t.toNat w) ∨
    ∃ e, internalEntry t = some e ∧
      (e = .void ∨ StepEntry c (k := 0) (fun _ _ _ _ => False) (fun _ _ => False) w e))

/-- The exemption is exact on types without a table row: `rawType` accepts precisely those whose contract every
proper word already meets. Any other internal type needs its guard. -/
theorem rawType_exact (c : Ctx) (t : Int) (internal : t ≤ 0) :
    rawType t = true ↔ ∀ w, Proper w → ResultFits c t w := by
  constructor
  · intro h w hp
    simp only [rawType, MTY_UNKNOWN, MTY_VOID, Bool.or_eq_true, beq_iff_eq] at h
    rcases h with (h | h) | h
    · exact ⟨hp, .inl h⟩
    · exact ⟨hp, .inr (.inr ⟨.unknown, by simp [internalEntry, h], .inr trivial⟩)⟩
    · exact ⟨hp, .inr (.inr ⟨.void, by simp [internalEntry, h], .inl rfl⟩)⟩
  · intro h
    have d0 : decode Abi.VAL_NULL = .null := by simp [decode]
    have d1 : decode Abi.VAL_UNDEFINED = .undefined := by simp [decode, Abi.VAL_UNDEFINED, Abi.VAL_NULL]
    have null := (h Abi.VAL_NULL (by simp [Proper, d0])).2
    have undef := (h Abi.VAL_UNDEFINED (by simp [Proper, d1])).2
    clear h
    have range : t = 0 ∨ t = -4 ∨ t = -5 ∨ t = -7 ∨ t = -1 ∨ t = -2 ∨ t = -3 ∨ t = -6 ∨ t = -8 ∨ t = -9 ∨ t < -9 := by omega
    rcases range with rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | low
    · rfl
    · rfl
    · rfl
    · exfalso
      clear null
      simp [internalEntry, StepEntry, d1] at undef
    iterate 6
      · exfalso
        clear undef
        simp [internalEntry, StepEntry, Ctx.text, Ctx.obj, Ctx.isNumber, d0] at null
    · exfalso
      have unnamed : internalEntry t = none := by
        unfold internalEntry
        repeat' split
        all_goals first | rfl | omega
      simp [unnamed, show t ≠ 0 by omega, show ¬ 0 < t by omega] at null

end LithFormal.EngineMirCert
