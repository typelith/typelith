import LithFormal.EngineTypes.Subtype

/-! `subtypeStep_mono`: one step of the rules only uses its nested queries positively. The semantic proof
(`checker_denotes_sound` in `SubtypeSem.lean`) needs it to run the step with the checker as `rec`. -/

namespace LithFormal.Subtype
open LithFormal.EngineTypes

/-- `r'` answers true wherever `r` does. -/
abbrev Le (r r' : Rel) : Prop := ∀ a b, r a b = true → r' a b = true

theorem and_mono {a b a' b' : Bool} (ha : a = true → a' = true) (hb : b = true → b' = true) :
    (a && b) = true → (a' && b') = true := by
  simp only [Bool.and_eq_true]; exact fun ⟨x, y⟩ => ⟨ha x, hb y⟩

theorem or_mono {a b a' b' : Bool} (ha : a = true → a' = true) (hb : b = true → b' = true) :
    (a || b) = true → (a' || b') = true := by
  simp only [Bool.or_eq_true]; exact fun h => h.elim (fun x => .inl (ha x)) (fun y => .inr (hb y))

theorem all_mono {α} {l : List α} {f g : α → Bool} (h : ∀ x ∈ l, f x = true → g x = true) :
    l.all f = true → l.all g = true := by
  simp only [List.all_eq_true]; exact fun H x hx => h x hx (H x hx)

theorem any_mono {α} {l : List α} {f g : α → Bool} (h : ∀ x ∈ l, f x = true → g x = true) :
    l.any f = true → l.any g = true := by
  simp only [List.any_eq_true]; exact fun ⟨x, hx, fx⟩ => ⟨x, hx, h x hx fx⟩

theorem ite_mono {c : Prop} [Decidable c] {a b a' b' : Bool} (ha : a = true → a' = true)
    (hb : b = true → b' = true) : (if c then a else b) = true → (if c then a' else b') = true := by
  split <;> assumption

open Lean Elab Tactic Meta in
/-- Closes `A[r] = true → A[r'] = true` (with `hle : Le r r'` in scope) by dispatching on the head symbol of `A`, with
    no backtracking: the identity when `A` does not change, `hle` for a `rec` call, `and_mono` / `or_mono` / `all_mono`
    / `any_mono` / `ite_mono` for the connectives, `split` for a `match`, and the lemma `f_mono` for a rule `f` (looked
    up by name). F8: this replaced a 40-way `first` that retried every lemma at every node. -/
partial def monoGo : TacticM Unit := withMainContext do
  let g ← getMainGoal
  let ty ← instantiateMVars (← g.getType)
  let .forallE _ a b _ := ty.consumeMData | throwError "mono_tac: not an implication: {ty}"
  let some (_, lhs, _) := a.consumeMData.eq? | throwError "mono_tac: not an equation: {a}"
  let some (_, rhs, _) := b.consumeMData.eq? | throwError "mono_tac: not an equation: {b}"
  let run (tac : TSyntax `tactic) (recurse : Bool) : TacticM Unit := do
    evalTactic tac
    if recurse then
      let gs ← getGoals
      setGoals []
      let mut rest : List MVarId := []
      for g in gs do
        setGoals [g]
        monoGo
        rest := rest ++ (← getGoals)
      setGoals rest
  if lhs == rhs then return ← run (← `(tactic| exact fun x => x)) false
  match lhs.consumeMData.getAppFn with
  | .fvar _ => run (← `(tactic| exact $(mkIdent `hle) _ _)) false
  | .const n _ =>
    if n == ``and then run (← `(tactic| apply and_mono)) true
    else if n == ``or then run (← `(tactic| apply or_mono)) true
    else if n == ``ite then run (← `(tactic| apply ite_mono)) true
    else if n == ``List.all then run (← `(tactic| (apply all_mono; intro _ _))) true
    else if n == ``List.any then run (← `(tactic| (apply any_mono; intro _ _))) true
    else if (← getEnv).contains (n.appendAfter "_mono") then
      run (← `(tactic| apply $(mkIdent (n.appendAfter "_mono")) $(mkIdent `hle))) false
    else if (← Meta.isMatcher n) then run (← `(tactic| split)) true
    else run (← `(tactic| first | assumption | apply $(mkIdent `ih))) false
  | _ => run (← `(tactic| (intro H; simp only [] at H ⊢; revert H))) true

/-- See `monoGo`. -/
elab "mono_tac" : tactic => monoGo

/-! ## Monotonicity of every rule in its nested queries -/

section mono
variable {ctx : Ctx} {r r' : Rel}

theorem checkSubtypeWithUndef_mono (hle : Le r r') : ∀ fuel a b x y,
    checkSubtypeWithUndef fuel ctx r a b x y = true → checkSubtypeWithUndef fuel ctx r' a b x y = true
  | 0, _, _, _, _ => by simp [checkSubtypeWithUndef]
  | n + 1, a, b, x, y => by
    have ih := checkSubtypeWithUndef_mono hle n
    unfold checkSubtypeWithUndef
    mono_tac

theorem checkTypeArgVariance_mono (hle : Le r r') {v a b} :
    checkTypeArgVariance r v a b = true → checkTypeArgVariance r' v a b = true := by
  unfold checkTypeArgVariance; cases v <;> mono_tac

theorem checkTypeArgs_mono (hle : Le r r') : ∀ (owner : DefKey) (i : Nat) (subArgs supArgs : List TypeId),
    checkTypeArgs ctx r owner i subArgs supArgs = true → checkTypeArgs ctx r' owner i subArgs supArgs = true
  | _, _, _, [] => by simp [checkTypeArgs]
  | _, _, [], _ :: _ => by simp [checkTypeArgs]
  | o, i, _ :: as, _ :: bs => by
    unfold checkTypeArgs
    exact and_mono (checkTypeArgVariance_mono hle) (checkTypeArgs_mono hle o (i + 1) as bs)

theorem checkNominalClassSubtype_mono (hle : Le r r') {a b c d} :
    checkNominalClassSubtype ctx r a b c d = true → checkNominalClassSubtype ctx r' a b c d = true := by
  unfold checkNominalClassSubtype; mono_tac

theorem checkThisTypeSubtype_mono (hle : Le r r') {a b} :
    checkThisTypeSubtype ctx r a b = true → checkThisTypeSubtype ctx r' a b = true := by
  unfold checkThisTypeSubtype; mono_tac

theorem argumentFits_mono (hle : Le r r') {a b x y} :
    argumentFits ctx r a b x y = true → argumentFits ctx r' a b x y = true := by
  unfold argumentFits; mono_tac

theorem slotCompatible_mono (hle : Le r r') {a b c} :
    slotCompatible ctx r a b c = true → slotCompatible ctx r' a b c = true := by
  unfold slotCompatible; mono_tac

theorem fixedParamsCompatible_mono (hle : Le r r') : ∀ rest (xs ys : List ParamSlot),
    fixedParamsCompatible ctx r rest xs ys = true → fixedParamsCompatible ctx r' rest xs ys = true
  | _, [], _ => by simp [fixedParamsCompatible]
  | rest, _ :: xs, ys => by
    unfold fixedParamsCompatible
    exact and_mono (slotCompatible_mono hle) (fixedParamsCompatible_mono hle rest xs ys.tail)

theorem typeParamCompatible_mono (hle : Le r r') {a b} :
    typeParamCompatible ctx r a b = true → typeParamCompatible ctx r' a b = true := by
  unfold typeParamCompatible; mono_tac

theorem typeParamsCompatible_mono (hle : Le r r') : ∀ xs ys : List FuncTypeParam,
    typeParamsCompatible ctx r xs ys = true → typeParamsCompatible ctx r' xs ys = true
  | _, [] => by simp [typeParamsCompatible]
  | [], _ :: _ => by simp [typeParamsCompatible]
  | _ :: xs, _ :: ys => by
    unfold typeParamsCompatible
    exact and_mono (typeParamCompatible_mono hle) (typeParamsCompatible_mono hle xs ys)

theorem checkFuncSigSubtype_mono (hle : Le r r') {a b} :
    checkFuncSigSubtype ctx r a b = true → checkFuncSigSubtype ctx r' a b = true := by
  unfold checkFuncSigSubtype; mono_tac

theorem signaturesCover_mono (hle : Le r r') {a b} :
    signaturesCover ctx r a b = true → signaturesCover ctx r' a b = true := by
  unfold signaturesCover; mono_tac

theorem indexCovers_mono (hle : Le r r') {a b} : indexCovers r a b = true → indexCovers r' a b = true := by
  unfold indexCovers; mono_tac

theorem memberCovers_mono (hle : Le r r') {a b c} :
    memberCovers ctx r a b c = true → memberCovers ctx r' a b c = true := by
  unfold memberCovers; mono_tac

theorem checkObjectSubtype_mono (hle : Le r r') {a b c d e f g h i j} :
    checkObjectSubtype ctx r a b c d e f g h i j = true → checkObjectSubtype ctx r' a b c d e f g h i j = true := by
  unfold checkObjectSubtype; mono_tac

theorem tupleSlotsInvariant_mono (hle : Le r r') : ∀ xs ys : List TupleElem,
    tupleSlotsInvariant r xs ys = true → tupleSlotsInvariant r' xs ys = true
  | _, [] => by simp [tupleSlotsInvariant]
  | [], _ :: _ => by simp [tupleSlotsInvariant]
  | _ :: xs, _ :: ys => by
    unfold tupleSlotsInvariant
    exact and_mono (by mono_tac) (tupleSlotsInvariant_mono hle xs ys)

theorem readonlySlotCovers_mono (hle : Le r r') {a b c} :
    readonlySlotCovers ctx r a b c = true → readonlySlotCovers ctx r' a b c = true := by
  unfold readonlySlotCovers; mono_tac

theorem tupleFixedCovers_mono (hle : Le r r') : ∀ rest (xs ys : List TupleElem),
    tupleFixedCovers ctx r rest xs ys = true → tupleFixedCovers ctx r' rest xs ys = true
  | _, _, [] => by simp [tupleFixedCovers]
  | rest, xs, _ :: ys => by
    unfold tupleFixedCovers
    exact and_mono (readonlySlotCovers_mono hle) (tupleFixedCovers_mono hle rest xs.tail ys)

theorem checkTupleSubtype_mono (hle : Le r r') {a b c d} :
    checkTupleSubtype ctx r a b c d = true → checkTupleSubtype ctx r' a b c d = true := by
  unfold checkTupleSubtype; mono_tac

theorem distributeIntersection_mono (hle : Le r r') : ∀ (before rest : List TypeId) (t : TypeId),
    distributeIntersection ctx r before rest t = true → distributeIntersection ctx r' before rest t = true
  | _, [], _ => by simp [distributeIntersection]
  | before, m :: after, t => by
    have ih := distributeIntersection_mono hle (before ++ [m]) after t
    unfold distributeIntersection; mono_tac

theorem checkPolyThis_mono (hle : Le r r') {a b c} :
    checkPolyThis ctx r a b c = true → checkPolyThis ctx r' a b c = true := by
  unfold checkPolyThis; mono_tac

theorem checkRows_mono (hle : Le r r') {a b} : checkRows ctx r a b = true → checkRows ctx r' a b = true := by
  unfold checkRows; mono_tac

theorem checkExpandedTarget_mono (hle : Le r r') {a b c d} :
    checkExpandedTarget ctx r a b c d = true → checkExpandedTarget ctx r' a b c d = true := by
  unfold checkExpandedTarget; mono_tac

theorem sameInterfaceArgs_mono (hle : Le r r') {a b c d} :
    sameInterfaceArgs ctx r a b c d = true → sameInterfaceArgs ctx r' a b c d = true := by
  unfold sameInterfaceArgs; mono_tac

theorem checkExpandedSource_mono (hle : Le r r') {a b c d e f g} :
    checkExpandedSource ctx r a b c d e f g = true → checkExpandedSource ctx r' a b c d e f g = true := by
  unfold checkExpandedSource; mono_tac

theorem checkInterfaces_mono (hle : Le r r') {a b c d} :
    checkInterfaces ctx r a b c d = true → checkInterfaces ctx r' a b c d = true := by
  unfold checkInterfaces; mono_tac

theorem checkLeaves_mono (hle : Le r r') {a b c d} :
    checkLeaves ctx r a b c d = true → checkLeaves ctx r' a b c d = true := by
  unfold checkLeaves; mono_tac

theorem checkComposite_mono (hle : Le r r') {a b c d} :
    checkComposite ctx r a b c d = true → checkComposite ctx r' a b c d = true := by
  unfold checkComposite; mono_tac

theorem checkFinite_mono (hle : Le r r') {a b c d} :
    checkFinite ctx r a b c d = true → checkFinite ctx r' a b c d = true := by
  unfold checkFinite; mono_tac

theorem checkSubtypeBody_mono (hle : Le r r') {a b c d} :
    checkSubtypeBody ctx r a b c d = true → checkSubtypeBody ctx r' a b c d = true := by
  unfold checkSubtypeBody; mono_tac

theorem subtypeStep_mono (hle : Le r r') {a b} :
    subtypeStep ctx r a b = true → subtypeStep ctx r' a b = true := by
  unfold subtypeStep; mono_tac

end mono

end LithFormal.Subtype
