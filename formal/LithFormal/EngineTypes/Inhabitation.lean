import LithFormal.EngineTypes.SubtypeSem

/-! Non-vacuity controls for the physical model. All witnesses share one type table and one
heap. In particular, a primitive interface does not rule out unrelated boxes in this world. -/
namespace LithFormal.Inhabitation
open LithFormal.Abi LithFormal.Spec LithFormal.EngineTypes LithFormal.Subtype.Sem

def field : ObjectMember := ⟨"valueOf", 1, 2, 0⟩
def sig : FuncSig := ⟨[], [], 1, 0⟩
def slots : List TupleElem := [⟨1, 1⟩, ⟨3, 1⟩]
def red : EnumMemberValue := .string "Red" "red"
def blue : EnumMemberValue := .string "Blue" "blue"
def types : TypeId → Option TypeEntry
  | 1 => some .unknown
  | 2 => some (.box 1)
  | 3 => some .objectKw
  | 4 => some (.iface "BooleanLike" [] ADMITS_BOOLEAN)
  | 5 => some (.object [field] [] [] none none (ADMITS_BOOLEAN <<< 3))
  | 6 => some (.object [field] [sig] [] none none 0)
  | 7 => some (.«class» "Container" [1])
  | 8 => some (.object [⟨"next", 8, 0, 0⟩] [] [] none none 0)
  | 9 => some (.tuple slots false)
  | 10 => some (.enum "Color" "Red" [red])
  | 11 => some (.enum "Color" "" [red, blue])
  | 12 => some (.tparam "Container" 0 1 0)
  | 13 => some (.tparam "Container" 0 1 1)
  | 14 => some (.«class» "Base" [])
  | 15 => some (.polyThis "Base")
  | 16 => some (.object [] [] [] none none 0)
  | _ => none

def heap (w : Word) : Option Obj :=
  if w = 4096 then some (.cell VAL_UNDEFINED)
  else if w = 4104 then some (.record "" [] [("valueOf", VAL_TRUE)])
  else if w = 4112 then some (.closure [("valueOf", VAL_TRUE)])
  else if w = 4120 then some (.record "Container" [1] [])
  else if w = 4128 then some (.record "" [] [("next", 4128)])
  else if w = 4136 then some (.array [some VAL_TRUE, some VAL_UNDEFINED])
  else if w = 4144 then some (.str "red")
  else if w = 4152 then some (.record "Child" [1] [])
  else none

def expand (d : DefKey) (_ : List TypeId) : Option TypeId :=
  if d = "BooleanLike" then some 5 else none

def nominalRow (d : DefKey) (_ : List TypeId) : Option TypeId :=
  if d = "Base" then some 16 else none

/-- Two unrelated subclasses of `Base`. No other class has a proper superclass. -/
def subclass (a b : DefKey) := a == b || ((a == "Container" || a == "Child") && b == "Base")
def project (a : DefKey) (xs : List TypeId) (b : DefKey) : Option (List TypeId) :=
  if b = "Base" ∧ subclass a b then some [] else if a = b then some xs else none

def checker : Subtype.Ctx := ⟨types, some project, some subclass, none, some expand, some nominalRow⟩

/-- The primitives a mask admits, read off the word and the heap. -/
def maskAdmits (heap : Word → Option Obj) (m : Nat) (w : Word) : Prop :=
  match decode w with
  | .bool _ => m &&& ADMITS_BOOLEAN ≠ 0
  | .number _ => m &&& ADMITS_NUMBER ≠ 0
  | .heap r => match heap r with
    | some (.str _) => m &&& ADMITS_STRING ≠ 0
    | some (.big _) => m &&& ADMITS_BIGINT ≠ 0
    | _ => False
  | _ => False

def world : Spec.Ctx where
  types := types
  heap := heap
  isSubclassOf := subclass
  projectArgs := project
  variance := fun _ _ => .invariant
  expandIface := Subtype.expandInterface checker
  admits := maskAdmits heap
  template := fun s h sp => Subtype.matchTemplate checker s h sp = true
  symProp := fun _ _ => none
  calls := fun w _ _ v => w = 4112 ∧ v = VAL_TRUE
  constructs := fun _ _ _ => False

private theorem ifaceEntry {t d args m} (h : checker.getType t = some (.iface d args m)) :
    d = "BooleanLike" ∧ args = [] ∧ m = ADMITS_BOOLEAN := by
  change types t = _ at h
  unfold types at h
  split at h <;> simp_all

private theorem recordRow {k w cls args props} (hp : Proper w)
    (ho : world.obj w = some (.record cls args props)) : DenotesK (k+1) world 16 w :=
  denotesK_fold ⟨hp, .object [] [] [] none none 0, rfl, .inr (.inr
    ⟨⟨_, ho, trivial⟩, by simp, .inl rfl, .inl rfl, by simp, by simp⟩)⟩

theorem table : TableWF world checker where
  tupleRestLast := by
    intro t els ro h
    change types t = _ at h
    unfold types at h
    split at h <;> cases h
    intro i hi
    simp [slots] at hi
    obtain rfl : i = 0 := by omega
    simp [slots]
  enumMembers := by
    intro x y d n ms n' ms' h g
    change types y = _ at g
    unfold types at g
    change types x = _ at h
    unfold types at h
    split at h <;> cases h <;> split at g <;> cases g <;> simp
  callableNoPrim := by
    intro t ms cs ks si ni fl h
    change types t = _ at h
    unfold types at h
    split at h <;> cases h <;> simp
  nominal := by
    intro k x d args e w hx he hd
    change nominalRow d args = some e at he
    unfold nominalRow at he
    split at he <;> cases he
    cases k with
    | zero => exact denotesK_zero.mpr (denotesK_zero.mp hd)
    | succ k =>
      obtain ⟨hp, _, h, hs⟩ := denotesK_unfold hd
      rw [show world.types x = _ from hx] at h
      cases h
      obtain ⟨_, _, _, _, ho, _⟩ := hs
      exact recordRow hp ho
  polyThis := by
    intro k x d e w hx he hd
    change nominalRow d [] = some e at he
    unfold nominalRow at he
    split at he <;> cases he
    cases k with
    | zero => exact denotesK_zero.mpr (denotesK_zero.mp hd)
    | succ k =>
      obtain ⟨hp, _, h, hs⟩ := denotesK_unfold hd
      rw [show world.types x = _ from hx] at h
      cases h
      obtain ⟨_, _, _, ho, _⟩ := hs
      exact recordRow hp ho
  ifaceVariance := by
    intro k x y d args args' m m' b w _ _ _ _ he hd
    exact ⟨b, he, hd⟩
  ifaceCases := by
    intro k x d args m b w hx he hd
    obtain ⟨rfl, rfl, rfl⟩ := ifaceEntry hx
    change some 5 = some b at he
    cases he
    obtain ⟨-, e, he, hs⟩ := denotesK_unfold hd
    change some (.object [field] [] [] none none 32) = some e at he
    cases he
    rcases hs with ⟨-, -, h, -⟩ | ⟨-, -, ha⟩ | ⟨ho, -⟩
    · exact (h rfl).elim
    · exact .inl ha
    · exact .inr ho
  nonGenericProject := by
    intro y cls targs d h sub
    change types y = _ at h
    unfold types at h
    split at h <;> cases h
    exact if_pos ⟨rfl, sub⟩

theorem boxUnknown : TableWF world checker ∧ world.types 2 = some (.box 1) ∧
    world.types 1 = some .unknown ∧ world.types 3 = some .objectKw ∧ Denotes world 1 VAL_UNDEFINED ∧
    Denotes world 2 4096 ∧ Denotes world 3 4096 ∧ ¬ Denotes world 2 VAL_UNDEFINED := by
  have hu : Denotes world 1 VAL_UNDEFINED := unknown_total rfl _ proper_undefined
  refine ⟨table, rfl, rfl, rfl, hu, ?_, ?_, ?_⟩
  · rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    exact denotesK_fold ⟨by trivial, .box 1, rfl, VAL_UNDEFINED, rfl, hu k⟩
  · rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    exact denotesK_fold ⟨by trivial, .objectKw, rfl, .cell VAL_UNDEFINED, rfl, trivial⟩
  · intro hd
    obtain ⟨v, ho, -⟩ := (denotes_unfold_entry (e := .box 1) hd rfl).2
    change none = some (Obj.cell v) at ho
    contradiction

theorem primitiveInterface : TableWF world checker ∧
    checker.getType 4 = some (.iface "BooleanLike" [] ADMITS_BOOLEAN) ∧
    world.expandIface "BooleanLike" [] = some 5 ∧ Proper VAL_TRUE ∧
    Subtype.expandInterface checker "BooleanLike" [] = some 5 ∧ world.obj VAL_TRUE = none ∧
    world.admits ADMITS_BOOLEAN VAL_TRUE ∧ Denotes world 4 VAL_TRUE ∧ Denotes world 5 VAL_TRUE := by
  have ha : world.admits ADMITS_BOOLEAN VAL_TRUE := by change 4 &&& (4 : Nat) ≠ 0; decide
  refine ⟨table, rfl, rfl, by trivial, rfl, rfl, ha, ?_, ?_⟩
  · rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    exact denotesK_fold ⟨by trivial, .iface "BooleanLike" [] 4, rfl, .inl ha⟩
  · rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    exact denotesK_fold ⟨by trivial, .object [field] [] [] none none 32, rfl, .inr (.inl ⟨rfl, rfl, ha⟩)⟩

private theorem truth : Denotes world 1 VAL_TRUE := unknown_total rfl _ (by trivial)

theorem structuralInterface : Denotes world 5 4104 ∧ Denotes world 4 4104 := by
  have body : Denotes world 5 4104 := by
    rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    refine denotesK_fold ⟨by trivial, .object [field] [] [] none none 32, rfl, .inr (.inr
      ⟨⟨.record "" [] [("valueOf", VAL_TRUE)], rfl, trivial⟩, ?_, .inl rfl, .inl rfl,
        by simp, by simp⟩)⟩
    intro m hm
    obtain rfl := List.mem_singleton.mp hm
    exact Or.inl (truth k)
  refine ⟨body, ?_⟩
  rintro (_ | k)
  · exact denotesK_zero.mpr (by trivial)
  exact denotesK_fold ⟨by trivial, .iface "BooleanLike" [] 4, rfl, .inr ⟨5, rfl, body _⟩⟩

theorem callable : world.calls 4112 VAL_UNDEFINED [] VAL_TRUE ∧
    world.prop 4112 "valueOf" = some VAL_TRUE ∧ Denotes world 6 4112 := by
  refine ⟨⟨rfl, rfl⟩, rfl, ?_⟩
  rintro (_ | k)
  · exact denotesK_zero.mpr (by trivial)
  refine denotesK_fold ⟨by trivial, .object [field] [sig] [] none none 0, rfl, .inr (.inr
    ⟨⟨.closure [("valueOf", VAL_TRUE)], rfl, trivial⟩, ?_,
      .inr ⟨⟨_, rfl⟩, ?_⟩, .inl rfl, by simp, by simp⟩)⟩
  · intro m hm
    obtain rfl := List.mem_singleton.mp hm
    exact Or.inl (truth k)
  · intro j _ s hs _ th args res call _ _
    obtain rfl := List.mem_singleton.mp hs
    obtain ⟨_, rfl⟩ := call
    exact ⟨by trivial, .inr (truth j)⟩

theorem genericClass : Denotes world 7 4120 := by
  rintro (_ | k)
  · exact denotesK_zero.mpr (by trivial)
  exact denotesK_fold ⟨by trivial, .«class» "Container" [1], rfl,
    "Container", [1], [], [1], rfl, rfl, rfl, rfl, fun _ _ => ⟨fun _ => Iff.rfl, trivial⟩⟩

theorem recursiveObject : Denotes world 8 4128 := by
  intro k
  induction k with
  | zero => exact denotesK_zero.mpr (by trivial)
  | succ k ih =>
    refine denotesK_fold ⟨by trivial, .object [⟨"next", 8, 0, 0⟩] [] [] none none 0, rfl,
      .inr (.inr ⟨⟨.record "" [] [("next", 4128)], rfl, trivial⟩, ?_,
        .inl rfl, .inl rfl, by simp, by simp⟩)⟩
    intro m hm
    obtain rfl := List.mem_singleton.mp hm
    exact Or.inl ih

theorem richRows :
    Denotes world 9 4136 ∧ Denotes world 10 4144 ∧ Denotes world 11 4144 ∧
    Denotes world 12 VAL_TRUE ∧ Denotes world 13 VAL_TRUE := by
  have color (t : TypeId) (name : String) (ms : List EnumMemberValue) (m : red ∈ ms)
      (h : world.types t = some (.enum "Color" name ms))
      (n : name = "" ∨ "Red" = name) : Denotes world t 4144 := by
    rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    exact denotesK_fold ⟨by trivial, _, h, red, m, n, rfl⟩
  have param (t d : TypeId) (h : world.types t = some (.tparam "Container" 0 1 d)) :
      Denotes world t VAL_TRUE := by
    rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    exact denotesK_fold ⟨by trivial, _, h, .inr (truth _)⟩
  refine ⟨?_, color 10 "Red" [red] (by simp) rfl (.inr rfl), color 11 "" [red, blue] (by simp) rfl (.inl rfl),
    param 12 0 rfl, param 13 1 rfl⟩
  rintro (_ | k)
  · exact denotesK_zero.mpr (by trivial)
  refine denotesK_fold ⟨by trivial, .tuple slots false, rfl, [some VAL_TRUE, some VAL_UNDEFINED],
    rfl, ⟨VAL_TRUE, rfl, .inl (truth k)⟩, ?_⟩
  intro x hx
  obtain rfl := List.mem_singleton.mp hx
  exact ⟨_, rfl, unknown_total rfl _ proper_undefined k⟩

theorem derived :
    Subtype.expandNominal checker "Base" [] = some 16 ∧
    Subtype.isSubclass checker "Child" "Container" = false ∧
    ∀ cw ∈ [("Container", (4120 : Word)), ("Child", 4152)],
      Subtype.isSubclass checker cw.1 "Base" = true ∧
      Subtype.projectClassArgs checker cw.1 [1] "Base" [] = some [] ∧
      Denotes world 14 cw.2 ∧ Denotes world 15 cw.2 ∧ Denotes world 16 cw.2 := by
  have all (c : DefKey) (w : Word) (hp : Proper w) (ho : world.obj w = some (.record c [1] []))
      (sub : subclass c "Base" = true) :
      Denotes world 14 w ∧ Denotes world 15 w ∧ Denotes world 16 w := by
    have base : Denotes world 14 w := by
      rintro (_ | k)
      · exact denotesK_zero.mpr hp
      exact denotesK_fold ⟨hp, .«class» "Base" [], rfl, c, [1], [], [],
        ho, sub, if_pos ⟨rfl, sub⟩, rfl, fun _ _ => trivial⟩
    refine ⟨base, ?_, fun k => table.nominal (X := 14) (d := "Base") (args := []) rfl rfl (base k)⟩
    rintro (_ | k)
    · exact denotesK_zero.mpr hp
    exact denotesK_fold ⟨hp, .polyThis "Base", rfl, c, [1], [], ho, sub⟩
  refine ⟨rfl, rfl, ?_⟩
  simp only [List.forall_mem_cons, List.not_mem_nil, false_implies, implies_true, and_true]
  exact ⟨⟨rfl, rfl, all "Container" 4120 (by trivial) rfl rfl⟩, rfl, rfl, all "Child" 4152 (by trivial) rfl rfl⟩

theorem acyclic : Acyclic checker (fun t => if t ∈ [4, 12, 13, 14, 15] then 1 else 0) := by
  have fix (t) : Subtype.resolvedId checker t = t := by
    unfold Subtype.resolvedId
    generalize he : checker.getType t = e
    change types t = e at he
    unfold types at he
    split at he <;> cases he <;> rfl
  have direct (t s r) : checker.getType t ≠ some (.delayed s r) := by
    change types t ≠ _
    unfold types
    split <;> simp
  constructor
  · intro t x h
    rw [fix]
    unfold LeftEdge at h
    generalize he : checker.getType t = e at h
    change types t = e at he
    unfold types at he
    split at he <;> cases he <;> try contradiction
    all_goals simp [Subtype.expandInterface, Subtype.expandNominal, checker, expand, nominalRow] at h
    all_goals subst x; decide
  · intro y; rw [fix]
  · intro y s r h; exact (direct y s r h).elim
  · intro y s r h; exact (direct _ s r h).elim

theorem maskAdmits_none (heap) (w : Word) : ¬ maskAdmits heap 0 w := by
  unfold maskAdmits
  split <;> try simp
  split <;> simp

theorem maskAdmits_mono (heap) (a b : Nat) (w : Word) (hab : a &&& b = a) : maskAdmits heap a w → maskAdmits heap b w := by
  have mono (bit : Nat) (h : a &&& bit ≠ 0) (hb : b &&& bit = 0) : False := by
    apply h
    rw [← hab, Nat.and_assoc, hb, Nat.and_zero]
  unfold maskAdmits
  split <;> try exact id
  all_goals first | exact mono _ | split <;> first | exact mono _ | exact id

theorem maskAdmits_nonNullish (heap) (m : Nat) (w : Word) :
    maskAdmits heap m w → (decode w matches .null | .undefined) = false := by
  unfold maskAdmits
  cases decode w <;> simp

/-- Only the opaque host function needs a contract. No assumption here about this
    table, expansion, heap, variance, template matcher or the checker relation. -/
theorem agreement (masks : HostMasks) : Agree world checker where
  toMaskReader := masks
  types := by intro; rfl
  subclass := by intros; assumption
  subclassRefl := by intro; simp [world, subclass]
  subclassTrans := by simp [world, subclass]; grind
  project := by
    intro f a args b xs hf h
    cases hf
    unfold project at h
    split at h
    · next hp => exact .inr hp.2
    · split at h
      · exact .inl (by assumption)
      · contradiction
  projectCompose := by
    intro k cls args sub xs sup ys p mid sc hp len fit hm
    change subclass cls sub = true at sc
    change project cls args sub = some p at hp
    simp only [Subtype.projectClassArgs, checker, project] at hm
    by_cases edge : sup = "Base" ∧ subclass sub sup = true
    · obtain ⟨rfl, hs⟩ := edge
      simp [hs] at hm
      subst mid
      have hc : subclass cls "Base" = true := by
        simp [subclass] at sc hs ⊢
        grind
      exact ⟨[], by simp [world, project, hc], rfl, fun _ _ => trivial⟩
    · simp only [edge, if_false] at hm
      by_cases eq : sub = sup
      · subst eq
        simp only [if_true, Option.some.injEq] at hm
        subst mid
        exact ⟨p, hp, len, fit⟩
      · simp [eq] at hm
  variance := by intros; rfl
  iface := by intros; rfl
  template := by intros; assumption
  admitsNone := maskAdmits_none heap
  admitsMono := maskAdmits_mono heap
  admitsNonNullish := maskAdmits_nonNullish heap
  admitsString := by
    intro m w s bit _ ho
    obtain ⟨r, hr, hh⟩ := obj_heap ho
    simp only [world, maskAdmits, hr, show heap r = some (.str s) from hh]
    exact bit
  admitsNumber := by
    intro m w n bit _ hn
    simp only [world, maskAdmits, hn]; exact bit
  admitsBoolean := by
    intro m w b bit _ hb
    simp only [world, maskAdmits, hb]; exact bit
  admitsBigint := by
    intro m w n bit _ ho
    obtain ⟨r, hr, hh⟩ := obj_heap ho
    simp only [world, maskAdmits, hr, show heap r = some (.big n) from hh]
    exact bit

end LithFormal.Inhabitation
