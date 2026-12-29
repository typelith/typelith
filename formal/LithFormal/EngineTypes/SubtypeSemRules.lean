import LithFormal.EngineTypes.SubtypeSem

/-! # Full semantic soundness of every subtype rule against `Spec.Denotes`

Every structural rule (`checkObjectSubtype`, `checkFuncSigSubtype`, `signaturesCover`, `checkTupleSubtype`,
`checkNominalClassSubtype`, `sameInterfaceArgs`, `checkThisTypeSubtype`, `fixedParamsCompatible`,
`typeParamsCompatible`, `checkTypeArgs`) is proved against `Spec.DenotesK`.
The proofs assume `Agree`, `IEEE`, `TemplateSpans`, `Acyclic` and both parts of `TableWF` (table syntax and
semantic world obligations). The final theorem also assumes normalization and closure of the recursive driver. -/

namespace LithFormal.Subtype.Sem
open LithFormal.Abi LithFormal.EngineTypes LithFormal.Spec LithFormal.Subtype

variable {c : Spec.Ctx} {ctx : Subtype.Ctx}

/-- What one rule application at step `k + 1` may assume:
    * `prev`: strong IH at every lower step `j ≤ k` (used for covariant and contravariant value-constructor children);
    * `den`: `P` contains `DenotesK (k + 1)`;
    * `nested`: nested queries at step `k + 1` land in `P` (non-constructor connectives);
    * `left`: rank-decreasing left decompositions land in `StepEntry _ P`. -/
structure Hyp (c : Spec.Ctx) (ctx : Subtype.Ctx) (rank : TypeId → Nat) (k : Nat)
    (P : TypeId → Word → Prop) (r : Rel) (X Y : TypeId) (sup : TypeEntry) (w : Word) : Prop where
  prev : ∀ j, j ≤ k → ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v
  den : ∀ t v, DenotesK (k + 1) c t v → P t v
  nested : ∀ p q, r p q = true → ∀ v, DenotesK (k + 1) c p v → P q v
  left : ∀ x, rank (resolvedId ctx x) < rank X → r x Y = true → DenotesK (k + 1) c x w →
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup

/-! ## Generic type-argument variance (`checkTypeArgs`) -/

theorem argFits_of_check {D : TypeId → Word → Prop} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, D p v → D q v) {v : Subtype.Variance} {a b : TypeId}
    (h : checkTypeArgVariance r v a b = true) : ArgFits D (toSpecVar v) a b := by
  cases v <;> simp only [checkTypeArgVariance, toSpecVar, ArgFits, Bool.and_eq_true] at h ⊢
  · exact fun u => ⟨hr a b h.1 u, hr b a h.2 u⟩
  · exact hr a b h
  · exact hr b a h

theorem argFits_trans {D : TypeId → Word → Prop} {v : Spec.Var} {a b d : TypeId}
    (h1 : ArgFits D v a b) (h2 : ArgFits D v b d) : ArgFits D v a d := by
  cases v <;> simp only [ArgFits] at h1 h2 ⊢
  · exact fun u => (h1 u).trans (h2 u)
  · exact fun u hu => h2 u (h1 u hu)
  · exact fun u hu => h1 u (h2 u hu)

theorem argsVarianceFit_trans {D : TypeId → Word → Prop} {varOf : Nat → Spec.Var} :
    ∀ idx as bs ds, ArgsVarianceFit D varOf idx as bs → ArgsVarianceFit D varOf idx bs ds →
      ArgsVarianceFit D varOf idx as ds
  | _, [], [], [], _, _ => trivial
  | idx, _ :: as, _ :: bs, _ :: ds, ⟨h1, t1⟩, ⟨h2, t2⟩ =>
    ⟨argFits_trans h1 h2, argsVarianceFit_trans (idx + 1) as bs ds t1 t2⟩
  | _, [], _ :: _, _, h, _ => h.elim
  | _, _ :: _, [], _, h, _ => h.elim
  | _, _ :: _, _ :: _, [], _, h => h.elim
  | _, [], [], _ :: _, _, h => h.elim

theorem checkTypeArgs_semK (A : Agree c ctx) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v) (owner : DefKey) :
    ∀ idx subArgs supArgs, subArgs.length = supArgs.length →
      checkTypeArgs ctx r owner idx subArgs supArgs = true →
      ArgsVarianceFit (DenotesK j c) (c.variance owner) idx subArgs supArgs
  | _, [], [], _, _ => trivial
  | _, [], _ :: _, hlen, _ => by simp at hlen
  | _, _ :: _, [], hlen, _ => by simp at hlen
  | idx, a :: as, b :: bs, hlen, h => by
    unfold checkTypeArgs at h
    simp only [Bool.and_eq_true] at h
    refine ⟨?_, checkTypeArgs_semK A hr owner (idx + 1) as bs (by simpa using hlen) h.2⟩
    rw [A.variance]
    exact argFits_of_check hr h.1

/-! ## Function / constructor signatures (Model M-Open) -/

theorem paramFixed_of_checker (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) (p : FuncParam) :
    ParamFixed c p ((fixedSlots ctx p).map fun s => (s.type, s.optional)) := by
  unfold ParamFixed fixedSlots
  cases hr : p.rest
  · simp
  · simp only [Bool.false_eq_true, ↓reduceIte, Bool.not_true]
    cases he : entryOf ctx p.type with
    | none =>
      right
      refine ⟨fun elems ro hres => ?_, rfl⟩
      have := entryOf_of_resolvesTo A Ac hres
      rw [he] at this; cases this
    | some e =>
      cases e
      case tuple elems ro =>
        left
        refine ⟨elems, ro, resolvesTo_of_entryOf A Ac he, ?_⟩
        simp [TUP_REST, TUP_OPT]
      all_goals
        right
        refine ⟨fun elems ro hres => ?_, rfl⟩
        have := entryOf_of_resolvesTo A Ac hres
        rw [he] at this; cases this

theorem paramRest_of_checker (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) (p : FuncParam) :
    ParamRest c p (restCandidates ctx p) := by
  unfold ParamRest restCandidates
  cases hr : p.rest
  · simp
  · simp only [Bool.false_eq_true, ↓reduceIte, Bool.not_true]
    cases he : entryOf ctx p.type with
    | none =>
      right; right
      refine ⟨fun elem ro hres => ?_, fun elems ro hres => ?_, rfl⟩
      · have := entryOf_of_resolvesTo A Ac hres; rw [he] at this; cases this
      · have := entryOf_of_resolvesTo A Ac hres; rw [he] at this; cases this
    | some e =>
      cases e
      case array elem ro =>
        left; exact ⟨elem, ro, resolvesTo_of_entryOf A Ac he, rfl⟩
      case tuple elems ro =>
        right; left; refine ⟨elems, ro, resolvesTo_of_entryOf A Ac he, ?_⟩; simp [TUP_REST]
      all_goals
        right; right
        refine ⟨fun elem ro hres => ?_, fun elems ro hres => ?_, rfl⟩
        · have := entryOf_of_resolvesTo A Ac hres; rw [he] at this; cases this
        · have := entryOf_of_resolvesTo A Ac hres; rw [he] at this; cases this

theorem paramsExpand_of_checker (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) :
    ∀ ps : List FuncParam,
      ParamsExpand c ps ((ps.flatMap (fixedSlots ctx)).map fun s => (s.type, s.optional))
        (ps.flatMap (restCandidates ctx))
  | [] => .nil
  | p :: ps => by
    simp only [List.flatMap_cons, List.map_append]
    exact .cons (paramFixed_of_checker A Ac p) (paramRest_of_checker A Ac p) (paramsExpand_of_checker A Ac ps)

theorem paramFixed_det {p f₁ f₂} (h₁ : ParamFixed c p f₁) (h₂ : ParamFixed c p f₂) : f₁ = f₂ := by
  unfold ParamFixed at h₁ h₂
  cases hp : p.rest
  · simp only [hp, ↓reduceIte] at h₁ h₂; exact h₁.trans h₂.symm
  · simp only [hp, reduceCtorEq, ↓reduceIte] at h₁ h₂
    rcases h₁ with ⟨e1, ro1, hr1, rfl⟩ | ⟨hn1, rfl⟩ <;> rcases h₂ with ⟨e2, ro2, hr2, rfl⟩ | ⟨hn2, rfl⟩
    · have := resolvesTo_det hr1 hr2; cases this; rfl
    · exact (hn2 e1 ro1 hr1).elim
    · exact (hn1 e2 ro2 hr2).elim
    · rfl

theorem paramRest_det {p r₁ r₂} (h₁ : ParamRest c p r₁) (h₂ : ParamRest c p r₂) : r₁ = r₂ := by
  unfold ParamRest at h₁ h₂
  cases hp : p.rest
  · simp only [hp, ↓reduceIte] at h₁ h₂; exact h₁.trans h₂.symm
  · simp only [hp, reduceCtorEq, ↓reduceIte] at h₁ h₂
    rcases h₁ with ⟨e1, ro1, hr1, rfl⟩ | ⟨e1, ro1, hr1, rfl⟩ | ⟨ha1, ht1, rfl⟩ <;>
    rcases h₂ with ⟨e2, ro2, hr2, rfl⟩ | ⟨e2, ro2, hr2, rfl⟩ | ⟨ha2, ht2, rfl⟩
    · have := resolvesTo_det hr1 hr2; cases this; rfl
    · have := resolvesTo_det hr1 hr2; cases this
    · exact (ha2 e1 ro1 hr1).elim
    · have := resolvesTo_det hr1 hr2; cases this
    · have := resolvesTo_det hr1 hr2; cases this; rfl
    · exact (ht2 e1 ro1 hr1).elim
    · exact (ha1 e2 ro2 hr2).elim
    · exact (ht1 e2 ro2 hr2).elim
    · rfl

theorem paramsExpand_det {ps f₁ r₁ f₂ r₂} (h₁ : ParamsExpand c ps f₁ r₁) (h₂ : ParamsExpand c ps f₂ r₂) :
    f₁ = f₂ ∧ r₁ = r₂ := by
  induction h₁ generalizing f₂ r₂ with
  | nil => cases h₂; exact ⟨rfl, rfl⟩
  | cons hf hr _ ih =>
    cases h₂ with
    | cons hf' hr' hps' =>
      obtain ⟨ef, er⟩ := ih hps'
      rw [paramFixed_det hf hf', paramRest_det hr hr', ef, er]
      exact ⟨rfl, rfl⟩

def SupSlotFits (D : TypeId → Word → Prop) (supRest : Option TypeId) (supP : Option ParamSlot) (w : Word) : Prop :=
  match supP with
  | some p => ParamSlotFits D (p.type, p.optional) w
  | none => match supRest with
    | some restElem => D restElem w ∨ (decode w matches .undefined)
    | none => True

theorem argumentFits_sem (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v) {src dst srcOpt dstOpt}
    (h : argumentFits ctx r src dst srcOpt dstOpt = true) {v : Word} (hp : Proper v)
    (hsrc : Argument c (DenotesK j c) src v ∨ (srcOpt = true ∧ (decode v matches .undefined))) :
    Argument c (DenotesK j c) dst v ∨ (dstOpt = true ∧ (decode v matches .undefined)) := by
  unfold argumentFits at h
  simp only [Bool.or_eq_true, Bool.and_eq_true, Bool.not_eq_true'] at h
  rcases h with (hv | hu) | ⟨hnv, hchk⟩
  · unfold isVoid at hv
    cases he : entryOf ctx dst with
    | none => simp [he] at hv
    | some e =>
      simp only [he] at hv
      cases e <;> simp at hv
      exact .inl (.inl (resolvesTo_of_entryOf A Ac he))
  · exact .inl (.inr (isUnknown_denotesK A hu hp))
  · refine (checkSubtypeWithUndef_sem A hr _ src dst srcOpt dstOpt hchk v hp ?_).imp_left .inr
    rcases hsrc with (hvoid | hd) | hundef
    · exfalso
      have he := entryOf_of_resolvesTo A Ac hvoid
      simp [isVoid, he] at hnv
    · exact .inl hd
    · exact .inr hundef

theorem slotCompatible_at (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v)
    {supRest : Option TypeId} {subP : ParamSlot} {supP : Option ParamSlot}
    (h : slotCompatible ctx r supRest subP supP = true) {w : Word} (hp : Proper w)
    (hsup : SupSlotFits (Argument c (DenotesK j c)) supRest supP w) :
    ParamSlotFits (Argument c (DenotesK j c)) (subP.type, subP.optional) w := by
  refine ⟨hp, ?_⟩
  unfold slotCompatible at h
  unfold SupSlotFits at hsup
  cases supP with
  | some p =>
    simp only [Bool.and_eq_true, Bool.or_eq_true] at h
    exact argumentFits_sem A Ac hr h.2 hp hsup.2
  | none =>
    cases supRest with
    | some restElem =>
      simp only [Bool.and_eq_true, Bool.or_eq_true] at h
      rcases hsup with hrest | hundef
      · exact argumentFits_sem A Ac hr h.2 hp (.inl hrest)
      · rcases h.1 with hopt | hadm
        · exact .inr ⟨hopt, hundef⟩
        · rw [decode_undefined_eq hundef]
          exact .inl (.inr (admitsUndefined_sem A _ _ subP.type j hadm))
    | none =>
      exact .inl (.inr (isUnknown_denotesK A h hp))

theorem fixedParamsCompatible_get {supRest : Option TypeId} {r : Rel} :
    ∀ (subFixed supFixed : List ParamSlot), fixedParamsCompatible ctx r supRest subFixed supFixed = true →
      ∀ i (hi : i < subFixed.length), slotCompatible ctx r supRest subFixed[i] supFixed[i]? = true
  | [], _, _, i, hi => by simp at hi
  | subP :: subTail, supFixed, h, i, hi => by
    unfold fixedParamsCompatible at h
    simp only [Bool.and_eq_true] at h
    cases i with
    | zero =>
      cases supFixed <;> simpa using h.1
    | succ i' =>
      have := fixedParamsCompatible_get subTail supFixed.tail h.2 i' (by simpa using hi)
      cases supFixed with
      | nil => simpa using this
      | cons _ supTail => simpa using this

private theorem getD_lt {α} {xs : List α} {i : Nat} {d : α} (h : i < xs.length) : xs.getD i d = xs[i] := by
  simp [List.getD, List.getElem?_eq_getElem h]

private theorem getD_ge {α} {xs : List α} {i : Nat} {d : α} (h : xs.length ≤ i) : xs.getD i d = d := by
  simp [List.getD, List.getElem?_eq_none h]

theorem typeParamsCompatible_semK (A : Agree c ctx) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v) :
    ∀ subTps supTps, subTps.length = supTps.length → typeParamsCompatible ctx r subTps supTps = true →
      TypeParamsFit (DenotesK j c) supTps → TypeParamsFit (DenotesK j c) subTps
  | [], [], _, _, _ => fun _ hm => by cases hm
  | [], _ :: _, hlen, _, _ => by simp at hlen
  | _ :: _, [], hlen, _, _ => by simp at hlen
  | subTp :: subRest, supTp :: supRest, hlen, h, hsup => by
    unfold typeParamsCompatible at h
    simp only [Bool.and_eq_true] at h
    intro tp htp hcz v hv
    rcases List.mem_cons.mp htp with rfl | htp
    · have h1 := h.1
      unfold typeParamCompatible at h1
      split at h1
      · cases h1
      · split at h1
        · next hz => exact absurd (by simpa using hz) hcz
        · split at h1
          · exact isUnknown_denotesK A h1 (denotesK_proper hv)
          · next hsupz =>
            simp only [Bool.and_eq_true, beq_iff_eq] at h1
            have hsupc : supTp.constraint ≠ 0 := by simpa using hsupz
            have := hsup supTp List.mem_cons_self hsupc v (h1.1 ▸ hv)
            exact hr _ _ h1.2 v this
    · exact typeParamsCompatible_semK A hr subRest supRest (by simpa using hlen) h.2
        (fun t ht => hsup t (List.mem_cons_of_mem _ ht)) tp htp hcz v hv

theorem checkThisTypeSubtype_semK (A : Agree c ctx) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v) {subThis supThis th}
    (h : checkThisTypeSubtype ctx r subThis supThis = true) (hsup : ThisFits (DenotesK j c) supThis th) :
    ThisFits (DenotesK j c) subThis th := by
  refine ⟨hsup.1, ?_⟩
  unfold checkThisTypeSubtype at h
  split at h
  · next h0 => left; simpa using h0
  · split at h
    · unfold thisFitsBare at h
      simp only [Bool.or_eq_true, beq_iff_eq] at h
      rcases h with h0 | hunk
      · exact .inl h0
      · exact .inr (isUnknown_denotesK A hunk hsup.1)
    · next hne =>
      have hne' : supThis ≠ 0 := by simpa using hne
      exact .inr (hr supThis subThis h th (hsup.2.resolve_left hne'))

theorem argsFit_of_checkFuncSig (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v) {subSig supSig args}
    (h : checkFuncSigSubtype ctx r subSig supSig = true) (hsup : ArgsFit c (DenotesK j c) supSig.params args) :
    ArgsFit c (DenotesK j c) subSig.params args := by
  obtain ⟨supF, supRs, hsupExp, hsupMatch⟩ := hsup
  have hsupChk := paramsExpand_of_checker A Ac supSig.params
  obtain ⟨rfl, rfl⟩ := paramsExpand_det hsupExp hsupChk
  have hsubChk := paramsExpand_of_checker A Ac subSig.params
  refine ⟨_, _, hsubChk, ?_⟩
  unfold checkFuncSigSubtype at h
  simp only [Bool.and_eq_true] at h
  obtain ⟨⟨⟨⟨⟨_, _⟩, _⟩, _⟩, hfixed⟩, hrest⟩ := h
  refine ⟨hsupMatch.1, ?_, ?_⟩
  · intro i hi
    have hi' : i < (subSig.params.flatMap (fixedSlots ctx)).length := by simpa using hi
    have hslot := fixedParamsCompatible_get _ _ hfixed i hi'
    have hw_proper : Proper (args.getD i VAL_UNDEFINED) := by
      by_cases ha : i < args.length
      · rw [getD_lt ha]; exact hsupMatch.1 args[i] (List.getElem_mem ha)
      · rw [getD_ge (Nat.le_of_not_lt ha)]; exact proper_undefined
    simp only [List.getElem_map]
    have hsupJ : SupSlotFits (Argument c (DenotesK j c)) (restElemOf ctx supSig.params)
        (supSig.params.flatMap (fixedSlots ctx))[i]? (args.getD i VAL_UNDEFINED) := by
      unfold SupSlotFits
      by_cases hsi : i < (supSig.params.flatMap (fixedSlots ctx)).length
      · simp only [List.getElem?_eq_getElem hsi]
        have hf := hsupMatch.2.1 i (by simpa using hsi)
        simpa using hf
      · simp only [List.getElem?_eq_none (Nat.le_of_not_lt hsi)]
        cases hsr : restElemOf ctx supSig.params with
        | none => trivial
        | some restElem =>
          by_cases ha : i < args.length
          · rw [getD_lt ha]
            exact .inl (hsupMatch.2.2 restElem (by simpa [restElemOf] using hsr) i ha (by simpa using Nat.le_of_not_lt hsi))
          · rw [getD_ge (Nat.le_of_not_lt ha)]
            exact .inr decode_specials.2.1
    exact slotCompatible_at A Ac hr hslot hw_proper hsupJ
  · intro subR hsubR i hi hge
    have hsubR' : restElemOf ctx subSig.params = some subR := by simpa [restElemOf] using hsubR
    rw [hsubR'] at hrest
    simp only [Bool.and_eq_true, List.all_eq_true] at hrest
    have hge' : (subSig.params.flatMap (fixedSlots ctx)).length ≤ i := by simpa using hge
    by_cases hsi : i < (supSig.params.flatMap (fixedSlots ctx)).length
    · have hf := hsupMatch.2.1 i (by simpa using hsi)
      rw [getD_lt hi] at hf
      simp only [List.getElem_map] at hf
      have hmem : (supSig.params.flatMap (fixedSlots ctx))[i] ∈
          (supSig.params.flatMap (fixedSlots ctx)).drop (subSig.params.flatMap (fixedSlots ctx)).length := by
        have hlt : i - (subSig.params.flatMap (fixedSlots ctx)).length <
            ((supSig.params.flatMap (fixedSlots ctx)).drop (subSig.params.flatMap (fixedSlots ctx)).length).length := by
          simp only [List.length_drop]; omega
        have heq : ((supSig.params.flatMap (fixedSlots ctx)).drop
            (subSig.params.flatMap (fixedSlots ctx)).length)[i - (subSig.params.flatMap (fixedSlots ctx)).length] =
            (supSig.params.flatMap (fixedSlots ctx))[i] := by
          simp only [List.getElem_drop, Nat.add_sub_of_le hge']
        rw [← heq]
        exact List.getElem_mem hlt
      have hchk := hrest.1 _ hmem
      exact (argumentFits_sem A Ac hr hchk hf.1 hf.2).resolve_right (by simp)
    · cases hsr : restElemOf ctx supSig.params with
      | some supR =>
        rw [hsr] at hrest
        exact (argumentFits_sem A Ac hr hrest.2 (hsupMatch.1 args[i] (List.getElem_mem hi)) (.inl
          (hsupMatch.2.2 supR (by simpa [restElemOf] using hsr) i hi (by simpa using Nat.le_of_not_lt hsi)))).resolve_right (by simp)
      | none =>
        rw [hsr] at hrest
        exact .inr (isUnknown_denotesK A hrest.2 (hsupMatch.1 args[i] (List.getElem_mem hi)))

theorem returnFits_of_checkFuncSig (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v) {subRet supRet res}
    (h : (isVoid ctx supRet || isUnknown ctx supRet || (!isVoid ctx subRet && r subRet supRet)) = true)
    (hsub : ReturnFits c (DenotesK j c) subRet res) : ReturnFits c (DenotesK j c) supRet res := by
  refine ⟨hsub.1, ?_⟩
  simp only [Bool.or_eq_true, Bool.and_eq_true, Bool.not_eq_true'] at h
  rcases h with (hv | hu) | ⟨hnv, hrec⟩
  · unfold isVoid at hv
    cases he : entryOf ctx supRet with
    | none => simp [he] at hv
    | some e =>
      simp only [he] at hv
      cases e <;> simp at hv
      exact .inl (resolvesTo_of_entryOf A Ac he)
  · exact .inr (isUnknown_denotesK A hu hsub.1)
  · rcases hsub.2 with hvoid | hd
    · exfalso
      have he := entryOf_of_resolvesTo A Ac hvoid
      simp [isVoid, he] at hnv
    · exact .inr (hr subRet supRet hrec res hd)

theorem checkFuncSigSubtype_call (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v) {w subSig supSig}
    (h : checkFuncSigSubtype ctx r subSig supSig = true)
    (hsub : CallSigHolds c (DenotesK j c) w subSig) : CallSigHolds c (DenotesK j c) w supSig := by
  intro htps th args res hcall hth hargs
  have h' := h
  unfold checkFuncSigSubtype at h'
  simp only [Bool.and_eq_true, beq_iff_eq] at h'
  have hth' := checkThisTypeSubtype_semK A hr h'.1.1.1.1.1 hth
  have htps' := typeParamsCompatible_semK A hr _ _ h'.1.1.1.1.2 h'.1.1.1.2 htps
  have hargs' := argsFit_of_checkFuncSig A Ac hr h hargs
  exact returnFits_of_checkFuncSig A Ac hr h'.1.1.2 (hsub htps' th args res hcall hth' hargs')

theorem checkFuncSigSubtype_ctor (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v) {w subSig supSig}
    (h : checkFuncSigSubtype ctx r subSig supSig = true)
    (hsub : CtorSigHolds c (DenotesK j c) w subSig) : CtorSigHolds c (DenotesK j c) w supSig := by
  intro htps args res hctor hargs
  have h' := h
  unfold checkFuncSigSubtype at h'
  simp only [Bool.and_eq_true, beq_iff_eq] at h'
  have htps' := typeParamsCompatible_semK A hr _ _ h'.1.1.1.1.2 h'.1.1.1.2 htps
  have hargs' := argsFit_of_checkFuncSig A Ac hr h hargs
  exact returnFits_of_checkFuncSig A Ac hr h'.1.1.2 (hsub htps' args res hctor hargs')

theorem signaturesCover_call (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v) {w subSigs supSigs}
    (h : signaturesCover ctx r subSigs supSigs = true)
    (hsub : ∀ sig ∈ subSigs, CallSigHolds c (DenotesK j c) w sig) :
    ∀ sig ∈ supSigs, CallSigHolds c (DenotesK j c) w sig := by
  intro supSig hsup
  unfold signaturesCover at h
  obtain ⟨subSig, hsubMem, hfit⟩ := List.any_eq_true.mp (List.all_eq_true.mp h supSig hsup)
  exact checkFuncSigSubtype_call A Ac hr hfit (hsub subSig hsubMem)

theorem signaturesCover_ctor (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {j : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v) {w subSigs supSigs}
    (h : signaturesCover ctx r subSigs supSigs = true)
    (hsub : ∀ sig ∈ subSigs, CtorSigHolds c (DenotesK j c) w sig) :
    ∀ sig ∈ supSigs, CtorSigHolds c (DenotesK j c) w sig := by
  intro supSig hsup
  unfold signaturesCover at h
  obtain ⟨subSig, hsubMem, hfit⟩ := List.any_eq_true.mp (List.all_eq_true.mp h supSig hsup)
  exact checkFuncSigSubtype_ctor A Ac hr hfit (hsub subSig hsubMem)

theorem signaturesCover_nonempty {r : Rel} {subSigs supSigs : List FuncSig}
    (h : signaturesCover ctx r subSigs supSigs = true) (hne : supSigs ≠ []) : subSigs ≠ [] := by
  cases supSigs with
  | nil => exact (hne rfl).elim
  | cons s ss =>
    unfold signaturesCover at h
    have ⟨subSig, hmem, _⟩ := List.any_eq_true.mp (List.all_eq_true.mp h s List.mem_cons_self)
    intro he; subst he; cases hmem

/-! ## Structural object rows (`checkObjectSubtype`) -/

theorem memberProp_eq_of_matches {w : Word} {dst src : ObjectMember} (h : memberMatches dst src = true) :
    c.memberProp w src = c.memberProp w dst := by
  unfold memberMatches at h
  unfold Ctx.memberProp
  split at h
  · next hsym =>
    have hsym' : dst.sym ≠ 0 := by simpa using hsym
    have heq : src.sym = dst.sym := by simpa using h
    simp [hsym', heq]
  · next hsym =>
    have hsym' : dst.sym = 0 := by simpa using hsym
    simp only [Bool.and_eq_true, beq_iff_eq] at h
    simp [hsym', h.1, h.2]

theorem prop_mem_ownProps {w : Word} {name : String} {v : Word} (h : c.prop w name = some v) :
    ∃ p ∈ c.ownProps w, p.2 = v := by
  unfold Ctx.prop at h
  cases hf : (c.ownProps w).find? (·.1 == name) with
  | none => simp [hf] at h
  | some p =>
    simp only [hf, Option.map_some, Option.some.injEq] at h
    exact ⟨p, List.mem_of_find?_eq_some hf, h⟩

theorem memberCovers_semK (A : Agree c ctx) {k : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK k c p v → DenotesK k c q v)
    {subMembers : List ObjectMember} {subSi : Option IndexSig} {dst : ObjectMember} {w : Word}
    (hmem : ∀ m ∈ subMembers, match c.memberProp w m with
      | some v => DenotesK k c m.type v ∨ (m.flags &&& 1 ≠ 0 ∧ (decode v matches .undefined))
      | none => m.flags &&& 1 ≠ 0)
    (hsi : ∀ i, subSi = some i → ∀ p ∈ c.ownProps w, DenotesK k c i.valueType p.2)
    (h : memberCovers ctx r subMembers subSi dst = true) :
    match c.memberProp w dst with
    | some v => DenotesK k c dst.type v ∨ (dst.flags &&& 1 ≠ 0 ∧ (decode v matches .undefined))
    | none => dst.flags &&& 1 ≠ 0 := by
  unfold memberCovers at h
  cases hf : findObjectMember subMembers dst with
  | some src =>
    simp only [hf] at h
    have hsrcMem : src ∈ subMembers := List.mem_of_find?_eq_some hf
    have hsrcMatch : memberMatches dst src = true := List.find?_some hf
    have hprop := hmem src hsrcMem
    rw [memberProp_eq_of_matches hsrcMatch] at hprop
    have hoptImp : (src.flags &&& MEM_OPTIONAL != 0) = true → (dst.flags &&& MEM_OPTIONAL != 0) = true := by
      intro hs
      by_cases hd : (dst.flags &&& MEM_OPTIONAL != 0) = true
      · exact hd
      · simp [hd, hs] at h
    have hchk : checkSubtypeWithUndef SUBTYPE_FUEL ctx r src.type dst.type
        (src.flags &&& MEM_OPTIONAL != 0) (dst.flags &&& MEM_OPTIONAL != 0) = true := by
      split at h
      · cases h
      · split at h
        · exact h
        · simp only [Bool.and_eq_true] at h; exact h.1.2
    cases hmp : c.memberProp w dst with
    | none =>
      rw [hmp] at hprop
      have hs : (src.flags &&& MEM_OPTIONAL != 0) = true := by simpa [MEM_OPTIONAL] using hprop
      simpa [MEM_OPTIONAL] using hoptImp hs
    | some v =>
      rw [hmp] at hprop
      have hp : Proper v := by
        rcases hprop with hd | ⟨-, hu⟩
        · exact denotesK_proper hd
        · rw [decode_undefined_eq hu]; exact proper_undefined
      have hprop' : DenotesK k c src.type v ∨
          ((src.flags &&& MEM_OPTIONAL != 0) = true ∧ (decode v matches .undefined)) :=
        hprop.imp_right fun ⟨h1, h2⟩ => ⟨by simpa [MEM_OPTIONAL] using h1, h2⟩
      have hres := checkSubtypeWithUndef_sem A hr _ src.type dst.type _ _ hchk v hp hprop'
      exact hres.imp_right fun ⟨h1, h2⟩ => ⟨by simpa [MEM_OPTIONAL] using h1, h2⟩
  | none =>
    simp only [hf] at h
    split at h
    · cases h
    · next hcond =>
      simp only [Bool.or_eq_true, Bool.not_eq_true', bne_iff_ne, ne_eq, not_or, Decidable.not_not, MEM_OPTIONAL] at hcond
      obtain ⟨hdopt, hdsym⟩ := hcond
      have hdopt' : dst.flags &&& 1 ≠ 0 := by
        intro hz; exact hdopt (by simp [hz])
      cases hsub : subSi with
      | none => simp [hsub] at h
      | some idx =>
        simp only [hsub, Bool.and_eq_true] at h
        have hchk := h.1.2
        unfold Ctx.memberProp
        rw [if_pos hdsym]
        cases hp : c.prop w dst.name with
        | none => exact hdopt'
        | some v =>
          obtain ⟨p, hpMem, hpVal⟩ := prop_mem_ownProps hp
          have hdv : DenotesK k c idx.valueType v := hpVal ▸ hsi idx hsub p hpMem
          have hres := checkSubtypeWithUndef_sem A hr _ idx.valueType dst.type false true hchk v (denotesK_proper hdv) (.inl hdv)
          exact hres.imp_right fun ⟨_, hu⟩ => ⟨hdopt', hu⟩

theorem checkObjectSubtype_semK (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {k : Nat} {r : Rel}
    (hprev : ∀ j, j ≤ k → ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v)
    {ms cs ks si ni fl ms' cs' ks' si' ni' fl' w} {R P : TypeId → Word → Prop}
    (hflags : (!cs.isEmpty || !ks.isEmpty ||
      (fl &&& OBJ_FLAG_NONNULLISH_TOP == 0 &&
        (primitiveAdmits (.object ms cs ks si ni fl) &&& primitiveAdmits (.object ms' cs' ks' si' ni' fl') ==
          primitiveAdmits (.object ms cs ks si ni fl)))) = true)
    (h : checkObjectSubtype ctx r ms cs ks si ni ms' cs' ks' si' ni' = true)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) R w (.object ms cs ks si ni fl)) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w (.object ms' cs' ks' si' ni' fl') := by
  unfold checkObjectSubtype at h
  simp only [Bool.and_eq_true] at h
  obtain ⟨⟨⟨⟨hcalls, hctors⟩, hsi⟩, hni⟩, hmem⟩ := h
  rcases hs with ⟨hc, hk, hfl, -⟩ | ⟨hc, hk, hadm⟩ | ⟨hobj, hsubMem, hsubCalls, hsubCtors, hsubSi, hsubNi⟩
  · simp only [hc, hk, List.isEmpty_nil, Bool.not_true, Bool.false_or, Bool.and_eq_true, beq_iff_eq,
      OBJ_FLAG_NONNULLISH_TOP] at hflags
    exact (hfl hflags.1).elim
  · simp only [hc, hk, List.isEmpty_nil, Bool.not_true, Bool.false_or, Bool.and_eq_true, beq_iff_eq] at hflags
    by_cases hcs' : cs' = []
    · by_cases hks' : ks' = []
      · refine .inr (.inl ⟨hcs', hks', ?_⟩)
        have hm := hflags.2
        rw [A.admitsRow, A.admitsRow] at hm
        exact A.admitsMono _ _ w hm hadm
      · exact absurd hk (signaturesCover_nonempty hctors hks')
    · exact absurd hc (signaturesCover_nonempty hcalls hcs')
  · refine .inr (.inr ⟨hobj, ?_, ?_, ?_, ?_, ?_⟩)
    · intro dst hdst
      exact memberCovers_semK A (hprev k (Nat.le_refl k)) hsubMem hsubSi (List.all_eq_true.mp hmem dst hdst)
    · by_cases hcs' : cs' = []
      · exact .inl hcs'
      · have hcs := signaturesCover_nonempty hcalls hcs'
        obtain ⟨hclo, hsig⟩ := hsubCalls.resolve_left hcs
        refine .inr ⟨hclo, fun j hj => signaturesCover_call A Ac (hprev j hj) hcalls (hsig j hj)⟩
    · by_cases hks' : ks' = []
      · exact .inl hks'
      · have hks := signaturesCover_nonempty hctors hks'
        obtain ⟨hclo, hsig⟩ := hsubCtors.resolve_left hks
        refine .inr ⟨hclo, fun j hj => signaturesCover_ctor A Ac (hprev j hj) hctors (hsig j hj)⟩
    · intro idx hidx p hp
      rw [hidx] at hsi
      cases hsiSub : si with
      | none => simp [indexCovers, hsiSub] at hsi
      | some subIdx =>
        simp only [indexCovers, hsiSub] at hsi
        have hrec : r subIdx.valueType idx.valueType = true := by
          split at hsi
          · simp only [Bool.and_eq_true] at hsi; exact hsi.1.2
          · exact hsi
        exact hprev k (Nat.le_refl k) _ _ hrec p.2 (hsubSi subIdx hsiSub p hp)
    · intro idx hidx x hx
      rw [hidx] at hni
      cases hniSub : ni with
      | none => simp [indexCovers, hniSub] at hni
      | some subIdx =>
        simp only [indexCovers, hniSub] at hni
        have hrec : r subIdx.valueType idx.valueType = true := by
          split at hni
          · simp only [Bool.and_eq_true] at hni; exact hni.1.2
          · exact hni
        obtain ⟨v, hv, hdv⟩ := hsubNi subIdx hniSub x hx
        exact ⟨v, hv, hprev k (Nat.le_refl k) _ _ hrec v hdv⟩

/-! ## Tuples (`checkTupleSubtype` and `tuple <: array`) -/

theorem tuple_array_semK (A : Agree c ctx) {k : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK k c p v → DenotesK k c q v) {supElem : TypeId} :
    ∀ els xs, Slots (DenotesK k c) els xs →
      els.all (fun el => checkSubtypeWithUndef SUBTYPE_FUEL ctx r el.type supElem (el.kind == TUP_OPT) false) = true →
      ∀ x ∈ xs, ∃ v, x = some v ∧ DenotesK k c supElem v
  | [], xs, hs, _, x, hx => by unfold Slots at hs; subst hs; cases hx
  | e :: es, xs, hs, hall, x, hx => by
    simp only [List.all_cons, Bool.and_eq_true] at hall
    unfold Slots at hs
    split at hs
    · next hk =>
      obtain ⟨v, hv, hdv⟩ := hs x hx
      have hne : (e.kind == TUP_OPT) = false := by simp [hk, TUP_OPT]
      rw [hne] at hall
      have hres := checkSubtypeWithUndef_sem A hr _ e.type supElem false false hall.1 v (denotesK_proper hdv) (.inl hdv)
      exact ⟨v, hv, hres.resolve_right (by simp)⟩
    · cases xs with
      | nil => cases hx
      | cons y ys =>
        rcases List.mem_cons.mp hx with rfl | hmem
        · obtain ⟨v, hv, hdv⟩ := hs.1
          have hp : Proper v := by
            rcases hdv with hd | ⟨-, hu⟩
            · exact denotesK_proper hd
            · rw [decode_undefined_eq hu]; exact proper_undefined
          have hdv' : DenotesK k c e.type v ∨ ((e.kind == TUP_OPT) = true ∧ (decode v matches .undefined)) :=
            hdv.imp_right fun ⟨h1, h2⟩ => ⟨by simpa [TUP_OPT] using h1, h2⟩
          have hres := checkSubtypeWithUndef_sem A hr _ e.type supElem _ false hall.1 v hp hdv'
          exact ⟨v, hv, hres.resolve_right (by simp)⟩
        · exact tuple_array_semK A hr es ys hs.2 hall.2 x hmem

private theorem tupleSlotsInvariant_semK {k : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK k c p v → DenotesK k c q v) :
    ∀ subElems supElems xs, subElems.length = supElems.length →
      tupleSlotsInvariant r subElems supElems = true →
      Slots (DenotesK k c) subElems xs → Slots (DenotesK k c) supElems xs
  | [], [], xs, _, _, hs => hs
  | [], _ :: _, _, hlen, _, _ => by simp at hlen
  | _ :: _, [], _, hlen, _, _ => by simp at hlen
  | se :: sRest, te :: tRest, xs, hlen, h, hs => by
    unfold tupleSlotsInvariant at h
    simp only [Bool.and_eq_true, beq_iff_eq] at h
    obtain ⟨⟨⟨hkind, hsub⟩, _⟩, htail⟩ := h
    unfold Slots at hs ⊢
    rw [← hkind]
    split
    · next hk =>
      rw [if_pos hk] at hs
      intro x hx
      obtain ⟨v, hv, hdv⟩ := hs x hx
      exact ⟨v, hv, hr se.type te.type hsub v hdv⟩
    · next hk =>
      rw [if_neg hk] at hs
      cases xs with
      | nil =>
        refine ⟨hs.1, fun f hf => ?_⟩
        -- Every element of tRest has the same kind as the corresponding element of sRest.
        have kindMatch : ∀ (as bs : List TupleElem), as.length = bs.length →
            tupleSlotsInvariant r as bs = true → ∀ b ∈ bs, ∃ a ∈ as, a.kind = b.kind := by
          intro as
          induction as with
          | nil => intro bs hl _ b hb; cases bs <;> simp at hl hb
          | cons a as ih =>
            intro bs hl hi b hb
            cases bs with
            | nil => simp at hl
            | cons b' bs =>
              unfold tupleSlotsInvariant at hi
              simp only [Bool.and_eq_true, beq_iff_eq] at hi
              rcases List.mem_cons.mp hb with rfl | hb
              · exact ⟨a, List.mem_cons_self, hi.1.1.1⟩
              · obtain ⟨a', ha', heq⟩ := ih bs (by simpa using hl) hi.2 b hb
                exact ⟨a', List.mem_cons_of_mem _ ha', heq⟩
        obtain ⟨a, ha, heq⟩ := kindMatch sRest tRest (by simpa using hlen) htail f hf
        rw [← heq]; exact hs.2 a ha
      | cons x xs =>
        obtain ⟨⟨v, hv, hdv⟩, hrest⟩ := hs
        exact ⟨⟨v, hv, hdv.imp_left (hr se.type te.type hsub v)⟩,
          tupleSlotsInvariant_semK hr sRest tRest xs (by simpa using hlen) htail hrest⟩

private theorem tupleSplit (els : List TupleElem)
    (hwf : ∀ i (hi : i + 1 < els.length), els[i].kind ≠ 3) :
    (∀ e ∈ tupleFixed els, e.kind ≠ 3) ∧
    match tupleRest els with
    | none => els = tupleFixed els
    | some r => ∃ el, el.kind = 3 ∧ el.type = r ∧ els = tupleFixed els ++ [el] := by
  cases h : els.reverse with
  | nil =>
    have : els = [] := List.reverse_eq_nil_iff.mp h
    subst this; simp [tupleRest, tupleFixed]
  | cons last revInit =>
    have hels : els = revInit.reverse ++ [last] := by
      have := congrArg List.reverse h
      simpa using this
    have hlast : els.getLast? = some last := by rw [hels]; simp
    have hdrop : els.dropLast = revInit.reverse := by rw [hels]; simp
    have hnoRest : ∀ e ∈ revInit.reverse, e.kind ≠ 3 := by
      intro e he
      obtain ⟨i, hi, rfl⟩ := List.mem_iff_getElem.mp he
      have hlt : i + 1 < els.length := by
        rw [hels]; simp only [List.length_append, List.length_singleton]; omega
      have hget : els[i] = revInit.reverse[i] := by simp only [hels, List.getElem_append_left hi]
      rw [← hget]; exact hwf i hlt
    unfold tupleFixed tupleRest
    simp only [hlast]
    by_cases hk : last.kind = 3
    · simp only [hk, TUP_REST, beq_self_eq_true, ↓reduceIte, Option.isSome_some, hdrop]
      exact ⟨hnoRest, ⟨last, hk, rfl, hels⟩⟩
    · have hk' : (last.kind == TUP_REST) = false := by simpa [TUP_REST] using hk
      simp only [hk', Bool.false_eq_true, ↓reduceIte, Option.isSome_none]
      refine ⟨fun e he => ?_, trivial⟩
      rw [hels] at he
      rcases List.mem_append.mp he with h1 | h2
      · exact hnoRest e h1
      · simp at h2; subst h2; exact hk

private theorem slots_append_rest {R : TypeId → Word → Prop} :
    ∀ (fixed : List TupleElem) (rest : Option TypeId) (xs : List (Option Word)),
      (∀ e ∈ fixed, e.kind ≠ 3) →
      (Slots R (fixed ++ match rest with | some r => [⟨3, r⟩] | none => []) xs ↔
        (match rest with | none => xs.length ≤ fixed.length | some _ => True) ∧
        (∀ i (hi : i < fixed.length),
          if hx : i < xs.length then
            ∃ v, xs[i] = some v ∧ (R fixed[i].type v ∨ (fixed[i].kind = 2 ∧ (decode v matches .undefined)))
          else fixed[i].kind = 2) ∧
        (∀ r, rest = some r → ∀ i (hi : i < xs.length), fixed.length ≤ i → ∃ v, xs[i] = some v ∧ R r v))
  | [], rest, xs, _ => by
    cases rest with
    | none =>
      constructor
      · intro h
        simp only [List.nil_append, Slots] at h
        subst h
        exact ⟨Nat.le_refl 0, fun _ hi => by simp at hi, fun _ hc => nomatch hc⟩
      · rintro ⟨hlen, -, -⟩
        simp only [List.nil_append, Slots]
        exact List.eq_nil_of_length_eq_zero (Nat.eq_zero_of_le_zero hlen)
    | some r =>
      simp only [List.nil_append, Slots, ↓reduceIte, List.length_nil, Option.some.injEq, forall_eq', Nat.zero_le,
        forall_const, true_and]
      constructor
      · intro h
        exact ⟨fun _ hi => by simp at hi, fun i hi => h xs[i] (List.getElem_mem hi)⟩
      · rintro ⟨-, h⟩ x hx
        obtain ⟨i, hi, rfl⟩ := List.mem_iff_getElem.mp hx
        exact h i hi
  | e :: es, rest, xs, hnr => by
    have he : e.kind ≠ 3 := hnr e List.mem_cons_self
    have hes : ∀ f ∈ es, f.kind ≠ 3 := fun f hf => hnr f (List.mem_cons_of_mem _ hf)
    simp only [List.cons_append]
    unfold Slots
    rw [if_neg he]
    cases xs with
    | nil =>
      constructor
      · rintro ⟨hk2, hall⟩
        refine ⟨by cases rest <;> simp, ?_, fun _ _ _ hi => by simp at hi⟩
        intro i hi
        simp only [List.length_nil, Nat.not_lt_zero, ↓reduceDIte]
        cases i with
        | zero => exact hk2
        | succ i' =>
          have hi' : i' < es.length := by simpa using hi
          rcases hall es[i'] (List.mem_append_left _ (List.getElem_mem hi')) with h2 | h3
          · exact h2
          · exact absurd h3 (hes _ (List.getElem_mem hi'))
      · rintro ⟨_, hfix, _⟩
        refine ⟨by simpa using hfix 0 (by simp), fun f hf => ?_⟩
        rcases List.mem_append.mp hf with hf | hf
        · obtain ⟨i, hi, rfl⟩ := List.mem_iff_getElem.mp hf
          left; simpa using hfix (i + 1) (by simp [hi])
        · cases rest with
          | none => cases hf
          | some r => simp at hf; subst hf; right; rfl
    | cons x xs =>
      simp only []
      rw [slots_append_rest es rest xs hes]
      constructor
      · rintro ⟨hx, hlen, hfix, hrest⟩
        refine ⟨by cases rest <;> simp [hlen], ?_, ?_⟩
        · intro i hi
          cases i with
          | zero => simpa using hx
          | succ i' => simpa using hfix i' (by simpa using hi)
        · intro r hr i hi hge
          cases i with
          | zero => simp at hge
          | succ i' => simpa using hrest r hr i' (by simpa using hi) (by simpa using hge)
      · rintro ⟨hlen, hfix, hrest⟩
        refine ⟨by simpa using hfix 0 (by simp), by cases rest <;> simp at hlen ⊢; exact hlen, ?_, ?_⟩
        · intro i hi; simpa using hfix (i + 1) (by simp [hi])
        · intro r hr i hi hge; simpa using hrest r hr (i + 1) (by simpa using Nat.succ_lt_succ hi) (by simpa using hge)

private theorem tupleFixedCovers_get {subRest : Option TypeId} {r : Rel} :
    ∀ (subFixed supFixed : List TupleElem), tupleFixedCovers ctx r subRest subFixed supFixed = true →
      ∀ i (hi : i < supFixed.length), readonlySlotCovers ctx r subRest subFixed[i]? supFixed[i] = true
  | _, [], _, i, hi => by simp at hi
  | subFixed, te :: supTail, h, i, hi => by
    unfold tupleFixedCovers at h
    simp only [Bool.and_eq_true] at h
    cases i with
    | zero => cases subFixed <;> simpa using h.1
    | succ i' =>
      have := tupleFixedCovers_get subFixed.tail supTail h.2 i' (by simpa using hi)
      cases subFixed with
      | nil => simpa using this
      | cons _ subTail => simpa using this

private theorem slots_congr_last {R : TypeId → Word → Prop} {fixed : List TupleElem} {el : TupleElem}
    (hk : el.kind = 3) (xs : List (Option Word)) :
    Slots R (fixed ++ [el]) xs ↔ Slots R (fixed ++ [⟨3, el.type⟩]) xs := by
  cases el with
  | mk k t =>
    simp only at hk
    subst hk
    rfl

theorem checkTupleSubtype_semK (A : Agree c ctx) {k : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK k c p v → DenotesK k c q v)
    {subElems supElems subRo supRo xs}
    (hwfSub : ∀ i (hi : i + 1 < subElems.length), subElems[i].kind ≠ 3)
    (hwfSup : ∀ i (hi : i + 1 < supElems.length), supElems[i].kind ≠ 3)
    (h : checkTupleSubtype ctx r subElems subRo supElems supRo = true)
    (hs : Slots (DenotesK k c) subElems xs) : Slots (DenotesK k c) supElems xs := by
  unfold checkTupleSubtype at h
  cases supRo with
  | false =>
    simp only [Bool.not_false, ↓reduceIte, Bool.and_eq_true, beq_iff_eq] at h
    exact tupleSlotsInvariant_semK hr subElems supElems xs h.1.2 h.2 hs
  | true =>
    simp only [Bool.not_true, Bool.false_eq_true, ↓reduceIte, Bool.and_eq_true] at h
    obtain ⟨⟨hlenCond, hfixed⟩, hrest⟩ := h
    obtain ⟨hsubNR, hsubEq⟩ := tupleSplit subElems hwfSub
    obtain ⟨hsupNR, hsupEq⟩ := tupleSplit supElems hwfSup
    have hsubFlat : Slots (DenotesK k c)
        (tupleFixed subElems ++ match tupleRest subElems with | some t => [⟨3, t⟩] | none => []) xs := by
      cases hrSub : tupleRest subElems with
      | none => rw [hrSub] at hsubEq; rw [List.append_nil, ← hsubEq]; exact hs
      | some t =>
        rw [hrSub] at hsubEq
        obtain ⟨el, hk, ht, heq⟩ := hsubEq
        rw [heq] at hs
        rw [← ht]
        exact (slots_congr_last hk xs).mp hs
    have hsubSpec := (slots_append_rest (tupleFixed subElems) (tupleRest subElems) xs hsubNR).mp hsubFlat
    suffices hsupFlat : Slots (DenotesK k c)
        (tupleFixed supElems ++ match tupleRest supElems with | some t => [⟨3, t⟩] | none => []) xs by
      cases hrSup : tupleRest supElems with
      | none => rw [hrSup] at hsupEq hsupFlat; rw [List.append_nil] at hsupFlat; rw [hsupEq]; exact hsupFlat
      | some t =>
        rw [hrSup] at hsupEq hsupFlat
        obtain ⟨el, hk, ht, heq⟩ := hsupEq
        rw [heq]
        rw [← ht] at hsupFlat
        exact (slots_congr_last hk xs).mpr hsupFlat
    rw [slots_append_rest (tupleFixed supElems) (tupleRest supElems) xs hsupNR]
    refine ⟨?_, ?_, ?_⟩
    · cases hrSup : tupleRest supElems with
      | some _ => trivial
      | none =>
        rw [hrSup] at hlenCond
        simp only [Option.isSome_none, Bool.false_or, Bool.and_eq_true, decide_eq_true_eq] at hlenCond
        have hrSub : tupleRest subElems = none := Option.isNone_iff_eq_none.mp hlenCond.1
        have h1 := hsubSpec.1; rw [hrSub] at h1
        exact Nat.le_trans h1 hlenCond.2
    · intro i hi
      have hcov := tupleFixedCovers_get _ _ hfixed i hi
      unfold readonlySlotCovers at hcov
      by_cases hsi : i < (tupleFixed subElems).length
      · rw [List.getElem?_eq_getElem hsi] at hcov
        simp only [Bool.and_eq_true, Bool.or_eq_true, bne_iff_ne, ne_eq, beq_iff_eq] at hcov
        have hsubI := hsubSpec.2.1 i hsi
        by_cases hx : i < xs.length
        · rw [dif_pos hx] at hsubI ⊢
          obtain ⟨v, hv, hdv⟩ := hsubI
          have hp : Proper v := by
            rcases hdv with hd | ⟨-, hu⟩
            · exact denotesK_proper hd
            · rw [decode_undefined_eq hu]; exact proper_undefined
          have hdv' : DenotesK k c (tupleFixed subElems)[i].type v ∨
              (((tupleFixed subElems)[i].kind == TUP_OPT) = true ∧ (decode v matches .undefined)) :=
            hdv.imp_right fun ⟨h1, h2⟩ => ⟨by simpa [TUP_OPT] using h1, h2⟩
          have hres := checkSubtypeWithUndef_sem A hr _ _ _ _ _ hcov.2 v hp hdv'
          exact ⟨v, hv, hres.imp_right fun ⟨h1, h2⟩ => ⟨by simpa [TUP_OPT] using h1, h2⟩⟩
        · rw [dif_neg hx] at hsubI ⊢
          rcases hcov.1 with hne | hopt
          · exact absurd hsubI (by simpa [TUP_OPT] using hne)
          · simpa [TUP_OPT] using hopt
      · rw [List.getElem?_eq_none (Nat.le_of_not_lt hsi)] at hcov
        cases hrSub : tupleRest subElems with
        | some restElem =>
          rw [hrSub] at hcov
          simp only [Bool.and_eq_true, beq_iff_eq] at hcov
          by_cases hx : i < xs.length
          · rw [dif_pos hx]
            obtain ⟨v, hv, hdv⟩ := hsubSpec.2.2 restElem hrSub i hx (Nat.le_of_not_lt hsi)
            have hres := checkSubtypeWithUndef_sem A hr _ restElem _ false true hcov.2 v (denotesK_proper hdv) (.inl hdv)
            exact ⟨v, hv, hres.imp_right fun ⟨_, hu⟩ => ⟨by simpa [TUP_OPT] using hcov.1, hu⟩⟩
          · rw [dif_neg hx]; simpa [TUP_OPT] using hcov.1
        | none =>
          rw [hrSub] at hcov
          have hlen := hsubSpec.1; rw [hrSub] at hlen
          have hnx : ¬ (i < xs.length) := by omega
          rw [dif_neg hnx]; simpa [TUP_OPT] using hcov
    · intro restTarget hrSup i hi hge
      rw [hrSup] at hrest
      simp only [Bool.and_eq_true, List.all_eq_true] at hrest
      by_cases hsi : i < (tupleFixed subElems).length
      · have hsubI := hsubSpec.2.1 i hsi
        rw [dif_pos hi] at hsubI
        obtain ⟨v, hv, hdv⟩ := hsubI
        have hmem : (tupleFixed subElems)[i] ∈ (tupleFixed subElems).drop (tupleFixed supElems).length := by
          have hlt : i - (tupleFixed supElems).length <
              ((tupleFixed subElems).drop (tupleFixed supElems).length).length := by simp; omega
          have heq : ((tupleFixed subElems).drop (tupleFixed supElems).length)[i - (tupleFixed supElems).length] =
              (tupleFixed subElems)[i] := by simp [Nat.add_sub_of_le hge]
          rw [← heq]; exact List.getElem_mem hlt
        have hchk := hrest.1 _ hmem
        have hp : Proper v := by
          rcases hdv with hd | ⟨-, hu⟩
          · exact denotesK_proper hd
          · rw [decode_undefined_eq hu]; exact proper_undefined
        have hdv' : DenotesK k c (tupleFixed subElems)[i].type v ∨
            (((tupleFixed subElems)[i].kind == TUP_OPT) = true ∧ (decode v matches .undefined)) :=
          hdv.imp_right fun ⟨h1, h2⟩ => ⟨by simpa [TUP_OPT] using h1, h2⟩
        have hres := checkSubtypeWithUndef_sem A hr _ _ restTarget _ false hchk v hp hdv'
        exact ⟨v, hv, hres.resolve_right (by simp)⟩
      · cases hrSub : tupleRest subElems with
        | some restElem =>
          rw [hrSub] at hrest
          obtain ⟨v, hv, hdv⟩ := hsubSpec.2.2 restElem hrSub i hi (Nat.le_of_not_lt hsi)
          exact ⟨v, hv, hr restElem restTarget hrest.2 v hdv⟩
        | none =>
          have hlen := hsubSpec.1; rw [hrSub] at hlen
          omega

/-! ## Assembly of all subtype rules at step `k + 1` -/

section rules
variable {rank : TypeId → Nat} {k : Nat} {P : TypeId → Word → Prop} {r : Rel}

theorem leftEdge_of {u x : TypeId} {e : TypeEntry} (he : ctx.getType u = some e)
    (h : match e with
      | .union ms => x ∈ ms
      | .intersection ms => x ∈ ms
      | .tparam _ _ k _ => x = k
      | .iface d args _ => expandInterface ctx d args = some x
      | .«class» d args => expandNominal ctx d args = some x
      | .polyThis o => expandNominal ctx o [] = some x
      | _ => False) : LeftEdge ctx u x := by
  unfold LeftEdge; rw [he]; cases e <;> exact h

theorem checkRows_iface {sub d args m} : checkRows ctx r sub (.iface d args m) = false := by
  unfold checkRows; cases sub <;> rfl

theorem checkRows_sem (A : Agree c ctx) (W : TableWF c ctx) (Ac : Acyclic ctx rank) {X Y sub sup w}
    (H : Hyp c ctx rank k P r X Y sup w) (hXe : ctx.getType X = some sub) (hYe : ctx.getType Y = some sup)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub)
    (h : checkRows ctx r sub sup = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  cases sub
  all_goals first | (simp [checkRows] at h; done) | skip
  case tuple els ro =>
    cases sup
    all_goals first | (simp [checkRows] at h; done) | skip
    case array supElem supRo =>
      simp only [checkRows, Bool.and_eq_true] at h
      obtain ⟨xs, hx, hsl⟩ := hs
      exact ⟨xs, hx, tuple_array_semK A (H.prev k (Nat.le_refl k)) els xs hsl h.2⟩
    case tuple supElems supRo =>
      simp only [checkRows] at h
      obtain ⟨xs, hx, hsl⟩ := hs
      exact ⟨xs, hx, checkTupleSubtype_semK A (H.prev k (Nat.le_refl k))
        (W.tupleRestLast X els ro (by rw [A.types, hXe]))
        (W.tupleRestLast Y supElems supRo (by rw [A.types, hYe])) h hsl⟩
  case array elem ro =>
    cases sup
    all_goals first | (simp [checkRows] at h; done) | skip
    case array e' ro' =>
      simp only [checkRows, Bool.and_eq_true] at h
      obtain ⟨xs, hx, hall⟩ := hs
      exact ⟨xs, hx, fun x hm => let ⟨v, hv, hd⟩ := hall x hm; ⟨v, hv, H.prev k (Nat.le_refl k) _ _ h.2 v hd⟩⟩
  case func sigs =>
    cases sup
    all_goals first | (simp [checkRows] at h; done) | skip
    case func supSigs =>
      simp only [checkRows] at h
      obtain ⟨hclo, hsigs⟩ := hs
      exact ⟨hclo, fun j hj => signaturesCover_call A Ac (H.prev j hj) h (hsigs j hj)⟩
    case object ms cs ks si ni fl =>
      simp only [checkRows, Bool.and_eq_true] at h
      obtain ⟨⟨⟨⟨⟨hcs, hks⟩, hsi⟩, hni⟩, hms⟩, hcov⟩ := h
      have hks : ks = [] := List.isEmpty_iff.mp hks
      have hsi : si = none := Option.isNone_iff_eq_none.mp hsi
      have hni : ni = none := Option.isNone_iff_eq_none.mp hni
      have hms : ms = [] := List.isEmpty_iff.mp hms
      subst hks; subst hsi; subst hni; subst hms
      obtain ⟨⟨props, ho⟩, hsigs⟩ := hs
      refine .inr (.inr ⟨⟨_, ho, trivial⟩, (fun _ hm => nomatch hm),
        .inr ⟨⟨props, ho⟩, fun j hj => signaturesCover_call A Ac (H.prev j hj) hcov (hsigs j hj)⟩,
        .inl rfl, (fun _ hi => nomatch hi), (fun _ hi => nomatch hi)⟩)
  case object ms cs ks si ni fl =>
    cases sup
    all_goals first | (simp [checkRows] at h; done) | skip
    case object ms' cs' ks' si' ni' fl' =>
      simp only [checkRows, Bool.and_eq_true] at h
      exact checkObjectSubtype_semK A Ac H.prev h.1 h.2 hs
    case func supSigs =>
      simp only [checkRows, Bool.and_eq_true] at h
      have hne : cs ≠ [] := by simpa using h.1
      rcases hs with ⟨hc, -⟩ | ⟨hc, -⟩ | ⟨-, -, hcall, -⟩
      · exact absurd hc hne
      · exact absurd hc hne
      · obtain ⟨hclo, hsigs⟩ := hcall.resolve_left hne
        exact ⟨hclo, fun j hj => signaturesCover_call A Ac (H.prev j hj) h.2 (hsigs j hj)⟩

theorem checkExpandedTarget_sem (A : Agree c ctx) (W : TableWF c ctx) (Ac : Acyclic ctx rank) {X Y sub sup w}
    (H : Hyp c ctx rank k P r X Y sup w) (hX : DenotesK (k + 1) c X w)
    (hXe : ctx.getType X = some sub) (hYe : ctx.getType Y = some sup)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub)
    (h : checkExpandedTarget ctx r X sub Y sup = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  unfold checkExpandedTarget at h
  split at h
  · next d args m =>
    simp only [] at h
    split at h
    · next e he =>
      split at h
      · exact .inr ⟨e, by rw [A.iface]; exact he, H.nested _ _ h w hX⟩
      · rw [checkRows_iface] at h; cases h
    · rw [checkRows_iface] at h; cases h
  · exact checkRows_sem A W Ac H hXe hYe hs h

/-- A target whose mask covers an interface's holds the primitives the interface admits. -/
theorem maskCovered_sem (A : Agree c ctx) (W : TableWF c ctx) {Y sup w m} (hYe : ctx.getType Y = some sup)
    (hm : m &&& primitiveAdmits sup = m) (ha : c.admits m w) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  have up := A.admitsMono _ _ w hm ha
  cases sup with
  | iface d args m' => exact .inl (by rwa [A.admitsIface] at up)
  | object ms cs ks si ni fl =>
    rw [A.admitsRow] at up
    have hnz : (fl >>> 3) &&& 15 ≠ 0 := fun h => A.admitsNone w (h ▸ up)
    have hce : c.types Y = some (.object ms cs ks si ni fl) := by rw [A.types, hYe]
    exact .inr (.inl ⟨Classical.byContradiction fun hne => hnz (W.callableNoPrim hce (.inl hne)).2,
      Classical.byContradiction fun hne => hnz (W.callableNoPrim hce (.inr hne)).2, up⟩)
  | _ =>
    rw [A.admitsOther _ (by simp) (by simp)] at up
    exact (A.admitsNone w up).elim

theorem checkExpandedSource_sem (A : Agree c ctx) (W : TableWF c ctx) (Ac : Acyclic ctx rank) {X Y sub sup w d args m}
    (H : Hyp c ctx rank k P r X Y sup w) (hX : DenotesK (k + 1) c X w)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub)
    (hXe : ctx.getType X = some (.iface d args m)) (hYe : ctx.getType Y = some sup)
    (hsub : sub = .iface d args m) (h : checkExpandedSource ctx r d args m X sub Y sup = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  unfold checkExpandedSource at h
  simp only [] at h
  split at h
  · next e he =>
    split at h
    · simp only [Bool.and_eq_true, beq_iff_eq] at h
      rcases (denotesK_entry A hX hXe).2 with ha | ⟨b, hb, hdb⟩
      · exact maskCovered_sem A W hYe h.1 ha
      · rw [A.iface, he] at hb
        cases hb
        exact H.left e (Ac.left X e (leftEdge_of hXe he)) h.2 hdb
    · exact checkExpandedTarget_sem A W Ac H hX (hsub ▸ hXe) hYe hs h
  · exact checkExpandedTarget_sem A W Ac H hX (hsub ▸ hXe) hYe hs h

theorem checkInterfaces_sem (A : Agree c ctx) (W : TableWF c ctx) (Ac : Acyclic ctx rank) {X Y sub sup w}
    (H : Hyp c ctx rank k P r X Y sup w) (hX : DenotesK (k + 1) c X w)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub)
    (hXe : ctx.getType X = some sub) (hYe : ctx.getType Y = some sup) (h : checkInterfaces ctx r X sub Y sup = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  unfold checkInterfaces at h
  split at h
  · next d args m =>
    simp only [Bool.or_eq_true] at h
    rcases h with h | h
    · unfold sameInterfaceArgs at h
      split at h
      · next d' args' m' =>
        simp only [Bool.and_eq_true, beq_iff_eq] at h
        obtain ⟨⟨⟨rfl, hadm⟩, hlen⟩, hargs⟩ := h
        rcases hs with ha | ⟨b, hb, hdb⟩
        · exact .inl (A.admitsMono m m' w hadm ha)
        · have hv := fun j hj => checkTypeArgs_semK A (H.prev j hj) d 0 args args' hlen hargs
          obtain ⟨b', hb', hdb'⟩ := W.ifaceVariance hXe hYe hadm hv hb hdb
          exact .inr ⟨b', hb', H.den _ _ hdb'⟩
      · cases h
    · exact checkExpandedSource_sem A W Ac H hX hs hXe hYe rfl h
  · exact checkExpandedTarget_sem A W Ac H hX hXe hYe hs h

theorem projectClassArgs_sub (A : Agree c ctx) {a args b bargs xs} (h : projectClassArgs ctx a args b bargs = some xs) :
    a = b ∨ c.isSubclassOf a b = true := by
  unfold projectClassArgs at h
  cases hf : ctx.projectSuperclassArgs with
  | some f =>
    simp only [hf] at h
    cases hp : f a args b with
    | some ys => exact A.project f a args b ys hf hp
    | none =>
      simp only [hp] at h
      split at h
      · next hab => left; simpa using hab
      · cases h
  | none =>
    simp only [hf] at h
    split at h
    · next hab => left; simpa using hab
    · split at h
      · next hsc => right; exact A.subclass _ _ hsc
      · cases h

theorem record_up (A : Agree c ctx) {w : Word} {a b : DefKey} (hab : a = b ∨ c.isSubclassOf a b = true)
    (h : ∃ cls targs props, c.obj w = some (.record cls targs props) ∧ c.isSubclassOf cls a = true) :
    ∃ cls targs props, c.obj w = some (.record cls targs props) ∧ c.isSubclassOf cls b = true := by
  obtain ⟨cls, targs, ps, ho, hc⟩ := h
  refine ⟨cls, targs, ps, ho, ?_⟩
  rcases hab with rfl | hab
  · exact hc
  · exact A.subclassTrans _ _ _ hc hab

theorem checkPolyThis_sem (A : Agree c ctx) (W : TableWF c ctx) (Ac : Acyclic ctx rank) {X Y sup w o}
    (H : Hyp c ctx rank k P r X Y sup w) (hX : DenotesK (k + 1) c X w)
    (hXe : ctx.getType X = some (.polyThis o)) (hYe : ctx.getType Y = some sup)
    (h : checkPolyThis ctx r o Y sup = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  have hs := (denotesK_entry A hX hXe).2
  have expand : ∀ {e}, expandNominal ctx o [] = some e → r e Y = true →
      StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := fun he hr =>
    H.left _ (Ac.left X _ (leftEdge_of hXe he)) hr (W.polyThis hXe he hX)
  unfold checkPolyThis at h
  split at h
  · next o' =>
    simp only [Bool.or_eq_true, beq_iff_eq] at h
    exact record_up A (h.imp id (A.subclass _ _)) hs
  · next d' args' =>
    split at h
    · cases h
    · next hne =>
      have hnil : args' = [] := List.isEmpty_iff.mp (by simpa using hne)
      subst hnil
      have hsub : o = d' ∨ c.isSubclassOf o d' = true := by
        split at h
        · next hod => left; simpa using hod
        · split at h
          · next f hf =>
            obtain ⟨xs, hxs⟩ := Option.isSome_iff_exists.mp h
            exact A.project f o [] d' xs hf hxs
          · right; exact A.subclass _ _ h
      obtain ⟨cls, targs, ps, ho, hc⟩ := record_up A hsub hs
      exact ⟨cls, targs, ps, [], ho, hc, W.nonGenericProject hYe hc, rfl, fun _ _ => trivial⟩
  · simp only [] at h
    split at h
    · next e he => exact expand he h
    · cases h
  · simp only [] at h
    split at h
    · next e he => exact expand he h
    · cases h
  · cases h

theorem checkNominalClassSubtype_sem (A : Agree c ctx) {w d args d' args'}
    (hprev : ∀ j, j ≤ k → ∀ p q, r p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w (.«class» d args))
    (h : checkNominalClassSubtype ctx r d args d' args' = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w (.«class» d' args') := by
  unfold checkNominalClassSubtype at h
  simp only [] at h
  split at h
  · next midArgs hmid =>
    simp only [Bool.and_eq_true, beq_iff_eq] at h
    obtain ⟨hlen, hargs⟩ := h
    obtain ⟨cls, targs, props, pSub, ho, hsub, hproj, hpLen, hvar⟩ := hs
    have hsub' : c.isSubclassOf cls d' = true := by
      rcases projectClassArgs_sub A hmid with rfl | hdd
      · exact hsub
      · exact A.subclassTrans _ _ _ hsub hdd
    obtain ⟨pSup, hprojSup, hlenSup, hfit⟩ := A.projectCompose hsub hproj hpLen hvar hmid
    refine ⟨cls, targs, props, pSup, ho, hsub', hprojSup, hlenSup.trans hlen, fun j hj => ?_⟩
    exact argsVarianceFit_trans 0 pSup midArgs args' (hfit j hj) (checkTypeArgs_semK A (hprev j hj) d' 0 midArgs args' hlen hargs)
  · cases h

theorem objectKw_sem (A : Agree c ctx) (W : TableWF c ctx) {X sub w}
    (h : ((sub matches .objectKw) || objectKeywordAdmits sub) = true) (hXe : ctx.getType X = some sub)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w .objectKw := by
  show ∃ o, c.obj w = some o ∧ _
  cases sub <;> simp [objectKeywordAdmits] at h
  case objectKw => exact hs
  case «class» => obtain ⟨_, _, _, _, ho, -⟩ := hs; exact ⟨_, ho, trivial⟩
  case polyThis => obtain ⟨_, _, _, ho, -⟩ := hs; exact ⟨_, ho, trivial⟩
  case array | tuple => obtain ⟨_, ho, -⟩ := hs; exact ⟨_, ho, trivial⟩
  case func => obtain ⟨⟨props, ho⟩, -⟩ := hs; exact ⟨_, ho, trivial⟩
  case object ms cs ks si ni fl =>
    have h1 : cs ≠ [] ∨ ks ≠ [] ∨ (fl &&& 1 = 0 ∧ primitiveAdmits (.object ms cs ks si ni fl) = 0) := by
      simp only [OBJ_FLAG_NONNULLISH_TOP] at h
      rcases h with (hc | hk) | ⟨hfl, ha⟩
      · exact .inl hc
      · exact .inr (.inl hk)
      · exact .inr (.inr ⟨hfl, ha⟩)
    exact (object_core A h1 hs).1
  case iface d args m =>
    subst h
    rcases hs with ha | ⟨b, hb, hdb⟩
    · exact absurd ha (A.admitsNone w)
    · exact (W.ifaceCases hXe hb hdb).resolve_left (A.admitsNone w)
  case box => obtain ⟨_, ho, -⟩ := hs; exact ⟨_, ho, trivial⟩

theorem checkLeaves_sem (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) (Ac : Acyclic ctx rank) {X Y sub sup w}
    (H : Hyp c ctx rank k P r X Y sup w) (hX : DenotesK (k + 1) c X w)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub)
    (hXe : ctx.getType X = some sub) (hYe : ctx.getType Y = some sup) (h : checkLeaves ctx r X sub Y sup = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  have iface := fun (h : checkInterfaces ctx r X sub Y sup = true) =>
    checkInterfaces_sem A W Ac H hX hs hXe hYe h
  unfold checkLeaves at h
  by_cases hk : sup = .objectKw
  · subst hk
    rw [if_pos] at h
    · exact objectKw_sem A W h hXe hs
    · rfl
  rw [if_neg] at h
  rotate_left
  · cases sup <;> simp_all
  split at h
  -- void
  · simp only [Bool.or_eq_true] at h
    rcases h with h | h
    · cases sup <;> simp at h; exact hs
    · exact iface h
  -- undefined
  · simp only [Bool.or_eq_true] at h
    rcases h with h | h
    · cases sup <;> simp at h <;> exact hs
    · exact iface h
  -- null
  · simp only [Bool.or_eq_true] at h
    rcases h with h | h
    · cases sup <;> simp at h; exact hs
    · exact iface h
  -- boolean
  · simp only [Bool.or_eq_true] at h
    rcases h with h | h
    · cases sup <;> simp at h; exact hs
    · exact iface h
  -- number
  · simp only [Bool.or_eq_true] at h
    rcases h with h | h
    · cases sup <;> simp at h; exact hs
    · exact iface h
  -- bigint
  · simp only [Bool.or_eq_true] at h
    rcases h with h | h
    · cases sup <;> simp at h; exact hs
    · exact iface h
  -- string
  · simp only [Bool.or_eq_true] at h
    rcases h with h | h
    · cases sup <;> simp at h; exact hs
    · exact iface h
  -- wellknownSym
  · split at h
    · exact hs.elim
    · exact iface h
  -- machine
  · next m =>
    split at h
    · simp only [beq_iff_eq] at h; subst h; exact hs
    · simp only [Bool.or_eq_true, beq_iff_eq, MACH_I32, MACH_U32, MACH_F32] at h
      rcases h with (rfl | rfl) | rfl
      · exact number_of_isNumber (c := c) hs
      · exact number_of_isNumber (c := c) hs
      · exact hs
    · exact iface h
  -- box
  · next inner =>
    split at h
    · next i' =>
      simp only [Bool.and_eq_true] at h
      obtain ⟨v, ho, hv⟩ := hs
      exact ⟨v, ho, H.prev k (Nat.le_refl k) _ _ h.1 v hv⟩
    · exact iface h
  -- literal
  · exact checkLiteral_sem A F hs h
  -- enum
  · split at h
    · simp only [Bool.and_eq_true, beq_iff_eq] at h
      obtain ⟨rfl, hmem⟩ := h
      obtain ⟨m, hm, hmn, hmv⟩ := hs
      refine ⟨m, W.enumMembers hXe hYe hmem m hm, ?_, hmv⟩
      simp only [Bool.or_eq_true, beq_iff_eq] at hmem
      rcases hmem with rfl | rfl
      · exact .inl rfl
      · exact hmn
    · exact iface h
  -- polymorphic this
  · exact checkPolyThis_sem A W Ac H hX hXe hYe h
  -- class
  · next d args =>
    split at h
    · exact checkNominalClassSubtype_sem A H.prev hs h
    · simp only [] at h
      split at h
      · next e he => exact H.left _ (Ac.left X _ (leftEdge_of hXe he)) h (W.nominal hXe he hX)
      · cases h
    · simp only [] at h
      split at h
      · next e he => exact H.left _ (Ac.left X _ (leftEdge_of hXe he)) h (W.nominal hXe he hX)
      · cases h
    · exact iface h
  -- everything else
  · exact iface h

theorem unionCovers_semK (A : Agree c ctx) {ms w b} (hp : Proper w) (hb : decode w = .bool b)
    (h : unionCoversFullBoolean ctx ms = true) : ∃ m ∈ ms, DenotesK (k + 1) c m w := by
  have hsb : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w .boolean := by
    show (decode w matches .bool _) = true; rw [hb]
  unfold unionCoversFullBoolean at h
  simp only [Bool.or_eq_true, Bool.and_eq_true, List.any_eq_true] at h
  rcases h with ⟨m, hm, hc⟩ | ⟨⟨mt, hmt, ht⟩, ⟨mf, hmf, hf⟩⟩
  · refine ⟨m, hm, ?_⟩
    unfold coversBoolean at hc
    revert hc
    cases he : entryOf ctx m with
    | none => simp
    | some e =>
      cases e <;> simp
      · exact entryOf_denotesK A he hp hsb
      · exact entryOf_denotesK A he hp trivial
  · have lit : ∀ m want, isBooleanLiteral ctx m want = true → want = b → DenotesK (k + 1) c m w := by
      intro m want hl hw
      unfold isBooleanLiteral at hl
      revert hl
      cases he : entryOf ctx m with
      | none => simp
      | some e =>
        cases e <;> simp
        next l =>
          cases l <;> simp
          intro hv
          subst hv; subst hw
          exact entryOf_denotesK A he hp hb
    cases b
    · exact ⟨mf, hmf, lit mf false hf rfl⟩
    · exact ⟨mt, hmt, lit mt true ht rfl⟩

theorem nonNullish_of_obj {w : Word} {o : Obj} (h : c.obj w = some o) :
    (decode w matches .null | .undefined) = false := by
  obtain ⟨r, hr, -⟩ := obj_heap h; rw [hr]

theorem nonNullish_of_num {w : Word} (h : (decode w matches .number _) = true) :
    (decode w matches .null | .undefined) = false := by
  revert h; cases decode w <;> simp

theorem nonNullish_of_isNum {w : Word} {p} (h : c.isNumber w p) :
    (decode w matches .null | .undefined) = false :=
  nonNullish_of_num (number_of_isNumber h)

theorem nonNullish_sem (A : Agree c ctx) (W : TableWF c ctx) {X sub ms cs ks si ni fl w}
    (hXe : ctx.getType X = some sub) (hcs : cs = []) (hks : ks = [])
    (hf : fl &&& OBJ_FLAG_NONNULLISH_TOP ≠ 0) (h : nonNullishTopAdmits sub = true)
    (hnu : ∀ xs, sub = .union xs → False) (hni : ∀ xs, sub = .intersection xs → False)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w (.object ms cs ks si ni fl) := by
  have top : (decode w matches .null | .undefined) = false →
      StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w (.object ms cs ks si ni fl) := fun hn =>
    .inl ⟨hcs, hks, by simpa [OBJ_FLAG_NONNULLISH_TOP] using hf, hn⟩
  cases sub <;> simp [nonNullishTopAdmits] at h
  case never | wellknownSym => exact hs.elim
  case boolean => exact top (by obtain ⟨b, hb⟩ := bool_word hs; rw [hb])
  case number => exact top (nonNullish_of_num hs)
  case bigint => obtain ⟨n, hn⟩ := hs; exact top (nonNullish_of_obj hn)
  case string => obtain ⟨s, hs⟩ := hs; exact top (nonNullish_of_obj hs)
  case template => obtain ⟨s, hs, -⟩ := hs; exact top (nonNullish_of_obj hs)
  case objectKw => obtain ⟨_, ho, -⟩ := hs; exact top (nonNullish_of_obj ho)
  case «class» => obtain ⟨_, _, _, _, ho, -⟩ := hs; exact top (nonNullish_of_obj ho)
  case polyThis => obtain ⟨_, _, _, ho, -⟩ := hs; exact top (nonNullish_of_obj ho)
  case array | tuple => obtain ⟨_, ho, -⟩ := hs; exact top (nonNullish_of_obj ho)
  case func => obtain ⟨⟨_, ho⟩, -⟩ := hs; exact top (nonNullish_of_obj ho)
  case machine mk =>
    simp only [StepEntry] at hs
    split at hs
    · exact top (nonNullish_of_isNum (c := c) hs)
    · split at hs
      · obtain ⟨_, ho⟩ := hs; exact top (nonNullish_of_obj ho)
      · split at hs
        · exact top (nonNullish_of_num hs)
        · split at hs
          · exact top (nonNullish_of_isNum (c := c) hs)
          · exact hs.elim
  case lit l =>
    cases l
    · exact top (nonNullish_of_obj hs)
    · exact top (nonNullish_of_isNum (c := c) hs)
    · exact top (by rw [show decode w = _ from hs])
    · obtain ⟨_, ho, -⟩ := hs; exact top (nonNullish_of_obj ho)
  case enum =>
    obtain ⟨m, -, -, hm⟩ := hs
    cases m
    · exact top (nonNullish_of_isNum hm)
    · exact top (nonNullish_of_obj hm)
  case object =>
    rcases hs with ⟨-, -, -, hn⟩ | ⟨-, -, ha⟩ | ⟨⟨_, ho, -⟩, -⟩
    · exact top hn
    · exact top (A.admitsNonNullish _ w ha)
    · exact top (nonNullish_of_obj ho)
  case iface d args m =>
    rcases hs with ha | ⟨b, hb, hdb⟩
    · exact top (A.admitsNonNullish m w ha)
    · rcases W.ifaceCases hXe hb hdb with ha | ⟨_, ho, -⟩
      · exact top (A.admitsNonNullish m w ha)
      · exact top (nonNullish_of_obj ho)
  case box =>
    obtain ⟨_, ho, -⟩ := hs
    exact top (nonNullish_of_obj ho)
  case union xs => exact (hnu xs rfl).elim
  case intersection xs => exact (hni xs rfl).elim

theorem checkComposite_sem (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) (Ac : Acyclic ctx rank) {X Y sub sup w}
    (H : Hyp c ctx rank k P r X Y sup w) (hp : Proper w) (hX : DenotesK (k + 1) c X w)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub)
    (hXe : ctx.getType X = some sub) (hYe : ctx.getType Y = some sup) (hnu : ∀ xs, sub = .union xs → False)
    (h : checkComposite ctx r X sub Y sup = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  unfold checkComposite at h
  split at h
  · next ms =>
    simp only [Bool.or_eq_true, List.any_eq_true] at h
    rcases h with ⟨m, hm, hr⟩ | h
    · exact H.left m (Ac.left X m (leftEdge_of hXe hm)) hr (hs m hm)
    · refine distributeIntersection_semK A F [] ms (fun m hm => hs m (by simpa using hm)) h ?_
      intro m hm arms harms arm harm hr hd
      have hm' := Ac.left X m (leftEdge_of hXe hm)
      have ha := Ac.left _ arm (leftEdge_of (e := .union arms) (smallUnionArms_entry harms) harm)
      exact H.left arm (Nat.lt_trans ha hm') hr hd
  · have hni : ∀ xs, sub = .intersection xs → False := by assumption
    split at h
    · next ms =>
      simp only [Bool.or_eq_true, Bool.and_eq_true, List.any_eq_true] at h
      rcases h with ⟨hb, hcov⟩ | ⟨m, hm, hr⟩
      · cases sub <;> simp at hb
        obtain ⟨b, hb⟩ := bool_word hs
        obtain ⟨m, hm, hd⟩ := unionCovers_semK A hp hb hcov
        exact ⟨m, hm, H.den _ _ hd⟩
      · exact ⟨m, hm, H.nested _ _ hr w hX⟩
    · next ms cs ks si ni fl =>
      split at h
      · next hf =>
        have hf' : fl &&& 1 ≠ 0 := by simpa [OBJ_FLAG_NONNULLISH_TOP] using hf
        have hcs : cs = [] := Classical.byContradiction fun hne => hf' (W.callableNoPrim (by rw [A.types, hYe]) (.inl hne)).1
        have hks : ks = [] := Classical.byContradiction fun hne => hf' (W.callableNoPrim (by rw [A.types, hYe]) (.inr hne)).1
        exact nonNullish_sem A W hXe hcs hks (by simpa [OBJ_FLAG_NONNULLISH_TOP] using hf') h hnu hni hs
      · exact checkLeaves_sem A F W Ac H hX hs hXe hYe h
    · exact checkLeaves_sem A F W Ac H hX hs hXe hYe h

theorem ite_true_or {p : Prop} [Decidable p] {b : Bool} (h : (if p then true else b) = true) : p ∨ b = true := by
  by_cases hp : p
  · exact .inl hp
  · rw [if_neg hp] at h; exact .inr h

theorem admittedPrimitive_zero (sub : TypeEntry) : admittedPrimitive sub 0 = false := by
  unfold admittedPrimitive; split <;> (try split) <;> simp

theorem admitted_sem (A : Agree c ctx) {sub m w} (h : admittedPrimitive sub m = true) (hp : Proper w)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub) : c.admits m w := by
  cases sub <;> simp only [admittedPrimitive, bne_iff_ne, ne_eq, Bool.false_eq_true] at h
  case string => obtain ⟨s, hs⟩ := hs; exact A.admitsString m w s h hp hs
  case template => obtain ⟨s, hs, -⟩ := hs; exact A.admitsString m w s h hp hs
  case number =>
    revert hs; show (decode w matches .number _) = true → _
    cases hd : decode w <;> simp
    exact A.admitsNumber m w _ h hp hd
  case machine m' =>
    simp only [Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq, bne_iff_ne, ne_eq, MACH_I32, MACH_U32, MACH_F32] at h
    rcases h.1 with (rfl | rfl) | rfl
    · obtain ⟨n, hn, -⟩ := isNumber_decode (c := c) hs; exact A.admitsNumber m w n h.2 hp hn
    · obtain ⟨n, hn, -⟩ := isNumber_decode (c := c) hs; exact A.admitsNumber m w n h.2 hp hn
    · simp only [StepEntry] at hs
      revert hs; cases hd : decode w <;> simp
      exact A.admitsNumber m w _ h.2 hp hd
  case boolean => obtain ⟨b, hb⟩ := bool_word hs; exact A.admitsBoolean m w b h hp hb
  case bigint => obtain ⟨n, hn⟩ := hs; exact A.admitsBigint m w n h hp hn
  case lit l =>
    cases l <;> simp only [bne_iff_ne, ne_eq] at h
    · exact A.admitsString m w _ h hp hs
    · obtain ⟨n, hn, -⟩ := isNumber_decode (c := c) hs; exact A.admitsNumber m w n h hp hn
    · exact A.admitsBoolean m w _ h hp hs
    · obtain ⟨n, hn, -⟩ := hs; exact A.admitsBigint m w n h hp hn

theorem rowAdmits_sem (A : Agree c ctx) {sub ms cs ks si ni fl w} (hcs : cs = []) (hks : ks = [])
    (h : admittedPrimitive sub (primitiveAdmits (.object ms cs ks si ni fl)) = true) (hp : Proper w)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w (.object ms cs ks si ni fl) := by
  rw [A.admitsRow] at h
  exact .inr (.inl ⟨hcs, hks, admitted_sem A h hp hs⟩)

theorem admits_string_semK (A : Agree c ctx) {sup v t}
    (h : (primitiveAdmits sup &&& ADMITS_STRING != 0) = true) (hp : Proper v) (ht : c.text v t)
    (hnc : ∀ ms cs ks si ni fl, sup = .object ms cs ks si ni fl → cs = [] ∧ ks = []) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) v sup := by
  cases sup
  all_goals first
    | (rw [A.admitsOther _ ?_ ?_] at h
       · simp at h
       all_goals (intro _ _ _; first | (intro _ _ _ h'; cases h') | (intro h'; cases h'))
       done)
    | skip
  case iface d args m => rw [A.admitsIface] at h; exact .inl (A.admitsString m v t (by simpa using h) hp ht)
  case object ms cs ks si ni fl =>
    obtain ⟨hcs, hks⟩ := hnc ms cs ks si ni fl rfl
    exact rowAdmits_sem A hcs hks (sub := .string) (by simpa [admittedPrimitive] using h) hp ⟨t, ht⟩

theorem admits_number_semK (A : Agree c ctx) {sup v n}
    (h : (primitiveAdmits sup &&& ADMITS_NUMBER != 0) = true) (hp : Proper v) (hn : decode v = .number n)
    (hnc : ∀ ms cs ks si ni fl, sup = .object ms cs ks si ni fl → cs = [] ∧ ks = []) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) v sup := by
  cases sup
  all_goals first
    | (rw [A.admitsOther _ ?_ ?_] at h
       · simp at h
       all_goals (intro _ _ _; first | (intro _ _ _ h'; cases h') | (intro h'; cases h'))
       done)
    | skip
  case iface d args m => rw [A.admitsIface] at h; exact .inl (A.admitsNumber m v n (by simpa using h) hp hn)
  case object ms cs ks si ni fl =>
    obtain ⟨hcs, hks⟩ := hnc ms cs ks si ni fl rfl
    exact rowAdmits_sem A hcs hks (sub := .number) (by simpa [admittedPrimitive] using h) hp
      (by show (decode v matches .number _) = true; rw [hn])

/-- `stringFitsType` is sound at every step `k + 1`. -/
theorem stringFitsType_semK (A : Agree c ctx) (W : TableWF c ctx) :
    ∀ fuel Y v t, stringFitsType fuel ctx t Y = true → Proper v → c.text v t → DenotesK (k + 1) c Y v
  | 0, _, _, _, h, _, _ => by simp [stringFitsType] at h
  | n + 1, Y, v, t, h, hp, ht => by
    unfold stringFitsType at h
    cases he : entryOf ctx Y with
    | none => simp [he] at h
    | some sup =>
      simp only [he] at h
      rcases ite_true_or h with hadm | h
      · refine entryOf_denotesK A he hp (admits_string_semK A hadm hp ht fun ms cs ks si ni fl hsup => ?_)
        subst hsup
        rw [A.admitsRow] at hadm
        have hnz : (fl >>> 3) &&& 15 ≠ 0 := by
          intro hz; rw [hz] at hadm; simp at hadm
        have hce : c.types (resolvedId ctx Y) = some (.object ms cs ks si ni fl) := by
          unfold entryOf at he; rw [A.types, he]
        exact ⟨Classical.byContradiction fun hne => hnz (W.callableNoPrim hce (.inl hne)).2,
               Classical.byContradiction fun hne => hnz (W.callableNoPrim hce (.inr hne)).2⟩
      · split at h
        · exact entryOf_denotesK A he hp trivial
        · exact entryOf_denotesK A he hp ⟨t, ht⟩
        · split at h
          · simp only [beq_iff_eq] at h; subst h; exact entryOf_denotesK A he hp ht
          · cases h
        · exact entryOf_denotesK A he hp ⟨t, ht, A.template _ _ _ h⟩
        · next ms =>
          obtain ⟨m, hm, hf⟩ := List.any_eq_true.mp h
          exact entryOf_denotesK A he hp ⟨m, hm, stringFitsType_semK A W n m v t hf hp ht⟩
        · next ms =>
          exact entryOf_denotesK A he hp fun m hm => stringFitsType_semK A W n m v t (List.all_eq_true.mp h m hm) hp ht
        · cases h

/-- `stringFitsType` is sound against `Denotes`. -/
theorem stringFitsType_sem (A : Agree c ctx) (W : TableWF c ctx) {fuel Y v t}
    (h : stringFitsType fuel ctx t Y = true) (hp : Proper v) (ht : c.text v t) : Denotes c Y v := by
  intro j
  cases j with
  | zero => exact denotesK_zero.mpr hp
  | succ j => exact stringFitsType_semK (k := j) A W fuel Y v t h hp ht

/-- `enumMemberFitsType` is sound at every step `k + 1`. -/
theorem enumMemberFitsType_semK (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) :
    ∀ fuel (m : EnumMemberValue) Y v, enumMemberFitsType fuel ctx m Y = true → Proper v →
      (match m with
        | .number _ x => c.isNumber v (fun n => (n == x) = true)
        | .string _ s => c.text v s) → DenotesK (k + 1) c Y v
  | 0, _, _, _, h, _, _ => by simp [enumMemberFitsType] at h
  | mFuel + 1, m, Y, v, h, hp, hm => by
    unfold enumMemberFitsType at h
    cases he : entryOf ctx Y with
    | none => simp [he] at h
    | some sup =>
      simp only [he] at h
      split at h
      · exact entryOf_denotesK A he hp trivial
      · next arms =>
        obtain ⟨a, ha, hf⟩ := List.any_eq_true.mp h
        exact entryOf_denotesK A he hp ⟨a, ha, enumMemberFitsType_semK A F W mFuel m a v hf hp hm⟩
      · next arms =>
        exact entryOf_denotesK A he hp fun a ha =>
          enumMemberFitsType_semK A F W mFuel m a v (List.all_eq_true.mp h a ha) hp hm
      · cases m with
        | string nm s => exact stringFitsType_semK A W _ Y v s h hp hm
        | number nm x =>
          obtain ⟨n, hn, hx⟩ := isNumber_decode (c := c) hm
          simp only [Bool.or_eq_true] at h
          rcases h with (h | h) | h
          · cases sup <;> simp at h
            exact entryOf_denotesK A he hp (by show (decode v matches .number _) = true; rw [hn])
          · refine entryOf_denotesK A he hp (admits_number_semK A h hp hn fun ms cs ks si ni fl hsup => ?_)
            subst hsup
            rw [A.admitsRow] at h
            have hnz : (fl >>> 3) &&& 15 ≠ 0 := by intro hz; rw [hz] at h; simp at h
            have hce : c.types (resolvedId ctx Y) = some (.object ms cs ks si ni fl) := by
              unfold entryOf at he; rw [A.types, he]
            exact ⟨Classical.byContradiction fun hne => hnz (W.callableNoPrim hce (.inl hne)).2,
                   Classical.byContradiction fun hne => hnz (W.callableNoPrim hce (.inr hne)).2⟩
          · unfold numberLiteralIs at h
            cases sup <;> simp only [Bool.false_eq_true] at h
            next l _ _ _ =>
              cases l <;> simp only [Bool.false_eq_true] at h
              exact entryOf_denotesK A he hp (isNumber_of (c := c) hn (F.trans _ _ _ hx (F.symm _ _ h)))

/-- `enumMemberFitsType` is sound against `Denotes`. -/
theorem enumMemberFitsType_sem (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) {fuel m Y v}
    (hm : match m with | .number _ x => c.isNumber v (fun n => (n == x) = true) | .string _ s => c.text v s)
    (h : enumMemberFitsType fuel ctx m Y = true) (hp : Proper v) :
    Denotes c Y v := by
  intro j
  cases j with
  | zero => exact denotesK_zero.mpr hp
  | succ j => exact enumMemberFitsType_semK (k := j) A F W fuel m Y v h hp hm

theorem checkFinite_sem (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) (TS : TemplateSpans c ctx) (Ac : Acyclic ctx rank)
    {X Y sub sup w} (H : Hyp c ctx rank k P r X Y sup w) (hp : Proper w) (hX : DenotesK (k + 1) c X w)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub)
    (hXe : ctx.getType X = some sub) (hYe : ctx.getType Y = some sup) (hnu : ∀ xs, sub = .union xs → False)
    (h : checkFinite ctx r X sub Y sup = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  have comp := fun (h : checkComposite ctx r X sub Y sup = true) =>
    checkComposite_sem A F W Ac H hp hX hs hXe hYe hnu h
  unfold checkFinite at h
  rcases ite_true_or h with hadm | h
  · cases sup
    all_goals first
      | (rw [A.admitsOther _ ?_ ?_, admittedPrimitive_zero] at hadm
         · cases hadm
         all_goals (intro _ _ _; first | (intro _ _ _ h'; cases h') | (intro h'; cases h'))
         done)
      | skip
    case iface d args m => rw [A.admitsIface] at hadm; exact .inl (admitted_sem A hadm hp hs)
    case object ms cs ks si ni fl =>
      have hnz : (fl >>> 3) &&& 15 ≠ 0 := by
        intro hz
        rw [A.admitsRow, hz, admittedPrimitive_zero] at hadm
        cases hadm
      have hcs : cs = [] := Classical.byContradiction fun hne => hnz (W.callableNoPrim (by rw [A.types, hYe]) (.inl hne)).2
      have hks : ks = [] := Classical.byContradiction fun hne => hnz (W.callableNoPrim (by rw [A.types, hYe]) (.inr hne)).2
      exact rowAdmits_sem A hcs hks hadm hp hs
  · split at h
    · rcases ite_true_or h with hstr | h
      · cases sup <;> simp at hstr; obtain ⟨s, hs, -⟩ := hs; exact ⟨s, hs⟩
      · simp only [] at h
        split at h
        · next texts he =>
          obtain ⟨t, ht, -⟩ := hs
          have hY := stringFitsType_semK (k := k) A W _ Y w t
            (List.all_eq_true.mp h t (expandFiniteStrings_semK A TS _ _ _ _ _ _ he (denotesK_le (Nat.succ_le_succ (Nat.zero_le k)) hX) ht))
            hp ht
          exact stepEntry_monoR H.den (denotesK_entry A hY hYe).2
        · exact comp h
    · next _ memberName members _ =>
      rcases ite_true_or h with hc | h
      · simp only [Bool.and_eq_true] at hc
        obtain ⟨m, hm, hmn, hv⟩ := hs
        have hma : m ∈ (if memberName == "" then members else members.filter (fun m => m.name == memberName)) := by
          split
          · exact hm
          · next hne =>
            refine List.mem_filter.mpr ⟨hm, ?_⟩
            rcases hmn with rfl | rfl
            · simp at hne
            · simp
        have hY := enumMemberFitsType_semK (k := k) A F W _ m Y w (List.all_eq_true.mp hc.2 m hma) hp (by cases m <;> exact hv)
        exact stepEntry_monoR H.den (denotesK_entry A hY hYe).2
      · exact comp h
    · exact comp h

theorem checkSubtypeBody_sem (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) (TS : TemplateSpans c ctx)
    (Ac : Acyclic ctx rank) {X Y sub sup w} (H : Hyp c ctx rank k P r X Y sup w) (hp : Proper w)
    (hX : DenotesK (k + 1) c X w)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w sub)
    (hXe : ctx.getType X = some sub) (hYe : ctx.getType Y = some sup)
    (h : checkSubtypeBody ctx r X sub Y sup = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  have fin := fun (hnu : ∀ xs, sub = .union xs → False) (h : checkFinite ctx r X sub Y sup = true) =>
    checkFinite_sem A F W TS Ac H hp hX hs hXe hYe hnu h
  unfold checkSubtypeBody at h
  rcases ite_true_or h with hk | h
  · simp only [Bool.or_eq_true] at hk
    rcases hk with hk | hk
    · cases sub <;> simp at hk; exact hs.elim
    · cases sup <;> simp at hk; trivial
  · split at h
    · next ms =>
      obtain ⟨m, hm, hd⟩ := hs
      exact H.left m (Ac.left X m (leftEdge_of hXe hm)) (List.all_eq_true.mp h m hm) hd
    · have hnu : ∀ xs, sub = .union xs → False := by assumption
      split at h
      · next ms => exact fun m hm => H.nested _ _ (List.all_eq_true.mp h m hm) w hX
      · split at h
        · next o i k' d _ _ =>
          split at h
          · next hsame =>
            cases sup <;> simp [sameTypeParam] at hsame
            obtain ⟨⟨rfl, rfl⟩, hkz | hkeq⟩ := hsame
            · exact .inl hkz
            · subst hkeq
              rcases hs with hkz | hd
              · exact .inl hkz
              · exact .inr (H.den _ _ hd)
          · by_cases hkz : k' = 0
            · rw [if_neg (by simp [hkz])] at h; exact fin hnu h
            · rw [if_pos (show (k' != 0) = true by simpa using hkz)] at h
              exact H.left k' (Ac.left X k' (leftEdge_of hXe rfl)) h (hs.resolve_left hkz)
        · exact fin hnu h

/-- One step of the rules against `DenotesK` (the rule-level theorem in its coinductive step-indexed form). -/
theorem subtypeStep_sem (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) (TS : TemplateSpans c ctx)
    (Ac : Acyclic ctx rank) {X Y sup w} (H : Hyp c ctx rank k P r X Y sup w) (hYe : ctx.getType Y = some sup)
    (hX : DenotesK (k + 1) c X w) (h : subtypeStep ctx r X Y = true) :
    StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P w sup := by
  unfold subtypeStep at h
  split at h
  · next hxy =>
    have : X = Y := by simpa using hxy
    subst this
    exact stepEntry_monoR H.den (denotesK_entry A hX hYe).2
  · simp only [hYe] at h
    cases hXe : ctx.getType X with
    | none => simp [hXe] at h
    | some sub =>
      simp only [hXe] at h
      obtain ⟨hp, hs⟩ := denotesK_entry A hX hXe
      exact checkSubtypeBody_sem A F W TS Ac H hp hX hs hXe hYe h

theorem resolvedId_self {y : TypeId} (h : ∀ s r, ctx.getType y = some (.delayed s r) → r = 0) : resolvedId ctx y = y := by
  unfold resolvedId
  cases hg : ctx.getType y with
  | none => rfl
  | some e =>
    cases e
    all_goals first | rfl | skip
    case delayed s r => simp [h s r hg]

/-- Step-indexed soundness: by strong induction on observation steps `k`, coinduction on non-constructor
    connectives at step `k + 1`, and inner induction on the `Acyclic` left-decomposition rank. -/
theorem checker_denotesK_sound (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) (TS : TemplateSpans c ctx)
    {rank : TypeId → Nat} (Ac : Acyclic ctx rank) {check : Rel}
    (hcheck : ∀ x y, check x y = true → subtypeStep ctx check (resolvedId ctx x) (resolvedId ctx y) = true)
    (hinv : ∀ x y, check x y = check (resolvedId ctx x) (resolvedId ctx y)) :
    ∀ k a b, check a b = true → ∀ w, DenotesK k c a w → DenotesK k c b w := by
  intro k
  induction k using Nat.strongRecOn with
  | ind k ihK =>
    cases k with
    | zero => intro _ _ _ _ hw; exact denotesK_zero.mpr (denotesK_proper hw)
    | succ k =>
      have hprev : ∀ j, j ≤ k → ∀ p q, check p q = true → ∀ v, DenotesK j c p v → DenotesK j c q v :=
        fun j hj => ihK j (Nat.lt_succ_of_le hj)
      intro a b h w hw
      let P : TypeId → Word → Prop := fun t v => DenotesK (k + 1) c t v ∨ ∃ x, check x t = true ∧ DenotesK (k + 1) c x v
      have K : ∀ n x Y v sup, rank (resolvedId ctx x) < n → resolvedId ctx Y = Y → ctx.getType Y = some sup →
          check x Y = true → DenotesK (k + 1) c x v →
          StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) P v sup := by
        intro n
        induction n with
        | zero => intro _ _ _ _ hlt; exact absurd hlt (Nat.not_lt_zero _)
        | succ n ih =>
          intro x Y v sup hlt hY hYe hc hd
          have hs := hcheck x Y hc
          rw [hY] at hs
          refine subtypeStep_sem A F W TS Ac (X := resolvedId ctx x)
            ⟨hprev, fun _ _ h => .inl h, fun p q hpq _ hd => .inr ⟨p, hpq, hd⟩,
             fun x' hlt' hc' hd' => ih x' Y v sup (by omega) hY hYe hc' hd'⟩
            hYe (denotesK_resolvedId A hd) hs
      have post : ∀ t v, P t v → Step c (fun j (_ : j ≤ k) => DenotesK j c) P t v := by
        rintro t v (hd | ⟨x, hc, hd⟩)
        · exact step_monoR (fun _ _ h => .inl h) (denotesK_unfold hd)
        · cases hg : ctx.getType t with
          | none =>
            exfalso
            have hs := hcheck x t hc
            rw [resolvedId_self (y := t) (fun s r he => by rw [hg] at he; cases he)] at hs
            unfold subtypeStep at hs
            split at hs
            · next he =>
              have he : resolvedId ctx x = t := by simpa using he
              obtain ⟨-, e, he', -⟩ := denotesK_unfold (denotesK_resolvedId A hd)
              rw [he, A.types, hg] at he'
              cases he'
            · revert hs
              cases ctx.getType (resolvedId ctx x) <;> simp [hg]
          | some e =>
            by_cases hdl : ∃ s r, e = .delayed s r ∧ r ≠ 0
            · obtain ⟨s, r, rfl, hr⟩ := hdl
              refine step_of_entry A hg (denotesK_proper hd) (.inr ⟨x, ?_, hd⟩)
              have hxr := hinv x r
              rw [Ac.resolvedLink t s r hg hr, ← hinv x t] at hxr
              rw [hxr]; exact hc
            · have hself : resolvedId ctx t = t := resolvedId_self fun s r he => by
                rw [hg] at he; cases he
                exact Classical.byContradiction fun hr => hdl ⟨s, r, rfl, hr⟩
              exact step_of_entry A hg (denotesK_proper hd) (K _ x t v e (Nat.lt_succ_self _) hself hg hc hd)
      exact denotesK_coind P post (.inr ⟨a, h, hw⟩)

/-- **The semantic soundness theorem.** Every pair accepted by a checker justified by
    `subtypeStep` is a value-set inclusion under `Spec.Denotes`: `check a b = true → Denotes a ⊆ Denotes b`.
    `checkObjectSubtype`, `checkFuncSigSubtype`, `signaturesCover`, `checkTupleSubtype`, `checkNominalClassSubtype`,
    `sameInterfaceArgs`, `checkTypeArgs`, `fixedParamsCompatible` and `typeParamsCompatible` are all proved step by step
    against `DenotesK`. The premises are not free: `Premises.applies` meets them for one table. -/
theorem checker_denotes_sound (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) (TS : TemplateSpans c ctx)
    {rank : TypeId → Nat} (Ac : Acyclic ctx rank) {check : Rel}
    (hcheck : ∀ x y, check x y = true → subtypeStep ctx check (resolvedId ctx x) (resolvedId ctx y) = true)
    (hinv : ∀ x y, check x y = check (resolvedId ctx x) (resolvedId ctx y))
    {a b : TypeId} (h : check a b = true) {w : Word} (hw : Denotes c a w) : Denotes c b w :=
  fun k => checker_denotesK_sound A F W TS Ac hcheck hinv k a b h w (hw k)

/-- The conversion classifier under the same premises: `noop` / `widen` (no runtime check) only for a value-set
    inclusion, and `noop` only for an inclusion both ways. -/
theorem classifyConvert_denotes_sound (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) (TS : TemplateSpans c ctx)
    {rank : TypeId → Nat} (Ac : Acyclic ctx rank) {check : Rel}
    (hcheck : ∀ x y, check x y = true → subtypeStep ctx check (resolvedId ctx x) (resolvedId ctx y) = true)
    (hinv : ∀ x y, check x y = check (resolvedId ctx x) (resolvedId ctx y)) {a b : TypeId} :
    (classifyConvertWith ctx check a b ≠ ConvertKind.check → ∀ w, Denotes c a w → Denotes c b w) ∧
    (classifyConvertWith ctx check a b = ConvertKind.noop → ∀ w, Denotes c b w → Denotes c a w) := by
  have sound := fun {x y} (h : check x y = true) => @checker_denotes_sound c ctx A F W TS rank Ac check hcheck hinv x y h
  have same : ∀ {x y}, resolvedId ctx x = resolvedId ctx y → ∀ w, Denotes c x w → Denotes c y w := fun e w hd =>
    fun k => resolvedId_denotesK A (e ▸ denotesK_resolvedId A (hd k))
  unfold classifyConvertWith
  by_cases e : resolvedId ctx a = resolvedId ctx b
  · simp only [e, beq_self_eq_true, if_true]
    exact ⟨fun _ => same e, fun _ => same e.symm⟩
  · have ne : (resolvedId ctx a == resolvedId ctx b) = false := by simpa using e
    simp only [ne, Bool.false_eq_true, if_false]
    cases hab : check a b
    · simp
    · cases hba : check b a
      · simp only [Bool.not_true, Bool.false_eq_true, if_false, reduceCtorEq, ne_eq, not_false_eq_true,
          forall_const, false_implies, and_true]
        exact fun w => sound hab
      · simp only [Bool.not_true, Bool.false_eq_true, if_false, if_true, ne_eq, reduceCtorEq, not_false_eq_true,
          forall_const]
        exact ⟨fun w => sound hab, fun w => sound hba⟩

end rules

end LithFormal.Subtype.Sem
