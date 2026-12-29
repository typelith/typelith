import LithFormal.ValueSemantics
import LithFormal.EngineTypes.SubtypeSound

/-! # Semantic soundness toolkit for the subtype rules against `Spec.Denotes`

The checker's `Subtype.Ctx` and the specification's `Spec.Ctx` are related by `Agree` (same type table; the nominal,
interface, template, variance, projection and admission hooks mean what the spec's fields say). `IEEE` states three facts
of `Float ==` the kernel cannot see (`Float` is opaque): transitivity, symmetry, and `NaN` equals nothing. `TableWF`
bundles syntactic facts (`TableSyntax`) and semantic host obligations (`WorldWF`).

This file: the step-indexed `DenotesK` / `Denotes` toolkit, `ResolvesTo` agreement, `admitsUndefined_sem`,
`checkSubtypeWithUndef_sem`, `checkLiteral_sem`, `disjointDomain_sem` / `areDefinitelyDisjoint_sem`,
`distributeIntersection_sem`, and `expandFiniteStrings_sem`. `SubtypeSemRules.lean` proves every structural rule
(`checkObjectSubtype`, `checkFuncSigSubtype`, `checkTupleSubtype`, `checkNominalClassSubtype`, ...) and assembles
`checker_denotes_sound`. -/

namespace LithFormal.Subtype.Sem
open LithFormal.Abi LithFormal.EngineTypes LithFormal.Spec LithFormal.Subtype

/-- Map `Subtype.Variance` to `Spec.Var`. -/
def toSpecVar : Subtype.Variance → Spec.Var
  | .invariant => .invariant
  | .covariant => .covariant
  | .contravariant => .contravariant
  | .bivariant => .bivariant

/-- The table-independent contract of the TypeScript mask reader. -/
structure MaskReader (primitiveAdmits : TypeEntry → Nat) : Prop where
  admitsIface : ∀ d args m, primitiveAdmits (.iface d args m) = m
  /-- A row's admission mask is `flags >>> OBJ_ADMITS_SHIFT` (the bits `ValueSemantics.lean` reads). -/
  admitsRow : ∀ ms cs ks si ni fl, primitiveAdmits (.object ms cs ks si ni fl) = (fl >>> 3) &&& 15
  admitsOther : ∀ e, (∀ d args m, e ≠ .iface d args m) → (∀ ms cs ks si ni fl, e ≠ .object ms cs ks si ni fl) →
    primitiveAdmits e = 0

/-- The opaque host reader keeps it. `Premises.readMask` is a function that does. -/
abbrev HostMasks : Prop := MaskReader primitiveAdmits

/-- Projection preserves the whole observation prefix supplied by class semantics.
    A constructor at step j+1 observes its children at j, so equality at the
    last step alone would not suffice. -/
def ProjectCompose (c : Spec.Ctx) (ctx : Subtype.Ctx) : Prop :=
  ∀ {k : Nat} {cls targs subDef subArgs supDef supArgs pSub midArgs},
    c.isSubclassOf cls subDef = true →
    c.projectArgs cls targs subDef = some pSub → pSub.length = subArgs.length →
    (∀ j, j ≤ k → ArgsVarianceFit (DenotesK j c) (c.variance subDef) 0 pSub subArgs) →
    projectClassArgs ctx subDef subArgs supDef supArgs = some midArgs →
    ∃ pSup, c.projectArgs cls targs supDef = some pSup ∧ pSup.length = midArgs.length ∧
      ∀ j, j ≤ k → ArgsVarianceFit (DenotesK j c) (c.variance supDef) 0 pSup midArgs

/-- The checker's context agrees with the specification's (a host contract; `formal/README.md` lists it). -/
structure Agree (c : Spec.Ctx) (ctx : Subtype.Ctx) : Prop extends MaskReader primitiveAdmits where
  types : ∀ t, c.types t = ctx.getType t
  subclass : ∀ a b, isSubclass ctx a b = true → c.isSubclassOf a b = true
  subclassRefl : ∀ a, c.isSubclassOf a a = true
  subclassTrans : ∀ a b d, c.isSubclassOf a b = true → c.isSubclassOf b d = true → c.isSubclassOf a d = true
  project : ∀ f a args b xs, ctx.projectSuperclassArgs = some f → f a args b = some xs →
    a = b ∨ c.isSubclassOf a b = true
  projectCompose : ProjectCompose c ctx
  variance : ∀ o i, c.variance o i = toSpecVar (Subtype.variance ctx o i)
  iface : ∀ d args, c.expandIface d args = expandInterface ctx d args
  template : ∀ s h sp, matchTemplate ctx s h sp = true → c.template s h sp
  admitsNone : ∀ w, ¬ c.admits 0 w
  admitsMono : ∀ m₁ m₂ w, m₁ &&& m₂ = m₁ → c.admits m₁ w → c.admits m₂ w
  admitsNonNullish : ∀ m w, c.admits m w → (decode w matches .null | .undefined) = false
  /-- The host admission test lets in what the mask bits name. -/
  admitsString : ∀ m w s, m &&& ADMITS_STRING ≠ 0 → Proper w → c.text w s → c.admits m w
  admitsNumber : ∀ m w n, m &&& ADMITS_NUMBER ≠ 0 → Proper w → decode w = .number n → c.admits m w
  admitsBoolean : ∀ m w b, m &&& ADMITS_BOOLEAN ≠ 0 → Proper w → decode w = .bool b → c.admits m w
  admitsBigint : ∀ m w n, m &&& ADMITS_BIGINT ≠ 0 → Proper w → c.obj w = some (.big n) → c.admits m w

/-- Equality with a not-a-number value: transitive, symmetric, and no value equals NaN. -/
structure NanEquality {α : Type} (eq : α → α → Bool) (isNaN : α → Bool) : Prop where
  trans : ∀ a b d, eq a b = true → eq b d = true → eq a d = true
  symm : ∀ a b, eq a b = true → eq b a = true
  nan : ∀ a x, isNaN x = true → eq a x = false

/-- IEEE-754 equality facts of `Float ==` (true of the hardware double; `Float` is opaque to the kernel). -/
abbrev IEEE : Prop := NanEquality (fun a b : Float => a == b) Float.isNaN

/-- The non-constructor edges: a query from `u` that keeps the target and asks about `x` instead. -/
def LeftEdge (ctx : Subtype.Ctx) (u x : TypeId) : Prop :=
  match ctx.getType u with
  | some (.union ms) => x ∈ ms
  | some (.intersection ms) => x ∈ ms
  | some (.tparam _ _ k _) => x = k
  | some (.iface d args _) => expandInterface ctx d args = some x
  | some (.«class» d args) => expandNominal ctx d args = some x
  | some (.polyThis o) => expandNominal ctx o [] = some x
  | _ => False

/-- A trusted host fact: the non-constructor edges are acyclic (the checker rejects a cyclic generic bound; the TIR writer flattens
    unions, and expands an interface or class to a structural row), and deferred-type chains resolve cleanly. -/
structure Acyclic (ctx : Subtype.Ctx) (rank : TypeId → Nat) : Prop where
  left : ∀ u x, LeftEdge ctx u x → rank (resolvedId ctx x) < rank u
  resolvedFix : ∀ y, resolvedId ctx (resolvedId ctx y) = resolvedId ctx y
  resolvedLink : ∀ y s r, ctx.getType y = some (.delayed s r) → r ≠ 0 → resolvedId ctx r = resolvedId ctx y
  /-- Every resolved `.delayed` chain terminates within `SUBTYPE_FUEL` (no cyclic delayed entries). -/
  resolvedFinal : ∀ y s r, entryOf ctx y = some (.delayed s r) → r = 0

/-- Syntactic constraints on rows and declarations, independent of heaps and denotation. -/
structure TableSyntax (types : TypeId → Option TypeEntry) (ctx : Subtype.Ctx) : Prop where
  /-- Well-formed tuples place `TUP_REST = 3` only in the last slot. -/
  tupleRestLast : ∀ t els ro, types t = some (.tuple els ro) →
    ∀ i (hi : i + 1 < els.length), els[i].kind ≠ 3
  /-- Same-enum table invariant: a member (or whole) enum's members are contained in the whole (or same member) enum. -/
  enumMembers : ∀ {X Y d n ms n' ms'}, ctx.getType X = some (.enum d n ms) → ctx.getType Y = some (.enum d n' ms') →
    (n' == "" || n == n') = true → ∀ m ∈ ms, m ∈ ms'
  /-- A callable or constructible structural object is neither the `{}` top nor admits primitives. -/
  callableNoPrim : ∀ {t ms cs ks si ni fl}, types t = some (.object ms cs ks si ni fl) →
    (cs ≠ [] ∨ ks ≠ []) → fl &&& 1 = 0 ∧ (fl >>> 3) &&& 15 = 0

/-- Semantic obligations of the host world: class and interface expansions keep the values of the type they expand. -/
structure WorldWF (c : Spec.Ctx) (ctx : Subtype.Ctx) : Prop where
  /-- A class instance inhabits the class's structural expansion. -/
  nominal : ∀ {k X d args e w}, ctx.getType X = some (.«class» d args) → expandNominal ctx d args = some e →
    DenotesK k c X w → DenotesK k c e w
  /-- A polymorphic `this` value inhabits its owner's structural expansion. -/
  polyThis : ∀ {k X o e w}, ctx.getType X = some (.polyThis o) → expandNominal ctx o [] = some e →
    DenotesK k c X w → DenotesK k c e w
  /-- Two rows of one interface, at arguments related by its declared variance over the whole observation prefix, the
      second admitting every primitive the first admits: the expansion keeps its values. Without the rows and their masks the
      law fails at the first step, where every two arguments are related. -/
  ifaceVariance : ∀ {k X Y d args args' m m' b w},
    ctx.getType X = some (.iface d args m) → ctx.getType Y = some (.iface d args' m') → m &&& m' = m →
    (∀ j, j ≤ k → ArgsVarianceFit (DenotesK j c) (c.variance d) 0 args args') →
    c.expandIface d args = some b → DenotesK (k + 1) c b w →
    ∃ b', c.expandIface d args' = some b' ∧ DenotesK (k + 1) c b' w
  ifaceCases : ∀ {k X d args m b w}, ctx.getType X = some (.iface d args m) →
    c.expandIface d args = some b → DenotesK (k + 1) c b w →
    c.admits m w ∨ ∃ o, c.obj w = some o ∧ (match o with | .str _ | .big _ | .i64Box _ => False | _ => True)
  /-- Projecting any subclass instance onto a non-generic class (`args = []`) yields `[]`. -/
  nonGenericProject : ∀ {Y cls targs d'}, ctx.getType Y = some (.«class» d' []) →
    c.isSubclassOf cls d' = true → c.projectArgs cls targs d' = some []

structure TableWF (c : Spec.Ctx) (ctx : Subtype.Ctx) : Prop
    extends TableSyntax c.types ctx, WorldWF c ctx

variable {c : Spec.Ctx} {ctx : Subtype.Ctx}

/-! ## Word decoding helpers -/

theorem decode_undefined_eq {w : Word} (h : (decode w matches .undefined) = true) : w = VAL_UNDEFINED := by
  have hd : decode w = .undefined := by revert h; cases decode w <;> simp
  unfold decode at hd
  by_cases h1 : w = VAL_NULL
  · simp [h1] at hd
  by_cases h2 : w = VAL_UNDEFINED
  · exact h2
  simp only [h1, h2, ↓reduceIte] at hd
  split at hd; · cases hd
  split at hd; · cases hd
  split at hd; · cases hd
  split at hd; · cases hd
  split at hd; · cases hd
  split at hd <;> cases hd

theorem proper_not_nullish {w : Word} (h : (decode w matches .null | .undefined) = true) :
    (decode w matches .null | .undefined) = false → False := by
  intro hf; rw [h] at hf; cases hf

theorem obj_heap {w : Word} {o : Obj} (h : c.obj w = some o) : ∃ r, decode w = .heap r ∧ c.heap r = some o := by
  unfold Ctx.obj at h
  split at h
  · next r hr => exact ⟨r, hr, h⟩
  · cases h

theorem isNumber_decode {w : Word} {p : Float → Prop} (h : c.isNumber w p) : ∃ n, decode w = .number n ∧ p n := by
  unfold Ctx.isNumber at h
  split at h
  · next n hn => exact ⟨n, hn, h⟩
  · exact h.elim

theorem isNumber_of {w : Word} {p : Float → Prop} {n} (hd : decode w = .number n) (h : p n) : c.isNumber w p := by
  unfold Ctx.isNumber; rw [hd]; exact h

theorem number_of_isNumber {w : Word} {p : Float → Prop} (h : c.isNumber w p) :
    (decode w matches .number _) = true := by
  obtain ⟨n, hn, -⟩ := isNumber_decode h; rw [hn]

theorem bool_word {w : Word} (h : (decode w matches .bool _) = true) : ∃ b, decode w = .bool b := by
  revert h; cases decode w <;> simp

/-! ## `DenotesK` unfolding, folding, and deferred-type resolution -/

theorem denotesK_entry (A : Agree c ctx) {k t w e} (h : DenotesK (k + 1) c t w) (he : ctx.getType t = some e) :
    Proper w ∧ StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w e := by
  obtain ⟨hp, e', he', hs⟩ := denotesK_unfold h
  rw [A.types, he] at he'
  cases he'
  exact ⟨hp, hs⟩

theorem step_of_entry (A : Agree c ctx) {k : Nat} {prev : (j : Nat) → j ≤ k → TypeId → Word → Prop}
    {R : TypeId → Word → Prop} {t w e} (he : ctx.getType t = some e)
    (hp : Proper w) (hs : StepEntry c prev R w e) : Step c prev R t w := ⟨hp, e, by rw [A.types, he], hs⟩

theorem denotesK_of_entry (A : Agree c ctx) {k t w e} (he : ctx.getType t = some e) (hp : Proper w)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w e) : DenotesK (k + 1) c t w :=
  denotesK_fold (step_of_entry A he hp hs)

theorem denotesK_unwrapDelayed (A : Agree c ctx) {k w} :
    ∀ fuel seen id, DenotesK k c id w → DenotesK k c (unwrapDelayed fuel ctx seen id) w
  | 0, _, _, h => by unfold unwrapDelayed; exact h
  | n + 1, seen, id, h => by
    unfold unwrapDelayed
    split
    · exact h
    · cases hg : ctx.getType id with
      | none => exact h
      | some e =>
        cases e
        all_goals first | exact h | skip
        case delayed s r =>
          simp only []
          split
          · exact h
          · cases k with
            | zero => exact denotesK_zero.mpr (denotesK_proper h)
            | succ k => exact denotesK_unwrapDelayed A n _ r (denotesK_entry A h hg).2

theorem unwrapDelayed_denotesK (A : Agree c ctx) {k w} :
    ∀ fuel seen id, DenotesK k c (unwrapDelayed fuel ctx seen id) w → DenotesK k c id w
  | 0, _, _, h => by unfold unwrapDelayed at h; exact h
  | n + 1, seen, id, h => by
    unfold unwrapDelayed at h
    split at h
    · exact h
    · revert h
      cases hg : ctx.getType id with
      | none => exact fun x => x
      | some e =>
        cases e
        all_goals first | exact fun x => x | skip
        case delayed s r =>
          simp only []
          split
          · exact fun x => x
          · intro h
            have hr := unwrapDelayed_denotesK A n _ r h
            cases k with
            | zero => exact denotesK_zero.mpr (denotesK_proper hr)
            | succ k => exact denotesK_of_entry A hg (denotesK_proper hr) hr

theorem denotesK_resolvedId (A : Agree c ctx) {k id w} (h : DenotesK k c id w) :
    DenotesK k c (resolvedId ctx id) w := by
  unfold resolvedId
  cases hg : ctx.getType id with
  | none => exact h
  | some e =>
    cases e
    all_goals first | exact h | skip
    case delayed s r =>
      simp only []
      split
      · exact h
      · cases k with
        | zero => exact denotesK_zero.mpr (denotesK_proper h)
        | succ k => exact denotesK_unwrapDelayed A _ _ r (denotesK_entry A h hg).2

theorem resolvedId_denotesK (A : Agree c ctx) {k id w} (h : DenotesK k c (resolvedId ctx id) w) :
    DenotesK k c id w := by
  unfold resolvedId at h
  revert h
  cases hg : ctx.getType id with
  | none => exact fun x => x
  | some e =>
    cases e
    all_goals first | exact fun x => x | skip
    case delayed s r =>
      simp only []
      split
      · exact fun x => x
      · intro h
        have hr := unwrapDelayed_denotesK A _ _ r h
        cases k with
        | zero => exact denotesK_zero.mpr (denotesK_proper hr)
        | succ k => exact denotesK_of_entry A hg (denotesK_proper hr) hr

/-- Resolving a deferred type keeps every value (the checker compares resolved ids). -/
theorem denotes_resolvedId (A : Agree c ctx) {id w} (h : Denotes c id w) : Denotes c (resolvedId ctx id) w :=
  fun k => denotesK_resolvedId A (h k)

theorem denotes_unwrapDelayed (A : Agree c ctx) {fuel seen id w} (h : Denotes c id w) :
    Denotes c (unwrapDelayed fuel ctx seen id) w :=
  fun k => denotesK_unwrapDelayed A fuel seen id (h k)

theorem denotesK_entryOf (A : Agree c ctx) {k id w} (h : DenotesK (k + 1) c id w) :
    ∃ e, entryOf ctx id = some e ∧ Proper w ∧
      StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w e := by
  obtain ⟨hp, e, he, hs⟩ := denotesK_unfold (denotesK_resolvedId A h)
  rw [A.types] at he
  exact ⟨e, he, hp, hs⟩

theorem entryOf_denotesK (A : Agree c ctx) {k id w e} (he : entryOf ctx id = some e) (hp : Proper w)
    (hs : StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w e) : DenotesK (k + 1) c id w :=
  resolvedId_denotesK A (denotesK_of_entry A he hp hs)

/-- A value of a type is a value of the entry the checker reads for it. -/
theorem denotes_entryOf (A : Agree c ctx) {id w} (h : Denotes c id w) :
    ∃ e, entryOf ctx id = some e ∧ Proper w ∧
      StepEntry c (fun j (_ : j ≤ 0) => DenotesK j c) (DenotesK 1 c) w e :=
  denotesK_entryOf A (h 1)

/-! ## `ResolvesTo` agreement with `entryOf` -/

theorem resolvesTo_det {t e₁ e₂} (h₁ : ResolvesTo c t e₁) (h₂ : ResolvesTo c t e₂) : e₁ = e₂ := by
  induction h₁ with
  | direct ht hnd =>
    cases h₂ with
    | direct ht' _ => rw [ht] at ht'; cases ht'; rfl
    | step ht' hr _ => rw [ht] at ht'; cases ht'; exact absurd (hnd _ _ rfl) hr
  | step ht hr _ ih =>
    cases h₂ with
    | direct ht' hnd => rw [ht] at ht'; cases ht'; exact absurd (hnd _ _ rfl) hr
    | step ht' _ h₂' => rw [ht] at ht'; cases ht'; exact ih h₂'

private theorem resolvesTo_unwrapDelayed (A : Agree c ctx) {e} :
    ∀ fuel seen id, ctx.getType (unwrapDelayed fuel ctx seen id) = some e →
      (∀ s r, e = .delayed s r → r = 0) → ResolvesTo c id e
  | 0, _, id, h, hnd => by unfold unwrapDelayed at h; exact .direct (by rw [A.types, h]) hnd
  | n + 1, seen, id, h, hnd => by
    unfold unwrapDelayed at h
    split at h
    · exact .direct (by rw [A.types, h]) hnd
    · cases hg : ctx.getType id with
      | none => simp [hg] at h
      | some e0 =>
        simp only [hg] at h
        cases e0
        all_goals first | (rw [hg] at h; cases h; exact .direct (by rw [A.types, hg]) hnd) | skip
        case delayed s r =>
          simp only [] at h
          split at h
          · next hr =>
            rw [hg] at h; cases h
            exact .direct (by rw [A.types, hg]) (fun _ _ eq => by cases eq; simpa using hr)
          · next hr =>
            exact .step (by rw [A.types, hg]) (by simpa using hr) (resolvesTo_unwrapDelayed A n _ r h hnd)

theorem resolvesTo_of_entryOf (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {id e}
    (he : entryOf ctx id = some e) : ResolvesTo c id e := by
  have hnd : ∀ s r, e = .delayed s r → r = 0 := fun s r eq => Ac.resolvedFinal id s r (eq ▸ he)
  unfold entryOf resolvedId at he
  cases hg : ctx.getType id with
  | none => simp [hg] at he
  | some e0 =>
    simp only [hg] at he
    cases e0
    all_goals first | (rw [hg] at he; cases he; exact .direct (by rw [A.types, hg]) hnd) | skip
    case delayed s r =>
      simp only [] at he
      split at he
      · next hr =>
        rw [hg] at he; cases he
        exact .direct (by rw [A.types, hg]) (fun _ _ eq => by cases eq; simpa using hr)
      · next hr =>
        exact .step (by rw [A.types, hg]) (by simpa using hr) (resolvesTo_unwrapDelayed A _ _ r he hnd)

theorem entryOf_of_resolvesTo (A : Agree c ctx) {rank} (Ac : Acyclic ctx rank) {id e} (h : ResolvesTo c id e) :
    entryOf ctx id = some e := by
  induction h with
  | @direct t e' ht hnd =>
    rw [A.types] at ht
    cases e'
    case delayed s r => simp [entryOf, resolvedId, ht, hnd s r rfl]
    all_goals simp [entryOf, resolvedId, ht]
  | step ht hr _ ih =>
    rw [A.types] at ht
    unfold entryOf at ih ⊢
    rw [← Ac.resolvedLink _ _ _ ht hr]
    exact ih

/-! ## `admitsUndefined` and `checkSubtypeWithUndef` -/

theorem isUnknown_denotesK (A : Agree c ctx) {k id w} (h : isUnknown ctx id = true) (hp : Proper w) :
    DenotesK k c id w := by
  cases k with
  | zero => exact denotesK_zero.mpr hp
  | succ k =>
    unfold isUnknown at h
    cases he : entryOf ctx id with
    | none => simp [he] at h
    | some e =>
      simp only [he] at h
      cases e <;> simp at h
      exact entryOf_denotesK A he hp trivial

theorem admitsUndefined_sem (A : Agree c ctx) :
    ∀ fuel seen id k, admitsUndefined fuel ctx seen id = true → DenotesK k c id VAL_UNDEFINED
  | 0, _, _, _, h => by simp [admitsUndefined] at h
  | n + 1, seen, id, k, h => by
    cases k with
    | zero => exact denotesK_zero.mpr proper_undefined
    | succ k =>
      unfold admitsUndefined at h
      simp only [] at h
      split at h
      · cases h
      · cases hg : ctx.getType (resolvedId ctx id) with
        | none => simp [hg] at h
        | some e =>
          simp only [hg] at h
          cases e <;> simp only [Bool.false_eq_true] at h
          case undefined | void => exact entryOf_denotesK A hg proper_undefined decode_specials.2.1
          case unknown => exact entryOf_denotesK A hg proper_undefined trivial
          case union ms =>
            obtain ⟨m, hm, ha⟩ := List.any_eq_true.mp h
            exact entryOf_denotesK A hg proper_undefined ⟨m, hm, admitsUndefined_sem A n _ m (k + 1) ha⟩
          case intersection ms =>
            exact entryOf_denotesK A hg proper_undefined fun m hm =>
              admitsUndefined_sem A n _ m (k + 1) (List.all_eq_true.mp h m hm)

theorem checkSubtypeWithUndef_sem (A : Agree c ctx) {k : Nat} {r : Rel}
    (hr : ∀ p q, r p q = true → ∀ v, DenotesK k c p v → DenotesK k c q v) :
    ∀ fuel rawSub rawSup subU supU,
      checkSubtypeWithUndef fuel ctx r rawSub rawSup subU supU = true →
      ∀ v, Proper v → (DenotesK k c rawSub v ∨ (subU = true ∧ (decode v matches .undefined))) →
      (DenotesK k c rawSup v ∨ (supU = true ∧ (decode v matches .undefined)))
  | 0, _, _, _, _, h, _, _, _ => by simp [checkSubtypeWithUndef] at h
  | n + 1, rawSub, rawSup, subU, supU, h, v, hp, hv => by
    unfold checkSubtypeWithUndef at h
    cases subU with
    | true =>
      simp only [↓reduceIte, Bool.and_eq_true, Bool.or_eq_true] at h
      obtain ⟨h1, h2⟩ := h
      rcases hv with hsub | ⟨-, hundef⟩
      · exact checkSubtypeWithUndef_sem A hr n rawSub rawSup false supU h2 v hp (.inl hsub)
      · rcases h1 with rfl | hadm
        · exact .inr ⟨rfl, hundef⟩
        · rw [decode_undefined_eq hundef]
          exact .inl (admitsUndefined_sem A _ _ rawSup k hadm)
    | false =>
      simp only [Bool.false_eq_true, ↓reduceIte] at h
      rcases hv with hsub | ⟨hc, -⟩
      · cases supU with
        | false =>
          simp only [Bool.not_false, ↓reduceIte] at h
          exact .inl (hr rawSub rawSup h v hsub)
        | true =>
          simp only [Bool.not_true, Bool.false_eq_true, ↓reduceIte] at h
          cases k with
          | zero => exact .inl (denotesK_zero.mpr hp)
          | succ k =>
            obtain ⟨e, he, -, hs⟩ := denotesK_entryOf A hsub
            unfold entryOf at he
            rw [he] at h
            simp only [] at h
            cases e
            case never => exact hs.elim
            case undefined => exact .inr ⟨rfl, hs⟩
            case union ms =>
              obtain ⟨m, hm, hdm⟩ := hs
              exact checkSubtypeWithUndef_sem A hr n m rawSup false true
                (List.all_eq_true.mp h m hm) v hp (.inl hdm)
            all_goals exact .inl (hr _ rawSup h v (denotesK_resolvedId A hsub))
      · cases hc

/-! ## Literals (poison canary 1) -/

/-- `checkLiteral` is sound: a literal's values are values of every type it accepts. -/
theorem checkLiteral_sem (A : Agree c ctx) (F : IEEE) {k : Nat}
    {prev : (j : Nat) → j ≤ k → TypeId → Word → Prop} {R P : TypeId → Word → Prop} {lit sup w}
    (hs : StepEntry c prev R w (.lit lit)) (h : checkLiteral ctx lit sup = true) : StepEntry c prev P w sup := by
  cases lit with
  | string v =>
    cases sup
    all_goals simp only [checkLiteral, Bool.false_eq_true] at h
    case string => exact ⟨v, hs⟩
    case lit l =>
      cases l <;> simp only [Bool.false_eq_true, beq_iff_eq] at h
      subst h; exact hs
    case template hd sp => exact ⟨v, hs, A.template _ _ _ h⟩
  | number x =>
    cases sup
    all_goals simp only [checkLiteral, Bool.false_eq_true] at h
    case number => exact number_of_isNumber (c := c) (p := fun n => (n == x) = true) hs
    case lit l =>
      cases l <;> simp only [Bool.false_eq_true, Bool.or_eq_true, Bool.and_eq_true] at h
      obtain ⟨n, hn, hx⟩ := isNumber_decode (c := c) (p := fun n => (n == x) = true) hs
      rcases h with h | ⟨hnan, -⟩
      · exact isNumber_of (c := c) hn (F.trans _ _ _ hx h)
      · rw [F.nan n x hnan] at hx; cases hx
  | boolean b =>
    cases sup
    all_goals simp only [checkLiteral, Bool.false_eq_true] at h
    case boolean => show (decode w matches .bool _) = true; rw [show decode w = .bool b from hs]
    case lit l =>
      cases l <;> simp only [Bool.false_eq_true, beq_iff_eq] at h
      subst h; exact hs
  | bigint s =>
    cases sup
    all_goals simp only [checkLiteral, Bool.false_eq_true] at h
    case bigint => obtain ⟨n, hn, -⟩ := hs; exact ⟨n, hn⟩
    case lit l =>
      cases l <;> simp only [Bool.false_eq_true, beq_iff_eq] at h
      subst h; exact hs

/-! ## Disjoint value domains (F11; poison canary 2) -/

/-- The value domain of a word, as `disjointDomain` names them. -/
def domOf (c : Spec.Ctx) (w : Word) : Option Subtype.Domain :=
  match decode w with
  | .undefined => some .undefined
  | .null => some .null
  | .bool _ => some .boolean
  | .number _ => some .number
  | .heap r =>
    match c.heap r with
    | some (.str _) => some .string
    | some (.big _) => some .bigint
    | some (.closure _) => some .function
    | some (.cell _) | some (.array _) | some (.record _ _ _) => some .refObject
    | some (.i64Box _) | none => none
  | _ => none

/-- `d` holds `w`: its own domain, or a structural row holding a closure, a cell, an array or a record. -/
def InDomain (c : Spec.Ctx) (w : Word) (d : Subtype.Domain) : Prop :=
  domOf c w = some d ∨ (d = .anyObject ∧ (domOf c w = some .function ∨ domOf c w = some .refObject))

theorem domOf_obj {w : Word} {o : Obj} (h : c.obj w = some o) :
    domOf c w = match o with
      | .str _ => some .string | .big _ => some .bigint | .closure _ => some .function
      | .cell _ | .array _ | .record _ _ _ => some .refObject | .i64Box _ => none := by
  obtain ⟨r, hr, ho⟩ := obj_heap h
  unfold domOf; rw [hr]; simp only [ho]; cases o <;> rfl

theorem inDomain_object {w : Word} (h : ∃ o, c.obj w = some o ∧ (match o with | .str _ | .big _ | .i64Box _ => False | _ => True)) :
    InDomain c w .anyObject := by
  obtain ⟨o, ho, hk⟩ := h
  have := domOf_obj ho
  cases o <;> simp_all [InDomain]

/-- A row that is neither the `{}` top nor admits primitives (or is callable/constructible) holds only heap objects. -/
theorem object_core (A : Agree c ctx) {k : Nat} {prev : (j : Nat) → j ≤ k → TypeId → Word → Prop}
    {R : TypeId → Word → Prop} {ms cs ks si ni fl w}
    (h1 : cs ≠ [] ∨ ks ≠ [] ∨ (fl &&& 1 = 0 ∧ primitiveAdmits (.object ms cs ks si ni fl) = 0))
    (hs : StepEntry c prev R w (.object ms cs ks si ni fl)) :
    (∃ o, c.obj w = some o ∧ (match o with | .str _ | .big _ | .i64Box _ => False | _ => True)) ∧
      (cs = [] ∨ ∃ props, c.obj w = some (.closure props)) ∧
      (ks = [] ∨ ∃ props, c.obj w = some (.closure props)) := by
  rcases hs with ⟨hc, hk, hf, -⟩ | ⟨hc, hk, ha⟩ | ⟨hc1, -, hc3, hc4, -⟩
  · rcases h1 with h | h | ⟨hfl, -⟩
    · exact absurd hc h
    · exact absurd hk h
    · exact absurd hfl hf
  · rcases h1 with h | h | ⟨-, hadm⟩
    · exact absurd hc h
    · exact absurd hk h
    · rw [A.admitsRow] at hadm; rw [hadm] at ha; exact absurd ha (A.admitsNone w)
  · exact ⟨hc1, hc3.imp_right (·.1), hc4.imp_right (·.1)⟩

theorem disjointDomain_sem (A : Agree c ctx) {k : Nat} {prev : (j : Nat) → j ≤ k → TypeId → Word → Prop}
    {R : TypeId → Word → Prop} {e d w} (h : disjointDomain e = some d)
    (hs : StepEntry c prev R w e) : InDomain c w d := by
  cases e <;> simp only [disjointDomain, litDomain, Option.some.injEq, reduceCtorEq] at h
  all_goals try subst h
  case void | undefined | null =>
    left; revert hs; simp only [StepEntry]; unfold domOf
    cases decode w <;> simp
  case boolean =>
    left; revert hs; simp only [StepEntry]; unfold domOf
    cases decode w <;> simp
  case number =>
    left; revert hs; simp only [StepEntry]; unfold domOf
    cases decode w <;> simp
  case bigint => obtain ⟨n, hn⟩ := hs; left; rw [domOf_obj hn]
  case string => obtain ⟨s, hs⟩ := hs; left; rw [domOf_obj hs]
  case template => obtain ⟨s, hs, -⟩ := hs; left; rw [domOf_obj hs]
  case wellknownSym => exact hs.elim
  case func => obtain ⟨⟨props, ho⟩, -⟩ := hs; left; rw [domOf_obj ho]
  case «class» => obtain ⟨_, _, _, _, ho, -⟩ := hs; left; rw [domOf_obj ho]
  case polyThis => obtain ⟨_, _, _, ho, -⟩ := hs; left; rw [domOf_obj ho]
  case array => obtain ⟨xs, ho, -⟩ := hs; left; rw [domOf_obj ho]
  case tuple => obtain ⟨xs, ho, -⟩ := hs; left; rw [domOf_obj ho]
  case lit l =>
    cases l
    · left; rw [domOf_obj hs]
    · left; obtain ⟨n, hn, -⟩ := isNumber_decode (c := c) (p := fun n => (n == _) = true) hs; unfold domOf; rw [hn]
    · left; unfold domOf; rw [show decode w = _ from hs]
    · obtain ⟨n, hn, -⟩ := hs; left; rw [domOf_obj hn]
  case object ms cs ks si ni fl =>
    split at h
    · cases h
    · next hn =>
      simp only [Bool.or_eq_true, bne_iff_ne, ne_eq, not_or, Decidable.not_not, OBJ_FLAG_NONNULLISH_TOP] at hn
      obtain ⟨hobj, hcall, -⟩ := object_core A (.inr (.inr hn)) hs
      split at h
      · next hc =>
        cases h
        rcases hcall with hcall | ⟨props, ho⟩
        · simp [hcall] at hc
        · left; rw [domOf_obj ho]
      · split at h
        · cases h
        · cases h; exact inDomain_object hobj

theorem domains_apart {w : Word} {x y : Subtype.Domain} (hx : InDomain c w x) (hy : InDomain c w y)
    (h : domainsMeet x y = false) : False := by
  unfold InDomain at hx hy
  cases x <;> cases y <;> simp_all [domainsMeet]

theorem primitive_apart {w : Word} {d : Option Subtype.Domain} (hp : primitiveDomain d = true) {x}
    (hd : d = some x) (hx : InDomain c w x)
    (ho : ∃ o, c.obj w = some o ∧ (match o with | .str _ | .big _ | .i64Box _ => False | _ => True)) : False := by
  subst hd
  have := inDomain_object ho
  unfold InDomain at hx this
  cases x <;> simp_all [primitiveDomain]

theorem domainsDisjoint_sem (A : Agree c ctx) {k : Nat} {prev : (j : Nat) → j ≤ k → TypeId → Word → Prop}
    {R R' : TypeId → Word → Prop} {a b w}
    (ha : StepEntry c prev R w a) (hb : StepEntry c prev R' w b) (h : domainsDisjoint a b = true) : False := by
  unfold domainsDisjoint at h
  simp only [Bool.or_eq_true, Bool.and_eq_true] at h
  rcases h with (h | ⟨hk, hp⟩) | ⟨hk, hp⟩
  · revert h
    cases hda : disjointDomain a with
    | none => simp
    | some x =>
      cases hdb : disjointDomain b with
      | none => simp
      | some y =>
        intro h
        simp only [Bool.not_eq_true'] at h
        exact domains_apart (disjointDomain_sem A hda ha) (disjointDomain_sem A hdb hb) h
  · cases a <;> simp at hk
    cases hdb : disjointDomain b with
    | none => simp [hdb, primitiveDomain] at hp
    | some y => exact primitive_apart (hdb ▸ hp) rfl (disjointDomain_sem A hdb hb) ha
  · cases b <;> simp at hk
    cases hda : disjointDomain a with
    | none => simp [hda, primitiveDomain] at hp
    | some y => exact primitive_apart (hda ▸ hp) rfl (disjointDomain_sem A hda ha) hb

theorem litsDisjoint_sem (A : Agree c ctx) (F : IEEE) {k : Nat} {prev : (j : Nat) → j ≤ k → TypeId → Word → Prop}
    {R R' : TypeId → Word → Prop} {la lb w}
    (ha : StepEntry c prev R w (.lit la)) (hb : StepEntry c prev R' w (.lit lb)) (h : litsDisjoint la lb = true) : False := by
  have da := disjointDomain_sem A (d := litDomain la) rfl ha
  have db := disjointDomain_sem A (d := litDomain lb) rfl hb
  cases la <;> cases lb
  all_goals first | (refine domains_apart da db ?_; simp [litDomain, domainsMeet]; done) | skip
  case string.string x y =>
    have hx : c.obj w = some (.str x) := ha
    have hy : c.obj w = some (.str y) := hb
    rw [hx] at hy; cases hy; simp [litsDisjoint] at h
  case number.number x y =>
    obtain ⟨n, hn, hx⟩ := isNumber_decode (c := c) (p := fun n => (n == x) = true) ha
    obtain ⟨n', hn', hy⟩ := isNumber_decode (c := c) (p := fun n => (n == y) = true) hb
    rw [hn] at hn'; cases hn'
    simp only [litsDisjoint, Bool.not_eq_true', Bool.or_eq_false_iff] at h
    rw [F.trans _ _ _ (F.symm _ _ hx) hy] at h; cases h.1
  case boolean.boolean x y =>
    have hx : decode w = .bool x := ha
    have hy : decode w = .bool y := hb
    rw [hx] at hy; cases hy; simp [litsDisjoint] at h
  case bigint.bigint x y =>
    obtain ⟨n, hn, hx⟩ := ha; obtain ⟨n', hn', hy⟩ := hb
    rw [hn] at hn'; cases hn'; subst hx; subst hy; simp [litsDisjoint] at h

theorem leavesDisjoint_sem (A : Agree c ctx) (F : IEEE) {k : Nat} {prev : (j : Nat) → j ≤ k → TypeId → Word → Prop}
    {R R' : TypeId → Word → Prop} {a b w}
    (ha : StepEntry c prev R w a) (hb : StepEntry c prev R' w b) (h : leavesDisjoint a b = true) : False := by
  unfold leavesDisjoint at h
  split at h
  · split at h
    · exact litsDisjoint_sem A F ha hb h
    · exact domainsDisjoint_sem A ha hb h
  · exact domainsDisjoint_sem A ha hb h

/-- `areDefinitelyDisjoint` is sound: no word inhabits both types at step `k + 1`. -/
theorem areDefinitelyDisjoint_semK (A : Agree c ctx) (F : IEEE) {k w} :
    ∀ fuel a b, areDefinitelyDisjoint fuel ctx a b = true →
      DenotesK (k + 1) c a w → DenotesK (k + 1) c b w → False
  | 0, _, _, h, _, _ => by simp [areDefinitelyDisjoint] at h
  | n + 1, a, b, h, hda, hdb => by
    obtain ⟨ea, hea, -, hsa⟩ := denotesK_entryOf A hda
    obtain ⟨eb, heb, -, hsb⟩ := denotesK_entryOf A hdb
    unfold areDefinitelyDisjoint at h
    simp only [hea, heb] at h
    by_cases hna : ea = .never
    · subst hna; exact hsa
    by_cases hnb : eb = .never
    · subst hnb; exact hsb
    simp only [Bool.or_false, Bool.false_eq_true, ↓reduceIte] at h
    split at h
    · next ms =>
      obtain ⟨m, hm, hdm⟩ := hsb
      exact areDefinitelyDisjoint_semK A F n a m (List.all_eq_true.mp h m hm) hda hdm
    · split at h
      · next ms =>
        obtain ⟨m, hm, hdm⟩ := hsa
        exact areDefinitelyDisjoint_semK A F n m b (List.all_eq_true.mp h m hm) hdm hdb
      · exact leavesDisjoint_sem A F hsa hsb h

/-- `areDefinitelyDisjoint` is sound against `Denotes`: no word inhabits both types. -/
theorem areDefinitelyDisjoint_sem (A : Agree c ctx) (F : IEEE) {fuel a b w}
    (h : areDefinitelyDisjoint fuel ctx a b = true) (hda : Denotes c a w) (hdb : Denotes c b w) : False :=
  areDefinitelyDisjoint_semK A F fuel a b h (hda 1) (hdb 1)

theorem smallUnionArms_entry {m arms} (h : smallUnionArms ctx m = some arms) : entryOf ctx m = some (.union arms) := by
  unfold smallUnionArms at h
  revert h
  cases entryOf ctx m with
  | none => simp
  | some e => cases e <;> simp

/-- The distribution of a left intersection over its first small union factor is sound at step `k + 1`. -/
theorem distributeIntersection_semK (A : Agree c ctx) (F : IEEE) {k : Nat} {r : Rel} {Y : TypeId} {w} {G : Prop} :
    ∀ before rest, (∀ m ∈ before ++ rest, DenotesK (k + 1) c m w) → distributeIntersection ctx r before rest Y = true →
      (∀ m ∈ rest, ∀ arms, smallUnionArms ctx m = some arms → ∀ arm ∈ arms, r arm Y = true → DenotesK (k + 1) c arm w → G) → G
  | _, [], _, h, _ => by simp [distributeIntersection] at h
  | before, m :: after, hall, h, cont => by
    unfold distributeIntersection at h
    simp only [] at h
    split at h
    · next arms harms =>
      have hdm := hall m (List.mem_append.mpr (.inr (List.mem_cons.mpr (.inl rfl))))
      obtain ⟨e, he, -, hs⟩ := denotesK_entryOf A hdm
      rw [smallUnionArms_entry harms] at he
      cases he
      obtain ⟨arm, harm, hdarm⟩ := hs
      have := List.all_eq_true.mp h arm harm
      simp only [Bool.or_eq_true, List.any_eq_true] at this
      rcases this with ⟨o, ho, hd⟩ | hr
      · exact (areDefinitelyDisjoint_semK A F _ _ _ hd hdarm
          (hall o (List.mem_append.mpr ((List.mem_append.mp ho).imp id (List.mem_cons_of_mem _))))).elim
      · exact cont m (List.mem_cons.mpr (.inl rfl)) arms harms arm harm hr hdarm
    · exact distributeIntersection_semK A F (before ++ [m]) after (fun x hx => hall x (by simpa using hx)) h
        (fun x hx => cont x (List.mem_cons_of_mem _ hx))

theorem distributeIntersection_sem (A : Agree c ctx) (F : IEEE) {r : Rel} {Y : TypeId} {w} {G : Prop}
    {before rest} (hall : ∀ m ∈ before ++ rest, Denotes c m w) (h : distributeIntersection ctx r before rest Y = true)
    (cont : ∀ m ∈ rest, ∀ arms, smallUnionArms ctx m = some arms → ∀ arm ∈ arms, r arm Y = true → DenotesK 1 c arm w → G) : G :=
  distributeIntersection_semK A F before rest (fun m hm => hall m hm 1) h cont

/-! ## Finite string expansion -/

/-- What template matching means for a finite expansion (a host contract on `matchTemplate` / `Ctx.template`): a text that
    matches is one of the texts the generated `expandFiniteStrings` lists. The matcher calls that expansion for its holes. The
    contract says nothing about a hole without one (`number`, `string`) and must not range over other expansion functions:
    a function that lists no text would then reject every number. -/
def TemplateSpans (c : Spec.Ctx) (ctx : Subtype.Ctx) : Prop :=
  ∀ fuel seen head spans xs s, expandSpans (expandFiniteStrings fuel ctx seen) [head] spans = some xs →
    c.template s head spans → s ∈ xs

theorem text_unique {v : Word} {s t : String} (hs : c.text v s) (ht : c.text v t) : s = t := by
  unfold Ctx.text at hs ht; rw [hs] at ht; cases ht; rfl

theorem enumStrings_mem : ∀ {ms : List EnumMemberValue} {vs : List String} {n s},
    enumStrings ms = some vs → EnumMemberValue.string n s ∈ ms → s ∈ vs
  | [], _, _, _, _, hm => by cases hm
  | m :: ms, vs, n, s, h, hm => by
    unfold enumStrings at h
    cases m with
    | number => simp at h
    | string n' v =>
      cases e : enumStrings ms with
      | none => simp [e] at h
      | some ws =>
        simp only [e, Option.some.injEq] at h
        subst h
        rcases List.mem_cons.mp hm with hm | hm
        · cases hm; exact List.mem_cons_self
        · exact List.mem_cons_of_mem _ (enumStrings_mem e hm)

theorem enumStrings_number : ∀ {ms : List EnumMemberValue} {vs : List String} {n x},
    enumStrings ms = some vs → EnumMemberValue.number n x ∉ ms
  | [], _, _, _, _, hm => by cases hm
  | m :: ms, vs, n, x, h, hm => by
    unfold enumStrings at h
    cases m with
    | number => simp at h
    | string n' v =>
      cases e : enumStrings ms with
      | none => simp [e] at h
      | some ws =>
        rcases List.mem_cons.mp hm with hm | hm
        · cases hm
        · exact enumStrings_number e hm

theorem expandArms_mem {expand : TypeId → Option (List String)} :
    ∀ {out ms xs}, expandArms expand out ms = some xs →
      (∀ t ∈ out, t ∈ xs) ∧ ∀ m ∈ ms, ∃ ys, expand m = some ys ∧ ∀ t ∈ ys, t ∈ xs
  | out, [], xs, h => by
    simp only [expandArms, Option.some.injEq] at h; subst h; exact ⟨fun _ h => h, fun _ hm => by cases hm⟩
  | out, m :: ms, xs, h => by
    unfold expandArms at h
    simp only [] at h
    split at h
    · next ys hy =>
      split at h
      · cases h
      · obtain ⟨h1, h2⟩ := expandArms_mem h
        refine ⟨fun t ht => h1 t (List.mem_append_left _ ht), fun m' hm' => ?_⟩
        rcases List.mem_cons.mp hm' with rfl | hm'
        · exact ⟨ys, hy, fun t ht => h1 t (List.mem_append_right _ ht)⟩
        · exact h2 m' hm'
    · cases h

/-- A finite expansion lists every string of the type at step 1 (and therefore under `Denotes`). -/
theorem expandFiniteStrings_semK (A : Agree c ctx) (TS : TemplateSpans c ctx) :
    ∀ fuel seen id xs v t, expandFiniteStrings fuel ctx seen id = some xs → DenotesK 1 c id v → c.text v t → t ∈ xs
  | 0, _, _, _, _, _, h, _, _ => by simp [expandFiniteStrings] at h
  | n + 1, seen, id, xs, v, t, h, hd, ht => by
    obtain ⟨e, he, -, hs⟩ := denotesK_entryOf A hd
    unfold expandFiniteStrings at h
    simp only [] at h
    split at h
    · cases h
    · unfold entryOf at he
      rw [he] at h
      simp only [] at h
      cases e <;> simp only [Option.some.injEq, reduceCtorEq] at h
      case never => exact hs.elim
      case lit l =>
        cases l <;> simp only [Option.some.injEq, reduceCtorEq] at h
        subst h
        exact List.mem_singleton.mpr (text_unique ht hs)
      case enum d nm ms =>
        obtain ⟨m, hm, hmn, hmv⟩ := hs
        have hma : m ∈ (if nm == "" then ms else ms.filter (fun m => m.name == nm)) := by
          split
          · exact hm
          · next hne =>
            refine List.mem_filter.mpr ⟨hm, ?_⟩
            rcases hmn with rfl | rfl
            · simp at hne
            · simp
        cases m with
        | number nn x => exact absurd hma (enumStrings_number h)
        | string nn s => exact (text_unique ht hmv) ▸ enumStrings_mem h hma
      case union ms =>
        obtain ⟨m, hm, hdm⟩ := hs
        obtain ⟨-, h2⟩ := expandArms_mem h
        obtain ⟨ys, hy, hys⟩ := h2 m hm
        exact hys t (expandFiniteStrings_semK A TS n _ m ys v t hy hdm ht)
      case template hd sp =>
        obtain ⟨s, hsv, hst⟩ := hs
        exact (text_unique ht hsv) ▸ TS n _ hd sp xs s h hst

theorem expandFiniteStrings_sem (A : Agree c ctx) (TS : TemplateSpans c ctx) {fuel seen id xs v t}
    (h : expandFiniteStrings fuel ctx seen id = some xs) (hd : Denotes c id v) (ht : c.text v t) : t ∈ xs :=
  expandFiniteStrings_semK A TS fuel seen id xs v t h (hd 1) ht

theorem expandFiniteStrings_complete (A : Agree c ctx) (TS : TemplateSpans c ctx) {id xs v t}
    (h : expandFiniteStrings SUBTYPE_FUEL ctx [] id = some xs) (hd : Denotes c id v) (ht : c.text v t) : t ∈ xs :=
  expandFiniteStrings_sem A TS h hd ht

/-- Every string value of type `id` is one of the listed texts. -/
def TextCovered (c : Spec.Ctx) (id : TypeId) (xs : List String) : Prop :=
  ∀ v t, Denotes c id v → c.text v t → t ∈ xs

/-- The production call (`subtypeStep`, `hir/types/template-match.ts`): root fuel and an empty visited list. -/
theorem expand_covers (A : Agree c ctx) (TS : TemplateSpans c ctx) {id xs}
    (h : expandFiniteStrings SUBTYPE_FUEL ctx [] id = some xs) : TextCovered c id xs :=
  fun _ _ hd ht => expandFiniteStrings_complete A TS h hd ht

end LithFormal.Subtype.Sem
