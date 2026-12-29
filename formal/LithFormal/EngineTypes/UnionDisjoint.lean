import LithFormal.EngineTypes.SubtypeSem

/-! Tape observations distinguish reader arms, not general TS
subtypes (a structural TS row can also describe an array). -/
namespace LithFormal.Wire.Json
open LithFormal.EngineTypes LithFormal.Subtype LithFormal.Subtype.Sem LithFormal.Spec

variable (entry : TypeId → Option TypeEntry) (key : Option String)

/-- Witness in the original row, including the field's physical flags. -/
def Required (a : TypeEntry) (v : LitValue) : Prop :=
  match key with
  | none => a = .lit v
  | some name => ∃ ms cs ks si ni fl, a = .object ms cs ks si ni fl ∧
    ∃ m ∈ ms, m.name = name ∧ m.sym = 0 ∧ m.flags &&& MEM_OPTIONAL = 0 ∧
      entry m.type = some (.lit v)

private theorem literal_eq {a v} (h : jsonLiteral a = some v) : a = .lit v := by
  cases a <;> simp [jsonLiteral] at h
  split at h <;> simp_all

theorem required_of_literal {a v} (h : unionLiteral entry key a = some v) :
    Required entry key a v := by
  cases key with
  | none => exact literal_eq h
  | some name =>
    cases a <;> try contradiction
    case object ms cs ks si ni fl =>
      unfold unionLiteral at h
      simp only at h
      split at h <;> try contradiction
      next m hm =>
        have hp := List.find?_some hm
        simp only [Bool.and_eq_true, beq_iff_eq] at hp
        split at h <;> try contradiction
        next hf =>
          refine ⟨ms, cs, ks, si, ni, fl, rfl, m, List.mem_of_find?_eq_some hm,
            hp.1, hp.2, eq_of_beq hf, ?_⟩
          split at h <;> try contradiction
          next e he =>
            rw [literal_eq h] at he
            exact he

private theorem different (a b : Option String) : differentKind a b = true ↔ a ≠ b := by
  cases a <;> cases b <;> simp [differentKind]

def OneStep (kinds : List (Option String)) : Prop :=
  (∀ k ∈ kinds, k.isSome = true) ∧ kinds.Nodup

/-- Exactly one supported token per arm and no repeated token, including
non-adjacent duplicates. This is the complete one-step criterion. -/
theorem coarse_iff (arms : List TypeEntry) :
    checkUnionDisjoint entry arms false none = true ↔
      OneStep (arms.map unionKind) := by
  simp only [OneStep, List.forall_mem_map]
  induction arms with
  | nil => simp [checkUnionDisjoint]
  | cons a rest ih =>
    simp only [checkUnionDisjoint, Bool.false_eq_true, ↓reduceIte, Bool.and_eq_true,
      List.all_eq_true, different, ih, List.forall_mem_cons, List.map_cons, List.nodup_cons,
      List.mem_map, not_exists, not_and]
    constructor
    · exact fun ⟨⟨ha, all⟩, valid, unique⟩ =>
        ⟨⟨ha, valid⟩, fun b hb => Ne.symm (all b hb), unique⟩
    · exact fun ⟨⟨ha, valid⟩, all, unique⟩ =>
        ⟨⟨ha, fun b hb => Ne.symm (all b hb)⟩, valid, unique⟩

/-- The flags and pairwise comparisons need no host or type-table assumptions. -/
theorem literals
    (arms : List TypeEntry) (ok : checkUnionDisjoint entry arms true key = true) :
    (∀ a ∈ arms, ∃ x, Required entry key a x) ∧
    arms.Pairwise (fun a b => ∃ x y, Required entry key a x ∧ Required entry key b y ∧
      litsDisjoint x y = true) := by
  induction arms with
  | nil => simp
  | cons a rest ih =>
    simp only [checkUnionDisjoint, ↓reduceIte, Bool.and_eq_true, List.all_eq_true] at ok
    obtain ⟨head, tail⟩ := ok
    obtain ⟨valid, pairs⟩ := ih tail
    cases hx : unionLiteral entry key a with
    | none => simp [hx] at head
    | some x =>
      have ax := required_of_literal entry key hx
      simp only [List.forall_mem_cons, List.pairwise_cons]
      refine ⟨⟨⟨x, ax⟩, valid⟩, ⟨fun b hb => ?_, pairs⟩⟩
      have apart := head.2 b hb
      cases hy : unionLiteral entry key b with
      | none => simp [hx, hy, literalApart] at apart
      | some y =>
        exact ⟨x, y, ax, required_of_literal entry key hy,
          by simpa [hx, hy, literalApart] using apart⟩

/-- Under Engine-Types's physical semantics, no word can match both selected
literals. The Tape reader must observe the same value for both comparisons. -/
theorem keyed {c : LithFormal.Spec.Ctx} {ctx : LithFormal.Subtype.Ctx}
    (A : Agree c ctx) (F : IEEE) {k : Nat}
    (prev : (j : Nat) → j ≤ k → TypeId → Word → Prop) (R : TypeId → Word → Prop)
    (arms : List TypeEntry) (ok : checkUnionDisjoint entry arms true key = true) :
    arms.Pairwise (fun a b => ∃ x y, Required entry key a x ∧ Required entry key b y ∧
      ∀ w, StepEntry c prev R w (.lit x) → StepEntry c prev R w (.lit y) → False) := by
  apply (literals entry key arms ok).2.imp
  rintro a b ⟨x, y, ha, hb, apart⟩
  exact ⟨x, y, ha, hb, fun _ hx hy => litsDisjoint_sem A F hx hy apart⟩

end LithFormal.Wire.Json
