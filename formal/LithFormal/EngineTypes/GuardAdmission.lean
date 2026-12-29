import LithFormal.EngineTypes.GuardsAndSubtype

/-! Physical admission of checked conversions. A number *input* to fptosi.sat or fptrunc
need not be representable exactly in the result format. Conversely an i64 load needs a
boxed scalar, even though the source-level Denotes model treats machine values as numbers. -/
namespace LithFormal.EngineTypes
open LithFormal.EmitTs
open LithFormal.Spec (decode Proper Denotes)
set_option lith.tsFile "mir/analysis/type-guards.gen.ts"

ts_const TYPE_CAPTURED_VALUE : Nat := 12 from "emit/ir/m5-abi.gen.ts"
ts_const TYPE_CAPTURED_SCALAR : Nat := 14 from "emit/ir/m5-abi.gen.ts"

/-- M4 and checked cell references must agree on the GC tracing layout. -/
ts_def guardCaptureRep (rep : Nat) : Nat :=
  if rep == REP_F64 || rep == REP_BOOL || rep == REP_I32 || rep == REP_U32 || rep == REP_I64 || rep == REP_F32
  then rep else REP_VALUE

/-- Only direct cell accesses know the inner type. Union branches still promise just
a heap reference. Like every other recursive cut, a revisit imposes no new requirement. -/
ts_def guardStorageAtoms (ctx : GuardCtx) (path : List Int) (t : Int) : GuardAtoms :=
  let entry := if t > 0 && !path.contains t then ctx.getType t else none
  match entry with
  | some e =>
    match e with
    | TypeEntry.box inner =>
      let rep := guardCaptureRep (guardRepOf ctx inner)
      atomsTypeIds [if rep == REP_VALUE then TYPE_CAPTURED_VALUE else TYPE_CAPTURED_SCALAR]
    | _ => guardAtomsOf ctx path t
  | none => guardAtomsOf ctx path t

private ts_def heapOnlyRow (g : GuardAtoms) : Bool :=
  g.literals.isEmpty && g.intersections.isEmpty &&
    g.flags.all (fun f => f != GuardFlag.any && f != GuardFlag.nul && f != GuardFlag.undef &&
      f != GuardFlag.num && f != GuardFlag.bool)

/-- Additional conjunct for the actual unbox. In particular optional undefined
prevents the redundant-heap-check optimization. -/
ts_def guardRestriction (g : GuardAtoms) (rep : Nat) (optional : Bool) : Option GuardAtoms :=
  if rep == REP_I64 then some (atomsTypeIds [TYPE_BOXED_I64])
  else if rep == REP_F64 || rep == REP_I32 || rep == REP_U32 || rep == REP_F32 then some (atomsWith [GuardFlag.num])
  else if rep == REP_BOOL then some (atomsWith [GuardFlag.bool])
  else if rep == REP_REF && (optional || !heapOnlyRow g) then some (atomsWith [GuardFlag.heap])
  else none

structure ClassRange where
  exactId : Option Nat
  lo : Nat
  hi : Nat

/-- Observations made by M5. The table, masked header, hot callable lookup,
strict literal equality and boxed array accessor are runtime inputs. -/
structure GuardWorld where
  tid : Spec.Word → Nat
  count : Nat
  preorder : Nat → Nat
  classInfo : DefKey → ClassRange
  callable : Nat → Bool
  literalEq : Spec.Word → LitValue → Bool
  elements : Spec.Word → List Spec.Word

abbrev IsHeap (w : Spec.Word) := (decode w matches .heap _)
abbrev IsNum (w : Spec.Word) := (decode w matches .number _)
abbrev IsBool (w : Spec.Word) := (decode w matches .bool _)
abbrev IsUndef (w : Spec.Word) := (decode w matches .undefined)

def stringId (id : Nat) : Bool :=
  Abi.TYPE_ASCII_STRING.toNat ≤ id && id ≤ Abi.TYPE_UTF8_STRING.toNat

def arrayId (id : Nat) : Bool :=
  Abi.TYPE_VALUE_ARRAY.toNat ≤ id && id ≤ Abi.TYPE_NUMBER_ARRAY.toNat

def classTest (h : GuardWorld) (id : Nat) (d : DefKey) : Bool :=
  let r := h.classInfo d
  match r.exactId with
  | some k => id == k
  | none => id < h.count && r.lo ≤ h.preorder id && h.preorder id < r.hi

def flagTest (h : GuardWorld) (w : Spec.Word) : GuardFlag → Bool
  | .any => true
  | .nul => (decode w matches .null)
  | .undef => IsUndef w
  | .num => IsNum w
  | .bool => IsBool w
  | .heap => IsHeap w
  | .str => IsHeap w && stringId (h.tid w)
  | .arr => IsHeap w && arrayId (h.tid w)
  | .fn => IsHeap w && h.callable (h.tid w)
  | .obj => IsHeap w && h.tid w != TYPE_BIGINT && h.tid w != TYPE_BOXED_I64
  | .nonPrimitive => IsHeap w && h.tid w != TYPE_BIGINT && h.tid w != TYPE_BOXED_I64 && !stringId (h.tid w)

abbrev ChildTest := List Int → Int → Spec.Word → Bool

def slotTest (child : ChildTest) (q : GuardTuple) (i : Nat) (x : Spec.Word) : Bool :=
  match q.fixed[i]? with
  | some s => (s.optional && IsUndef x) || child q.path s.type x
  | none => q.rest.any fun t => child q.path t x

def tupleTest (child : ChildTest) (xs : List Spec.Word) (q : GuardTuple) : Bool :=
  q.required ≤ xs.length && (q.rest.isSome || xs.length ≤ q.fixed.length) &&
    (List.range xs.length).all fun i => slotTest child q i (xs[i]?.getD Abi.VAL_UNDEFINED)

def runRow (h : GuardWorld) (child : ChildTest) (g : GuardAtoms) (w : Spec.Word) : Bool :=
  g.errors.isEmpty && (g.flags.any (flagTest h w) || g.literals.any (h.literalEq w) ||
    g.intersections.any (fun i => i.members.all fun t => child i.path t w) ||
    (IsHeap w && (g.classes.any (classTest h (h.tid w)) || g.typeIds.contains (h.tid w) ||
      (arrayId (h.tid w) && g.tuples.any (tupleTest child (h.elements w))))))

/-- Fuel bounds a finite expansion witness. Exhaustion rejects. The production cut
is in guardAtomsOf itself, at a repeated type on the stored ancestor path. -/
def runAt (ctx : GuardCtx) (h : GuardWorld) : Nat → ChildTest
  | 0 => fun _ _ _ => false
  | n+1 => fun path t w => runRow h (runAt ctx h n) (guardStorageAtoms ctx path t) w

def GuardAccepts (ctx : GuardCtx) (h : GuardWorld) (path : List Int) (t : Int) (w : Spec.Word) : Prop :=
  ∃ n, runAt ctx h n path t w = true

/-- Physical evidence, including every present fixed and rest slot. Children
have strictly smaller derivations. No claim about unchecked fields or variance. -/
def TupleEvidence (P : List Int → Int → Spec.Word → Prop) (xs : List Spec.Word) (q : GuardTuple) : Prop :=
  q.required ≤ xs.length ∧ (q.rest.isSome = true ∨ xs.length ≤ q.fixed.length) ∧
  ∀ i (hi : i < xs.length),
    match q.fixed[i]? with
    | some s => (s.optional = true ∧ IsUndef xs[i] = true) ∨ P q.path s.type xs[i]
    | none => ∃ t, q.rest = some t ∧ P q.path t xs[i]

def RowEvidence (h : GuardWorld) (P : List Int → Int → Spec.Word → Prop)
    (g : GuardAtoms) (w : Spec.Word) : Prop :=
  g.errors = [] ∧ (
    (∃ f ∈ g.flags, flagTest h w f = true) ∨
    (∃ l ∈ g.literals, h.literalEq w l = true) ∨
    (∃ i ∈ g.intersections, ∀ t ∈ i.members, P i.path t w) ∨
    (IsHeap w = true ∧ (
      (∃ d ∈ g.classes, classTest h (h.tid w) d = true) ∨ h.tid w ∈ g.typeIds ∨
      (arrayId (h.tid w) = true ∧ ∃ q ∈ g.tuples, TupleEvidence P (h.elements w) q))))

def Physical (ctx : GuardCtx) (h : GuardWorld) : Nat → List Int → Int → Spec.Word → Prop
  | 0 => fun _ _ _ => False
  | n+1 => fun path t w => RowEvidence h (Physical ctx h n) (guardStorageAtoms ctx path t) w

theorem guardAdmission {ctx h n p t w} (ok : runAt ctx h n p t w = true) :
    Physical ctx h n p t w := by
  induction n generalizing p t w with
  | zero => simp [runAt] at ok
  | succ n ih =>
    rw [runAt] at ok
    rw [Physical]
    simp only [runRow, Bool.and_eq_true, Bool.or_eq_true, List.isEmpty_iff, List.any_eq_true,
      List.all_eq_true, List.contains_iff] at ok
    refine ⟨ok.1, ?_⟩
    rcases ok.2 with ((a | l) | ⟨i, hi, m⟩) | ⟨hw, (c | k) | ⟨ha, q, hq, slots⟩⟩
    · exact .inl a
    · exact .inr (.inl l)
    · exact .inr (.inr (.inl ⟨i, hi, fun u hu => ih (m u hu)⟩))
    · exact .inr (.inr (.inr ⟨hw, .inl c⟩))
    · exact .inr (.inr (.inr ⟨hw, .inr (.inl k)⟩))
    · simp only [tupleTest, Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq,
        List.all_eq_true, List.mem_range] at slots
      refine .inr (.inr (.inr ⟨hw, .inr (.inr ⟨ha, q, hq, slots.1.1, slots.1.2, ?_⟩)⟩))
      intro j hj
      have sj := slots.2 j hj
      simp only [slotTest, List.getElem?_eq_getElem hj, Option.getD_some] at sj
      cases eq : q.fixed[j]? <;> simp [eq] at sj ⊢
      · cases hu : q.rest with
        | none => simp [hu] at sj
        | some u => simp [hu] at sj; exact ⟨u, rfl, ih sj⟩
      · exact sj.imp_right ih

/-- The input conditions of unboxTo. Header 14 also serves scalar capture
cells. The tag establishes slot layout, never origin or a particular payload. -/
def UnboxInput (h : GuardWorld) (rep : Nat) (w : Spec.Word) : Prop :=
  (rep = REP_I64 → IsHeap w = true ∧ h.tid w = Abi.TYPE_BOXED_I64.toNat) ∧
  (rep = REP_F64 ∨ rep = REP_I32 ∨ rep = REP_U32 ∨ rep = REP_F32 → IsNum w = true) ∧
  (rep = REP_BOOL → IsBool w = true) ∧ (rep = REP_REF → IsHeap w = true)

def checkedRow (h : GuardWorld) (child : ChildTest) (g : GuardAtoms) (need : Option GuardAtoms)
    (optional : Bool) (w : Spec.Word) : Bool :=
  g.errors.isEmpty && (runRow h child g w || (optional && IsUndef w)) &&
    match need with
    | none => true
    | some extra => runRow h child extra w

private theorem heap_elision {g h child w} (onlyHeap : heapOnlyRow g = true)
    (ok : runRow h child g w = true) : IsHeap w = true := by
  simp only [heapOnlyRow, Bool.and_eq_true, List.isEmpty_iff, List.all_eq_true] at onlyHeap
  simp [runRow, onlyHeap.1.1, onlyHeap.1.2] at ok
  rcases ok.2 with ⟨f, hf, pass⟩ | heap
  · have hf' := onlyHeap.2 f hf
    cases f <;> simp [flagTest] at hf' pass <;> grind
  · exact heap.1

theorem guardRestriction_safe {g h child rep opt w}
    (ok : checkedRow h child g (guardRestriction g rep opt) opt w = true) :
    UnboxInput h rep w := by
  simp only [checkedRow, Bool.and_eq_true, Bool.or_eq_true] at ok
  have ref : rep = REP_REF → IsHeap w = true := by
    intro e
    subst rep
    by_cases skip : opt = false ∧ heapOnlyRow g = true
    · apply heap_elision skip.2
      exact ok.1.2.resolve_right (by simp [skip.1])
    · have need : (opt || !heapOnlyRow g) = true := by cases opt <;> simp_all
      simpa [guardRestriction, need, REP_REF, REP_I64, REP_F64, REP_I32, REP_U32, REP_F32, REP_BOOL,
        runRow, atomsWith, flagTest] using ok.2
  refine ⟨?_, ?_, ?_, ref⟩
  · intro e
    subst rep
    simpa [guardRestriction, runRow, atomsTypeIds, TYPE_BOXED_I64, Abi.TYPE_BOXED_I64] using ok.2
  · rintro (rfl | rfl | rfl | rfl) <;>
      simpa [guardRestriction, REP_I64, REP_F64, REP_I32, REP_U32, REP_F32, runRow, atomsWith, flagTest] using ok.2
  · intro e
    subst rep
    simpa [guardRestriction, REP_I64, REP_F64, REP_I32, REP_U32, REP_F32, REP_BOOL, runRow, atomsWith, flagTest] using ok.2

def runChecked (ctx : GuardCtx) (h : GuardWorld) (n : Nat) (t : Int) (rep : Nat)
    (optional : Bool) (w : Spec.Word) : Bool :=
  let g := guardStorageAtoms ctx [] t
  checkedRow h (runAt ctx h n) g (guardRestriction g rep optional) optional w

theorem checkedAdmission {ctx h n t rep opt w} (ok : runChecked ctx h n t rep opt w = true) :
    UnboxInput h rep w ∧ ((opt = true ∧ IsUndef w = true) ∨
      (GuardAccepts ctx h [] t w ∧ Physical ctx h (n+1) [] t w)) := by
  refine ⟨guardRestriction_safe ok, ?_⟩
  simp only [runChecked, checkedRow, Bool.and_eq_true, Bool.or_eq_true] at ok
  rcases ok.1.2 with pass | opt
  · have r : runAt ctx h (n+1) [] t w = true := pass
    exact .inr ⟨⟨_, r⟩, guardAdmission r⟩
  · exact .inl opt

def CellLayout (h : GuardWorld) (w : Spec.Word) (payload : Nat) : Prop :=
  IsHeap w = true ∧ h.tid w =
    if payload = REP_VALUE then Abi.TYPE_CAPTURED_VALUE.toNat else Abi.TYPE_CAPTURED_SCALAR.toNat

theorem captureAdmission {ctx : GuardCtx} {h child w t inner}
    (pos : t > (0 : Int)) (entry : ctx.getType t = some (.box inner))
    (ok : runRow h child (guardStorageAtoms ctx [] t) w = true) :
    CellLayout h w (guardCaptureRep (guardRepOf ctx inner)) := by
  simpa [guardStorageAtoms, pos, entry, runRow, atomsTypeIds, CellLayout, TYPE_CAPTURED_VALUE,
    TYPE_CAPTURED_SCALAR, Abi.TYPE_CAPTURED_VALUE, Abi.TYPE_CAPTURED_SCALAR] using ok

private theorem at_root (ctx : GuardCtx) {t : Int} (pos : t > 0) :
    guardAtomsOf ctx [] t = atomsAt (GUARD_FUEL - 1 + 1) ctx [] t := by
  simp [guardAtomsOf, show ¬ t < 0 by omega, GUARD_FUEL]

theorem machineAdmission {ctx : GuardCtx} {h child w t}
    (pos : t > (0 : Int)) (entry : ctx.getType t = some (.machine MACH_I64)) :
    runRow h child (guardStorageAtoms ctx [] t) w = true ↔
      IsHeap w = true ∧ h.tid w = Abi.TYPE_BOXED_I64.toNat := by
  simp only [guardStorageAtoms, pos, List.contains_nil, Bool.not_false,
    entry, at_root ctx pos]
  rw [atomsAt]
  simp [entry, show t ≠ 0 by omega, MACH_I64, MACH_I32, MACH_U32, MACH_F32, atomsTypeIds, runRow,
    TYPE_BOXED_I64, Abi.TYPE_BOXED_I64]

/-- Runtime equality and tag lookup must reflect the corresponding physical observations. -/
structure Observations (c : Spec.Ctx) (h : GuardWorld) : Prop where
  text : ∀ w, IsHeap w = true → stringId (h.tid w) = true → ∃ s, c.text w s
  big : ∀ w, IsHeap w = true → h.tid w = TYPE_BIGINT → ∃ n, c.obj w = some (.big n)
  literal : ∀ w l, h.literalEq w l = true → ∀ k,
    Spec.StepEntry c (fun j (_ : j ≤ k) => Spec.DenotesK j c) (Spec.DenotesK (k+1) c) w (.lit l)

def ExactLeaf : TypeEntry → Bool
  | .never | .unknown | .void | .undefined | .null | .number | .boolean | .string | .bigint | .lit _ => true
  | _ => false

/-- No guard-correctness assumption. In particular changing the number row to
'any' breaks the StepEntry goal even when the destination is a boxed Value. -/
theorem leafAdmission {ctx : GuardCtx} {c h t e w}
    (obs : Observations c h) (pos : (t : TypeId) > 0) (entry : ctx.getType t = some e)
    (same : c.types t = some e) (leaf : ExactLeaf e = true) (proper : Proper w)
    (pass : GuardAccepts ctx h [] t w) : Denotes c t w := by
  obtain ⟨n, ok⟩ := pass
  cases n with
  | zero => simp [runAt] at ok
  | succ n =>
    have ht : (t : Int) > 0 := by exact_mod_cast pos
    have root := at_root ctx ht
    rw [atomsAt] at root
    simp [entry, Nat.ne_of_gt pos] at root
    intro k
    cases k with
    | zero => exact Spec.denotesK_zero.mpr proper
    | succ k =>
      apply Spec.denotesK_fold
      refine ⟨proper, e, same, ?_⟩
      cases e <;> simp only [ExactLeaf, Bool.false_eq_true] at leaf
      all_goals simp [runAt, guardStorageAtoms, pos, entry, root, runRow, atomsWith,
        atomsTypeIds, flagTest] at ok
      all_goals first
        | exact ok
        | trivial
        | exact obs.text w ok.1 ok.2
        | exact obs.big w ok.1 ok.2
        | exact obs.literal w _ ok k

/-- For non-intrinsic classes only the numbering evidence is established.
The linker supplies canonical numbering and bounds. -/
theorem classAdmission {ctx : GuardCtx} {h child w t d args}
    (pos : t > (0 : Int)) (entry : ctx.getType t = some (.class d args))
    (nominal : isIntrinsicClass d = false)
    (ok : runRow h child (guardStorageAtoms ctx [] t) w = true) :
    IsHeap w = true ∧
    match (h.classInfo d).exactId with
    | some id => h.tid w = id
    | none => h.tid w < h.count ∧ (h.classInfo d).lo ≤ h.preorder (h.tid w) ∧
        h.preorder (h.tid w) < (h.classInfo d).hi := by
  have root := at_root ctx pos
  rw [atomsAt] at root
  simp [entry, show t ≠ 0 by omega, nominal] at root
  cases eq : (h.classInfo d).exactId <;>
    simpa [guardStorageAtoms, pos, entry, root, runRow, classTest, eq, and_assoc] using ok

theorem tupleAdmission {ctx : GuardCtx} {h n w t els ro}
    (pos : t > (0 : Int)) (entry : ctx.getType t = some (.tuple els ro))
    (ok : runAt ctx h (n+1) [] t w = true) :
    IsHeap w = true ∧ arrayId (h.tid w) = true ∧
    TupleEvidence (Physical ctx h n) (h.elements w) (guardTuple els [t]) := by
  have root := at_root ctx pos
  rw [atomsAt] at root
  simp [entry, show t ≠ 0 by omega] at root
  simpa [Physical, RowEvidence, guardStorageAtoms, pos, entry, root] using guardAdmission ok

theorem intersectionAdmission {ctx : GuardCtx} {h n w t ms}
    (pos : t > (0 : Int)) (entry : ctx.getType t = some (.intersection ms))
    (ok : runAt ctx h (n+1) [] t w = true) :
    ∀ u ∈ ms, Physical ctx h n [t] u w := by
  have root := at_root ctx pos
  rw [atomsAt] at root
  simp [entry, show t ≠ 0 by omega] at root
  simpa [Physical, RowEvidence, guardStorageAtoms, pos, entry, root] using guardAdmission ok

/-- An external interface without a body uses its own mask. For an expanded body
the structural arm is another alternative (including strings for structural rows). -/
theorem maskAdmission {ctx : GuardCtx} {h child w t d args mask}
    (pos : t > (0 : Int)) (entry : ctx.getType t = some (.iface d args mask))
    (binding : ctx.rtBinding d = .plain) (ambient : ctx.ifaceInProgram d = false)
    (body : ctx.ifaceBody d = none) (ok : runRow h child (guardStorageAtoms ctx [] t) w = true) :
    flagTest h w .nonPrimitive = true ∨
    (mask &&& ADMITS_STRING ≠ 0 ∧ flagTest h w .str = true) ∨
    (mask &&& ADMITS_NUMBER ≠ 0 ∧ IsNum w = true) ∨
    (mask &&& ADMITS_BOOLEAN ≠ 0 ∧ IsBool w = true) ∨
    (mask &&& ADMITS_BIGINT ≠ 0 ∧ IsHeap w = true ∧ h.tid w = TYPE_BIGINT) := by
  have root := at_root ctx pos
  rw [atomsAt] at root
  simp [entry, show t ≠ 0 by omega, binding, ambient, body] at root
  simp [guardStorageAtoms, pos, entry, root, runRow, mergeAtoms, admitAtoms, atomsWith,
    flagIf, List.any_append] at ok
  rcases ok with (⟨_, ⟨m, rfl⟩, x⟩ | ⟨_, ⟨m, rfl⟩, x⟩ | ⟨_, ⟨m, rfl⟩, x⟩ | obj) | ⟨hw, m, x⟩
  · exact .inr (.inl ⟨m, x⟩)
  · exact .inr (.inr (.inl ⟨m, x⟩))
  · exact .inr (.inr (.inr (.inl ⟨m, x⟩)))
  · exact .inl obj
  · exact .inr (.inr (.inr (.inr ⟨m, hw, x⟩)))


/-- A merged disjunction must have an actual accepting source. Deduplication
can discard a duplicate class or type ID, but cannot invent one. -/
private theorem mergeOrigin {h child a b w}
    (ok : runRow h child (mergeAtoms a b) w = true) :
    runRow h child a w = true ∨ runRow h child b w = true := by
  simp only [runRow, mergeAtoms, Bool.and_eq_true, Bool.or_eq_true,
    List.isEmpty_iff, List.append_eq_nil_iff, List.any_append,
    List.contains_iff, List.mem_append, List.mem_filter, List.any_eq_true] at ok ⊢
  rcases ok with ⟨⟨ha, hb⟩, pass⟩
  rcases pass with (((fa | fb) | la | lb) | ia | ib) | ⟨heap, ((ca | cb) | ka | kb) | ⟨arr, ta | tb⟩⟩
  · exact .inl ⟨ha, .inl (.inl (.inl fa))⟩
  · exact .inr ⟨hb, .inl (.inl (.inl fb))⟩
  · exact .inl ⟨ha, .inl (.inl (.inr la))⟩
  · exact .inr ⟨hb, .inl (.inl (.inr lb))⟩
  · exact .inl ⟨ha, .inl (.inr ia)⟩
  · exact .inr ⟨hb, .inl (.inr ib)⟩
  · exact .inl ⟨ha, .inr ⟨heap, .inl (.inl ca)⟩⟩
  · obtain ⟨d, ⟨hd, -⟩, pc⟩ := cb
    exact .inr ⟨hb, .inr ⟨heap, .inl (.inl ⟨d, hd, pc⟩)⟩⟩
  · exact .inl ⟨ha, .inr ⟨heap, .inl (.inr ka)⟩⟩
  · exact .inr ⟨hb, .inr ⟨heap, .inl (.inr kb.1)⟩⟩
  · exact .inl ⟨ha, .inr ⟨heap, .inr ⟨arr, ta⟩⟩⟩
  · exact .inr ⟨hb, .inr ⟨heap, .inr ⟨arr, tb⟩⟩⟩

private theorem foldOrigin {h child w} (row : TypeId → GuardAtoms) (ms : List TypeId) (a : GuardAtoms)
    (ok : runRow h child (ms.foldl (fun acc m => mergeAtoms acc (row m)) a) w = true) :
    runRow h child a w = true ∨ ∃ m ∈ ms, runRow h child (row m) w = true := by
  induction ms generalizing a with
  | nil => exact .inl ok
  | cons m ms ih =>
    rcases ih _ ok with merged | ⟨x, hx, pass⟩
    · exact (mergeOrigin merged).imp_right (fun hm => ⟨m, by simp, hm⟩)
    · exact .inr ⟨x, List.mem_cons_of_mem _ hx, pass⟩

theorem unionAdmission {ctx : GuardCtx} {h child w t ms}
    (pos : t > (0 : Int)) (entry : ctx.getType t = some (.union ms))
    (ok : runRow h child (guardStorageAtoms ctx [] t) w = true) :
    ∃ m ∈ ms, runRow h child (atomsAt (GUARD_FUEL - 1) ctx [t] m) w = true := by
  have root := at_root ctx pos
  rw [atomsAt] at root
  simp [entry, show t ≠ 0 by omega] at root
  simp [guardStorageAtoms, pos, entry, root] at ok
  exact (foldOrigin (fun m => atomsAt (GUARD_FUEL - 1) ctx [t] m) ms (atomsWith []) ok).resolve_left
    (by simp [runRow, atomsWith])

/-- MTY_INT crosses the boxed boundary as a JS number via f64 (M4),
unlike .machine MACH_I64. Unknown negative IDs are construction errors. -/
theorem mirAdmission {ctx : GuardCtx} {h child w t} (neg : t < (0 : Int))
    (ok : runRow h child (guardStorageAtoms ctx [] t) w = true) :
    (t = MTY_NULL ∧ (decode w matches .null) = true) ∨
    ((t = MTY_UNDEFINED ∨ t = MTY_VOID) ∧ IsUndef w = true) ∨
    ((t = MTY_NUMBER ∨ t = MTY_I32 ∨ t = MTY_INT) ∧ IsNum w = true) ∨
    (t = MTY_BOOLEAN ∧ IsBool w = true) ∨
    (t = MTY_STRING ∧ IsHeap w = true ∧ stringId (h.tid w) = true) ∨ t = MTY_UNKNOWN := by
  simp [guardStorageAtoms, show ¬ t > 0 by omega, guardAtomsOf, neg, mtyAtoms] at ok
  repeat' split at ok
  all_goals simp [runRow, atomsWith, atomsError, flagTest] at ok <;> grind

/-- Link the decoded preconditions back to the actual tag comparisons on the
word consumed by inttoptr, sub/bitcast and the boolean comparison. -/
theorem unboxBits {ctx h n t rep opt w} (ok : runChecked ctx h n t rep opt w = true) :
    ((rep = REP_REF ∨ rep = REP_I64) → Abi.HEAP_REF_MIN ≤ w ∧ w < Abi.DOUBLE_OFFSET) ∧
    ((rep = REP_F64 ∨ rep = REP_I32 ∨ rep = REP_U32 ∨ rep = REP_F32) → Abi.DOUBLE_OFFSET ≤ w) ∧
    (rep = REP_BOOL → w = Abi.VAL_FALSE ∨ w = Abi.VAL_TRUE) := by
  obtain ⟨i64, num, boolean, ref⟩ := (checkedAdmission ok).1
  refine ⟨fun tag => ?_, fun tag => ?_, fun tag => ?_⟩
  · have heap := tag.elim ref (fun k => (i64 k).1)
    unfold IsHeap at heap
    cases eq : decode w <;> simp [eq] at heap
    unfold decode at eq
    clear ok i64 num boolean ref tag
    grind (splits := 16)
  · have number := num tag
    unfold IsNum at number
    cases eq : decode w <;> simp [eq] at number
    unfold decode at eq
    clear ok i64 num boolean ref tag
    grind (splits := 16)
  · have b := boolean tag
    unfold IsBool at b
    cases eq : decode w <;> simp [eq] at b
    unfold decode at eq
    clear ok i64 num boolean ref tag
    grind (splits := 16)

end LithFormal.EngineTypes
