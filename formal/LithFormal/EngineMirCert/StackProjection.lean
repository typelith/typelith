import LithFormal.EngineMirCert.MirCertChecker

/-! Replay the raw operand grammar independently of CertScratch. The host
provides OpInfo and resolved class layouts, never a second list of uses.
At M4 aliases have been flattened. Any surviving alias is rejected, even
when a forged projection claims it resolves to a non-stack value. -/
namespace LithFormal.EngineMirCert
open LithFormal.EmitTs
set_option lith.tsFile "mir/verification/mir-cert-verify.gen.ts"

ts_const VK_ALIAS : Int := 4 from "mir/ir/ops.ts"
ts_const T_JUMP : Int := 1 from "mir/ir/ops.ts"
ts_const T_BR : Int := 2 from "mir/ir/ops.ts"
ts_const T_SWITCH : Int := 3 from "mir/ir/ops.ts"
ts_const T_RETURN : Int := 4 from "mir/ir/ops.ts"
ts_const T_THROW : Int := 5 from "mir/ir/ops.ts"

/-- Physical operand positions: A, B, fixed extra cells, then a length
cell (not a value) and that many values. -/
private ts_def rawSlot (b : CertBody) (i p : Int) : Int :=
  if p == 0 then instA b i else if p == 1 then instB b i else extraAt b (instB b i + p - 2)

private ts_def spanOf (b : CertBody) (i : Int) (fixed : Int → Int) (listed : Int → Bool) : Int :=
  let op := opOf (instWord b i)
  let n := 2 + fixed op
  if listed op then n + 1 + rawSlot b i n else n

private ts_def valueSlot (op p : Int) (fixed : Int → Int) (kind : Int → Int → Bool) : Bool :=
  if p < 2 + fixed op then kind op p else 2 + fixed op < p

private ts_def frameFree (b : CertBody) (v : Int) : Bool :=
  valueKind b v != VK_ALIAS && !stackRef b v

private ts_def termAt (b : CertBody) (blk j : Int) : Int := wordAt b.blocks (6 * blk + j) (-1)

private ts_def edgeCount (b : CertBody) (blk : Int) : Int :=
  let t := termAt b blk 0
  if t == T_SWITCH then 1 + extraAt b (termAt b blk 4)
  else if t == T_BR then 2 else if t == T_JUMP then 1 else 0

private ts_def edgeWord (b : CertBody) (blk j : Int) : Int :=
  if termAt b blk 0 == T_SWITCH then extraAt b (termAt b blk 4 + 1 + 2 * j)
  else termAt b blk (4 + j)

private ts_def edgeFree (b : CertBody) (e : Int) : Bool :=
  0 ≤ e || allBelow (extraAt b (0 - e)) (fun a => frameFree b (extraAt b (1 - e + a)))

private ts_def termFree (b : CertBody) (blk : Int) : Bool :=
  let t := termAt b blk 0
  (!(t == T_BR || t == T_SWITCH || t == T_RETURN || t == T_THROW) || frameFree b (termAt b blk 3)) &&
  allBelow (edgeCount b blk) fun j =>
    edgeFree b (edgeWord b blk j)

private ts_def blockOf (b : CertBody) (k : Int) : Int := wordAt b.orderBlock k (-1)

private ts_def edgeTarget (b : CertBody) (e : Int) : Int :=
  if 0 ≤ e then e else extraAt b (-1 - e)

/-- A strictly positive rank marks blocks reached after this allocation.
Every incoming edge must be normal and move forward from the allocation
(rank zero) or a marked predecessor. Backedges to the allocation reset it. -/
private ts_def incomingOk (rank : Int → Int → Int) (d pred dest : Int) : Bool :=
  rank d dest ≤ 0 || (pred == d || (0 < rank d pred && rank d pred < rank d dest))

private ts_def exitsOk (b : CertBody) (rank : Int → Int → Int) (d pred : Int) : Bool :=
  (unwindOf b pred < 0 || rank d (unwindOf b pred) ≤ 0) &&
  allBelow (edgeCount b pred) (fun j => incomingOk rank d pred (edgeTarget b (edgeWord b pred j)))

private ts_def regionOk (b : CertBody) (rank : Int → Int → Int) (d : Int) : Bool :=
  rank d d == 0 && rank d (wordAt b.liveBlocks 0 (-1)) ≤ 0 &&
  allBelow b.liveBlocks.length (fun l => exitsOk b rank d (wordAt b.liveBlocks l (-1)))

private ts_def inLifetime (b : CertBody) (rank : Int → Int → Int) (j k : Int) : Bool :=
  (j < k && blockOf b j == blockOf b k) || 0 < rank (blockOf b j) (blockOf b k)

private ts_def receiverOk (b : CertBody) (rank : Int → Int → Int) (field : Int → Int → Int → Int)
    (k p v : Int) : Bool :=
  let i := orderAt b k
  let d := valueDef b v
  let slot := field (instA b d) (rawSlot b i 2) (rawSlot b i 3)
  p == 0 && 1 ≤ slot && slot < instB b d &&
    anyBelow b.order.length (fun j => orderAt b j == d && inLifetime b rank j k) &&
    anyBelow b.useValues.length (fun u => useInst b u == i && useSlot b u == 0 && useValue b u == v && stackUseOk b u)

/-- The value-operand ordinal of position `p`: how many value positions precede it (`forEachSlot`
order, the numbering of `useSlots`). -/
private ts_def valueOrdinal (op p : Int) (fixed : Int → Int) (kind : Int → Int → Bool) : Int :=
  countBelow p (fun q => valueSlot op q fixed kind)

/-- A stack operand of a direct `call`: within the current execution of its allocation, with a
projected use at the operand's ordinal that `stackUseOk` accepts (both callee summary bits). -/
private ts_def stackArgOk (b : CertBody) (rank : Int → Int → Int) (fixed : Int → Int)
    (kind : Int → Int → Bool) (k p v : Int) : Bool :=
  let i := orderAt b k
  let op := opOf (instWord b i)
  let ord := valueOrdinal op p fixed kind
  op == OP_CALL &&
    anyBelow b.order.length (fun j => orderAt b j == valueDef b v && inLifetime b rank j k) &&
    anyBelow b.useValues.length (fun u => useInst b u == i && useSlot b u == ord && useValue b u == v && stackUseOk b u)

private ts_def replayRow (b : CertBody) (rank : Int → Int → Int) (fixed : Int → Int) (listed : Int → Bool)
    (kind : Int → Int → Bool) (slots : Int → Int) (field : Int → Int → Int → Int) (k : Int) : Bool :=
  let i := orderAt b k
  let op := opOf (instWord b i)
  (op != OP_ALLOC_STACK || (instB b i == slots (instA b i) && stackSizeOk b i && 0 ≤ instResult b i && regionOk b rank (blockOf b k))) &&
    (!listed op || 0 ≤ rawSlot b i (2 + fixed op)) &&
    allBelow (spanOf b i fixed listed) fun p =>
      !valueSlot op p fixed kind || (valueKind b (rawSlot b i p) != VK_ALIAS &&
        (!stackRef b (rawSlot b i p) || receiverOk b rank field k p (rawSlot b i p) ||
          stackArgOk b rank fixed kind k p (rawSlot b i p)))

ts_def replayStack (b : CertBody) (rank : Int → Int → Int) (fixed : Int → Int) (listed : Int → Bool)
    (kind : Int → Int → Bool) (slots : Int → Int) (field : Int → Int → Int → Int) : Bool :=
  allBelow b.liveBlocks.length (fun j => termFree b (wordAt b.liveBlocks j (-1))) &&
    allBelow b.order.length (fun k => replayRow b rank fixed listed kind slots field k)

variable {b : CertBody} {rank : Int → Int → Int} {fixed : Int → Int} {listed : Int → Bool} {kind : Int → Int → Bool}
  {slots : Int → Int} {field : Int → Int → Int → Int}

private theorem replay_rows (ok : replayStack b rank fixed listed kind slots field = true) :
    (∀ j : Int, 0 ≤ j → j < b.liveBlocks.length → termFree b (wordAt b.liveBlocks j (-1)) = true) ∧
      (∀ k : Int, 0 ≤ k → k < b.order.length → replayRow b rank fixed listed kind slots field k = true) := by
  simp only [replayStack, Bool.and_eq_true] at ok
  exact ⟨allBelow_spec ok.1, allBelow_spec ok.2⟩

theorem replay_layout (ok : replayStack b rank fixed listed kind slots field = true)
    (k : Int) (lo : 0 ≤ k) (hi : k < b.order.length)
    (stack : opOf (instWord b (orderAt b k)) = OP_ALLOC_STACK) :
    StackSized b (orderAt b k) ∧ instB b (orderAt b k) = slots (instA b (orderAt b k)) ∧
    8 * (1 + slots (instA b (orderAt b k))) ≤ 8 + 256 := by
  have rows := (replay_rows ok).2
  have h := rows k lo hi
  simp only [replayRow, stack, bne_self_eq_false, Bool.false_or, Bool.and_eq_true, beq_iff_eq,
    stackSizeOk, decide_eq_true_eq] at h
  have e := h.1.1.1.1.1
  have size := h.1.1.1.1.2
  refine ⟨size, e, ?_⟩
  unfold STACK_OBJECT_SLOTS at size
  omega

/-- Every actual stack operand is either a receiver with a matching projected use, within its storage,
or an argument of a direct `call` whose projected use at the operand's ordinal is a `StackArg`; both
within the current execution of its allocation. -/
theorem replay_complete (ok : replayStack b rank fixed listed kind slots field = true)
    (k : Int) (lo : 0 ≤ k) (hi : k < b.order.length) (p : Int) (pl : 0 ≤ p)
    (ph : p < spanOf b (orderAt b k) fixed listed)
    (val : valueSlot (opOf (instWord b (orderAt b k))) p fixed kind = true)
    (v : Int) (raw : rawSlot b (orderAt b k) p = v) :
    valueKind b v ≠ VK_ALIAS ∧ (stackRef b v = true →
      (∃ j, 0 ≤ j ∧ j < (b.order.length : Int) ∧ orderAt b j = valueDef b v ∧ inLifetime b rank j k = true) ∧
      ((p = 0 ∧
        (∃ u, 0 ≤ u ∧ u < (b.useValues.length : Int) ∧
          useInst b u = orderAt b k ∧ useSlot b u = 0 ∧ useValue b u = v ∧ StackConfined b u) ∧
        let slot := field (instA b (valueDef b v)) (rawSlot b (orderAt b k) 2) (rawSlot b (orderAt b k) 3)
        1 ≤ slot ∧ slot < instB b (valueDef b v)) ∨
       (opOf (instWord b (orderAt b k)) = OP_CALL ∧
        ∃ u, 0 ≤ u ∧ u < (b.useValues.length : Int) ∧
          useInst b u = orderAt b k ∧
          useSlot b u = valueOrdinal (opOf (instWord b (orderAt b k))) p fixed kind ∧
          useValue b u = v ∧ StackConfined b u ∧ StackArg b u))) := by
  have rows := (replay_rows ok).2
  have h := rows k lo hi
  simp only [replayRow, Bool.and_eq_true] at h
  have use := allBelow_spec h.2 p pl ph
  simp only [val, raw, Bool.not_true, Bool.false_or, Bool.and_eq_true, bne_iff_ne] at use
  refine ⟨use.1, fun stack => ?_⟩
  have alt := use.2
  simp only [stack, Bool.not_true, Bool.false_or, Bool.or_eq_true] at alt
  rcases alt with recOk | argOk
  · simp only [receiverOk, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at recOk
    obtain ⟨⟨⟨⟨hp, lower⟩, upper⟩, before⟩, found⟩ := recOk
    obtain ⟨j, jl, jh, hj⟩ := anyBelow_spec before
    obtain ⟨u, ul, uh, hu⟩ := anyBelow_spec found
    simp only [Bool.and_eq_true, beq_iff_eq] at hj hu
    exact ⟨⟨j, jl, jh, hj⟩, .inl ⟨hp, ⟨u, ul, uh, hu.1.1.1, hu.1.1.2, hu.1.2,
      stackUseOk_sound b u hu.2⟩, lower, upper⟩⟩
  · simp only [stackArgOk, Bool.and_eq_true, beq_iff_eq] at argOk
    obtain ⟨⟨call, before⟩, found⟩ := argOk
    obtain ⟨j, jl, jh, hj⟩ := anyBelow_spec before
    obtain ⟨u, ul, uh, hu⟩ := anyBelow_spec found
    simp only [Bool.and_eq_true, beq_iff_eq] at hj hu
    have conf := stackUseOk_sound b u hu.2
    refine ⟨⟨j, jl, jh, hj⟩, .inr ⟨call, u, ul, uh, hu.1.1.1, hu.1.1.2, hu.1.2, conf, ?_⟩⟩
    have hs : stackRef b (useValue b u) = true := by rw [hu.1.2]; exact stack
    obtain ⟨_, conf⟩ := conf hs
    rcases conf with ⟨_, op⟩ | arg
    · rw [hu.1.1.1] at op
      rcases op with op | op <;> rw [op] at call <;> simp [OP_FIELD_GET, OP_FIELD_SET, OP_CALL] at call
    · exact arg

theorem replay_exits (ok : replayStack b rank fixed listed kind slots field = true)
    (l : Int) (lo : 0 ≤ l) (hi : l < b.liveBlocks.length)
    (blk : Int) (block : wordAt b.liveBlocks l (-1) = blk) :
    ((termAt b blk 0 = T_BR ∨ termAt b blk 0 = T_SWITCH ∨ termAt b blk 0 = T_RETURN ∨
      termAt b blk 0 = T_THROW) → frameFree b (termAt b blk 3) = true) ∧
    (∀ j, 0 ≤ j → j < edgeCount b blk → ∀ e, edgeWord b blk j = e → e < 0 →
      ∀ a, 0 ≤ a → a < extraAt b (-e) → frameFree b (extraAt b (1 - e + a)) = true) := by
  have terms := (replay_rows ok).1
  have h := terms l lo hi
  rw [block] at h
  simp only [termFree, Bool.and_eq_true] at h
  constructor
  · intro op
    rcases op with hOp | hOp | hOp | hOp <;> simpa [hOp] using h.1
  · intro j jl jh e he neg a al ah
    have edge := allBelow_spec h.2 j jl jh
    simp only [edgeFree, Int.zero_sub, he, show ¬ 0 ≤ e by omega, decide_false, Bool.false_or] at edge
    exact allBelow_spec edge a al ah

/-- This is the induction step backwards from any cross-block use. No
exception can enter the region, and rank decreases on each predecessor
until the defining block. The entry itself has no positive rank. -/
theorem replay_lifetime (ok : replayStack b rank fixed listed kind slots field = true)
    (k : Int) (lo : 0 ≤ k) (hi : k < b.order.length)
    (stack : opOf (instWord b (orderAt b k)) = OP_ALLOC_STACK)
    (d : Int) (defBlock : blockOf b k = d) :
    rank d d = 0 ∧ rank d (wordAt b.liveBlocks 0 (-1)) ≤ 0 ∧
    ∀ l : Int, 0 ≤ l → l < b.liveBlocks.length → ∀ pred, wordAt b.liveBlocks l (-1) = pred →
      (0 ≤ unwindOf b pred → rank d (unwindOf b pred) ≤ 0) ∧
      ∀ j, 0 ≤ j → j < edgeCount b pred → ∀ dest, edgeTarget b (edgeWord b pred j) = dest →
        0 < rank d dest → pred = d ∨ (0 < rank d pred ∧ rank d pred < rank d dest) := by
  have rows := (replay_rows ok).2
  have h := rows k lo hi
  simp only [replayRow, stack, bne_self_eq_false, Bool.false_or, Bool.and_eq_true, defBlock] at h
  have region := h.1.1.2
  simp only [regionOk, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at region
  refine ⟨region.1.1, region.1.2, ?_⟩
  intro l ll lh pred eq
  have exits := allBelow_spec region.2 l ll lh
  simp only [exitsOk, eq, Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at exits
  refine ⟨fun _ => exits.1.resolve_left (by omega), ?_⟩
  intro j jl jh dest edge pos
  have step := allBelow_spec exits.2 j jl jh
  simp only [incomingOk, edge, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at step
  exact step.resolve_left (by omega)

end LithFormal.EngineMirCert
