import LithFormal.EngineHotReload.HotAdmit
import LithFormal.EngineTypes.GuardAdmission

/-! One table and one heap for the whole premise set of the main theorems, so that the premises cannot contradict each other
unnoticed. The rows are the ones the front end writes for

    interface Sized<T> { readonly length: T }     interface Plain { readonly length: number }
    interface Fn { (n: number): number }          interface Tagged { (n: number): number; readonly tag: "a" | "b" }

with `number`, `boolean`, `string`, two literals, their union, `x-${"a" | "b"}` and `${number}`. `applies` instantiates every main
theorem: a new premise that this world does not meet breaks it. What remains are contracts of functions the kernel cannot
see: `HostMasks`, `HostMatch`, `IEEE`. `maskModel`, `matcher` and `equalityModel` are functions that keep them.

`Sized<number>` admits strings and its expansion does not (`expansionNarrower`), which is why the checker compares the masks
before it goes on with the expansion.
No row is a class with methods, whose expansion the specification does not relate to its instances. -/
namespace LithFormal.Premises
open LithFormal.Abi LithFormal.Spec LithFormal.EngineTypes LithFormal.Subtype LithFormal.Subtype.Sem
open LithFormal.Inhabitation (maskAdmits maskAdmits_none maskAdmits_mono maskAdmits_nonNullish)

def sized (t : TypeId) : TypeEntry := .object [⟨"length", t, 2, 0⟩] [] [] none none 0
def call : FuncSig := ⟨[], [⟨1, false, false⟩], 1, 0⟩

def types : TypeId → Option TypeEntry
  | 1 => some .number
  | 2 => some .boolean
  | 3 => some (.lit (.string "a"))
  | 4 => some (.lit (.string "b"))
  | 5 => some (.union [3, 4])
  | 6 => some (.template "x-" [⟨5, ""⟩])
  | 7 => some (.template "" [⟨1, ""⟩])
  | 8 => some (.iface "Sized" [1] ADMITS_STRING)
  | 9 => some (.iface "Sized" [2] 0)
  | 10 => some (sized 1)
  | 11 => some (sized 2)
  | 12 => some (.tparam "Sized" 0 0 0)
  | 13 => some (sized 12)
  | 14 => some (.iface "Fn" [] 0)
  | 15 => some (.func [call])
  | 16 => some (.iface "Tagged" [] 0)
  | 17 => some (.object [⟨"tag", 5, 2, 0⟩] [call] [] none none 0)
  | 18 => some .string
  | 19 => some (.iface "Sized" [18] 0)
  | 20 => some (.iface "Plain" [] ADMITS_STRING)
  | 21 => some (.object [⟨"length", 1, 2, 0⟩] [] [] none none (ADMITS_STRING <<< 3))
  | 22 => some (sized 18)
  | _ => none

def one : Word := DOUBLE_OFFSET

def heap (w : Word) : Option Obj :=
  if w = 4096 then some (.str "hi")
  else if w = 4104 then some (.record "" [] [("length", VAL_TRUE)])
  else if w = 4112 then some (.closure [])
  else if w = 4120 then some (.closure [("tag", 4128)])
  else if w = 4128 then some (.str "a")
  else if w = 4136 then some (.str "x-a")
  else if w = 4144 then some (.str "1")
  else none

def expand (d : DefKey) (args : List TypeId) : Option TypeId :=
  if d = "Fn" then some 15
  else if d = "Tagged" then some 17
  else if d = "Plain" then some 21
  else if d = "Sized" ∧ args = [1] then some 10
  else if d = "Sized" ∧ args = [2] then some 11
  else if d = "Sized" ∧ args = [18] then some 22
  else none

/-- The declared body, where the expansion has the instance's arguments. -/
def body (d : DefKey) : Option TypeId :=
  if d = "Fn" then some 15
  else if d = "Tagged" then some 17
  else if d = "Plain" then some 21
  else if d = "Sized" then some 13
  else none

def checker : Subtype.Ctx := ⟨types, none, none, none, some expand, none⟩
def guards : GuardCtx := ⟨fun t => types t.toNat, body, fun _ => true, fun _ => .plain⟩

/-- The texts of every row that has finitely many. -/
def texts : TypeId → Option (List String)
  | 3 => some ["a"]
  | 4 => some ["b"]
  | 5 => some ["a", "b"]
  | 6 => some ["x-a", "x-b"]
  | _ => none

/-- A template matcher that refuses exactly the texts outside a finite expansion. -/
def matcher (s head : String) (spans : List TemplateSpan) : Bool :=
  match expandSpans texts [head] spans with
  | some xs => xs.contains s
  | none => true

def world : Spec.Ctx where
  types := types
  heap := heap
  isSubclassOf := fun a b => a == b
  projectArgs := fun a xs b => if a = b then some xs else none
  variance := fun _ _ => .invariant
  expandIface := expandInterface checker
  admits := maskAdmits heap
  template := fun s h sp => matcher s h sp = true
  symProp := fun _ _ => none
  calls := fun w _ _ v => (w = 4112 ∨ w = 4120) ∧ v = one
  constructs := fun _ _ _ => False

/-- The host matcher accepts no text the model refuses. -/
def HostMatch : Prop :=
  ∀ s h sp, matchTemplate checker s h sp = true → matcher s h sp = true

/-! ## Functions that keep the host contracts -/

def readMask : TypeEntry → Nat
  | .iface _ _ m => m
  | .object _ _ _ _ _ flags => (flags >>> 3) &&& 15
  | _ => 0

theorem maskModel : MaskReader readMask where
  admitsIface := fun _ _ _ => rfl
  admitsRow := fun _ _ _ _ _ _ => rfl
  admitsOther := by
    intro e hi ho
    cases e <;> first | rfl | exact (hi _ _ _ rfl).elim | exact (ho _ _ _ _ _ _ rfl).elim

/-- `none` is the NaN. -/
def sameValue (a b : Option Nat) : Bool :=
  match a, b with
  | some x, some y => x == y
  | _, _ => false

theorem equalityModel : NanEquality sameValue Option.isNone where
  trans := by intro a b d; cases a <;> cases b <;> cases d <;> simp [sameValue]; intro h g; exact h.trans g
  symm := by intro a b; cases a <;> cases b <;> simp [sameValue]; exact Eq.symm
  nan := by intro a x; cases a <;> cases x <;> simp [sameValue]

/-- The matcher takes a number for a number and refuses a text outside a finite hole. -/
theorem matcherVerdicts : matcher "1" "" [⟨1, ""⟩] = true ∧ matcher "x-a" "x-" [⟨5, ""⟩] = true ∧
    matcher "x-c" "x-" [⟨5, ""⟩] = false := by decide

private theorem spansMono {f g : TypeId → Option (List String)} (le : ∀ t ys, f t = some ys → g t = some ys) :
    ∀ spans pre xs, expandSpans f pre spans = some xs → expandSpans g pre spans = some xs
  | [], _, _, h => h
  | sp :: rest, pre, xs, h => by
    unfold expandSpans at h ⊢
    cases hf : f sp.type with
    | none => simp [hf] at h
    | some cs =>
      simp only [hf, le _ _ hf] at h ⊢
      split
      · next big => simp [big] at h
      · next small => rw [if_neg small] at h; exact spansMono le rest _ xs h

private theorem noDelayed (t s r) : checker.getType t ≠ some (.delayed s r) := by
  change types t ≠ _
  unfold types sized
  split <;> (try split) <;> simp

private theorem resolved (t) : resolvedId checker t = t :=
  resolvedId_self fun s r h => (noDelayed t s r h).elim

private theorem textsOf : ∀ fuel seen t ys, expandFiniteStrings fuel checker seen t = some ys →
    texts t = some ys
  | 0, _, _, _, h => by simp [expandFiniteStrings] at h
  | n + 1, seen, t, ys, h => by
    have ih := textsOf n (t :: seen)
    unfold expandFiniteStrings at h
    simp only [resolved] at h
    split at h
    · cases h
    generalize he : checker.getType t = e at h
    change types t = e at he
    unfold types sized at he
    split at he <;> (try split at he) <;> subst he <;> simp only [reduceCtorEq] at h
    · exact h
    · exact h
    · cases h3 : expandFiniteStrings n checker (5 :: seen) 3 with
      | none => simp [expandArms, h3] at h
      | some a =>
        cases h4 : expandFiniteStrings n checker (5 :: seen) 4 with
        | none => simp [expandArms, h3, h4] at h
        | some b =>
          cases ih 3 a h3
          cases ih 4 b h4
          simp [expandArms, h3, h4, MAX_TEMPLATE_EXPANSION] at h
          exact congrArg some h
    · have := spansMono ih _ _ _ h
      exact this
    · have := spansMono ih _ _ _ h
      cases this

theorem templates : TemplateSpans world checker := by
  intro fuel seen head spans xs s h ok
  change matcher s head spans = true at ok
  simp only [matcher, spansMono (textsOf fuel seen) _ _ _ h] at ok
  simpa using ok

/-! ## The premises -/

theorem agreement (masks : HostMasks) (host : HostMatch) : Agree world checker where
  toMaskReader := masks
  types := fun _ => rfl
  subclass := by intro a b h; simp [isSubclass, checker] at h
  subclassRefl := by simp [world]
  subclassTrans := by simp only [world, beq_iff_eq]; intro a b d h g; exact h.trans g
  project := by intro f a args b xs h; cases h
  projectCompose := by
    intro k cls targs sub args sup sargs p mid sc hp len fit hm
    simp only [projectClassArgs, isSubclass, checker, beq_iff_eq, Bool.false_eq_true, if_false] at hm
    split at hm
    · next eq => subst eq; cases hm; exact ⟨p, hp, len, fit⟩
    · cases hm
  variance := by intros; rfl
  iface := by intros; rfl
  template := host
  admitsNone := maskAdmits_none heap
  admitsMono := maskAdmits_mono heap
  admitsNonNullish := maskAdmits_nonNullish heap
  admitsString := by
    intro m w s bit _ ho
    obtain ⟨r, hr, hh⟩ := obj_heap ho
    simp only [world, maskAdmits, hr, show heap r = some (.str s) from hh]
    exact bit
  admitsNumber := by intro m w n bit _ hn; simp only [world, maskAdmits, hn]; exact bit
  admitsBoolean := by intro m w b bit _ hb; simp only [world, maskAdmits, hb]; exact bit
  admitsBigint := by
    intro m w n bit _ ho
    obtain ⟨r, hr, hh⟩ := obj_heap ho
    simp only [world, maskAdmits, hr, show heap r = some (.big n) from hh]
    exact bit

theorem syntaxRows : TableSyntax world.types checker where
  tupleRestLast := by
    intro t els ro h
    change types t = _ at h
    unfold types sized at h
    split at h <;> (try split at h) <;> cases h
  enumMembers := by
    intro x y d n ms n' ms' h
    change types x = _ at h
    unfold types sized at h
    split at h <;> (try split at h) <;> cases h
  callableNoPrim := by
    intro t ms cs ks si ni fl h
    change types t = _ at h
    unfold types sized at h
    split at h <;> (try split at h) <;> cases h <;> simp

private theorem ifaceRow {t d args m} (h : checker.getType t = some (.iface d args m)) :
    (d = "Sized" ∧ args = [1] ∧ m = ADMITS_STRING) ∨ (d = "Sized" ∧ args = [2] ∧ m = 0) ∨
    (d = "Sized" ∧ args = [18] ∧ m = 0) ∨ (d = "Fn" ∧ args = [] ∧ m = 0) ∨ (d = "Tagged" ∧ args = [] ∧ m = 0) ∨
    (d = "Plain" ∧ args = [] ∧ m = ADMITS_STRING) := by
  change types t = _ at h
  unfold types sized at h
  split at h <;> (try split at h) <;> cases h <;> simp

/-- What an object row without the `{}` flag and without index signatures says one step down. -/
private theorem objectStep {k t w ms cs fl} (he : types t = some (.object ms cs [] none none fl))
    (top : fl &&& 1 = 0) (h : DenotesK (k + 1) world t w) :
    maskAdmits heap ((fl >>> 3) &&& 15) w ∨
    ((∃ o, world.obj w = some o ∧ (match o with | .str _ | .big _ | .i64Box _ => False | _ => True)) ∧
      ∀ m ∈ ms, match world.memberProp w m with
        | some v => DenotesK k world m.type v ∨ (m.flags &&& 1 ≠ 0 ∧ (decode v matches .undefined))
        | none => m.flags &&& 1 ≠ 0) := by
  obtain ⟨-, e, h', hs⟩ := denotesK_unfold h
  cases he.symm.trans h'
  rcases hs with ⟨-, -, hf, -⟩ | ⟨-, -, ha⟩ | ⟨ho, hm, -⟩
  · exact (hf top).elim
  · exact .inl ha
  · exact .inr ⟨ho, hm⟩

/-- A row with one `length` member read at another type. -/
private theorem resize {k t t' a b w} (ht : types t = some (sized a)) (ht' : types t' = some (sized b))
    (up : ∀ v, DenotesK k world a v → DenotesK k world b v) (h : DenotesK (k + 1) world t w) :
    DenotesK (k + 1) world t' w := by
  rcases objectStep ht rfl h with ha | ⟨ho, hm⟩
  · exact (maskAdmits_none heap w ha).elim
  refine denotesK_fold ⟨denotesK_proper h, sized b, ht', .inr (.inr ⟨ho, ?_, .inl rfl, .inl rfl, by simp, by simp⟩)⟩
  intro m hb
  cases List.mem_singleton.mp hb
  have hv := hm _ (List.mem_singleton_self _)
  change (match world.prop w "length" with | some v => _ | none => _) at hv
  change (match world.prop w "length" with | some v => _ | none => _)
  cases hp : world.prop w "length" with
  | none => simp [hp] at hv
  | some v => rw [hp] at hv; exact hv.imp_left (up v)

private theorem step1 {t w e} (he : types t = some e) (h : DenotesK 1 world t w) :
    StepEntry world (fun j (_ : j ≤ 0) => DenotesK j world) (DenotesK 1 world) w e := by
  obtain ⟨-, e', he', hs⟩ := denotesK_unfold h
  cases he.symm.trans he'
  exact hs

private theorem number : ∀ k, DenotesK k world 1 one
  | 0 => denotesK_zero.mpr (by trivial)
  | _ + 1 => denotesK_fold ⟨by trivial, .number, rfl, rfl⟩

private theorem truth : ∀ k, DenotesK k world 2 VAL_TRUE
  | 0 => denotesK_zero.mpr (by trivial)
  | _ + 1 => denotesK_fold ⟨by trivial, .boolean, rfl, rfl⟩

private theorem notText {w} (h : world.obj w = none) : ¬ DenotesK 1 world 18 w := by
  intro hd
  obtain ⟨s, hs⟩ := step1 (e := .string) rfl hd
  exact nomatch h.symm.trans hs

/-- The three arguments of `Sized` differ from the first observation on. -/
private theorem apart {a b : TypeId} (ha : a ∈ [1, 2, 18]) (hb : b ∈ [1, 2, 18])
    (same : ∀ u, DenotesK 1 world a u ↔ DenotesK 1 world b u) : a = b := by
  have n2 : ¬ DenotesK 1 world 2 one := fun h => nomatch step1 (e := .boolean) rfl h
  have n18 : ¬ DenotesK 1 world 18 one := notText rfl
  have t18 : ¬ DenotesK 1 world 18 VAL_TRUE := notText rfl
  simp only [List.mem_cons, List.not_mem_nil, or_false] at ha hb
  rcases ha with rfl | rfl | rfl <;> rcases hb with rfl | rfl | rfl <;> try rfl
  · exact (n2 ((same _).mp (number 1))).elim
  · exact (n18 ((same _).mp (number 1))).elim
  · exact (n2 ((same _).mpr (number 1))).elim
  · exact (t18 ((same _).mp (truth 1))).elim
  · exact (n18 ((same _).mpr (number 1))).elim
  · exact (t18 ((same _).mpr (truth 1))).elim

private theorem sizedArgs {t args m} (h : checker.getType t = some (.iface "Sized" args m)) :
    ∃ a ∈ [1, 2, 18], args = [a] := by
  rcases ifaceRow h with ⟨-, h, -⟩ | ⟨-, h, -⟩ | ⟨-, h, -⟩ | ⟨h, -⟩ | ⟨h, -⟩ | ⟨h, -⟩
  · exact ⟨1, by simp, h⟩
  · exact ⟨2, by simp, h⟩
  · exact ⟨18, by simp, h⟩
  all_goals simp at h

private theorem sizedRow {a} (ha : a ∈ [1, 2, 18]) :
    ∃ e, expandInterface checker "Sized" [a] = some e ∧ types e = some (sized a) := by
  simp only [List.mem_cons, List.not_mem_nil, or_false] at ha
  rcases ha with rfl | rfl | rfl
  · exact ⟨10, rfl, rfl⟩
  · exact ⟨11, rfl, rfl⟩
  · exact ⟨22, rfl, rfl⟩

theorem worldLaws : WorldWF world checker where
  nominal := by intro k x d args e w _ h; cases h
  polyThis := by intro k x o e w _ h; cases h
  ifaceVariance := by
    intro k x y d args args' m m' b w hx hy _ fit hb hd
    by_cases same : args = args'
    · subst same; exact ⟨b, hb, hd⟩
    by_cases hs : d = "Sized"
    · subst hs
      obtain ⟨a, ha, rfl⟩ := sizedArgs hx
      obtain ⟨a', ha', rfl⟩ := sizedArgs hy
      obtain ⟨e, he, hr⟩ := sizedRow ha
      obtain ⟨e', he', hr'⟩ := sizedRow ha'
      cases he.symm.trans hb
      cases k with
      | zero => exact ⟨e', he', resize hr hr' (fun v h => denotesK_zero.mpr (denotesK_zero.mp h)) hd⟩
      | succ k => exact (same (by rw [apart ha ha' (fit 1 (by omega)).1])).elim
    · exfalso
      rcases ifaceRow hx with h | h | h | h | h | h <;> rcases ifaceRow hy with g | g | g | g | g | g <;> simp_all
  ifaceCases := by
    intro k x d args m b w hx hb hd
    have plain {t ms cs} (he : types t = some (.object ms cs [] none none 0)) (h : DenotesK (k + 1) world t w) :
        ∃ o, world.obj w = some o ∧ (match o with | .str _ | .big _ | .i64Box _ => False | _ => True) :=
      (objectStep he rfl h).elim (fun h => (maskAdmits_none heap w h).elim) (·.1)
    rcases ifaceRow hx with ⟨rfl, rfl, rfl⟩ | ⟨rfl, rfl, rfl⟩ | ⟨rfl, rfl, rfl⟩ | ⟨rfl, rfl, rfl⟩ | ⟨rfl, rfl, rfl⟩ |
      ⟨rfl, rfl, rfl⟩ <;> cases hb
    · exact .inr (plain rfl hd)
    · exact .inr (plain rfl hd)
    · exact .inr (plain rfl hd)
    · obtain ⟨-, e, he, hs⟩ := denotesK_unfold hd
      cases he
      obtain ⟨⟨props, ho⟩, -⟩ := hs
      exact .inr ⟨_, ho, trivial⟩
    · exact .inr (plain rfl hd)
    · exact (objectStep (t := 21) rfl rfl hd).imp id (·.1)
  nonGenericProject := by
    intro y cls targs d h
    change types y = _ at h
    unfold types sized at h
    split at h <;> (try split at h) <;> cases h

theorem table : TableWF world checker where
  toTableSyntax := syntaxRows
  toWorldWF := worldLaws

def rank (t : TypeId) : Nat := if t ∈ [5, 8, 9, 12, 14, 16, 19, 20] then 1 else 0

theorem descending (u : TypeId) : subtypeRowOk checker (rankLt rank) u = true := by
  unfold subtypeRowOk
  generalize he : checker.getType u = e
  change types u = e at he
  unfold types sized at he
  split at he <;> (try split at he) <;> subst he <;> rfl

private theorem open12 {v} (hp : Proper v) : ∀ k, DenotesK k world 12 v
  | 0 => denotesK_zero.mpr hp
  | _ + 1 => denotesK_fold ⟨hp, .tparam "Sized" 0 0 0, rfl, .inl rfl⟩

private theorem declared {a e w} (he : types e = some (sized a)) (h : Denotes world e w) :
    Denotes world 13 w
  | 0 => denotesK_zero.mpr (denotesK_zero.mp (h 0))
  | k + 1 => resize he (b := 12) rfl (fun _ hv => open12 (denotesK_proper hv) k) (h (k + 1))

theorem guardAgreement : Agrees guards world (fun _ _ => False) where
  types := fun _ => rfl
  noType := rfl
  iface := by
    intro d args b w hb hd
    replace hb : expand d args = some b := by
      change (match expand d args with | some id => some id | none => none) = some b at hb
      revert hb; cases expand d args <;> exact id
    change match body d with | some t => BodyShapeHolds world t w | none => NonPrimitiveObj world w
    have shapeOf {t ms cs fl} (he : types t = some (.object ms cs [] none none fl)) (top : fl &&& 1 = 0)
        (h : Denotes world t w) :
        (cs = [] ∧ ([] : List FuncSig) = [] ∧ fl &&& 1 ≠ 0 ∧ (decode w matches .null | .undefined) = false) ∨
        (cs = [] ∧ ([] : List FuncSig) = [] ∧ world.admits ((fl >>> 3) &&& 15) w) ∨
        (NonPrimitiveObj world w ∧
          (cs = [] ∨ ∃ props, world.obj w = some (.closure props)) ∧
          (([] : List FuncSig) = [] ∨ ∃ props, world.obj w = some (.closure props))) := by
      obtain ⟨-, e, h', hs⟩ := denotesK_unfold (h 1)
      cases he.symm.trans h'
      rcases hs with ⟨-, -, hf, -⟩ | ⟨hc, hk, ha⟩ | ⟨ho, -, hcall, -⟩
      · exact (hf top).elim
      · exact .inr (.inl ⟨hc, hk, ha⟩)
      · exact .inr (.inr ⟨ho, hcall.imp_right (·.1), .inl rfl⟩)
    unfold expand at hb
    split at hb
    · next h =>
      subst h; cases hb
      obtain ⟨-, e, he, hs⟩ := denotesK_unfold (hd 1)
      cases he
      exact ⟨_, rfl, hs.1⟩
    split at hb
    · next h => subst h; cases hb; exact ⟨_, rfl, shapeOf rfl rfl hd⟩
    split at hb
    · next h => subst h; cases hb; exact ⟨_, rfl, shapeOf rfl rfl hd⟩
    split at hb
    · next h =>
      obtain ⟨rfl, rfl⟩ := h; cases hb
      rcases shapeOf (t := 10) rfl rfl hd with h1 | h2 | ⟨ho, -, -⟩
      · exact ⟨_, rfl, .inl h1⟩
      · exact (maskAdmits_none heap w h2.2.2).elim
      · exact ⟨_, rfl, .inr (.inr ⟨ho, .inl rfl, .inl rfl⟩)⟩
    split at hb
    · next h =>
      obtain ⟨rfl, rfl⟩ := h; cases hb
      rcases shapeOf (t := 11) rfl rfl hd with h1 | h2 | ⟨ho, -, -⟩
      · exact ⟨_, rfl, .inl h1⟩
      · exact (maskAdmits_none heap w h2.2.2).elim
      · exact ⟨_, rfl, .inr (.inr ⟨ho, .inl rfl, .inl rfl⟩)⟩
    split at hb
    · next h =>
      obtain ⟨rfl, rfl⟩ := h; cases hb
      rcases shapeOf (t := 22) rfl rfl hd with h1 | h2 | ⟨ho, -, -⟩
      · exact ⟨_, rfl, .inl h1⟩
      · exact (maskAdmits_none heap w h2.2.2).elim
      · exact ⟨_, rfl, .inr (.inr ⟨ho, .inl rfl, .inl rfl⟩)⟩
    cases hb
  bodyAdmits := by
    intro t d args mask b bd ms cs ks si ni fl _ _ h he _
    change body d = some bd at h
    unfold body at h
    repeat' split at h
    all_goals cases h
    all_goals cases he
    all_goals decide
  admits := by
    intro mask w h
    change maskAdmits heap mask w at h
    unfold maskAdmits at h
    split at h
    · next hd => exact .inr (.inr (.inl ⟨h, by rw [hd]⟩))
    · next hd => exact .inr (.inl ⟨h, by rw [hd]⟩)
    · next r hd =>
      split at h
      · next s hs => exact .inl ⟨h, s, by simp only [Ctx.text, Ctx.obj, hd]; exact hs⟩
      · next n hn => exact .inr (.inr (.inr ⟨h, n, by simp only [Ctx.obj, hd]; exact hn⟩))
      · exact h.elim
    · exact h.elim
  bigint := by
    intro w n h
    obtain ⟨r, -, h⟩ := LithFormal.Subtype.Sem.obj_heap h
    change heap r = _ at h
    unfold heap at h
    repeat' split at h
    all_goals cases h
  boxedI64 := by
    intro w bits h
    obtain ⟨r, -, h⟩ := LithFormal.Subtype.Sem.obj_heap h
    change heap r = _ at h
    unfold heap at h
    repeat' split at h
    all_goals cases h
  managed := by intro d args mask w h; exact (h rfl).elim

/-! ## The witness -/

private theorem hiAdmitted : world.admits ADMITS_STRING 4096 := by
  change ADMITS_STRING &&& ADMITS_STRING ≠ 0
  decide

/-- Every row of interest has a value, among them a string behind `Plain`, a number text behind `${number}`, a closure behind
the call-only interface and one with a property behind the callable one. -/
theorem inhabited :
    Denotes world 1 one ∧ Denotes world 2 VAL_TRUE ∧ Denotes world 5 4128 ∧
    Denotes world 6 4136 ∧ Denotes world 7 4144 ∧ Denotes world 9 4104 ∧
    Denotes world 14 4112 ∧ Denotes world 14 4120 ∧ Denotes world 16 4120 ∧
    Denotes world 20 4096 := by
  have lift {t w} (hp : Proper w) (h : ∀ k, DenotesK (k + 1) world t w) : Denotes world t w
    | 0 => denotesK_zero.mpr hp
    | k + 1 => h k
  have tag : Denotes world 5 4128 := lift (by trivial) fun k =>
    denotesK_fold ⟨by trivial, .union [3, 4], rfl, 3, by simp,
      denotesK_fold ⟨by trivial, .lit (.string "a"), rfl, rfl⟩⟩
  have calls {w : Word} {j k : Nat} (_ : j ≤ k) : ∀ sig ∈ [call], CallSigHolds world (DenotesK j world) w sig := by
    intro sig hs _ th args res hc _ _
    cases List.mem_singleton.mp hs
    obtain ⟨-, rfl⟩ := hc
    exact ⟨by trivial, .inr (number j)⟩
  have fn {w ps} (hp : Proper w) (ho : world.obj w = some (.closure ps)) : Denotes world 14 w :=
    lift hp fun k => denotesK_fold ⟨hp, .iface "Fn" [] 0, rfl, .inr ⟨15, rfl,
      denotesK_fold ⟨hp, .func [call], rfl, ⟨ps, ho⟩, fun _ hj => calls hj⟩⟩⟩
  refine ⟨number, truth, tag, ?_, ?_, ?_, fn (by trivial) rfl, fn (by trivial) rfl, ?_, ?_⟩
  · exact lift (by trivial) fun k => denotesK_fold ⟨by trivial, .template "x-" [⟨5, ""⟩], rfl, "x-a", rfl, matcherVerdicts.2.1⟩
  · exact lift (by trivial) fun k => denotesK_fold ⟨by trivial, .template "" [⟨1, ""⟩], rfl, "1", rfl, matcherVerdicts.1⟩
  · refine lift (by trivial) fun k => denotesK_fold ⟨by trivial, .iface "Sized" [2] 0, rfl, .inr ⟨11, rfl,
      denotesK_fold ⟨by trivial, sized 2, rfl, .inr (.inr ⟨⟨_, rfl, trivial⟩, ?_, .inl rfl, .inl rfl, by simp, by simp⟩)⟩⟩⟩
    intro m hm
    cases List.mem_singleton.mp hm
    exact Or.inl (truth k)
  · refine lift (by trivial) fun k => denotesK_fold ⟨by trivial, .iface "Tagged" [] 0, rfl, .inr ⟨17, rfl,
      denotesK_fold ⟨by trivial, .object [⟨"tag", 5, 2, 0⟩] [call] [] none none 0, rfl, .inr (.inr
        ⟨⟨_, rfl, trivial⟩, ?_, .inr ⟨⟨_, rfl⟩, fun _ hj => calls hj⟩, .inl rfl, by simp, by simp⟩)⟩⟩⟩
    intro m hm
    cases List.mem_singleton.mp hm
    exact Or.inl (tag k)
  · exact lift (by trivial) fun k => denotesK_fold ⟨by trivial, .iface "Plain" [] ADMITS_STRING, rfl, .inl hiAdmitted⟩

/-- **The premises hold together.** Every main theorem applies to this table. -/
theorem applies (masks : HostMasks) (host : HostMatch) (F : IEEE) :
    (∀ edges a b w, replaySubtype checker edges a b = true →
      Denotes world a w → Denotes world b w) ∧
    (∀ check : Rel, (∀ x y, check x y = true →
        subtypeStep checker check (resolvedId checker x) (resolvedId checker y) = true) →
      (∀ x y, check x y = check (resolvedId checker x) (resolvedId checker y)) → ∀ a b,
      classifyConvertWith checker check a b ≠ .check → ∀ w, Denotes world a w → Denotes world b w) ∧
    (∀ s : EngineHotReload.HotSnapshot, s.ctx = checker → EngineHotReload.checkHotPatch s = true →
      EngineHotReload.CrossEpochSafe world s) ∧
    (∀ (t : TypeId) w, Denotes world t w →
      ClassHolds world (guardClassOf guards t) w ∧ RepHolds world (guardRepOf guards t) w ∧
      RefKindHolds world (guardRefKindOf guards t) w ∧
      ((guardAtomsOf guards [] t).errors = [] →
        RowAccepts world (fun _ _ => False) (guardAtomsOf guards [] t) w)) := by
  have A := agreement masks host
  have G := guardAgreement
  refine ⟨fun _ _ _ _ h => replay_denotes_sound A F table templates descending h, ?_, ?_, ?_⟩
  · intro check step inv a b h
    exact (classifyConvert_denotes_sound A F table templates (rows_acyclic descending) step inv).1 h
  · intro s hs h
    exact EngineHotReload.checkHotPatch_preserves_cert_and_heap (hs ▸ A) F (hs ▸ table) (hs ▸ templates)
      (hs ▸ descending) h
  · intro t w h
    exact ⟨guardClassOf_safe G h, guardRepOf_safe G h, guardRefKindOf_safe G h, guardAtomsOf_local_complete G h⟩

/-- `"hi"` is a `Sized<number>` and no value of its expansion. -/
theorem expansionNarrower : expandInterface checker "Sized" [1] = some 10 ∧ Denotes world 8 4096 ∧ ¬ Denotes world 10 4096 := by
  refine ⟨rfl, ?_, fun h => ?_⟩
  · rintro (_ | k)
    · exact denotesK_zero.mpr (by trivial)
    · exact denotesK_fold ⟨by trivial, .iface "Sized" [1] ADMITS_STRING, rfl, .inl hiAdmitted⟩
  · rcases objectStep (t := 10) rfl rfl (h 1) with ha | ⟨⟨o, ho, hn⟩, -⟩
    · exact maskAdmits_none heap _ ha
    · cases ho; exact hn

end LithFormal.Premises
