import LithFormal.EngineMirCert.StackProjection

/-! The layout oracle supplies facts independently of the MIR marks. Sub-op
0 = runtime (D), 1 = stack (A), 2 = writable raw slot (B), 3 = checked raw
slot (C), 4 = first store into a slot of a new object (`replayFirst`), which has no old value and
that nothing can have frozen. A checked old-read runs guardObjectWrite before loading the slot.
The emitter must preserve this operation even for a dead result. -/
namespace LithFormal.EngineMirCert
open LithFormal.EmitTs

set_option lith.tsFile "mir/legalization/drc-plan.gen.ts"

ts_def fieldWriteTier (stack nonDeletable writable first : Bool) : Int :=
  if stack then 1 else if first then 4 else if !nonDeletable then 0 else if writable then 2 else 3

ts_def fieldGuardBeforeRetain (tier : Int) : Bool := tier == 3

def FieldWriteSafe (stack fixed writable first : Bool) (tier : Int) (guarded : Bool) : Prop :=
  (tier = 1 ∧ stack = true ∧ guarded = false) ∨
  (tier = 4 ∧ stack = false ∧ first = true ∧ guarded = false) ∨
  (tier = 2 ∧ stack = false ∧ first = false ∧ fixed = true ∧ writable = true ∧ guarded = false) ∨
  (tier = 3 ∧ stack = false ∧ first = false ∧ fixed = true ∧ writable = false ∧ guarded = true) ∨
  (tier = 0 ∧ stack = false ∧ first = false ∧ fixed = false)

theorem fieldWriteTier_sound (s d w n : Bool) :
    FieldWriteSafe s d w n (fieldWriteTier s d w n) (fieldGuardBeforeRetain (fieldWriteTier s d w n)) := by
  cases s <;> cases d <;> cases w <;> cases n <;> unfold FieldWriteSafe <;> decide

set_option lith.tsFile "mir/verification/mir-cert-verify.gen.ts"

private ts_def storedValueAt (b : CertBody) (i : Int) : Int :=
  if opOf (instWord b i) == OP_FIELD_SET then extraAt b (instB b i + 2) else storedValue b i

private ts_def oldReadAt (op : Int) : Int :=
  if op == OP_FIELD_SET then OP_FIELD_GET else oldRead op

private ts_def barrierStoreAt (b : CertBody) (i : Int) : Bool :=
  let op := opOf (instWord b i)
  let mode := subopOf (instWord b i)
  barrierStore op || (op == OP_FIELD_SET && (mode == 2 || mode == 3))

private ts_def fieldBarrierOk (b : CertBody) (k i : Int) : Bool :=
  let read := orderAt b (k - 2)
  let guardRow := orderAt b (k - 2)
  let mode := subopOf (instWord b i)
  let v := storedValueAt b i
  2 ≤ k && sameBlockAt b k (-2) && opOf (instWord b read) == oldReadAt (opOf (instWord b i)) &&
    instA b read == instA b i && 0 ≤ instB b read && 0 ≤ instB b i &&
    extraAt b (instB b read) == extraAt b (instB b i) &&
    extraAt b (instB b read + 1) == extraAt b (instB b i + 1) &&
    (if fieldGuardBeforeRetain mode then subopOf (instWord b guardRow) == 3
      else subopOf (instWord b read) == 2) &&
    valueRep b (instResult b read) == valueRep b v &&
    incAt b k (-1) v && decAt b k 1 (instResult b read)

def FieldBarrierSafe (b : CertBody) (k i : Int) : Prop :=
  let read := orderAt b (k - 2)
  let v := extraAt b (instB b i + 2)
  2 ≤ k ∧ sameBlockAt b k (-2) = true ∧ opOf (instWord b read) = OP_FIELD_GET ∧
    instA b read = instA b i ∧
    extraAt b (instB b read) = extraAt b (instB b i) ∧
    extraAt b (instB b read + 1) = extraAt b (instB b i + 1) ∧
    (subopOf (instWord b i) = 3 → subopOf (instWord b read) = 3) ∧
    valueRep b (instResult b read) = valueRep b v ∧
    incAt b k (-1) v = true ∧ decAt b k 1 (instResult b read) = true

theorem fieldBarrier_sound {b : CertBody} {k i : Int} (field : opOf (instWord b i) = OP_FIELD_SET)
    (ok : fieldBarrierOk b k i = true) : FieldBarrierSafe b k i := by
  simp only [fieldBarrierOk, storedValueAt, field, oldReadAt, beq_self_eq_true, ↓reduceIte,
    Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at ok
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨lo, block⟩, op⟩, obj⟩, _⟩, _⟩, cls⟩, slot⟩, check⟩, rep⟩, inc⟩, dec⟩ := ok
  refine ⟨lo, block, op, obj, cls, slot, ?_, rep, inc, dec⟩
  intro mode
  simpa [mode, fieldGuardBeforeRetain] using check

/- The shape tag indexes [shape id, initializer count, initializers...] at
extra[-1-a]. Class a is nonnegative. b stays a slot count, including slot
zero (extension). Existing replayStack checks rank and field access for both. -/

ts_def stackLayoutPlan (shape complete confined : Bool) (slots initializers : Int) : Int :=
  if !complete || !confined || slots < 1 || STACK_OBJECT_SLOTS < slots then -1
  else if shape then (if initializers + 1 == slots then 1 else -1)
  else if initializers == 0 then 0 else -1

def StackLayoutSafe (shape complete confined : Bool) (slots n tag : Int) : Prop :=
  complete = true ∧ confined = true ∧ 1 ≤ slots ∧ slots ≤ STACK_OBJECT_SLOTS ∧
    ((tag = 0 ∧ shape = false ∧ n = 0) ∨ (tag = 1 ∧ shape = true ∧ n = slots - 1))

theorem stackLayoutPlan_sound (s c f : Bool) (slots n : Int)
    (ok : 0 ≤ stackLayoutPlan s c f slots n) :
    StackLayoutSafe s c f slots n (stackLayoutPlan s c f slots n) := by
  cases s <;> cases c <;> cases f <;> simp [stackLayoutPlan, StackLayoutSafe] at * <;>
    split at * <;> simp_all <;> try omega


/-- Every entry, including a backedge, writes slot zero and either clears
each class field or reads that field's initializer. No previous frame state
appears in the result. -/
ts_def stackInitValue (b : CertBody) (i slot : Int) : Int :=
  if slot == 0 || subopOf (instWord b i) == 0 then -1 else extraAt b (slot - instA b i)

private ts_def validInitializer (b : CertBody) (v : Int) : Bool :=
  0 ≤ v && hasRep b v && valueKind b v != VK_ALIAS && !stackRef b v

private ts_def stackLayoutOk (b : CertBody) (i : Int) (completeShape : Int → Int → Bool) : Bool :=
  let tag := subopOf (instWord b i)
  let slots := instB b i
  let base := -1 - instA b i
  let n := extraAt b (base + 1)
  if tag == 0 then 0 ≤ instA b i && stackLayoutPlan false true true slots 0 == tag
  else tag == 1 && 0 ≤ base && base + slots < b.extra.length &&
    completeShape (extraAt b base) slots && stackLayoutPlan true true true slots n == tag &&
    allBelow n (fun j => validInitializer b (stackInitValue b i (j + 1)))

theorem stack_reinitialized (b : CertBody) (i : Int) (completeShape : Int → Int → Bool)
    (ok : stackLayoutOk b i completeShape = true) :
    StackSized b i ∧ stackInitValue b i 0 = -1 ∧
    ∀ s, 1 ≤ s → s < instB b i →
      (subopOf (instWord b i) = 0 ∧ stackInitValue b i s = -1) ∨
      (subopOf (instWord b i) = 1 ∧ completeShape (extraAt b (-1 - instA b i)) (instB b i) = true ∧
       hasRep b (stackInitValue b i s) = true ∧ stackRef b (stackInitValue b i s) = false) := by
  simp only [stackLayoutOk, beq_iff_eq] at ok
  split at ok <;> simp only [Bool.and_eq_true, beq_iff_eq] at ok
  next tag =>
    have plan := stackLayoutPlan_sound false true true (instB b i) 0 (by rw [ok.2, tag]; omega)
    exact ⟨⟨plan.2.2.1, plan.2.2.2.1⟩, by simp [stackInitValue],
      fun _ _ _ => .inl ⟨tag, by simp [stackInitValue, tag]⟩⟩
  next =>
    obtain ⟨⟨⟨⟨⟨tag, _⟩, _⟩, complete⟩, p⟩, init⟩ := ok
    have plan := stackLayoutPlan_sound true true true (instB b i) (extraAt b (-1 - instA b i + 1)) (by rw [p, tag]; omega)
    refine ⟨⟨plan.2.2.1, plan.2.2.2.1⟩, by simp [stackInitValue], fun s lo hi => .inr ⟨tag, complete, ?_⟩⟩
    have size := plan.2.2.2.2
    simp at size
    have h := allBelow_spec init (s - 1) (by omega) (by omega)
    simp only [validInitializer, Int.sub_add_cancel, Bool.and_eq_true, Bool.not_eq_true'] at h
    exact ⟨h.1.1.2, h.2⟩

/-- Backend interface: the object operand of a future same-block retain
is resident in either a live register or a frame slot across its use
interval. Boxing preserves object identity but can change the SSA id. -/
def RetainResident (b : CertBody) (obj : Int → Nat) (regs frame : Int → List Nat) : Prop :=
  ∀ k m q u, birthAllocOp (opOf (instWord b (orderAt b k))) = true →
    sameObject b (instResult b (orderAt b k)) u = true → 0 ≤ q → q < m → m < BIRTH_WINDOW →
    (∀ j, 0 ≤ j → j < m → quietAt b k (j + 1) = true) →
    sameBlockAt b k (m + 1) = true →
    opOf (instWord b (orderAt b (k + (m + 1)))) = OP_RC_INC →
    instA b (orderAt b (k + (m + 1))) = u →
    obj u ∈ regs (k + q + 1) ∨ obj u ∈ frame (k + q + 1)

theorem pending_snapshot (b : CertBody) (k v : Int)
    (obj : Int → Nat) (regs frame : Int → List Nat)
    (box : ∀ u, defOp b u = OP_REP_BOX → obj u = obj (instA b (valueDef b u)))
    (resident : RetainResident b obj regs frame)
    (alloc : birthAllocOp (opOf (instWord b (orderAt b k))) = true)
    (result : instResult b (orderAt b k) = v)
    (ok : birthPairWithin b k BIRTH_WINDOW v = true) :
    ∃ m, 0 ≤ m ∧ m < BIRTH_WINDOW ∧ countsAt b k (m + 1) v = true ∧
      ∀ q, 0 ≤ q → q < m → obj v ∈ regs (k + q + 1) ++ frame (k + q + 1) := by
  obtain ⟨m, lo, hi, h⟩ := anyBelow_spec ok
  simp only [Bool.and_eq_true] at h
  refine ⟨m, lo, hi, h.1, fun q l r => ?_⟩
  have cnt := h.1
  simp only [countsAt, Bool.and_eq_true, beq_iff_eq] at cnt
  have scan := resident k m q _ alloc (result.symm ▸ cnt.2) l r hi
    (fun j jl jr => allBelow_spec h.2 j jl jr) cnt.1.1 cnt.1.2 rfl
  have live := List.mem_append.mpr scan
  simp only [sameObject, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at cnt
  rcases cnt.2 with direct | ⟨boxed, src⟩
  · rwa [direct] at live
  · rwa [box _ boxed, src] at live

-- Positive witnesses for the checked raw barrier and full shape decoding.
private def barrierWitness : CertBody :=
  ⟨[OP_FIELD_GET + 768, 1, 0, 0, OP_RC_INC, -1, 2, -1,
    OP_FIELD_SET + 768, -1, 0, 2, OP_RC_DEC, -1, 1, -1],
    [2049, 1, -1, -1, 2305, 1, 0, -1, 2305, 1, -1, -1],
    [], [8, 4, 8, 4, 2], [0, 1, 2, 3], [0, 0, 0, 0], [], [], [], [], [], none, none, none⟩

#guard fieldBarrierOk barrierWitness 2 2
#guard !birthQuietAt barrierWitness 0
#guard stackLayoutOk { barrierWitness with insts := [OP_ALLOC_STACK + 256, 3, -1, 2], extra := [4, 1, 2] } 0 (fun id slots => id == 4 && slots == 2)
#guard stackLayoutPlan true false true 2 1 == -1

end LithFormal.EngineMirCert
