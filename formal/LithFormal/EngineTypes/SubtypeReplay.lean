import LithFormal.EngineTypes.SubtypeSemRules
import LithFormal.EngineTypes.Inhabitation

namespace LithFormal.Subtype.Sem
open LithFormal.EngineTypes LithFormal.EmitTs LithFormal.Spec
set_option lith.tsFile "hir/types/subtype.gen.ts"

structure SubtypeEdge where
  rawSub : TypeId
  rawSup : TypeId
  sub : TypeId
  sup : TypeId

ts_interface SubtypeEdge

/-- Diagonal pairs are implicit. No lookup oracle, ordering or uniqueness assumption. -/
private ts_def related (ctx : Subtype.Ctx) (edges : List SubtypeEdge) (x y : TypeId) : Bool :=
  let a := resolvedId ctx x
  let b := resolvedId ctx y
  a == b || edges.any (fun e => e.sub == a && e.sup == b)

private ts_def terminal (ctx : Subtype.Ctx) (id : TypeId) : Bool :=
  let entry := ctx.getType id
  match entry with
  | none => false
  | some e =>
    match e with
    | TypeEntry.delayed _ r => r == 0
    | _ => true

/-- Constructor children may recurse. Only LeftEdge targets need a smaller
rank after normalization. Zero is the absent constraint, with rank zero. -/
private ts_def descends (ctx : Subtype.Ctx) (lt : Rel) (u : TypeId) (e : TypeEntry) : Bool :=
  match e with
  | .union ms | .intersection ms => ms.all (fun x => lt (resolvedId ctx x) u)
  | .tparam _ _ k _ => lt (resolvedId ctx k) u
  | .iface d args _ =>
    let body := expandInterface ctx d args
    match body with
    | some x => lt (resolvedId ctx x) u
    | none => true
  | .«class» d args =>
    let body := expandNominal ctx d args
    match body with
    | some x => lt (resolvedId ctx x) u
    | none => true
  | .polyThis d =>
    let body := expandNominal ctx d []
    match body with
    | some x => lt (resolvedId ctx x) u
    | none => true
  | _ => true

ts_def subtypeRowOk (ctx : Subtype.Ctx) (lt : Rel) (u : TypeId) : Bool :=
  let entry := ctx.getType u
  match entry with
  | none => true
  | some e =>
    match e with
    | TypeEntry.delayed _ r => r == 0 || (terminal ctx (resolvedId ctx u) && resolvedId ctx r == resolvedId ctx u)
    | _ => descends ctx lt u e

def rankLt (rank : TypeId → Nat) : Rel := fun x y => decide (rank x < rank y)

theorem rows_acyclic {ctx : Subtype.Ctx} {rank : TypeId → Nat}
    (rows : ∀ u, subtypeRowOk ctx (rankLt rank) u = true) : Acyclic ctx rank := by
  have final : ∀ y s r, entryOf ctx y = some (.delayed s r) → r = 0 := by
    intro y s r he
    unfold entryOf at he
    by_cases h : ∃ sp t, ctx.getType y = some (.delayed sp t) ∧ t ≠ 0
    · obtain ⟨sp, t, hg, ht⟩ := h
      have ok := rows y
      simp [subtypeRowOk, hg, ht, terminal, he] at ok
      exact ok.1
    · rw [resolvedId_self (fun sp t hg => Classical.byContradiction fun ht => h ⟨sp,t,hg,ht⟩)] at he
      exact Classical.byContradiction fun hr => h ⟨s,r,he,hr⟩
  refine ⟨?_, fun y => resolvedId_self (final y), ?_, final⟩
  · intro u x hx
    have ok := rows u
    unfold LeftEdge at hx
    cases hg : ctx.getType u with
    | none => simp [hg] at hx
    | some e =>
      cases e <;> simp [hg] at hx
      all_goals simp [subtypeRowOk, hg, descends, rankLt, hx] at ok
      all_goals first | exact ok | exact ok x hx | subst x; exact ok
  · intro y s r hg hr
    have ok := rows y
    simp [subtypeRowOk, hg, hr] at ok
    exact ok.2

/- Fresh DFS state per replay. The visitor uses subtypeRowOk for every
    reachable non-constructor dependency, including live expansions. -/
set_option linter.unusedVariables false in
ts_host subtypeOrder (ctx : Subtype.Ctx) : TypeId → Bool from "hir/types/subtype-driver.ts"

/-- The root may use one more unfolding than the relation. Leaves and reflexive children need no explicit edges. -/
ts_def replaySubtype (ctx : Subtype.Ctx) (edges : List SubtypeEdge) (x y : TypeId) : Bool :=
  let a := resolvedId ctx x
  let b := resolvedId ctx y
  let visit := subtypeOrder ctx
  visit x && visit y && visit a && visit b && terminal ctx a && terminal ctx b &&
    edges.all (fun e => visit e.rawSub && visit e.rawSup && visit e.sub && visit e.sup &&
      resolvedId ctx e.rawSub == e.sub && resolvedId ctx e.rawSup == e.sup &&
      terminal ctx e.sub && terminal ctx e.sup &&
      subtypeStep ctx (fun p q => related ctx edges p q) e.sub e.sup) &&
    subtypeStep ctx (fun p q => related ctx edges p q) a b

/-- A successful replay supplies both driver premises, including normalization
of recursive requests that never appeared literally in the certificate. -/
theorem replay_denotes_sound {c : Spec.Ctx} {ctx : Subtype.Ctx}
    (A : Agree c ctx) (F : IEEE) (W : TableWF c ctx) (TS : TemplateSpans c ctx)
    {rank : TypeId → Nat} (rows : ∀ u, subtypeRowOk ctx (rankLt rank) u = true)
    {edges : List SubtypeEdge} {a b w} (h : replaySubtype ctx edges a b = true)
    (hw : Denotes c a w) : Denotes c b w := by
  have Ac := rows_acyclic rows
  simp only [replaySubtype, Bool.and_eq_true, List.all_eq_true] at h
  let check : Rel := fun x y => related ctx edges x y ||
    (resolvedId ctx a == resolvedId ctx x && resolvedId ctx b == resolvedId ctx y)
  have le : Le (related ctx edges) check := fun x y hr => by simp [check, hr]
  refine checker_denotes_sound A F W TS Ac (check := check) ?_ ?_ (a := a) (by simp [check]) hw
  · intro x y hxy
    simp only [check, related, Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq, List.any_eq_true] at hxy
    rcases hxy with ((eq | ⟨e, he, hs, ht⟩) | ⟨hs, ht⟩)
    · simp [subtypeStep, eq]
    · rw [← hs, ← ht]
      exact subtypeStep_mono le (h.1.2 e he).2
    · rw [← hs, ← ht]
      exact subtypeStep_mono le h.2
  · intro x y
    simp only [check, related, Ac.resolvedFix]

/-! FrozenClassHierarchy produces invariant slots. A path that only forwards,
reorders, duplicates, drops or fixes arguments composes to a list of selectors.
The host supplies the same path for instances and declarations. This eliminates
the variance entailment of Agree.projectCompose on these paths, even when two
distinct IDs denote the same set. Compound substitutions need congruence too. -/
inductive Selector where
  | param (index : Nat)
  | fixed (id : TypeId)

def projectSlots (xs : List TypeId) : List Selector → Option (List TypeId)
  | [] => some []
  | .param i :: rest => do
    let a ← xs[i]?
    return a :: (← projectSlots xs rest)
  | .fixed a :: rest => do return a :: (← projectSlots xs rest)

private theorem invariant_get {D : TypeId → Word → Prop} {xs ys : List TypeId} {i b k : Nat}
    (fit : ArgsVarianceFit D (fun _ => .invariant) k xs ys) (hy : ys[i]? = some b) :
    ∃ a, xs[i]? = some a ∧ ArgFits D .invariant a b := by
  induction ys generalizing xs i k with
  | nil => simp at hy
  | cons y ys ih =>
    cases xs with
    | nil => contradiction
    | cons x xs =>
      cases i with
      | zero => simp at hy; subst b; exact ⟨x, rfl, fit.1⟩
      | succ i => simpa using ih (xs := xs) (i := i) (k := k+1) fit.2 (by simpa using hy)

theorem invariant_projection {D : TypeId → Word → Prop} {xs ys mid : List TypeId}
    {path : List Selector} (fit : ArgsVarianceFit D (fun _ => .invariant) 0 xs ys)
    (out : projectSlots ys path = some mid) (k : Nat) :
    ∃ p, projectSlots xs path = some p ∧ p.length = mid.length ∧
      ArgsVarianceFit D (fun _ => .invariant) k p mid := by
  induction path generalizing k mid with
  | nil => simp [projectSlots] at out; subst mid; exact ⟨[], rfl, rfl, trivial⟩
  | cons sel rest ih =>
    cases ht : projectSlots ys rest with
    | none => cases sel <;> simp [projectSlots, ht, bind, Option.bind] at out <;> split at out <;> contradiction
    | some tail =>
      obtain ⟨p, hp, len, ok⟩ := ih ht (k+1)
      cases sel with
      | fixed a =>
        simp [projectSlots, ht] at out
        subst mid
        exact ⟨a :: p, by simp [projectSlots, hp], by simp [len], fun _ => Iff.rfl, ok⟩
      | param i =>
        cases hy : ys[i]? with
        | none => simp [projectSlots, hy] at out
        | some b =>
          obtain ⟨a, ha, hab⟩ := invariant_get fit hy
          simp [projectSlots, hy, ht] at out
          subst mid
          exact ⟨a :: p, by simp [projectSlots, ha, hp], by simp [len], hab, ok⟩

/-- The projectCompose conclusion for a path described by parameter and
constant selectors. Factorization is an equality on ID lists, independent of D. -/
theorem projectCompose_of_slots {c : Spec.Ctx} {ctx : Subtype.Ctx}
    {D : TypeId → Word → Prop} {cls targs subDef subArgs supDef supArgs pSub midArgs}
    (inv : ∀ d, c.variance d = fun _ => .invariant)
    (fit : ArgsVarianceFit D (c.variance subDef) 0 pSub subArgs)
    (mid : projectClassArgs ctx subDef subArgs supDef supArgs = some midArgs)
    (factor : ∃ path, c.projectArgs cls targs supDef = projectSlots pSub path ∧
      projectClassArgs ctx subDef subArgs supDef supArgs = projectSlots subArgs path) :
    ∃ pSup, c.projectArgs cls targs supDef = some pSup ∧ pSup.length = midArgs.length ∧
      ArgsVarianceFit D (c.variance supDef) 0 pSup midArgs := by
  obtain ⟨path, inst, decl⟩ := factor
  rw [inv] at fit
  rw [decl] at mid
  rw [inst, inv]
  exact invariant_projection fit mid 0

end LithFormal.Subtype.Sem

namespace LithFormal.Subtype.Sem
open LithFormal.EngineTypes LithFormal.Spec LithFormal.Abi

/-- Invariant substitution through an array reads the preceding observation. -/
def ArrayCongruent (c : Spec.Ctx) (D : Nat → TypeId → Word → Prop) : Prop :=
  ∀ {a b x y k}, c.types x = some (.array a false) → c.types y = some (.array b false) →
    (∀ j, j ≤ k → ArgFits (D j) .invariant a b) → ArgFits (D k) .invariant x y

theorem denotesArrayCongruent (c : Spec.Ctx) : ArrayCongruent c (fun j => DenotesK j c) := by
  intro a b x y k hx hy fit w
  cases k with
  | zero => simp [denotesK_zero]
  | succ k =>
    have eq : DenotesK k c a = DenotesK k c b :=
      funext fun v => propext (fit k (Nat.le_succ k) v)
    constructor
    · intro h
      obtain ⟨hp, e, he, hs⟩ := denotesK_unfold h
      rw [hx] at he
      cases he
      obtain ⟨xs, ho, hall⟩ := hs
      dsimp only at hall
      rw [eq] at hall
      exact denotesK_fold ⟨hp, _, hy, xs, ho, hall⟩
    · intro h
      obtain ⟨hp, e, he, hs⟩ := denotesK_unfold h
      rw [hy] at he
      cases he
      obtain ⟨xs, ho, hall⟩ := hs
      dsimp only at hall
      rw [← eq] at hall
      exact denotesK_fold ⟨hp, _, hx, xs, ho, hall⟩

end LithFormal.Subtype.Sem

namespace LithFormal.Subtype.TemplateModel
open LithFormal.EngineTypes LithFormal.Spec LithFormal.Abi LithFormal.Subtype.Sem
-- Two IDs for boolean. Array interning is injective and total, including nested arrays.
def arr (a : TypeId) := a + 5
def types : TypeId → Option TypeEntry
  | 0 => none
  | 1 | 2 => some .boolean
  | 3 => some (.«class» "Derived" [2])
  | 4 => some (.«class» "Base" [arr 2])
  | n + 5 => some (.array n false)

def project (a : DefKey) (xs : List TypeId) (b : DefKey) : Option (List TypeId) :=
  if a = b then some xs
  else if a = "Derived" ∧ b = "Base" then some (xs.map arr) else none

def subclass (a b : DefKey) := a == b || (a == "Derived" && b == "Base")
def checker : Subtype.Ctx := ⟨types, some project, some subclass, none, none, none⟩

def world : Spec.Ctx := { LithFormal.Inhabitation.world with
  types := types
  heap := fun r => if r = 4096 then some (.record "Derived" [1] [])
    else if r = 4104 then some (.array [some VAL_TRUE]) else none
  isSubclassOf := subclass
  projectArgs := project
  expandIface := fun _ _ => none
  template := fun s h sp => matchTemplate checker s h sp = true }

private theorem mapFit {xs ys : List TypeId} {k i : Nat}
    (fit : ∀ j, j ≤ k → ArgsVarianceFit (DenotesK j world) (fun _ => .invariant) i xs ys) :
    ArgsVarianceFit (DenotesK k world) (fun _ => .invariant) i (xs.map arr) (ys.map arr) := by
  induction xs generalizing ys i with
  | nil => cases ys <;> exact fit k (Nat.le_refl k)
  | cons a xs ih =>
    cases ys with
    | nil => exact (show False from fit k (Nat.le_refl k)).elim
    | cons b ys =>
      exact ⟨denotesArrayCongruent world (a := a) (b := b) rfl rfl (fun j hj => (fit j hj).1),
        ih (fun j hj => (fit j hj).2)⟩

theorem composition : ProjectCompose world checker := by
  intro k cls xs sub args sup target p mid hsub proj len fit out
  change project cls xs sub = some p at proj
  change (cls == sub || (cls == "Derived" && sub == "Base")) = true at hsub
  simp only [Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq] at hsub
  by_cases same : sub = sup
  · subst sup
    simp [projectClassArgs, checker, project] at out
    subst mid
    exact ⟨p, proj, len, fit⟩
  by_cases parent : sub = "Derived" ∧ sup = "Base"
  · obtain ⟨rfl, rfl⟩ := parent
    simp [projectClassArgs, checker, project] at out
    subst mid
    rcases hsub with rfl | ⟨_, h⟩
    · simp [project] at proj
      subst p
      exact ⟨xs.map arr, by simp [world, project], by simpa using len,
        fun j hj => mapFit (fun l hl => fit l (Nat.le_trans hl hj))⟩
    · contradiction
  · simp [projectClassArgs, checker, project, same, parent] at out

/-- The same model satisfies the checker contracts. Only the opaque host
    mask reader requires the assumption already used by Inhabitation. -/
theorem wellFormed (masks : HostMasks) :
    Agree world checker ∧ TableWF world checker ∧ Acyclic checker (fun _ => 0) := by
  have base := LithFormal.Inhabitation.agreement masks
  refine ⟨{ toMaskReader := masks
            types := fun _ => rfl
            subclass := fun _ _ h => h
            subclassRefl := by simp [world, subclass]
            subclassTrans := ?_
            project := ?_
            projectCompose := composition
            variance := by intros; rfl
            iface := by intros; rfl
            template := by intros; assumption
            admitsNone := base.admitsNone
            admitsMono := base.admitsMono
            admitsNonNullish := base.admitsNonNullish
            admitsNumber := base.admitsNumber
            admitsBoolean := base.admitsBoolean
            admitsString := ?_
            admitsBigint := ?_ }, ?_, ?_⟩
  · intro a b d hab hbd
    simp [world, subclass] at hab hbd ⊢
    rcases hab with rfl | ⟨rfl, rfl⟩
    · exact hbd
    · simp at hbd
      simp [hbd]
  · intro f a args b xs hf h
    cases hf
    unfold project at h
    split at h
    · exact .inl (by assumption)
    · split at h
      · next hp => exact .inr (by simp [world, subclass, hp])
      · contradiction
  · intro m w s _ _ ho
    obtain ⟨r, _, h⟩ := obj_heap ho
    simp only [world] at h
    split at h <;> first | cases h | split at h <;> cases h
  · intro m w n _ _ ho
    obtain ⟨r, _, h⟩ := obj_heap ho
    simp only [world] at h
    split at h <;> first | cases h | split at h <;> cases h
  · constructor
    · constructor <;> intros <;> simp only [checker, world, types] at * <;>
        split at * <;> simp_all
    · constructor <;> intros <;> try contradiction
      rename_i h _
      change types _ = _ at h
      unfold types at h
      split at h <;> cases h
  · apply rows_acyclic
    intro u
    unfold subtypeRowOk
    generalize he : checker.getType u = e
    change types u = e at he
    unfold types at he
    split at he <;> cases he <;> rfl

private theorem aliases (j : Nat) : ArgFits (DenotesK j world) .invariant 1 2 := by
  intro w
  cases j with
  | zero => simp [denotesK_zero]
  | succ j =>
    constructor <;> intro h <;> obtain ⟨hp, e, he, hs⟩ := denotesK_unfold h <;>
      exact denotesK_fold ⟨hp, e, he, hs⟩

/-- The instance stores argument 1, the checker sees 2. Their projected array
    IDs differ as well. The heap contains both the record and a nonempty array. -/
theorem derivedArray : ProjectCompose world checker ∧
    projectClassArgs checker "Derived" [2] "Base" [arr 2] = some [arr 2] ∧
    Denotes world 3 4096 ∧ Denotes world 4 4096 ∧ Denotes world (arr 1) 4104 := by
  have fit : ∀ j, ArgsVarianceFit (DenotesK j world) (world.variance "Derived") 0 [1] [2] :=
    fun j => ⟨aliases j, trivial⟩
  refine ⟨composition, rfl, ?_, ?_, ?_⟩
  · rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    exact denotesK_fold ⟨by trivial, .«class» "Derived" [2], rfl,
      "Derived", [1], [], [1], rfl, rfl, rfl, rfl, fun j _ => fit j⟩
  · rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    obtain ⟨p, hp, len, ok⟩ := composition (k := k) (cls := "Derived") (targs := [1])
      (subDef := "Derived") (subArgs := [2]) (supDef := "Base") (supArgs := [arr 2])
      (pSub := [1]) (midArgs := [arr 2]) rfl rfl rfl (fun j _ => fit j) rfl
    exact denotesK_fold ⟨by trivial, .«class» "Base" [arr 2], rfl,
      "Derived", [1], [], p, rfl, rfl, hp, len, ok⟩
  · rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    refine denotesK_fold ⟨by trivial, .array 1 false, rfl, [some VAL_TRUE], rfl, ?_⟩
    intro x hx
    cases List.mem_singleton.mp hx
    refine ⟨VAL_TRUE, rfl, ?_⟩
    cases k with
    | zero => exact denotesK_zero.mpr (by trivial)
    | succ k => exact denotesK_fold ⟨by trivial, .boolean, rfl, by trivial⟩

/-- Changing just the interpretation of the first array breaks congruence. -/
theorem rejectsNonCongruent :
    ¬ ArrayCongruent world (fun k t w => DenotesK k world t w ∧ t ≠ arr 1) := by
  intro cg
  have bad := cg (a := 1) (b := 2) (x := arr 1) (y := arr 2) (k := 1) rfl rfl
    (fun j _ w => by simp [arr, aliases j w]) 4104
  have ok := denotesArrayCongruent world (a := 1) (b := 2) (x := arr 1) (y := arr 2)
    (k := 1) rfl rfl (fun j _ => aliases j) 4104
  exact (bad.mpr ⟨ok.mp (derivedArray.2.2.2.2 1), by decide⟩).2 rfl

end LithFormal.Subtype.TemplateModel
