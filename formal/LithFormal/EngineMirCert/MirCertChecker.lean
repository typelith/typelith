import LithFormal.EngineMirCert.MirCertSpec

/-! Engine-MirCertb: the `MIRᵢ` certificate checker every compile runs at the end of M4
(`mir/verification/verify.ts` `assertCertified`), translated by `ts_def` into `mir/verification/mir-cert-verify.gen.ts`.

One linear pass over the live instructions (`certFailureWith`, a failure code per position),
the live blocks (`blockCertOk`) and the parameters. The strict entries take the host oracles
`top`, `retSub`, `callableType` and `repFits` explicitly; `certFailureWith_names_rule` states what
each reported code means (and that no other rule failed), and the bridge lemmas at the end connect
the DRC patterns to the ledger of `MirCertSpec.lean` (`SafeRun` / `CoversAfter`).

What is *not* proved here: the layout projection (`order`, `orderBlock`, `liveBlocks`, `params`,
built by the host's `body.projectLayout`), the oracles, and the run-time reading of the MIR
operations listed in `MirCertSpec.lean`'s header. -/

namespace LithFormal.EngineMirCert
open LithFormal.EmitTs

set_option lith.tsFile "mir/verification/mir-cert-verify.gen.ts"

/-! ## Instruction rules -/

/-- R1 / R1′ (`UnboxSafe`). -/
private ts_def unboxOk (b : CertBody) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (i : Int) :
    Bool :=
  let w := instWord b i
  let src := instA b i
  let r := instResult b i
  valueRep b src == REP_VALUE && unboxTarget (valueRep b r) &&
    ((hasBits w F_CHECKED && !hasBits w F_PROVEN && subopOf w == 0 &&
      (instB b i < 0 || valueRep b r == REP_REF)) ||
      (!hasBits w F_CHECKED && hasBits w F_PROVEN && (proofEvidence b repFits (subopOf w) src r || fieldEvidence b narrow i)))

/-- `ReturnGuarded`: the return proof is re-derived from the callee, never read
from a flag. -/
private ts_def closureReturnOk (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (i : Int) : Bool :=
  let r := instResult b i
  let t := valueTypeOf b r
  let d := knownCalleeDef b (instA b i)
  r < 0 || rawType t || top t || (0 ≤ d && retSub d t)

/-- F4 (`CalleeProven`): a proven callee is a closure object within three conversion steps. -/
private ts_def calleeProvenOk (b : CertBody) (callableType : Int → Bool) (i : Int) : Bool :=
  let v := instA b i
  let v1 := throughConversion b v
  let v2 := throughConversion b v1
  let v3 := throughConversion b v2
  !hasBits (instWord b i) F_CALLEE_PROVEN || (valueRep b v == REP_REF && (callableAt b callableType v || callableAt b callableType v1 ||
    callableAt b callableType v2 || callableAt b callableType v3))

/-- `Birth` pairing (`BirthPaired`). -/
private ts_def birthOk (b : CertBody) (k i : Int) : Bool :=
  let birth := birthOf b i
  birth == BIRTH_REGISTER_ZCT ||
    ((birth == BIRTH_SKIP_ZCT) &&
      birthPairWithin b k BIRTH_WINDOW (instResult b i))

/-- Initialising writes (`InitCounted`). -/
private ts_def initWritesOk (b : CertBody) (k i : Int) : Bool :=
  if opOf (instWord b i) == OP_BOX_NEW then
    valueRep b (instA b i) != REP_VALUE || incAt b k 1 (instA b i)
  else allBelow (listCount b i) (fun j => valueRep b (listOperand b i j) != REP_VALUE ||
    incAt b k (1 + valueOperandsBefore b i j) (listOperand b i j))

/-- Write barriers (`StoreBarriered`). -/
private ts_def barrierOk (b : CertBody) (k i : Int) : Bool :=
  let w := instWord b i
  let op := opOf w
  let v := storedValue b i
  let read := orderAt b (k - 2)
  !hasBits w F_RT_COUNTS && (valueRep b v != REP_VALUE ||
    (incAt b k (-1) v && (op == OP_ENV_SET ||
      (sameBlockAt b k (-2) && opOf (instWord b read) == oldRead op && instA b read == instA b i &&
        (op != OP_CORO_SAVE || instB b read == extraAt b (instB b i)) && decAt b k 1 (instResult b read)))))

/-- `arr.new` of `Value` elements goes through the counting runtime entry. -/
private ts_def arrNewOk (b : CertBody) (i : Int) : Bool :=
  hasBits (instWord b i) F_RT_COUNTS ||
    allBelow (listCount b i) (fun j => valueRep b (listOperand b i j) != REP_VALUE)

/-- `alloc.stack` ④⑤ for the instruction at row `i` (`StackSized`, `StackUncounted`). -/
private ts_def stackRulesOk (b : CertBody) (i : Int) : Bool :=
  let w := instWord b i
  (opOf w != OP_ALLOC_STACK || stackSizeOk b i) &&
    (!stackStore b i || !hasBits w F_RT_COUNTS) &&
    (opOf w != OP_RC_DEC || !stackRead b (instA b i))

/-- Stores through a counting runtime entry carry `F_RT_COUNTS`, except a `field.set` into a stack object. -/
private ts_def countedStoreOk (b : CertBody) (i : Int) : Bool :=
  !countingStore (opOf (instWord b i)) || stackStore b i || hasBits (instWord b i) F_RT_COUNTS

ts_const VK_BLOCK_PARAM : Int := 3 from "mir/ir/ops.ts"
ts_const OP_DBG_SAFEPOINT : Int := 79 from "mir/ir/ops.ts"

/-- The SSA verifier checks dominance at the poll itself. Replay the physical root
descriptors here as well, including the environment (last parameter, def -1).
A scalar, uninitialized value, alias or stack allocation is never a heap root. -/
private ts_def debugRootOk (b : CertBody) (v : Int) : Bool :=
  let kind := valueKind b v
  let d := valueDef b v
  countedRep (valueRep b v) && !stackRef b v &&
    ((kind == VK_INST && 0 ≤ d && instResult b d == v) ||
     (kind == VK_PARAM && wordAt b.params (if d == -1 then b.params.length - 1 else d) (-1) == v) ||
     (kind == VK_BLOCK_PARAM && 0 ≤ d &&
       anyBelow (blockParamCount b d) (fun j => blockParam b d j == v)))

private ts_def debugPollOk (b : CertBody) (i : Int) : Bool :=
  let p := instB b i
  let n := extraAt b p
  instWord b i == OP_DBG_SAFEPOINT && instResult b i == -1 && 0 ≤ instA b i &&
    0 ≤ p && 0 ≤ n && p + n < b.extra.length &&
    allBelow n (fun j => debugRootOk b (extraAt b (p + 1 + j)))

/-- A result must point back to this row. A checked conversion may keep
the guarded word boxed, but a narrow result must fit the actual target. -/
private ts_def producerOk (b : CertBody) (repFits : Int → Int → Bool) (i : Int) : Bool :=
  let w := instWord b i
  let op := opOf w
  let r := instResult b i
  let rep := valueRep b r
  let fixed := fixedResultRep op
  (r < 0 || (hasRep b r && valueKind b r == VK_INST && valueDef b r == i && (fixed == REP_NONE || rep == fixed))) &&
    (op != OP_CONVERT_CHECK || (checkedAt b r && (rep == REP_VALUE || repFits (valueTypeOf b r) rep))) &&
    (!hasBits w F_RT_COUNTS || countingStore op || op == OP_ARR_NEW) &&
    (!hasBits w F_CHECKED || op == OP_REP_UNBOX) &&
    (!hasBits w F_PROVEN || op == OP_REP_UNBOX || op == OP_CALL_CLOSURE) &&
    (op != OP_DBG_SAFEPOINT || debugPollOk b i)

ts_def CERT_OK : Int := 0
ts_def CERT_REP : Int := 1
ts_def CERT_UNBOX : Int := 2
ts_def CERT_RETURN : Int := 3
ts_def CERT_RC : Int := 4
ts_def CERT_BIRTH : Int := 5
ts_def CERT_INIT : Int := 6
ts_def CERT_BARRIER : Int := 7
ts_def CERT_COUNTS : Int := 8
ts_def CERT_CALLEE : Int := 9
ts_def CERT_STACK : Int := 10

#guard [CERT_OK, CERT_REP, CERT_UNBOX, CERT_RETURN, CERT_RC, CERT_BIRTH, CERT_INIT, CERT_BARRIER, CERT_COUNTS,
  CERT_CALLEE, CERT_STACK].eraseDups.length == 11

/-- The first rule the instruction at layout position `k` breaks, or `CERT_OK` (the strict entry:
every oracle is the host's). -/
ts_def certFailureWith (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int) : Int :=
  let i := orderAt b k
  let op := opOf (instWord b i)
  if !producerOk b repFits i then CERT_REP
  else if op == OP_REP_UNBOX && !unboxOk b repFits narrow i then CERT_UNBOX
  else if op == OP_CALL_CLOSURE && !closureReturnOk b top retSub i then CERT_RETURN
  else if op == OP_CALL_CLOSURE && !calleeProvenOk b callableType i then CERT_CALLEE
  else if (op == OP_RC_INC || op == OP_RC_DEC) && !countedRep (valueRep b (instA b i)) then CERT_RC
  else if birthAllocOp op && !birthOk b k i then CERT_BIRTH
  else if (op == OP_CLOSURE_MAKE || op == OP_OBJ_NEW || op == OP_BOX_NEW) && !initWritesOk b k i then CERT_INIT
  else if barrierStore op && !barrierOk b k i then CERT_BARRIER
  else if !stackRulesOk b i then CERT_STACK
  else if !countedStoreOk b i then CERT_COUNTS
  else if op == OP_ARR_NEW && !arrNewOk b i then CERT_COUNTS
  else CERT_OK

/-- A live block: its parameters have representations, its exception edge is well formed. -/
ts_def blockCertOk (b : CertBody) (blk : Int) : Bool :=
  let u := unwindOf b blk
  allBelow (blockParamCount b blk) (fun j => hasRep b (blockParam b blk j)) &&
    (u < 0 || (blockParamCount b u == 1 && valueRep b (blockParam b u 0) == REP_VALUE))

/-- Every live block, every parameter, every use of a stack object or of a parameter with a claimed
summary, and the frame's stack budget (the part of the certificate no oracle enters). -/
private ts_def structureOk (b : CertBody) : Bool :=
  allBelow b.liveBlocks.length (fun j => blockCertOk b (wordAt b.liveBlocks j (-1))) &&
    allBelow b.params.length (fun j => hasRep b (wordAt b.params j (-1))) &&
    stackFrameWords b ≤ STACK_FRAME_WORDS &&
    allBelow b.useValues.length (fun u => stackUseOk b u) &&
    (match b.paramSummary with
      | some _ => allBelow b.useValues.length (fun u => paramUseOk b u)
      | none => true) &&
    stackObjects b ≤ STACK_OBJECTS_MAX


/-! ## Soundness, rule by rule -/

def ProducedAs (b : CertBody) (i rep : Int) : Prop :=
  instResult b i < 0 ∨ (valueKind b (instResult b i) = VK_INST ∧ valueDef b (instResult b i) = i ∧
    (rep = REP_NONE ∨ valueRep b (instResult b i) = rep))

private theorem producer_passes (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callableType : Int → Bool) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) :
    (!producerOk b repFits (orderAt b k)) = false := by
  cases hx : (!producerOk b repFits (orderAt b k))
  · rfl
  · exfalso; apply h; unfold certFailureWith
    simp only [hx, ↓reduceIte]

theorem certFailureWith_producer (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callableType : Int → Bool) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h : certFailureWith b top retSub callableType repFits narrow k = CERT_OK) :
    ProducedAs b (orderAt b k) (fixedResultRep (opOf (instWord b (orderAt b k)))) := by
  have hp := producer_passes b top retSub callableType repFits narrow k (by rw [h]; decide)
  rw [Bool.not_eq_false'] at hp
  simp only [producerOk, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq, decide_eq_true_eq] at hp
  rcases hp.1.1.1.1.1 with h | ⟨⟨⟨_, hk⟩, hd⟩, hr⟩
  · exact .inl h
  · exact .inr ⟨hk, hd, hr⟩

/-- A poll can only expose managed words without stack ownership. The SSA
    verifier also checks that each definition dominates the poll. -/
def DebugRootSafe (b : CertBody) (v : Int) : Prop :=
  (valueRep b v = REP_REF ∨ valueRep b v = REP_VALUE) ∧ stackRef b v = false

theorem certFailureWith_debugRoot (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callableType : Int → Bool) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool)
    (k j : Int) (ok : certFailureWith b top retSub callableType repFits narrow k = CERT_OK)
    (poll : opOf (instWord b (orderAt b k)) = OP_DBG_SAFEPOINT)
    (lo : 0 ≤ j) (hi : j < extraAt b (instB b (orderAt b k))) :
    DebugRootSafe b (extraAt b (instB b (orderAt b k) + 1 + j)) := by
  have hp := producer_passes b top retSub callableType repFits narrow k (by rw [ok]; decide)
  simp only [Bool.not_eq_false', producerOk, Bool.and_eq_true] at hp
  have h := hp.2
  simp only [poll, bne_self_eq_false, Bool.false_or, debugPollOk, Bool.and_eq_true] at h
  have root := allBelow_spec h.2 j lo hi
  simp only [debugRootOk, countedRep, Bool.and_eq_true, Bool.or_eq_true,
    beq_iff_eq, Bool.not_eq_true'] at root
  exact ⟨Or.symm root.1.1, root.1.2⟩

private theorem proofEvidence_sound (b : CertBody) (repFits : Int → Int → Bool) (kind v r : Int)
    (h : proofEvidence b repFits kind v r = true) :
    Proves b repFits kind v (valueRep b r) (valueTypeOf b r) := by
  unfold proofEvidence at h
  by_cases h1 : kind = PROOF_ALLOC
  · subst h1
    simp only [beq_self_eq_true, ite_true, Bool.and_eq_true, beq_iff_eq] at h
    obtain ⟨⟨⟨⟨⟨⟨hb, hr⟩, ht⟩, ha⟩, href⟩, fit⟩, box⟩ := h
    rw [hr, ht, href]
    exact .alloc hb ha href fit box
  by_cases h2 : kind = PROOF_PARAM
  · subst h2
    simp only [PROOF_ALLOC, PROOF_PARAM, beq_self_eq_true, ite_true, beq_iff_eq] at h
    simp at h
    obtain ⟨⟨⟨⟨⟨hb, hr⟩, ht⟩, hk⟩, fit⟩, box⟩ := h
    have href := hk
    simp only [refParam, Bool.and_eq_true, beq_iff_eq] at href
    rw [ht, hr, href.1.1.2]
    exact .param hb hk fit box
  by_cases h3 : kind = PROOF_PATH
  · subst h3
    simp only [PROOF_ALLOC, PROOF_PARAM, PROOF_PATH, beq_iff_eq] at h
    simp at h
    obtain ⟨⟨⟨hc, hn⟩, ht⟩, hf⟩ := h
    rw [ht]
    exact .path hc hn hf
  simp [h1, h2, h3] at h

private theorem fieldEvidence_sound (b : CertBody) (narrow : Int → Int → Int → Int → Bool) (i : Int)
    (h : fieldEvidence b narrow i = true) : FieldEvidence b narrow i := by
  simp only [fieldEvidence, Bool.and_eq_true, beq_iff_eq] at h
  obtain ⟨⟨⟨h1, h2⟩, ht⟩, h3⟩ := h
  exact ⟨h1, h2, ht, h3⟩

private theorem unboxOk_sound (b : CertBody) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool)
    (i : Int) (h : unboxOk b repFits narrow i = true) : UnboxSafe b repFits narrow i := by
  simp only [unboxOk, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at h
  obtain ⟨⟨hs, ht⟩, hc⟩ := h
  refine ⟨hs, ht, ?_⟩
  rcases hc with ⟨⟨⟨hc, _⟩, _⟩, _⟩ | ⟨⟨_, hp⟩, he | hf⟩
  · exact .inl hc
  · exact .inr ⟨hp, .inl (proofEvidence_sound _ _ _ _ _ he)⟩
  · exact .inr ⟨hp, .inr (fieldEvidence_sound _ _ _ hf)⟩

/-- The value three conversion steps back (or fewer) is where `v` flows. -/
private theorem flows_steps (b : CertBody) (v : Int) :
    Flows b v v ∧ Flows b v (throughConversion b v) ∧
      Flows b v (throughConversion b (throughConversion b v)) ∧
      Flows b v (throughConversion b (throughConversion b (throughConversion b v))) :=
  ⟨.here v, .back (.here _), .back (.back (.here _)), .back (.back (.back (.here _)))⟩

private theorem knownCalleeDef_sound (b : CertBody) (v : Int) (h : 0 ≤ knownCalleeDef b v) :
    ClosureCallee b v (knownCalleeDef b v) := by
  obtain ⟨f0, f1, f2, f3⟩ := flows_steps b v
  unfold knownCalleeDef at h ⊢
  dsimp only at h ⊢
  unfold closureDef at h ⊢
  split
  · rename_i e; simp only [Bool.or_eq_true, beq_iff_eq] at e; exact ⟨_, f0, e, rfl⟩
  split
  · rename_i _ e; simp only [Bool.or_eq_true, beq_iff_eq] at e; exact ⟨_, f1, e, rfl⟩
  split
  · rename_i _ _ e; simp only [Bool.or_eq_true, beq_iff_eq] at e; exact ⟨_, f2, e, rfl⟩
  split
  · rename_i _ _ _ e; simp only [Bool.or_eq_true, beq_iff_eq] at e; exact ⟨_, f3, e, rfl⟩
  rename_i n0 n1 n2 n3
  simp only [n0, n1, n2, n3, Bool.false_eq_true, ↓reduceIte] at h
  omega

private theorem closureReturnOk_sound (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (i : Int)
    (h : closureReturnOk b top retSub i = true) : ReturnGuarded b top retSub i := by
  simp only [closureReturnOk, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq] at h
  unfold ReturnGuarded
  rcases h with ((h | h) | h) | ⟨hd, hs⟩
  · exact .inl h
  · exact .inr (.inl h)
  · exact .inr (.inr (.inl h))
  · exact .inr (.inr (.inr ⟨_, knownCalleeDef_sound _ _ hd, hs⟩))

private theorem callableAt_sound (b : CertBody) (callableType : Int → Bool) (v u : Int) (hf : Flows b v u)
    (h : callableAt b callableType u = true) : CallableValue b callableType v := by
  simp only [callableAt, closureDef, Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq] at h
  exact ⟨u, hf, h.1, or_assoc.mp h.2⟩

private theorem calleeProvenOk_sound (b : CertBody) (callableType : Int → Bool) (i : Int)
    (h : calleeProvenOk b callableType i = true) : CalleeProven b callableType i := by
  intro hp
  obtain ⟨f0, f1, f2, f3⟩ := flows_steps b (instA b i)
  simp only [calleeProvenOk, hp, Bool.not_true, Bool.false_or, Bool.and_eq_true, Bool.or_eq_true] at h
  rcases h.2 with ((h | h) | h) | h
  · exact callableAt_sound _ _ _ _ f0 h
  · exact callableAt_sound _ _ _ _ f1 h
  · exact callableAt_sound _ _ _ _ f2 h
  · exact callableAt_sound _ _ _ _ f3 h

private theorem birthOk_sound (b : CertBody) (k i : Int) (h : birthOk b k i = true) : BirthPaired b k i := by
  simp only [birthOk, Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq] at h
  unfold BirthPaired
  rcases h with h | ⟨hb, hr⟩
  · exact .inl h
  · refine .inr ⟨hb, ?_⟩
    obtain ⟨m, h0, hm, hp⟩ := anyBelow_spec hr
    simp only [Bool.and_eq_true] at hp
    exact ⟨m, h0, hm, hp.1, allBelow_spec hp.2⟩

private theorem initWritesOk_sound (b : CertBody) (k i : Int) (h : initWritesOk b k i = true) :
    InitCounted b k i := by
  unfold initWritesOk at h
  intro j h0 hj
  unfold initArity at hj
  unfold initOperand initOffset
  split
  · rename_i hb
    simp only [hb, beq_self_eq_true, ite_true, Bool.or_eq_true, bne_iff_ne, ne_eq] at h
    exact h
  · rename_i hb
    have hb' : (opOf (instWord b i) == OP_BOX_NEW) = false := by simpa using hb
    simp only [hb', Bool.false_eq_true, ↓reduceIte] at h
    simp only [hb, ↓reduceIte] at hj
    have := allBelow_spec h j h0 hj
    simpa only [Bool.or_eq_true, bne_iff_ne, ne_eq] using this

private theorem barrierOk_sound (b : CertBody) (k i : Int) (h : barrierOk b k i = true) :
    StoreBarriered b k i := by
  simp only [barrierOk, Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq, bne_iff_ne, ne_eq] at h
  unfold StoreBarriered
  refine .inr ?_
  rcases h.2 with h | ⟨hi, h | ⟨⟨⟨⟨hs, ho⟩, ha⟩, hc⟩, hd⟩⟩
  · exact .inl h
  · exact .inr ⟨hi, .inl h⟩
  · exact .inr ⟨hi, .inr ⟨hs, ho, ha, hc, hd⟩⟩

/-- A use the certificate accepted keeps a stack object confined to field access or to a direct call
whose callee summary keeps it (`alloc.stack` ①–③). -/
theorem stackUseOk_sound (b : CertBody) (u : Int) (h : stackUseOk b u = true) : StackConfined b u := by
  intro hs
  simp only [stackUseOk, hs, Bool.not_true, Bool.false_or, objectOperandUse, callArgUse, Bool.and_eq_true,
    Bool.or_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  rcases h with ⟨⟨h0, h1⟩, h2⟩ | ⟨⟨⟨⟨h0, h1⟩, h2⟩, h3⟩, h4⟩
  · exact ⟨h0, .inl ⟨h1, h2⟩⟩
  · exact ⟨h0, .inr ⟨h1, h2, h3, h4⟩⟩

/-- A use the certificate accepted respects every summary bit its parameter claims (the callee
half of `StackArg`, checked in the callee's own certificate). -/
theorem paramUseOk_sound (b : CertBody) (u : Int) (h : paramUseOk b u = true) : ParamKept b u := by
  simp only [paramUseOk, Bool.and_eq_true, Bool.not_eq_eq_eq_not, Bool.not_true] at h
  obtain ⟨⟨hEsc, hWrite⟩, hRel⟩ := h
  refine ⟨fun c => ?_, fun c => ?_, fun ⟨r0, r1, r2, r3⟩ => ?_⟩
  · simp only [c, Bool.not_true, Bool.false_or, Bool.or_eq_true, objectOperandUse, callArgUse,
      Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at hEsc
    rcases hEsc with ⟨⟨h0, h1⟩, h2⟩ | ⟨⟨⟨h0, h1⟩, h2⟩, h3⟩
    · exact ⟨h0, .inl ⟨h1, h2⟩⟩
    · exact ⟨h0, .inr ⟨h1, h2, h3⟩⟩
  · simp only [c, Bool.not_true, Bool.false_or, Bool.or_eq_true, readOperandUse, callArgUse,
      Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at hWrite
    rcases hWrite with ⟨⟨h0, h1⟩, h2⟩ | ⟨⟨⟨h0, h1⟩, h2⟩, h3⟩
    · exact ⟨h0, .inl ⟨h1, h2⟩⟩
    · exact ⟨h0, .inr ⟨h1, h2, h3⟩⟩
  · simp [releasesClaimedRead, r0, r1, r2, r3] at hRel

/-- What a parameter claiming both summary bits admits at one use of it. -/
private theorem claimed_use (b : CertBody) (k w : Int) (lo : 0 ≤ k) (hi : k < b.params.length)
    (esc : hasBits (paramSummaryAt b k) ARG_NO_ESCAPE = true)
    (wr : hasBits (paramSummaryAt b k) ARG_NO_REF_WRITE = true)
    (kept : ParamKept b w) (use : useValue b w = wordAt b.params k (-1)) :
    0 ≤ useInst b w ∧
      ((useSlot b w = 0 ∧ opOf (instWord b (useInst b w)) = OP_FIELD_GET) ∨ StackArg b w) := by
  have claimedE : claimsNoEscape b (useValue b w) = true := by
    unfold claimsNoEscape anyBelow
    rw [List.any_eq_true]
    refine ⟨k.toNat, List.mem_range.mpr (by omega), ?_⟩
    simp only [Int.toNat_of_nonneg lo, use, beq_self_eq_true, esc, Bool.and_self]
  have claimedW : claimsNoWrite b (useValue b w) = true := by
    unfold claimsNoWrite anyBelow
    rw [List.any_eq_true]
    refine ⟨k.toNat, List.mem_range.mpr (by omega), ?_⟩
    simp only [Int.toNat_of_nonneg lo, use, beq_self_eq_true, wr, Bool.and_self]
  obtain ⟨kEsc, kWr, _⟩ := kept
  obtain ⟨h0, hw⟩ := kWr claimedW
  refine ⟨h0, ?_⟩
  rcases hw with read | ⟨call, slot, bitW⟩
  · exact .inl read
  · obtain ⟨_, he⟩ := kEsc claimedE
    rcases he with ⟨_, op⟩ | ⟨_, _, bitE⟩
    · rcases op with op | op <;> rw [op] at call <;> simp [OP_FIELD_GET, OP_FIELD_SET, OP_CALL] at call
    · exact .inr ⟨call, slot, bitE, bitW⟩

/-- The step of the interprocedural argument: a caller's `StackArg` use `u` passes argument
`k`; when the host copied the callee's own summary of parameter `k` into `useSummary` (`copy`) and the
callee's certificate accepted (`kept`), every use of that parameter in the callee only reads the object
(`field.get`) or is again a `StackArg` with both bits. By induction over the call tree the object is,
at every depth, only read or passed on, so it never escapes the caller's frame and no slot is written. -/
theorem stackArg_callee (caller callee : CertBody) (u k : Int) (arg : StackArg caller u)
    (copy : useSummaryAt caller u = paramSummaryAt callee k) (lo : 0 ≤ k) (hi : k < callee.params.length)
    (kept : ∀ w : Int, 0 ≤ w → w < callee.useValues.length → ParamKept callee w)
    (w : Int) (wl : 0 ≤ w) (wh : w < callee.useValues.length) (use : useValue callee w = wordAt callee.params k (-1)) :
    0 ≤ useInst callee w ∧
      ((useSlot callee w = 0 ∧ opOf (instWord callee (useInst callee w)) = OP_FIELD_GET) ∨
       (opOf (instWord callee (useInst callee w)) = OP_CALL ∧ 0 ≤ useSlot callee w ∧
        hasBits (useSummaryAt callee w) ARG_NO_ESCAPE = true ∧
        hasBits (useSummaryAt callee w) ARG_NO_REF_WRITE = true)) := by
  obtain ⟨_, _, esc, wr⟩ := arg
  rw [copy] at esc wr
  exact claimed_use callee k w lo hi esc wr (kept w wl wh) use

/-- The object behind parameter `k` of `b`, followed through `n` direct calls: every use reads a field of it or
passes it on. It is never stored, returned, thrown, released or written. No summary bit occurs here. -/
def OnlyRead (target : CertBody → Int → CertBody) : Nat → CertBody → Int → Prop
  | 0, _, _ => True
  | n + 1, b, k => ∀ w : Int, 0 ≤ w → w < b.useValues.length →
      useValue b w = wordAt b.params k (-1) →
        0 ≤ useInst b w ∧
          ((useSlot b w = 0 ∧ opOf (instWord b (useInst b w)) = OP_FIELD_GET) ∨
           (opOf (instWord b (useInst b w)) = OP_CALL ∧ OnlyRead target n (target b w) (useSlot b w)))

/-- A set of certified bodies closed under the calls that carry a stack object. `target b w` is the callee of
use `w`. `kept` is what `structureOk_sound` gives for each body, `copied` is the host fact of `m2-escape.ts`
(`use` returns the callee's own row, and 0 past its parameters). -/
structure SummaryClosed (target : CertBody → Int → CertBody) (certified : CertBody → Prop) : Prop where
  kept : ∀ b, certified b → ∀ w : Int, 0 ≤ w → w < b.useValues.length → ParamKept b w
  copied : ∀ b, certified b → ∀ w, StackArg b w → certified (target b w) ∧
    useSlot b w < (target b w).params.length ∧
    useSummaryAt b w = paramSummaryAt (target b w) (useSlot b w)

/-- The same over the whole call tree, the induction of `stackArg_callee`: a parameter whose own summary carries both
bits is only read or passed on, at every call depth. -/
theorem summary_onlyRead {target : CertBody → Int → CertBody} {certified : CertBody → Prop}
    (closed : SummaryClosed target certified) (n : Nat) (b : CertBody) (k : Int) (hb : certified b)
    (lo : 0 ≤ k) (hi : k < b.params.length)
    (esc : hasBits (paramSummaryAt b k) ARG_NO_ESCAPE = true)
    (wr : hasBits (paramSummaryAt b k) ARG_NO_REF_WRITE = true) : OnlyRead target n b k := by
  induction n generalizing b k with
  | zero => trivial
  | succ n ih =>
    intro w wl wh use
    obtain ⟨h0, h⟩ := claimed_use b k w lo hi esc wr (closed.kept b hb w wl wh) use
    refine ⟨h0, h.imp_right fun arg => ⟨arg.1, ?_⟩⟩
    obtain ⟨hc, bound, copy⟩ := closed.copied b hb w arg
    obtain ⟨_, slot, bitE, bitW⟩ := arg
    exact ih (target b w) (useSlot b w) hc slot bound (copy ▸ bitE) (copy ▸ bitW)

/-- Without `paramSummary` nothing is claimed, so every use keeps it (the checker skips the walk). -/
theorem paramUseOk_unclaimed (b : CertBody) (u : Int) (h : b.paramSummary = none) : paramUseOk b u = true := by
  simp [paramUseOk, claimsNoEscape, claimsNoWrite, releasesClaimedRead, paramSummaryAt, wordAtOpt, h, hasBits,
    anyBelow]

/-- The accumulated word count is the sum the specification states. -/
theorem stackWordsFrom_sum (b : CertBody) (rows : List Int) (acc : Int) :
    stackWordsFrom b rows acc =
      acc + (rows.map fun i => if opOf (instWord b i) = OP_ALLOC_STACK then 1 + instB b i else 0).sum := by
  induction rows generalizing acc with
  | nil => simp [stackWordsFrom]
  | cons i rest ih =>
    simp only [stackWordsFrom, ih, stackWordsOf, List.map_cons, List.sum_cons, beq_iff_eq]
    split <;> omega

/-- The frame budget the certificate checked is `StackFramed`. -/
theorem stackFrameWords_framed (b : CertBody) (h : stackFrameWords b ≤ STACK_FRAME_WORDS) : StackFramed b := by
  unfold StackFramed
  have e := stackWordsFrom_sum b b.order 0
  simp only [stackFrameWords, STACK_FRAME_WORDS, Int.zero_add] at h e
  omega

private theorem stackRulesOk_sound (b : CertBody) (i : Int) (h : stackRulesOk b i = true) :
    (opOf (instWord b i) = OP_ALLOC_STACK → StackSized b i) ∧ StackUncounted b i := by
  simp only [stackRulesOk, Bool.and_eq_true, Bool.or_eq_true, bne_iff_ne, ne_eq,
    Bool.not_eq_eq_eq_not, Bool.not_true] at h
  obtain ⟨⟨h1, h2⟩, h3⟩ := h
  refine ⟨fun e => ?_, fun e => ?_, fun e => ?_⟩
  · rcases h1 with h1 | h1
    · exact absurd e h1
    · simpa [stackSizeOk, StackSized, Bool.and_eq_true] using h1
  · rcases h2 with h2 | h2
    · rw [e] at h2; exact absurd h2 (by decide)
    · exact h2
  · rcases h3 with h3 | h3
    · exact absurd e h3
    · exact h3

theorem blockCertOk_sound (b : CertBody) (blk : Int) (h : blockCertOk b blk = true) :
    (∀ j, 0 ≤ j → j < blockParamCount b blk → hasRep b (blockParam b blk j) = true) ∧
      ExceptionEdge b blk := by
  simp only [blockCertOk, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  exact ⟨allBelow_spec h.1, h.2⟩

section NamesRule

attribute [local simp] CERT_OK CERT_REP CERT_UNBOX CERT_RETURN CERT_RC CERT_BIRTH CERT_INIT CERT_BARRIER CERT_COUNTS
  CERT_CALLEE CERT_STACK OP_REP_UNBOX OP_CALL_CLOSURE OP_RC_INC OP_RC_DEC OP_CLOSURE_MAKE OP_OBJ_NEW OP_BOX_NEW
  OP_ARR_NEW OP_CLASS_NEW OP_GLOBAL_SET OP_BOX_SET OP_CORO_SAVE OP_ENV_SET OP_ARR_SET OP_SET_TABLE OP_FIELD_SET
  birthAllocOp barrierStore countingStore

-- One lemma per rule: the codes it excludes leave its check true (each has its own heartbeat budget).

private theorem nr_rep (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) :
    instResult b (orderAt b k) < 0 ∨ hasRep b (instResult b (orderAt b k)) = true := by
  have f1 := producer_passes _ _ _ _ _ _ _ h1
  simp only [Bool.not_eq_false', producerOk, Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at f1
  exact f1.1.1.1.1.1.imp_right fun h => h.1.1.1

private theorem nr_unbox (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) (h2 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_UNBOX) (hop : opOf (instWord b (orderAt b k)) = OP_REP_UNBOX) :
    unboxOk b repFits narrow (orderAt b k) = true := by
  have f1 := producer_passes _ _ _ _ _ _ _ h1
  have f2 : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k)) = false := by
    cases hx : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k))
    · rfl
    · exfalso; apply h2; unfold certFailureWith
      simp only [f1, hx, Bool.false_eq_true, ↓reduceIte]
  simpa [hop] using f2

private theorem nr_return (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) (h3 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_RETURN) (hop : opOf (instWord b (orderAt b k)) = OP_CALL_CLOSURE) :
    closureReturnOk b top retSub (orderAt b k) = true := by
  have f1 := producer_passes _ _ _ _ _ _ _ h1
  have f2 : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k)) = false := by simp [hop]
  have f3 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k)) = false := by
    cases hx : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k))
    · rfl
    · exfalso; apply h3; unfold certFailureWith
      simp only [f1, f2, hx, Bool.false_eq_true, ↓reduceIte]
  simpa [hop] using f3

private theorem nr_callee (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) (h3 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_RETURN) (h4 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_CALLEE) (hop : opOf (instWord b (orderAt b k)) = OP_CALL_CLOSURE) :
    calleeProvenOk b callableType (orderAt b k) = true := by
  have f1 := producer_passes _ _ _ _ _ _ _ h1
  have f2 : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k)) = false := by simp [hop]
  have f3 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k)) = false := by
    cases hx : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k))
    · rfl
    · exfalso; apply h3; unfold certFailureWith
      simp only [f1, f2, hx, Bool.false_eq_true, ↓reduceIte]
  have f4 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !calleeProvenOk b callableType (orderAt b k)) = false := by
    cases hx : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !calleeProvenOk b callableType (orderAt b k))
    · rfl
    · exfalso; apply h4; unfold certFailureWith
      simp only [f1, f2, f3, hx, Bool.false_eq_true, ↓reduceIte]
  simpa [hop] using f4

private theorem nr_rc (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) (h5 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_RC) (hop : opOf (instWord b (orderAt b k)) = OP_RC_INC ∨ opOf (instWord b (orderAt b k)) = OP_RC_DEC) :
    countedRep (valueRep b (instA b (orderAt b k))) = true := by
  rcases hop with hop | hop
  all_goals (
    have f1 := producer_passes _ _ _ _ _ _ _ h1
    have f2 : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k)) = false := by simp [hop]
    have f3 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k)) = false := by simp [hop]
    have f4 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !calleeProvenOk b callableType (orderAt b k)) = false := by simp [hop]
    have f5 : ((opOf (instWord b (orderAt b k)) == OP_RC_INC || opOf (instWord b (orderAt b k)) == OP_RC_DEC) && !countedRep (valueRep b (instA b (orderAt b k)))) = false := by
      cases hx : ((opOf (instWord b (orderAt b k)) == OP_RC_INC || opOf (instWord b (orderAt b k)) == OP_RC_DEC) && !countedRep (valueRep b (instA b (orderAt b k))))
      · rfl
      · exfalso; apply h5; unfold certFailureWith
        simp only [f1, f2, f3, f4, hx, Bool.false_eq_true, ↓reduceIte]
    simpa [hop] using f5)

private theorem nr_birth (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) (h6 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_BIRTH) (hop : birthAllocOp (opOf (instWord b (orderAt b k))) = true) :
    birthOk b k (orderAt b k) = true := by
  simp only [birthAllocOp, Bool.or_eq_true, beq_iff_eq] at hop
  rcases hop with (((hop | hop) | hop) | hop) | hop
  all_goals (
    have f1 := producer_passes _ _ _ _ _ _ _ h1
    have f2 : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k)) = false := by simp [hop]
    have f3 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k)) = false := by simp [hop]
    have f4 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !calleeProvenOk b callableType (orderAt b k)) = false := by simp [hop]
    have f5 : ((opOf (instWord b (orderAt b k)) == OP_RC_INC || opOf (instWord b (orderAt b k)) == OP_RC_DEC) && !countedRep (valueRep b (instA b (orderAt b k)))) = false := by simp [hop]
    have f6 : (birthAllocOp (opOf (instWord b (orderAt b k))) && !birthOk b k (orderAt b k)) = false := by
      cases hx : (birthAllocOp (opOf (instWord b (orderAt b k))) && !birthOk b k (orderAt b k))
      · rfl
      · exfalso; apply h6; unfold certFailureWith
        simp only [f1, f2, f3, f4, f5, hx, Bool.false_eq_true, ↓reduceIte]
    simpa [hop] using f6)

private theorem nr_init (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) (h6 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_BIRTH) (h7 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_INIT) (hop : opOf (instWord b (orderAt b k)) = OP_CLOSURE_MAKE ∨ opOf (instWord b (orderAt b k)) = OP_OBJ_NEW ∨ opOf (instWord b (orderAt b k)) = OP_BOX_NEW) :
    initWritesOk b k (orderAt b k) = true := by
  rcases hop with hop | hop | hop
  all_goals (
    have f1 := producer_passes _ _ _ _ _ _ _ h1
    have f2 : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k)) = false := by simp [hop]
    have f3 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k)) = false := by simp [hop]
    have f4 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !calleeProvenOk b callableType (orderAt b k)) = false := by simp [hop]
    have f5 : ((opOf (instWord b (orderAt b k)) == OP_RC_INC || opOf (instWord b (orderAt b k)) == OP_RC_DEC) && !countedRep (valueRep b (instA b (orderAt b k)))) = false := by simp [hop]
    have f6 : (birthAllocOp (opOf (instWord b (orderAt b k))) && !birthOk b k (orderAt b k)) = false := by
      cases hx : (birthAllocOp (opOf (instWord b (orderAt b k))) && !birthOk b k (orderAt b k))
      · rfl
      · exfalso; apply h6; unfold certFailureWith
        simp only [f1, f2, f3, f4, f5, hx, Bool.false_eq_true, ↓reduceIte]
    have f7 : ((opOf (instWord b (orderAt b k)) == OP_CLOSURE_MAKE || opOf (instWord b (orderAt b k)) == OP_OBJ_NEW || opOf (instWord b (orderAt b k)) == OP_BOX_NEW) && !initWritesOk b k (orderAt b k)) = false := by
      cases hx : ((opOf (instWord b (orderAt b k)) == OP_CLOSURE_MAKE || opOf (instWord b (orderAt b k)) == OP_OBJ_NEW || opOf (instWord b (orderAt b k)) == OP_BOX_NEW) && !initWritesOk b k (orderAt b k))
      · rfl
      · exfalso; apply h7; unfold certFailureWith
        simp only [f1, f2, f3, f4, f5, f6, hx, Bool.false_eq_true, ↓reduceIte]
    simpa [hop] using f7)

private theorem nr_barrier (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) (h8 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_BARRIER) (hop : barrierStore (opOf (instWord b (orderAt b k))) = true) :
    barrierOk b k (orderAt b k) = true := by
  simp only [barrierStore, Bool.or_eq_true, beq_iff_eq] at hop
  rcases hop with ((hop | hop) | hop) | hop
  all_goals (
    have f1 := producer_passes _ _ _ _ _ _ _ h1
    have f2 : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k)) = false := by simp [hop]
    have f3 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k)) = false := by simp [hop]
    have f4 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !calleeProvenOk b callableType (orderAt b k)) = false := by simp [hop]
    have f5 : ((opOf (instWord b (orderAt b k)) == OP_RC_INC || opOf (instWord b (orderAt b k)) == OP_RC_DEC) && !countedRep (valueRep b (instA b (orderAt b k)))) = false := by simp [hop]
    have f6 : (birthAllocOp (opOf (instWord b (orderAt b k))) && !birthOk b k (orderAt b k)) = false := by simp [hop]
    have f7 : ((opOf (instWord b (orderAt b k)) == OP_CLOSURE_MAKE || opOf (instWord b (orderAt b k)) == OP_OBJ_NEW || opOf (instWord b (orderAt b k)) == OP_BOX_NEW) && !initWritesOk b k (orderAt b k)) = false := by simp [hop]
    have f8 : (barrierStore (opOf (instWord b (orderAt b k))) && !barrierOk b k (orderAt b k)) = false := by
      cases hx : (barrierStore (opOf (instWord b (orderAt b k))) && !barrierOk b k (orderAt b k))
      · rfl
      · exfalso; apply h8; unfold certFailureWith
        simp only [f1, f2, f3, f4, f5, f6, f7, hx, Bool.false_eq_true, ↓reduceIte]
    simpa [hop] using f8)

private theorem nr_stack (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) (h2 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_UNBOX) (h3 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_RETURN) (h4 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_CALLEE) (h5 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_RC) (h6 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_BIRTH) (h7 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_INIT) (h8 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_BARRIER) (h9 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_STACK) :
    stackRulesOk b (orderAt b k) = true := by
  have f1 := producer_passes _ _ _ _ _ _ _ h1
  have f2 : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k)) = false := by
    cases hx : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k))
    · rfl
    · exfalso; apply h2; unfold certFailureWith
      simp only [f1, hx, Bool.false_eq_true, ↓reduceIte]
  have f3 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k)) = false := by
    cases hx : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k))
    · rfl
    · exfalso; apply h3; unfold certFailureWith
      simp only [f1, f2, hx, Bool.false_eq_true, ↓reduceIte]
  have f4 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !calleeProvenOk b callableType (orderAt b k)) = false := by
    cases hx : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !calleeProvenOk b callableType (orderAt b k))
    · rfl
    · exfalso; apply h4; unfold certFailureWith
      simp only [f1, f2, f3, hx, Bool.false_eq_true, ↓reduceIte]
  have f5 : ((opOf (instWord b (orderAt b k)) == OP_RC_INC || opOf (instWord b (orderAt b k)) == OP_RC_DEC) && !countedRep (valueRep b (instA b (orderAt b k)))) = false := by
    cases hx : ((opOf (instWord b (orderAt b k)) == OP_RC_INC || opOf (instWord b (orderAt b k)) == OP_RC_DEC) && !countedRep (valueRep b (instA b (orderAt b k))))
    · rfl
    · exfalso; apply h5; unfold certFailureWith
      simp only [f1, f2, f3, f4, hx, Bool.false_eq_true, ↓reduceIte]
  have f6 : (birthAllocOp (opOf (instWord b (orderAt b k))) && !birthOk b k (orderAt b k)) = false := by
    cases hx : (birthAllocOp (opOf (instWord b (orderAt b k))) && !birthOk b k (orderAt b k))
    · rfl
    · exfalso; apply h6; unfold certFailureWith
      simp only [f1, f2, f3, f4, f5, hx, Bool.false_eq_true, ↓reduceIte]
  have f7 : ((opOf (instWord b (orderAt b k)) == OP_CLOSURE_MAKE || opOf (instWord b (orderAt b k)) == OP_OBJ_NEW || opOf (instWord b (orderAt b k)) == OP_BOX_NEW) && !initWritesOk b k (orderAt b k)) = false := by
    cases hx : ((opOf (instWord b (orderAt b k)) == OP_CLOSURE_MAKE || opOf (instWord b (orderAt b k)) == OP_OBJ_NEW || opOf (instWord b (orderAt b k)) == OP_BOX_NEW) && !initWritesOk b k (orderAt b k))
    · rfl
    · exfalso; apply h7; unfold certFailureWith
      simp only [f1, f2, f3, f4, f5, f6, hx, Bool.false_eq_true, ↓reduceIte]
  have f8 : (barrierStore (opOf (instWord b (orderAt b k))) && !barrierOk b k (orderAt b k)) = false := by
    cases hx : (barrierStore (opOf (instWord b (orderAt b k))) && !barrierOk b k (orderAt b k))
    · rfl
    · exfalso; apply h8; unfold certFailureWith
      simp only [f1, f2, f3, f4, f5, f6, f7, hx, Bool.false_eq_true, ↓reduceIte]
  have f9 : (!stackRulesOk b (orderAt b k)) = false := by
    cases hx : (!stackRulesOk b (orderAt b k))
    · rfl
    · exfalso; apply h9; unfold certFailureWith
      simp only [f1, f2, f3, f4, f5, f6, f7, f8, hx, Bool.false_eq_true, ↓reduceIte]
  simpa using f9

private theorem nr_counts (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) (h9 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_STACK) (h10 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_COUNTS) (hop : countingStore (opOf (instWord b (orderAt b k))) = true) :
    countedStoreOk b (orderAt b k) = true := by
  simp only [countingStore, Bool.or_eq_true, beq_iff_eq] at hop
  rcases hop with (hop | hop) | hop
  all_goals (
    have f1 := producer_passes _ _ _ _ _ _ _ h1
    have f2 : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k)) = false := by simp [hop]
    have f3 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k)) = false := by simp [hop]
    have f4 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !calleeProvenOk b callableType (orderAt b k)) = false := by simp [hop]
    have f5 : ((opOf (instWord b (orderAt b k)) == OP_RC_INC || opOf (instWord b (orderAt b k)) == OP_RC_DEC) && !countedRep (valueRep b (instA b (orderAt b k)))) = false := by simp [hop]
    have f6 : (birthAllocOp (opOf (instWord b (orderAt b k))) && !birthOk b k (orderAt b k)) = false := by simp [hop]
    have f7 : ((opOf (instWord b (orderAt b k)) == OP_CLOSURE_MAKE || opOf (instWord b (orderAt b k)) == OP_OBJ_NEW || opOf (instWord b (orderAt b k)) == OP_BOX_NEW) && !initWritesOk b k (orderAt b k)) = false := by simp [hop]
    have f8 : (barrierStore (opOf (instWord b (orderAt b k))) && !barrierOk b k (orderAt b k)) = false := by simp [hop]
    have f9 : (!stackRulesOk b (orderAt b k)) = false := by
      cases hx : (!stackRulesOk b (orderAt b k))
      · rfl
      · exfalso; apply h9; unfold certFailureWith
        simp only [f1, f2, f3, f4, f5, f6, f7, f8, hx, Bool.false_eq_true, ↓reduceIte]
    have f10 : (!countedStoreOk b (orderAt b k)) = false := by
      cases hx : (!countedStoreOk b (orderAt b k))
      · rfl
      · exfalso; apply h10; unfold certFailureWith
        simp only [f1, f2, f3, f4, f5, f6, f7, f8, f9, hx, Bool.false_eq_true, ↓reduceIte]
    simpa using f10)

private theorem nr_arr (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (callableType : Int → Bool)
    (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h1 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_REP) (h6 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_BIRTH) (h9 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_STACK) (h10 : certFailureWith b top retSub callableType repFits narrow k ≠ CERT_COUNTS) (hop : opOf (instWord b (orderAt b k)) = OP_ARR_NEW) :
    arrNewOk b (orderAt b k) = true := by
  have f1 := producer_passes _ _ _ _ _ _ _ h1
  have f2 : (opOf (instWord b (orderAt b k)) == OP_REP_UNBOX && !unboxOk b repFits narrow (orderAt b k)) = false := by simp [hop]
  have f3 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !closureReturnOk b top retSub (orderAt b k)) = false := by simp [hop]
  have f4 : (opOf (instWord b (orderAt b k)) == OP_CALL_CLOSURE && !calleeProvenOk b callableType (orderAt b k)) = false := by simp [hop]
  have f5 : ((opOf (instWord b (orderAt b k)) == OP_RC_INC || opOf (instWord b (orderAt b k)) == OP_RC_DEC) && !countedRep (valueRep b (instA b (orderAt b k)))) = false := by simp [hop]
  have f6 : (birthAllocOp (opOf (instWord b (orderAt b k))) && !birthOk b k (orderAt b k)) = false := by
    cases hx : (birthAllocOp (opOf (instWord b (orderAt b k))) && !birthOk b k (orderAt b k))
    · rfl
    · exfalso; apply h6; unfold certFailureWith
      simp only [f1, f2, f3, f4, f5, hx, Bool.false_eq_true, ↓reduceIte]
  have f7 : ((opOf (instWord b (orderAt b k)) == OP_CLOSURE_MAKE || opOf (instWord b (orderAt b k)) == OP_OBJ_NEW || opOf (instWord b (orderAt b k)) == OP_BOX_NEW) && !initWritesOk b k (orderAt b k)) = false := by simp [hop]
  have f8 : (barrierStore (opOf (instWord b (orderAt b k))) && !barrierOk b k (orderAt b k)) = false := by simp [hop]
  have f9 : (!stackRulesOk b (orderAt b k)) = false := by
    cases hx : (!stackRulesOk b (orderAt b k))
    · rfl
    · exfalso; apply h9; unfold certFailureWith
      simp only [f1, f2, f3, f4, f5, f6, f7, f8, hx, Bool.false_eq_true, ↓reduceIte]
  have f10 : (!countedStoreOk b (orderAt b k)) = false := by
    cases hx : (!countedStoreOk b (orderAt b k))
    · rfl
    · exfalso; apply h10; unfold certFailureWith
      simp only [f1, f2, f3, f4, f5, f6, f7, f8, f9, hx, Bool.false_eq_true, ↓reduceIte]
  have f11 : (opOf (instWord b (orderAt b k)) == OP_ARR_NEW && !arrNewOk b (orderAt b k)) = false := by
    cases hx : (opOf (instWord b (orderAt b k)) == OP_ARR_NEW && !arrNewOk b (orderAt b k))
    · rfl
    · exfalso; apply h10; unfold certFailureWith
      simp only [f1, f2, f3, f4, f5, f6, f7, f8, f9, f10, hx, Bool.false_eq_true, ↓reduceIte]
  simpa [hop] using f11


/-- Each failure code names its rule: at the instruction of layout position `k`, every rule holds
unless its own code (or the code of a rule checked before it on the same instruction) is reported.
With `CERT_OK` every rule holds. -/
theorem certFailureWith_names_rule (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callableType : Int → Bool) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int) :
    let code := certFailureWith b top retSub callableType repFits narrow k
    let i := orderAt b k
    let op := opOf (instWord b i)
    (code ≠ CERT_REP → instResult b i < 0 ∨ hasRep b (instResult b i) = true) ∧
    (code ≠ CERT_REP → code ≠ CERT_UNBOX → op = OP_REP_UNBOX → UnboxSafe b repFits narrow i) ∧
    (code ≠ CERT_REP → code ≠ CERT_RETURN → op = OP_CALL_CLOSURE → ReturnGuarded b top retSub i) ∧
    (code ≠ CERT_REP → code ≠ CERT_RETURN → code ≠ CERT_CALLEE → op = OP_CALL_CLOSURE →
      CalleeProven b callableType i) ∧
    (code ≠ CERT_REP → code ≠ CERT_RC → (op = OP_RC_INC ∨ op = OP_RC_DEC) →
      countedRep (valueRep b (instA b i)) = true) ∧
    (code ≠ CERT_REP → code ≠ CERT_BIRTH → birthAllocOp op = true → BirthPaired b k i) ∧
    (code ≠ CERT_REP → code ≠ CERT_BIRTH → code ≠ CERT_INIT →
      (op = OP_CLOSURE_MAKE ∨ op = OP_OBJ_NEW ∨ op = OP_BOX_NEW) → InitCounted b k i) ∧
    (code ≠ CERT_REP → code ≠ CERT_BARRIER → barrierStore op = true → StoreBarriered b k i) ∧
    (code ≠ CERT_REP → code ≠ CERT_UNBOX → code ≠ CERT_RETURN → code ≠ CERT_CALLEE → code ≠ CERT_RC →
      code ≠ CERT_BIRTH → code ≠ CERT_INIT → code ≠ CERT_BARRIER → code ≠ CERT_STACK →
      (op = OP_ALLOC_STACK → StackSized b i) ∧ StackUncounted b i) ∧
    (code ≠ CERT_REP → code ≠ CERT_STACK → code ≠ CERT_COUNTS → countingStore op = true →
      stackStore b i = false → hasBits (instWord b i) F_RT_COUNTS = true) ∧
    (code ≠ CERT_REP → code ≠ CERT_BIRTH → code ≠ CERT_STACK → code ≠ CERT_COUNTS → op = OP_ARR_NEW →
      arrNewOk b i = true) := by
  dsimp only
  refine ⟨nr_rep _ _ _ _ _ _ _, fun h1 h2 hop => unboxOk_sound _ _ _ _ (nr_unbox _ _ _ _ _ _ _ h1 h2 hop),
    fun h1 h3 hop => closureReturnOk_sound _ _ _ _ (nr_return _ _ _ _ _ _ _ h1 h3 hop),
    fun h1 h3 h4 hop => calleeProvenOk_sound _ _ _ (nr_callee _ _ _ _ _ _ _ h1 h3 h4 hop), nr_rc _ _ _ _ _ _ _,
    fun h1 h6 hop => birthOk_sound _ _ _ (nr_birth _ _ _ _ _ _ _ h1 h6 hop),
    fun h1 h6 h7 hop => initWritesOk_sound _ _ _ (nr_init _ _ _ _ _ _ _ h1 h6 h7 hop),
    fun h1 h8 hop => barrierOk_sound _ _ _ (nr_barrier _ _ _ _ _ _ _ h1 h8 hop),
    fun h1 h2 h3 h4 h5 h6 h7 h8 h9 => stackRulesOk_sound _ _ (nr_stack _ _ _ _ _ _ _ h1 h2 h3 h4 h5 h6 h7 h8 h9),
    fun h1 h9 h10 hop hss => ?_, nr_arr _ _ _ _ _ _ _⟩
  have hok := nr_counts _ _ _ _ _ _ _ h1 h9 h10 hop
  simp only [countedStoreOk, Bool.or_eq_true, Bool.not_eq_true', hss, Bool.false_eq_true, or_false] at hok
  rcases hok with h | h
  · rw [h] at hop; exact absurd hop (by decide)
  · exact h

end NamesRule

/-- An accepted position satisfies every rule its operation is subject to. -/
theorem certFailureWith_ok (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool)
    (callableType : Int → Bool) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (k : Int)
    (h : certFailureWith b top retSub callableType repFits narrow k = CERT_OK) :
    (instResult b (orderAt b k) < 0 ∨ hasRep b (instResult b (orderAt b k)) = true) ∧
    (opOf (instWord b (orderAt b k)) = OP_REP_UNBOX → UnboxSafe b repFits narrow (orderAt b k)) ∧
    (opOf (instWord b (orderAt b k)) = OP_CALL_CLOSURE →
      ReturnGuarded b top retSub (orderAt b k) ∧ CalleeProven b callableType (orderAt b k)) ∧
    (birthAllocOp (opOf (instWord b (orderAt b k))) = true → BirthPaired b k (orderAt b k)) ∧
    ((opOf (instWord b (orderAt b k)) = OP_CLOSURE_MAKE ∨ opOf (instWord b (orderAt b k)) = OP_OBJ_NEW ∨
      opOf (instWord b (orderAt b k)) = OP_BOX_NEW) → InitCounted b k (orderAt b k)) ∧
    (barrierStore (opOf (instWord b (orderAt b k))) = true → StoreBarriered b k (orderAt b k)) ∧
    (opOf (instWord b (orderAt b k)) = OP_ALLOC_STACK → StackSized b (orderAt b k)) ∧
    StackUncounted b (orderAt b k) := by
  obtain ⟨h1, h2, h3, h4, _, h6, h7, h8, h9, _, _⟩ :=
    certFailureWith_names_rule b top retSub callableType repFits narrow k
  simp only [h, ne_eq, CERT_OK, CERT_REP, CERT_UNBOX, CERT_RETURN, CERT_CALLEE, CERT_BIRTH, CERT_INIT, CERT_BARRIER,
    CERT_RC, CERT_STACK, Int.reduceEq, not_false_eq_true, forall_const] at h1 h2 h3 h4 h6 h7 h8 h9
  exact ⟨h1, h2, fun e => ⟨h3 e, h4 e⟩, h6, h7, h8, h9.1, h9.2⟩

/-- What `structureOk` guarantees about the body as a whole (the production entry
`gcVerifyMirInstanceCertWith` in Execution.lean is the only caller): every live block's parameters
have representations and its exception edge is well formed, every parameter has a representation, every
stack object stays confined (`StackConfined`, including the `StackArg` call edges), every claimed
parameter summary is kept (`ParamKept`), and the frame stays
within its stack budget (at most `STACK_OBJECTS_MAX` objects in at most 1 KiB). -/
theorem structureOk_sound (b : CertBody) (h : structureOk b = true) :
    (∀ j : Int, 0 ≤ j → j < b.liveBlocks.length →
      (∀ p, 0 ≤ p → p < blockParamCount b (wordAt b.liveBlocks j (-1)) →
        hasRep b (blockParam b (wordAt b.liveBlocks j (-1)) p) = true) ∧
      ExceptionEdge b (wordAt b.liveBlocks j (-1))) ∧
    (∀ j : Int, 0 ≤ j → j < b.params.length → hasRep b (wordAt b.params j (-1)) = true) ∧
    (∀ u : Int, 0 ≤ u → u < b.useValues.length → StackConfined b u ∧ ParamKept b u) ∧
    stackObjects b ≤ STACK_OBJECTS_MAX ∧ StackFramed b := by
  simp only [structureOk, Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨hb, hp⟩, hframe⟩, hsu⟩, hpu⟩, hmax⟩ := h
  refine ⟨fun j h0 hj => blockCertOk_sound _ _ (allBelow_spec hb j h0 hj), allBelow_spec hp, fun u h0 hu => ?_, hmax,
    stackFrameWords_framed b hframe⟩
  refine ⟨stackUseOk_sound _ _ (allBelow_spec hsu u h0 hu), paramUseOk_sound _ _ ?_⟩
  cases hps : b.paramSummary with
  | none => exact paramUseOk_unclaimed b u hps
  | some _ =>
    simp only [hps] at hpu
    exact allBelow_spec hpu u h0 hu

/-- m4-legalize-rep skips the guard of a raw-typed result (`rawType`): such a result needs none. -/
theorem rawType_returnGuarded (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (i : Int)
    (h : rawType (valueTypeOf b (instResult b i)) = true) : ReturnGuarded b top retSub i :=
  .inr (.inl h)

/-- `mir/verification/verify.ts` requires `Birth = 0` before M4 (`birthOf`): those owe no paired `rc.inc`. -/
theorem birthOf_unpaired (b : CertBody) (k i : Int)
    (h : birthOf b i = BIRTH_REGISTER_ZCT) : BirthPaired b k i := by
  exact .inl h

/-- m4-peephole-drc's upgrade rule (`birthQuietAt`, `BIRTH_WINDOW`) is the certificate's: a `Birth` 1
allocation whose result (or its `rep.box`) is counted within `BIRTH_WINDOW` positions, every
position before it in the same block holding an instruction `birthQuietAt` admits, is `BirthPaired`. -/
theorem birthQuiet_paired (b : CertBody) (k i m : Int)
    (hb : birthOf b i = BIRTH_SKIP_ZCT)
    (h0 : 0 ≤ m) (hm : m < BIRTH_WINDOW) (hc : countsAt b k (m + 1) (instResult b i) = true)
    (hq : ∀ q, 0 ≤ q → q < m → sameBlockAt b k (q + 1) = true ∧
      birthQuietAt b (orderAt b (k + (q + 1))) = true) : BirthPaired b k i := by
  refine .inr ⟨hb, m, h0, hm, hc, fun q hq0 hqm => ?_⟩
  obtain ⟨h1, h2⟩ := hq q hq0 hqm
  simp [quietAt, h1, h2]

/-! ## Bridge: the certified DRC patterns run safely on the ledger (F7)

`obj : Int → Nat` names the object each MIR value refers to at run time (trusted: values that are
not heap references map to an object nobody links). `posEvents` is the ledger event of the
instruction at a layout position; stores and allocations contribute their slot writes. -/

/-- The counting event of the instruction at layout position `k`. -/
def posEvents (b : CertBody) (obj : Int → Nat) (k : Int) : List Ev :=
  if opOf (instWord b (orderAt b k)) = OP_RC_INC then [.inc (obj (instA b (orderAt b k)))]
  else if opOf (instWord b (orderAt b k)) = OP_RC_DEC then [.dec (obj (instA b (orderAt b k)))]
  else []

theorem posEvents_inc {b : CertBody} {obj : Int → Nat} {k m v : Int} (h : incAt b k m v = true) :
    posEvents b obj (k + m) = [.inc (obj v)] := by
  simp only [incAt, Bool.and_eq_true, beq_iff_eq] at h
  obtain ⟨⟨_, hop⟩, ha⟩ := h
  simp [posEvents, hop, ha]

theorem posEvents_dec {b : CertBody} {obj : Int → Nat} {k m v : Int} (h : decAt b k m v = true) :
    posEvents b obj (k + m) = [.dec (obj v)] := by
  simp only [decAt, Bool.and_eq_true, beq_iff_eq] at h
  obtain ⟨⟨_, hop⟩, ha⟩ := h
  simp [posEvents, hop, ha, OP_RC_INC, OP_RC_DEC]

/-- The slot writes of the store at position `k` (instruction `i`): it links the stored value and,
unless it is `env.set` into a fresh closure's empty slot, unlinks the old content — the value the
read two positions before returned from the same slot. -/
def storeEvents (b : CertBody) (obj : Int → Nat) (k i : Int) : List Ev :=
  if opOf (instWord b i) = OP_ENV_SET then [.link (obj (storedValue b i))]
  else [.link (obj (storedValue b i)), .unlink (obj (instResult b (orderAt b (k - 2))))]

/-- Positions `k - 1 .. k + 1` around a store (`k + 1` only when there is an old value to release). -/
def barrierWindow (b : CertBody) (obj : Int → Nat) (k i : Int) : List Ev :=
  posEvents b obj (k + -1) ++ storeEvents b obj k i ++
    (if opOf (instWord b i) = OP_ENV_SET then [] else posEvents b obj (k + 1))

/-- F7: a certified bare `Value` store keeps every count covering its slots at every event of its
window. -/
theorem storeBarriered_safeRun (b : CertBody) (obj : Int → Nat) (k i : Int) (c r : Nat → Int)
    (h : StoreBarriered b k i) (hrt : hasBits (instWord b i) F_RT_COUNTS = false)
    (hv : valueRep b (storedValue b i) = REP_VALUE) (hc : Covers c r) : SafeRun c r (barrierWindow b obj k i) := by
  unfold StoreBarriered at h
  rcases h with h | h | ⟨hinc, h⟩
  · rw [hrt] at h; exact absurd h (by decide)
  · exact absurd hv h
  unfold barrierWindow storeEvents
  rw [posEvents_inc hinc]
  by_cases henv : opOf (instWord b i) = OP_ENV_SET
  · simp only [henv, ↓reduceIte, List.append_nil, List.cons_append, List.nil_append, SafeRun, step, Covers]
    refine ⟨?_, ?_, trivial⟩ <;> intro x <;> have := hc x <;> (repeat split) <;> omega
  · rcases h with h | ⟨_, _, _, _, hd⟩
    · exact absurd h henv
    · simp only [henv, ↓reduceIte, posEvents_dec hd, List.cons_append, List.nil_append]
      exact barrier_conserves c r _ _ hc

private theorem flatMap_congr' {α β : Type} {l : List α} {f g : α → List β} (h : ∀ x ∈ l, f x = g x) :
    l.flatMap f = l.flatMap g := by
  induction l with
  | nil => rfl
  | cons a as ih =>
    simp only [List.flatMap_cons]
    rw [h a (by simp), ih (fun x hx => h x (by simp [hx]))]

/-- The objects an allocation's initial `Value` writes link. -/
def initValues (b : CertBody) (obj : Int → Nat) (i : Int) : List Nat :=
  (List.range (initArity b i).toNat).flatMap fun (j : Nat) =>
    if valueRep b (initOperand b i j) = REP_VALUE then [obj (initOperand b i j)] else []

/-- The events of the positions the certificate pairs with those writes. -/
def initRun (b : CertBody) (obj : Int → Nat) (k i : Int) : List Ev :=
  (List.range (initArity b i).toNat).flatMap fun (j : Nat) =>
    if valueRep b (initOperand b i j) = REP_VALUE then posEvents b obj (k + initOffset b i j) else []

/-- F7: the positions paired with an allocation's initial writes count exactly the written objects, so
after the allocation (its links) and that run every count covers its slots again. -/
theorem initCounted_covers (b : CertBody) (obj : Int → Nat) (k i : Int) (c r : Nat → Int)
    (h : InitCounted b k i) (hc : Covers c r) :
    initRun b obj k i = (initValues b obj i).map .inc ∧
      CoversAfter c r ((initValues b obj i).map .link ++ initRun b obj k i) := by
  have e : initRun b obj k i = (initValues b obj i).map .inc := by
    unfold initRun initValues
    rw [List.map_flatMap]
    apply flatMap_congr'
    intro j hj
    have hj' := List.mem_range.mp hj
    by_cases hvr : valueRep b (initOperand b i j) = REP_VALUE
    · simp only [hvr, ↓reduceIte, List.map_cons, List.map_nil]
      rcases h j (by omega) (by omega) with hne | hinc
      · exact absurd hvr hne
      · exact posEvents_inc hinc
    · simp [hvr]
  exact ⟨e, by rw [e]; exact links_then_incs_cover c r _ _ hc (fun _ => Nat.le_refl _)⟩

/-- The `m + 1` positions right after an allocation. -/
def birthRun (b : CertBody) (obj : Int → Nat) (k : Int) (m : Nat) : List Ev :=
  (List.range (m + 1)).flatMap fun (q : Nat) => posEvents b obj (k + ((q : Int) + 1))

/-- The objects the `rc.inc` among those positions count. -/
def birthCounted (b : CertBody) (obj : Int → Nat) (k : Int) (m : Nat) : List Nat :=
  (List.range (m + 1)).flatMap fun (q : Nat) =>
    if opOf (instWord b (orderAt b (k + ((q : Int) + 1)))) = OP_RC_INC then
      [obj (instA b (orderAt b (k + ((q : Int) + 1))))]
    else []

/-- Use the precise witness chosen by the execution model. -/
theorem pair_covers (b : CertBody) (obj : Int → Nat) (k i : Int) (c r : Nat → Int)
    (hbox : ∀ u, defOp b u = OP_REP_BOX → obj u = obj (instA b (valueDef b u)))
    {m : Nat} (pair : (m : Int) < BIRTH_WINDOW ∧ countsAt b k (m + 1) (instResult b i) = true ∧
      ∀ q, 0 ≤ q → q < (m : Int) → quietAt b k (q + 1) = true) (hc : Covers c r) :
    birthRun b obj k m = (birthCounted b obj k m).map .inc ∧
    CoversAfter c r ([obj (instResult b i)].map .link ++ birthRun b obj k m) := by
  obtain ⟨_, hcnt, hall⟩ := pair
  simp only [countsAt, sameObject, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at hcnt
  obtain ⟨⟨_, hinc⟩, hsame⟩ := hcnt
  have e : birthRun b obj k m = (birthCounted b obj k m).map .inc := by
    unfold birthRun birthCounted
    rw [List.map_flatMap]
    apply flatMap_congr'
    intro q hq
    have hq' := List.mem_range.mp hq
    have hnd : opOf (instWord b (orderAt b (k + ((q : Int) + 1)))) ≠ OP_RC_DEC := by
      by_cases hlt : (q : Int) < m
      · have := hall q (by omega) hlt
        simp only [quietAt, birthQuietAt, birthQuietOp, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at this
        intro hd
        rw [hd] at this
        simp [OP_RC_DEC, OP_RC_INC, OP_REP_BOX, OP_CLOSURE_MAKE, OP_OBJ_NEW, OP_BOX_NEW, OP_CLASS_NEW, OP_ARR_NEW,
          OP_GLOBAL_GET, OP_BOX_GET, OP_CORO_LOAD, OP_FIELD_GET] at this
      · have hqm : (q : Int) = m := by omega
        rw [hqm, hinc]
        simp [OP_RC_DEC, OP_RC_INC]
    unfold posEvents
    by_cases hi : opOf (instWord b (orderAt b (k + ((q : Int) + 1)))) = OP_RC_INC
    · simp [hi]
    · simp [hi, hnd]
  refine ⟨e, ?_⟩
  rw [e]
  apply links_then_incs_cover c r _ _ hc
  intro x
  by_cases hx : obj (instResult b i) = x
  · subst hx
    have hobj : obj (instA b (orderAt b (k + (m + 1)))) = obj (instResult b i) := by
      rcases hsame with hs | ⟨hd, hs⟩
      · rw [hs]
      · rw [hbox _ hd, hs]
    have hmem : obj (instResult b i) ∈ birthCounted b obj k m := by
      unfold birthCounted
      refine List.mem_flatMap.mpr ⟨m, List.mem_range.mpr (by omega), ?_⟩
      rw [hinc]
      simp [hobj]
    have := List.count_pos_iff.mpr hmem
    simp only [List.count_cons, List.count_nil, beq_self_eq_true, ↓reduceIte]
    omega
  · simp [hx]

/-- F7: a `Birth` 1 allocation hands out one reference to the new object; the window the
certificate pairs with it releases nothing (its counting events are all `rc.inc`, quiet positions
throw nowhere) and counts that object (directly or through its `rep.box`, which `obj` must map to the
same object), so after the allocation and the window every count covers its slots again. -/
theorem birthPaired_covers (b : CertBody) (obj : Int → Nat) (k i : Int) (c r : Nat → Int)
    (hbox : ∀ u, defOp b u = OP_REP_BOX → obj u = obj (instA b (valueDef b u)))
    (h : BirthPaired b k i) (hb : birthOf b i = BIRTH_SKIP_ZCT)
    (hc : Covers c r) :
    ∃ m : Nat, (m : Int) < BIRTH_WINDOW ∧
      birthRun b obj k m = (birthCounted b obj k m).map .inc ∧
      CoversAfter c r ([obj (instResult b i)].map .link ++ birthRun b obj k m) := by
  unfold BirthPaired at h
  rcases h with h | ⟨_, m, h0, hm, hcnt, hall⟩
  · simp only [BIRTH_SKIP_ZCT, BIRTH_REGISTER_ZCT] at hb h; omega
  have hmn : ((m.toNat : Nat) : Int) = m := Int.toNat_of_nonneg h0
  refine ⟨m.toNat, by omega, pair_covers b obj k i c r hbox ?_ hc⟩
  rw [hmn]
  exact ⟨hm, hcnt, hall⟩

end LithFormal.EngineMirCert
