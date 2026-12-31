import LithFormal.EngineMirCert.DrcPlan
import LithFormal.EngineMirCert.FirstStore

/-!
Observation contract. A slot observer (including the pre-allocation GC hook) sees
the state BEFORE construction or AFTER the consecutive initial retains. Birth
has a separate registration obligation: the fresh SSA root must acquire a count
before a call, throw, publication, release or control transfer. A nested allocator
can scan live roots before writing its own slots. Its input is still live then.
The Birth link is a ghost obligation, not an additional physical slot: the same
retain can register a birth and count an initial write. Never concatenate these
two projections of the same instruction as if they were disjoint windows.

SafeRun keeps its original event semantics. Within a quiet interval we linearize
retains before links, with equal final states, including surplus counts. At a
cut the actual state (not just the linearized state) feeds the next window.
-/
namespace LithFormal.EngineMirCert
open LithFormal.EmitTs

abbrev Ledger := Nat → Int

theorem rawInit_not_safe :
    CoversAfter (fun _ => 0) (fun _ => 0) [.link 0, .inc 0] ∧
    ¬ SafeRun (fun _ => 0) (fun _ => 0) [.link 0, .inc 0] := by
  constructor
  · exact links_then_incs_cover _ _ [0] [0] (fun _ => Int.le_refl _) (fun _ => Nat.le_refl _)
  · intro h
    have := (SafeRun.eq_2 .. ▸ h : Covers (step (fun _ => 0) (fun _ => 0) (.link 0)).1
      (step (fun _ => 0) (fun _ => 0) (.link 0)).2 ∧ _).1 0
    simp [step] at this

theorem safe_endpoint {c r : Ledger} {es : List Ev} (hc : Covers c r) (h : SafeRun c r es) :
    CoversAfter c r es := by
  induction es generalizing c r with
  | nil => exact hc
  | cons e es ih =>
    rw [SafeRun] at h
    exact ih h.1 h.2

theorem linearize (c r : Ledger) (xs ys : List Nat) :
    runFrom c r (xs.map .link ++ ys.map .inc) = runFrom c r (ys.map .inc ++ xs.map .link) := by
  simp only [runFrom_append, runFrom_incs, runFrom_links]

private theorem links_safe (c r : Ledger) (xs : List Nat) (h : CoversAfter c r (xs.map .link)) :
    SafeRun c r (xs.map .link) := by
  induction xs generalizing r with
  | nil => trivial
  | cons o os ih =>
    change CoversAfter _ _ (os.map .link) at h
    refine ⟨?_, ih _ h⟩
    unfold CoversAfter at h
    rw [runFrom_links] at h
    intro x
    have := h x
    simp only at this
    omega

theorem quiet_safe (c r : Ledger) (xs ys : List Nat) (hc : Covers c r)
    (he : CoversAfter c r (xs.map .link ++ ys.map .inc)) :
    SafeRun c r (ys.map .inc ++ xs.map .link) := by
  unfold CoversAfter at he
  rw [linearize] at he
  induction ys generalizing c with
  | nil => exact links_safe _ _ _ he
  | cons y ys ih =>
    have h : Covers (step c r (.inc y)).1 r := by
      intro x
      have := hc x
      simp only [step]
      split <;> omega
    exact ⟨h, ih _ h he⟩

theorem initCounted_safeRun (b : CertBody) (obj : Int → Nat) (k i : Int) (c r : Ledger)
    (h : InitCounted b k i) (hc : Covers c r) :
    SafeRun c r (initRun b obj k i ++ (initValues b obj i).map .link) := by
  obtain ⟨e, endOk⟩ := initCounted_covers b obj k i c r h hc
  rw [e] at endOk ⊢
  exact quiet_safe _ _ _ _ hc endOk

/-- Actual checked position, including the same-block condition on the final retain. -/
def PairAt (b : CertBody) (k i : Int) (m : Nat) : Prop :=
  (m : Int) < BIRTH_WINDOW ∧ countsAt b k (m + 1) (instResult b i) = true ∧
  ∀ q, 0 ≤ q → q < (m : Int) → quietAt b k (q + 1) = true

theorem paired_position {b : CertBody} {k i : Int} (h : BirthPaired b k i)
    (hb : birthOf b i = BIRTH_SKIP_ZCT) :
    ∃ m, PairAt b k i m := by
  rcases h with h | ⟨_, m, h0, hm, hi, hq⟩
  · simp only [BIRTH_REGISTER_ZCT, BIRTH_SKIP_ZCT] at h hb; omega
  exact ⟨m.toNat, by unfold PairAt; rw [Int.toNat_of_nonneg h0]; exact ⟨hm, hi, hq⟩⟩

theorem birthPaired_safeRun (b : CertBody) (obj : Int → Nat) (k i : Int) (c r : Ledger)
    (hbox : ∀ u, defOp b u = OP_REP_BOX → obj u = obj (instA b (valueDef b u)))
    (h : BirthPaired b k i) (hb : birthOf b i = BIRTH_SKIP_ZCT)
    (hc : Covers c r) :
    SafeRun c r (birthRun b obj k (paired_position h hb).choose ++ [.link (obj (instResult b i))]) := by
  obtain ⟨e, he⟩ := pair_covers b obj k i c r hbox (paired_position h hb).choose_spec hc
  rw [e] at he ⊢
  exact quiet_safe _ _ [obj (instResult b i)] _ hc he

/-- A path is a list of disjoint dynamic windows. Cuts include branch targets,
loop re-entry, exception transfer, calls and GC checks. -/
def AtCuts (c r : Ledger) : List (List Ev) → Prop
  | [] => Covers c r
  | w :: ws => Covers c r ∧ AtCuts (runFrom c r w).1 (runFrom c r w).2 ws

theorem compose_cuts (c r : Ledger) (ws : List (List Ev)) (hc : Covers c r)
    (h : ∀ w ∈ ws, ∀ a b, Covers a b → CoversAfter a b w) : AtCuts c r ws := by
  induction ws generalizing c r with
  | nil => exact hc
  | cons w ws ih =>
    exact ⟨hc, ih _ _ (h w List.mem_cons_self _ _ hc)
      (fun v hv => h v (List.mem_cons_of_mem _ hv))⟩

/-- M5 landing pad: borrow pending_exception, set_exception(VAL_HOLE)
(unlink then release), deliver the same word as the handler's unique SSA
argument. SSA roots are uncounted. No extra release by the handler. -/
def clearSlot (o : Nat) : List Ev := [.unlink o, .dec o]

def land (b : CertBody) (blk : Int) (pending : Option Nat) : Option Nat × Option (Int × Nat) :=
  match pending with
  | none => (none, none)
  | some o =>
    if unwindOf b blk < 0 then (some o, none)
    else (none, some (blockParam b (unwindOf b blk) 0, o))

theorem blockCertOk_transfer (b : CertBody) (blk : Int) (ok : blockCertOk b blk = true)
    (edge : 0 ≤ unwindOf b blk) (o : Nat) (c r : Ledger) (hc : Covers c r) (owned : 1 ≤ r o) :
    ∃ p, blockParamCount b (unwindOf b blk) = 1 ∧ valueRep b p = REP_VALUE ∧
      land b blk (some o) = (none, some (p, o)) ∧ land b blk none = (none, none) ∧
      SafeRun c r (clearSlot o) ∧
      (runFrom c r (clearSlot o)).1 o = c o - 1 ∧ (runFrom c r (clearSlot o)).2 o = r o - 1 ∧
      0 ≤ (runFrom c r (clearSlot o)).1 o := by
  obtain ⟨n, rep⟩ := (blockCertOk_sound b blk ok).2.resolve_left (by omega)
  refine ⟨_, n, rep, by simp [land, show ¬unwindOf b blk < 0 by omega], rfl, ?_, ?_⟩
  · simp only [clearSlot, SafeRun, Covers, step]
    refine ⟨?_, ?_, trivial⟩ <;> intro x <;> have := hc x <;> split <;> omega
  · have := hc o
    simp [clearSlot, runFrom, step]; omega


set_option lith.tsFile "mir/verification/mir-cert-verify.gen.ts"

ts_const EFF_READ : Int := 1 from "mir/ir/ops.ts"
ts_const EFF_WRITE : Int := 2 from "mir/ir/ops.ts"
ts_const EFF_ALLOC : Int := 4 from "mir/ir/ops.ts"
ts_const EFF_CALL : Int := 8 from "mir/ir/ops.ts"
ts_const EFF_THROWS : Int := 16 from "mir/ir/ops.ts"
ts_const EFF_OBSERVE : Int := 32 from "mir/ir/ops.ts"

/-- Fail closed on metadata drift, including any new bits. An allocation (including a
`rep.box`, which may allocate) is a pre-write GC checkpoint whose failure is terminal (M5
`allocChecked`), never a catchable throw. Slot loads and tagging cannot publish the SSA root. -/
ts_def birthEffectsOk (effect : Int → Int) : Bool :=
  allBelow 256 fun op => !birthQuietOp op ||
    (if op == OP_RC_INC then effect op == EFF_WRITE
     else if op == OP_GLOBAL_GET || op == OP_BOX_GET || op == OP_CORO_LOAD || op == OP_FIELD_GET then
       effect op == EFF_READ
     else (op == OP_REP_BOX || op == OP_CLOSURE_MAKE || op == OP_OBJ_NEW || op == OP_BOX_NEW ||
       op == OP_CLASS_NEW || op == OP_ARR_NEW) && effect op == EFF_ALLOC)

def RootQuiet (op e : Int) : Prop :=
  hasBits e EFF_CALL = false ∧ hasBits e EFF_THROWS = false ∧ hasBits e EFF_OBSERVE = false ∧
  ((op = OP_RC_INC ∧ e = EFF_WRITE) ∨
   ((op = OP_GLOBAL_GET ∨ op = OP_BOX_GET ∨ op = OP_CORO_LOAD ∨ op = OP_FIELD_GET) ∧ e = EFF_READ) ∨
   ((op = OP_REP_BOX ∨ op = OP_CLOSURE_MAKE ∨ op = OP_OBJ_NEW ∨ op = OP_BOX_NEW ∨
     op = OP_CLASS_NEW ∨ op = OP_ARR_NEW) ∧ e = EFF_ALLOC))

theorem quiet_metadata (effect : Int → Int) (he : birthEffectsOk effect = true)
    (op : Int) (hq : birthQuietOp op = true) : RootQuiet op (effect op) := by
  have range : 0 ≤ op ∧ op < 256 := by
    simp only [birthQuietOp, Bool.or_eq_true, beq_iff_eq] at hq
    unfold OP_RC_INC OP_REP_BOX OP_CLOSURE_MAKE OP_OBJ_NEW OP_BOX_NEW OP_CLASS_NEW OP_ARR_NEW OP_GLOBAL_GET OP_BOX_GET OP_CORO_LOAD OP_FIELD_GET at hq
    omega
  have h := allBelow_spec he op range.1 range.2
  simp only [hq, Bool.not_true, Bool.false_or] at h
  simp only [birthQuietOp, Bool.or_eq_true, beq_iff_eq] at hq
  rcases hq with (((((((((rfl | rfl) | rfl) | rfl) | rfl) | rfl) | rfl) | rfl) | rfl) | rfl) | rfl <;>
    simp [OP_RC_INC, OP_REP_BOX, OP_CLOSURE_MAKE, OP_OBJ_NEW, OP_BOX_NEW, OP_CLASS_NEW, OP_ARR_NEW, OP_GLOBAL_GET, OP_BOX_GET, OP_CORO_LOAD, OP_FIELD_GET] at h <;>
    unfold RootQuiet <;>
    simp [OP_RC_INC, OP_REP_BOX, OP_CLOSURE_MAKE, OP_OBJ_NEW, OP_BOX_NEW, OP_CLASS_NEW, OP_ARR_NEW, OP_GLOBAL_GET, OP_BOX_GET, OP_CORO_LOAD, OP_FIELD_GET, h] <;> decide

/-- The opcode effect is an upper bound. In a quiet window even a potentially
allocating box must be a pure conversion on this target. -/
theorem birthQuietAt_sound (effect : Int → Int) (he : birthEffectsOk effect = true)
    {b : CertBody} {i : Int} (h : birthQuietAt b i = true) :
    RootQuiet (opOf (instWord b i)) (effect (opOf (instWord b i))) ∧
    (opOf (instWord b i) = OP_REP_BOX →
      let rep := valueRep b (instA b i)
      rep ≠ REP_I64 ∧ ((rep = REP_I32 ∨ rep = REP_U32) → b.pointerWidth = some 64)) := by
  simp only [birthQuietAt, Bool.and_eq_true] at h
  refine ⟨quiet_metadata effect he _ h.1.1, fun box => ?_⟩
  have pure := h.2
  cases width : b.pointerWidth <;>
    simp [box, pureBox, width, REP_REF, REP_BOOL, REP_F32, REP_F64, REP_I32, REP_U32, REP_I64] at pure ⊢ <;> omega

theorem birth_cut (effect : Int → Int) (he : birthEffectsOk effect = true)
    {b : CertBody} {k i : Int} (h : BirthPaired b k i)
    (hb : birthOf b i = BIRTH_SKIP_ZCT)
    (q : Int) (lo : 0 ≤ q) (hi : q ≤ ((paired_position h hb).choose : Int)) :
    sameBlockAt b k (q + 1) = true ∧
    let op := opOf (instWord b (orderAt b (k + (q + 1))))
    RootQuiet op (effect op) := by
  obtain ⟨_, cnt, quiet⟩ := (paired_position h hb).choose_spec
  by_cases lt : q < ((paired_position h hb).choose : Int)
  · have hp := quiet q lo lt
    simp only [quietAt, Bool.and_eq_true] at hp
    exact ⟨hp.1, (birthQuietAt_sound effect he hp.2).1⟩
  · have eq : q = ((paired_position h hb).choose : Int) := by omega
    subst q
    simp only [countsAt, Bool.and_eq_true, beq_iff_eq] at cnt
    exact ⟨cnt.1.1, quiet_metadata effect he _ (by rw [cnt.1.2]; decide)⟩

/-- Filtering out scalar slots creates no holes in the consecutive retain run. -/
private theorem filter_index (n : Nat) (p : Nat → Bool) (t : Nat)
    (lt : t < ((List.range n).filter p).length) :
    ∃ j, j < n ∧ p j = true ∧ ((List.range j).filter p).length = t := by
  induction n with
  | zero => simp at lt
  | succ n ih =>
    rw [List.range_succ, List.filter_append, List.length_append] at lt
    by_cases h : t < ((List.range n).filter p).length
    · obtain ⟨j, hj, hp, ht⟩ := ih h
      exact ⟨j, by omega, hp, ht⟩
    · cases hp : p n <;> simp [hp] at lt
      · omega
      · exact ⟨n, by omega, hp, by omega⟩

def initLength (b : CertBody) (i : Int) : Nat :=
  ((List.range (initArity b i).toNat).filter fun (j : Nat) => valueRep b (initOperand b i j) == REP_VALUE).length

theorem init_cut (b : CertBody) (k i : Int) (h : InitCounted b k i) (q : Nat) (hq : q < initLength b i) :
    sameBlockAt b k (1 + q) = true ∧ opOf (instWord b (orderAt b (k + (1 + q)))) = OP_RC_INC := by
  unfold initLength at hq
  obtain ⟨j, hj, rep, idx⟩ := filter_index _ _ _ hq
  have inc := (h j (by omega) (by omega)).resolve_left (fun ne => ne (beq_iff_eq.mp rep))
  have off : initOffset b i j = 1 + (q : Int) := by
    unfold initOffset
    split
    next hop =>
      simp [initArity, hop] at hj
      subst j
      simp at idx
      omega
    next hop =>
      simp only [initOperand, hop, ↓reduceIte] at idx
      simp [valueOperandsBefore, countBelow, idx]
  rw [off] at inc
  simp only [incAt, Bool.and_eq_true, beq_iff_eq] at inc
  exact inc.1


/-- The forward barrier rule alone would allow a second, orphan release. -/
private ts_def releaseAt (b : CertBody) (k : Int) : Bool :=
  let i := orderAt b (k - 1)
  let op := opOf (instWord b i)
  opOf (instWord b (orderAt b k)) != OP_RC_DEC ||
    (0 < k && sameBlockAt b k (-1) && barrierStore op && op != OP_ENV_SET &&
     !hasBits (instWord b i) F_RT_COUNTS && valueRep b (storedValue b i) == REP_VALUE)

private ts_def liveHandler (b : CertBody) (blk : Int) : Bool :=
  let u := unwindOf b blk
  let p := blockParam b u 0
  u < 0 || (valueKind b p == VK_BLOCK_PARAM && valueDef b p == u &&
    anyBelow b.liveBlocks.length (fun j => wordAt b.liveBlocks j (-1) == u))

/-- Every live block's exception edge lands on a live handler that defines its one
parameter. `mir/verification/verify.ts` names this failure when the certificate rejects a body. -/
ts_def handlersOk (b : CertBody) : Bool :=
  allBelow b.liveBlocks.length (fun j => liveHandler b (wordAt b.liveBlocks j (-1)))

/-! Production entry (the only certificate entry). The caller supplies an independent
tier oracle at field rows, validates complete shapes and continues to run replayStack. Every
other row, Birth allocations included, goes through `certFailureWith`. -/
private ts_def gcFieldOk (b : CertBody) (tier : Int → Int) (k i : Int) : Bool :=
  let mode := subopOf (instWord b i)
  let rt := hasBits (instWord b i) F_RT_COUNTS
  let v := storedValueAt b i
  mode == tier i && hasRep b v &&
    (if stackStore b i then mode == 1 && !rt
    else if mode == 0 then rt
    else if mode == 4 then !rt && (!countedRep (valueRep b v) || incAt b k (-1) v)
    else barrierStoreAt b i && !rt &&
      (!countedRep (valueRep b v) || fieldBarrierOk b k i))

private ts_def gcReleaseOk (b : CertBody) (k : Int) : Bool :=
  let prev := orderAt b (k - 1)
  releaseAt b k || (0 < k && sameBlockAt b k (-1) && opOf (instWord b prev) == OP_FIELD_SET &&
    barrierStoreAt b prev && countedRep (valueRep b (storedValueAt b prev)) &&
    fieldBarrierOk b (k - 1) prev)

ts_def gcCertFailureWith (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callableType : Int → Bool) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool)
    (tier : Int → Int) (completeShape : Int → Int → Bool) (k : Int) : Int :=
  let i := orderAt b k
  let op := opOf (instWord b i)
  if op == OP_FIELD_SET then
    if !producerOk b repFits i then CERT_REP
    else if gcFieldOk b tier k i then CERT_OK else CERT_BARRIER
  else if op == OP_ALLOC_STACK && !stackLayoutOk b i completeShape then CERT_STACK
  else if op == OP_FIELD_GET && subopOf (instWord b i) != tier i then CERT_BARRIER
  else if !gcReleaseOk b k then CERT_RC
  else certFailureWith b top retSub callableType repFits narrow k

ts_def gcVerifyMirInstanceCertWith (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callableType : Int → Bool) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool)
    (tier : Int → Int) (completeShape : Int → Int → Bool) : Bool :=
  allBelow b.order.length (fun k =>
    gcCertFailureWith b top retSub callableType repFits narrow tier completeShape k == CERT_OK) &&
  structureOk b && handlersOk b

def GcRowSafe (b : CertBody) (tier : Int → Int) (k i : Int) : Prop :=
  opOf (instWord b i) = OP_FIELD_SET →
    subopOf (instWord b i) = tier i ∧
    ((tier i = 1 ∧ stackStore b i = true ∧ hasBits (instWord b i) F_RT_COUNTS = false) ∨
     (tier i = 0 ∧ hasBits (instWord b i) F_RT_COUNTS = true) ∨
     (tier i = 4 ∧ stackStore b i = false ∧ hasBits (instWord b i) F_RT_COUNTS = false ∧
       (countedRep (valueRep b (storedValueAt b i)) = true → incAt b k (-1) (extraAt b (instB b i + 2)) = true)) ∨
     ((tier i = 2 ∨ tier i = 3) ∧ hasBits (instWord b i) F_RT_COUNTS = false ∧
       (countedRep (valueRep b (storedValueAt b i)) = true → FieldBarrierSafe b k i)))

/-- An accepted row: a field store is GcRowSafe, every other row passes the whole
`certFailureWith` (so `certFailureWith_ok` applies: UnboxSafe, ReturnGuarded, CalleeProven,
BirthPaired, InitCounted, StoreBarriered, StackSized, StackUncounted) and its release check. -/
theorem gcCertFailureWith_ok (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callableType : Int → Bool) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool)
    (tier : Int → Int) (completeShape : Int → Int → Bool) (k : Int)
    (row : gcCertFailureWith b top retSub callableType repFits narrow tier completeShape k = CERT_OK) :
    GcRowSafe b tier k (orderAt b k) ∧
    (opOf (instWord b (orderAt b k)) ≠ OP_FIELD_SET →
      certFailureWith b top retSub callableType repFits narrow k = CERT_OK ∧ gcReleaseOk b k = true) := by
  refine ⟨fun field => ?_, fun nf => ?_⟩
  · simp only [gcCertFailureWith, field, beq_self_eq_true, ↓reduceIte] at row
    split at row
    · contradiction
    split at row
    next good =>
      simp only [gcFieldOk, Bool.and_eq_true, beq_iff_eq] at good
      obtain ⟨⟨mode, _⟩, h⟩ := good
      refine ⟨mode, ?_⟩
      rw [← mode]
      split at h
      next stack =>
        simp only [Bool.and_eq_true, beq_iff_eq, Bool.not_eq_true'] at h
        exact .inl ⟨h.1, stack, h.2⟩
      next =>
        split at h
        next rt => exact .inr (.inl ⟨rt, h⟩)
        next =>
          split at h
          next first =>
            simp only [Bool.and_eq_true, Bool.or_eq_true, Bool.not_eq_true'] at h
            refine .inr (.inr (.inl ⟨by simpa using first, by simpa using ‹¬stackStore b (orderAt b k) = true›, h.1, fun counted => ?_⟩))
            have inc := h.2.resolve_left (by simp [counted])
            simpa [storedValueAt, field] using inc
          simp only [barrierStoreAt, field, barrierStore, OP_FIELD_SET, OP_GLOBAL_SET, OP_BOX_SET,
            OP_CORO_SAVE, OP_ENV_SET, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq, Bool.not_eq_true'] at h
          refine .inr (.inr (.inr ⟨by omega, h.1.2, fun counted => ?_⟩))
          exact fieldBarrier_sound field (h.2.resolve_left (by simp [counted]))
    · contradiction
  · have nf' : (opOf (instWord b (orderAt b k)) == OP_FIELD_SET) = false := by simpa using nf
    simp only [gcCertFailureWith, nf', Bool.false_eq_true, ↓reduceIte] at row
    split at row
    · simp [CERT_STACK, CERT_OK] at row
    split at row
    · simp [CERT_BARRIER, CERT_OK] at row
    split at row
    · simp [CERT_RC, CERT_OK] at row
    next rel => exact ⟨row, by simpa using rel⟩

/-- The total safety theorem of the production certificate (`mir/verification/verify.ts`
`assertCertified` and Engine-HotReload): every accepted row as in `gcCertFailureWith_ok`,
every `alloc.stack` sized, the body's structure (`structureOk_sound`) and its exception edges. -/
theorem gcVerify_sound (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callableType : Int → Bool) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool)
    (tier : Int → Int) (completeShape : Int → Int → Bool)
    (ok : gcVerifyMirInstanceCertWith b top retSub callableType repFits narrow tier completeShape = true) :
    (∀ k : Int, 0 ≤ k → k < b.order.length →
      gcCertFailureWith b top retSub callableType repFits narrow tier completeShape k = CERT_OK ∧
      GcRowSafe b tier k (orderAt b k) ∧
      (opOf (instWord b (orderAt b k)) ≠ OP_FIELD_SET →
        certFailureWith b top retSub callableType repFits narrow k = CERT_OK ∧ gcReleaseOk b k = true) ∧
      (opOf (instWord b (orderAt b k)) = OP_ALLOC_STACK →
        StackSized b (orderAt b k) ∧ instB b (orderAt b k) ≤ STACK_OBJECT_SLOTS)) ∧
    structureOk b = true ∧ handlersOk b = true := by
  simp only [gcVerifyMirInstanceCertWith, Bool.and_eq_true] at ok
  obtain ⟨⟨rows, shape⟩, handlers⟩ := ok
  refine ⟨fun k lo hi => ?_, shape, handlers⟩
  have row := beq_iff_eq.mp (allBelow_spec rows k lo hi)
  obtain ⟨safe, rest⟩ := gcCertFailureWith_ok _ _ _ _ _ _ _ _ k row
  refine ⟨row, safe, rest, fun stack => ?_⟩
  have base := (rest (by rw [stack]; decide)).1
  have := (certFailureWith_ok _ _ _ _ _ _ _ base).2.2.2.2.2.2.1 stack
  exact ⟨this, this.2⟩

/-- The production entry's guarantee in the specification's terms: every live unbox agrees
with what its evidence proves, and every closure call's result type and callee are proved. -/
theorem gcVerify_safe (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callableType : Int → Bool) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool)
    (tier : Int → Int) (completeShape : Int → Int → Bool)
    (ok : gcVerifyMirInstanceCertWith b top retSub callableType repFits narrow tier completeShape = true)
    (k : Int) (lo : 0 ≤ k) (hi : k < b.order.length) :
    (opOf (instWord b (orderAt b k)) = OP_REP_UNBOX → UnboxSafe b repFits narrow (orderAt b k)) ∧
    (opOf (instWord b (orderAt b k)) = OP_CALL_CLOSURE →
      ReturnGuarded b top retSub (orderAt b k) ∧ CalleeProven b callableType (orderAt b k)) ∧
    (birthAllocOp (opOf (instWord b (orderAt b k))) = true → BirthPaired b k (orderAt b k)) := by
  have rest := ((gcVerify_sound _ _ _ _ _ _ _ _ ok).1 k lo hi).2.2.1
  refine ⟨fun e => ?_, fun e => ?_, fun e => ?_⟩
  · exact (certFailureWith_ok _ _ _ _ _ _ _ (rest (by rw [e]; decide)).1).2.1 e
  · exact (certFailureWith_ok _ _ _ _ _ _ _ (rest (by rw [e]; decide)).1).2.2.1 e
  · have nf : opOf (instWord b (orderAt b k)) ≠ OP_FIELD_SET := by
      intro f
      rw [f] at e
      exact absurd e (by decide)
    exact (certFailureWith_ok _ _ _ _ _ _ _ (rest nf).1).2.2.2.1 e

/-- The slot events of a raw field store at position `k` (row `i`): the retain before it,
its link of the stored value and unlink of the old content read at `k - 2`, the release after it. -/
def fieldWindow (b : CertBody) (obj : Int → Nat) (k i : Int) : List Ev :=
  posEvents b obj (k + -1) ++
    [.link (obj (extraAt b (instB b i + 2))), .unlink (obj (instResult b (orderAt b (k - 2))))] ++
    posEvents b obj (k + 1)

theorem fieldBarrier_safeRun (b : CertBody) (obj : Int → Nat) (k i : Int) (c r : Ledger)
    (h : FieldBarrierSafe b k i) (hc : Covers c r) : SafeRun c r (fieldWindow b obj k i) := by
  obtain ⟨_, _, _, _, _, _, _, _, inc, dec⟩ := h
  unfold fieldWindow
  rw [posEvents_inc inc, posEvents_dec dec]
  exact barrier_conserves c r _ _ hc

/-- The slot events of a first store at position `k` (row `i`): the retain before it and the link. There is no
unlink, for the slot holds the word that the allocator wrote (`first_store_untouched`), and it is not counted. -/
def firstWindow (b : CertBody) (obj : Int → Nat) (k i : Int) : List Ev :=
  posEvents b obj (k + -1) ++ [.link (obj (extraAt b (instB b i + 2)))]

theorem firstStore_safeRun (b : CertBody) (obj : Int → Nat) (k i : Int) (c r : Ledger)
    (h : incAt b k (-1) (extraAt b (instB b i + 2)) = true) (hc : Covers c r) : SafeRun c r (firstWindow b obj k i) := by
  unfold firstWindow
  rw [posEvents_inc h]
  simp only [List.cons_append, List.nil_append, SafeRun, step, Covers]
  refine ⟨?_, ?_, trivial⟩ <;> intro x <;> have := hc x <;> (repeat split) <;> omega

/-- The window a release at position `k` closes: a raw field store's or a bare store's. -/
def releaseWindow (b : CertBody) (obj : Int → Nat) (k : Int) : List Ev :=
  if opOf (instWord b (orderAt b (k - 1))) = OP_FIELD_SET then fieldWindow b obj (k - 1) (orderAt b (k - 1))
  else barrierWindow b obj (k - 1) (orderAt b (k - 1))

/-- No orphan release: every `rc.dec` the production certificate accepts closes a store's
barrier window, and that window keeps every count covering its slots at every event. -/
theorem gc_release_safe (b : CertBody) (obj : Int → Nat) (c r : Ledger) (hc : Covers c r)
    (top : Int → Bool) (retSub : Int → Int → Bool) (callable : Int → Bool)
    (fits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool)
    (tier : Int → Int) (complete : Int → Int → Bool)
    (ok : gcVerifyMirInstanceCertWith b top retSub callable fits narrow tier complete = true)
    (k : Int) (lo : 0 ≤ k) (hi : k < b.order.length)
    (dec : opOf (instWord b (orderAt b k)) = OP_RC_DEC) :
    SafeRun c r (releaseWindow b obj k) := by
  have sound := (gcVerify_sound _ _ _ _ _ _ _ _ ok).1
  have rel := ((sound k lo hi).2.2.1 (by rw [dec]; decide)).2
  simp only [gcReleaseOk, Bool.or_eq_true] at rel
  rcases rel with bare | field
  · simp only [releaseAt, dec, bne_self_eq_false, Bool.false_or, Bool.and_eq_true, decide_eq_true_eq,
      Bool.not_eq_true', beq_iff_eq] at bare
    obtain ⟨⟨⟨⟨⟨pos, _⟩, store⟩, _⟩, rt⟩, rep⟩ := bare
    have nf : opOf (instWord b (orderAt b (k - 1))) ≠ OP_FIELD_SET := by
      intro f
      rw [f] at store
      exact absurd store (by decide)
    have row := ((sound (k - 1) (by omega) (by omega)).2.2.1 nf).1
    have barrier := (certFailureWith_ok _ _ _ _ _ _ _ row).2.2.2.2.2.1 store
    unfold releaseWindow
    rw [if_neg nf]
    exact storeBarriered_safeRun _ _ _ _ _ _ barrier rt rep hc
  · simp only [Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at field
    obtain ⟨⟨⟨⟨⟨pos, _⟩, fieldOp⟩, _⟩, _⟩, barrier⟩ := field
    unfold releaseWindow
    rw [if_pos fieldOp]
    exact fieldBarrier_safeRun _ _ _ _ _ _ (fieldBarrier_sound fieldOp barrier) hc

/-- Each visit gets a new valuation, so a backedge need not preserve the SSA
object map. The caller supplies the executed block order and runtime actions.
Only real slot events enter this projection. Registration is checked separately. -/
inductive Window (b : CertBody) (tier : Int → Int) : List Ev → Prop
  | init (k : Int) (lo : 0 ≤ k) (hi : k < b.order.length) (obj : Int → Nat)
      (op : opOf (instWord b (orderAt b k)) = OP_CLOSURE_MAKE ∨
        opOf (instWord b (orderAt b k)) = OP_OBJ_NEW ∨ opOf (instWord b (orderAt b k)) = OP_BOX_NEW) :
      Window b tier ((initValues b obj (orderAt b k)).map .link ++ initRun b obj k (orderAt b k))
  | store (k : Int) (lo : 0 ≤ k) (hi : k < b.order.length) (obj : Int → Nat)
      (op : barrierStore (opOf (instWord b (orderAt b k))) = true)
      (rt : hasBits (instWord b (orderAt b k)) F_RT_COUNTS = false)
      (rep : valueRep b (storedValue b (orderAt b k)) = REP_VALUE) :
      Window b tier (barrierWindow b obj k (orderAt b k))
  | field (k : Int) (lo : 0 ≤ k) (hi : k < b.order.length) (obj : Int → Nat)
      (op : opOf (instWord b (orderAt b k)) = OP_FIELD_SET)
      (raw : tier (orderAt b k) = 2 ∨ tier (orderAt b k) = 3)
      (rep : countedRep (valueRep b (storedValueAt b (orderAt b k))) = true) :
      Window b tier (fieldWindow b obj k (orderAt b k))
  | first (k : Int) (lo : 0 ≤ k) (hi : k < b.order.length) (obj : Int → Nat)
      (op : opOf (instWord b (orderAt b k)) = OP_FIELD_SET) (fresh : tier (orderAt b k) = 4)
      (rep : countedRep (valueRep b (storedValueAt b (orderAt b k))) = true) :
      Window b tier (firstWindow b obj k (orderAt b k))
  | counted (v old : Nat) : Window b tier [.inc v, .link v, .unlink old, .dec old]
  | clear (o : Nat) : Window b tier (clearSlot o)
  | neutral : Window b tier []

/-- The production certificate composes the ledger over any finite sequence of
disjoint windows, raw field stores (GC-2B tiers 2 and 3) and first stores (4) included. -/
theorem gc_execution_cuts (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callable : Int → Bool) (fits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool)
    (tier : Int → Int) (complete : Int → Int → Bool)
    (ok : gcVerifyMirInstanceCertWith b top retSub callable fits narrow tier complete = true)
    (ws : List (List Ev)) (path : ∀ w ∈ ws, Window b tier w) (c r : Ledger) (hc : Covers c r) :
    AtCuts c r ws := by
  apply compose_cuts _ _ _ hc
  intro w hw a s covered
  have rows := (gcVerify_sound _ _ _ _ _ _ _ _ ok).1
  cases path w hw with
  | init k lo hi obj op =>
    have nf : opOf (instWord b (orderAt b k)) ≠ OP_FIELD_SET := by
      rcases op with e | e | e <;> rw [e] <;> decide
    have h := (certFailureWith_ok _ _ _ _ _ _ _ ((rows k lo hi).2.2.1 nf).1).2.2.2.2.1 op
    exact (initCounted_covers b obj k _ a s h covered).2
  | store k lo hi obj op rt rep =>
    have nf : opOf (instWord b (orderAt b k)) ≠ OP_FIELD_SET := by
      intro f
      rw [f] at op
      exact absurd op (by decide)
    have h := (certFailureWith_ok _ _ _ _ _ _ _ ((rows k lo hi).2.2.1 nf).1).2.2.2.2.2.1 op
    exact safe_endpoint covered (storeBarriered_safeRun _ _ _ _ _ _ h rt rep covered)
  | field k lo hi obj op raw rep =>
    obtain ⟨_, tiers⟩ := (rows k lo hi).2.1 op
    have safe : FieldBarrierSafe b k (orderAt b k) := by
      rcases tiers with ⟨one, _⟩ | ⟨zero, _⟩ | ⟨four, _⟩ | ⟨_, _, barrier⟩
      · rcases raw with t | t <;> rw [t] at one <;> exact absurd one (by decide)
      · rcases raw with t | t <;> rw [t] at zero <;> exact absurd zero (by decide)
      · rcases raw with t | t <;> rw [t] at four <;> exact absurd four (by decide)
      · exact barrier rep
    exact safe_endpoint covered (fieldBarrier_safeRun _ _ _ _ _ _ safe covered)
  | first k lo hi obj op fresh rep =>
    obtain ⟨_, tiers⟩ := (rows k lo hi).2.1 op
    rcases tiers with ⟨one, _⟩ | ⟨zero, _⟩ | ⟨_, _, _, inc⟩ | ⟨raw, _⟩
    · rw [fresh] at one; exact absurd one (by decide)
    · rw [fresh] at zero; exact absurd zero (by decide)
    · exact safe_endpoint covered (firstStore_safeRun _ _ _ _ _ _ (inc rep) covered)
    · rcases raw with t | t <;> rw [fresh] at t <;> exact absurd t (by decide)
  | counted v old => exact safe_endpoint covered (barrier_conserves _ _ v old covered)
  | clear o =>
    intro x
    have := covered x
    simp only [clearSlot, runFrom, step]
    split <;> omega
  | neutral => exact covered

/-- Registration discharges on the actual count component, without charging
a second physical link to a nested initialization. -/
theorem birth_registered (b : CertBody) (obj : Int → Nat) (k i : Int) (c : Ledger)
    (hbox : ∀ u, defOp b u = OP_REP_BOX → obj u = obj (instA b (valueDef b u)))
    (h : BirthPaired b k i) (hb : birthOf b i = BIRTH_SKIP_ZCT)
    (fresh : 0 ≤ c (obj (instResult b i))) :
    1 ≤ (runFrom c (fun _ => 0) (birthRun b obj k (paired_position h hb).choose)).1 (obj (instResult b i)) := by
  let r : Ledger := fun x => if x = obj (instResult b i) then 0 else c x
  have hc : Covers c r := by
    intro x
    unfold r
    split
    next e => rw [e]; exact fresh
    next => exact Int.le_refl _
  obtain ⟨e, he⟩ := pair_covers b obj k i c r hbox (paired_position h hb).choose_spec hc
  unfold CoversAfter at he
  rw [e, runFrom_append, runFrom_links, runFrom_incs] at he
  rw [e, runFrom_incs]
  simpa [r] using he (obj (instResult b i))

theorem init_length (b : CertBody) (obj : Int → Nat) (i : Int) :
    (initValues b obj i).length = initLength b i := by
  unfold initLength initValues
  induction List.range (initArity b i).toNat with
  | nil => rfl
  | cons j js ih =>
    by_cases h : valueRep b (initOperand b i j) = REP_VALUE
    · simp [h, ih]
    · simp [h, ih]

theorem handler_owned (b : CertBody) (edges : handlersOk b = true)
    (l : Int) (lo : 0 ≤ l) (hi : l < b.liveBlocks.length)
    (blk : Int) (block : wordAt b.liveBlocks l (-1) = blk) (edge : 0 ≤ unwindOf b blk) :
    (∃ j, 0 ≤ j ∧ j < (b.liveBlocks.length : Int) ∧ wordAt b.liveBlocks j (-1) = unwindOf b blk) ∧
    valueKind b (blockParam b (unwindOf b blk) 0) = VK_BLOCK_PARAM ∧
    valueDef b (blockParam b (unwindOf b blk) 0) = unwindOf b blk := by
  have live := allBelow_spec edges l lo hi
  simp only [block, liveHandler, show ¬ unwindOf b blk < 0 by omega, decide_false, Bool.false_or,
    Bool.and_eq_true, beq_iff_eq] at live
  obtain ⟨j, jl, jh, eq⟩ := anyBelow_spec live.2
  exact ⟨⟨j, jl, jh, beq_iff_eq.mp eq⟩, live.1⟩

end LithFormal.EngineMirCert
