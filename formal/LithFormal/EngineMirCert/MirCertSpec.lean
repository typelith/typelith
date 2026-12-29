import LithFormal.EmitTs

/-! Engine-MirCerta: `MIRᵢ` as `mir/ir/body.ts` stores it, and what the
certificate checker promises about it.

`CertBody` is the four flat `Int32Array` tables of a `MirBody` (`insts`, `values`, `blocks`,
`extra`) plus the layout projection the checker walks: the live instructions in layout
order with their block, the live blocks, and the function's parameters. Every decoder
below is a (private) `ts_def`, so the generated checker reads the tables exactly as stated here.

The safety statements (`UnboxSafe`, `ReturnGuarded`, `CalleeProven`, …) are written over these
decoders; `MirCertChecker.lean` proves the checker implies them and bridges the DRC patterns
(`StoreBarriered`, `InitCounted`, `BirthPaired`) to the ledger at the end of this file.

What stays trusted (not proved here):
* the layout projection `order / orderBlock / liveBlocks / params` (host `body.projectLayout`);
* the host oracles: `top` (unconstrained result types), `retSub` (Engine-Types's `isSubtypeOf` of a
  closure's declared return), `callableType` (a program type is a function type), `repFits`
  (a representation is the natural one of a program type);
* the run-time meaning of the operations the ledger reads: `convert.* / rep.*` preserve object
  identity, an `rc.inc` run has no observable point, a read of a slot returns its content until
  the next write to the same slot (same operand), `env.set` fills an empty slot of a fresh closure,
  and a `Birth` 1 allocation hands out one reference the count must cover. -/

namespace LithFormal.EngineMirCert
open LithFormal.EmitTs

set_option lith.tsFile "mir/verification/mir-cert-verify.gen.ts"

abbrev Words := List Int
ts_type Words => "Int32Array" from ""

/-- A function body at the end of M4 (`mir/verification/verify.ts` `certBody` builds it). -/
structure CertBody where
  /-- 4 words per row: word 0 (op | subop << 8 | flags), result, slot a, slot b. -/
  insts : Words
  /-- 4 words per value: kind | rep << 8, type, defining row, aux. -/
  values : Words
  /-- 6 words per block: terminator, params (extra start), unwind block, value, edges. -/
  blocks : Words
  extra : Words
  /-- The live instruction rows in layout order, blocks concatenated. -/
  order : Words
  /-- The block of each `order` position. -/
  orderBlock : Words
  /-- The live blocks in layout order. -/
  liveBlocks : Words
  /-- The function's parameter values (the environment included). -/
  params : Words
  /-- One row per value operand of a live instruction, terminator or outgoing edge (the three
  `use*` tables run in parallel): the using row, -1 for a terminator operand or edge argument; -/
  useInsts : Words
  /-- the operand's ordinal among its instruction's value operands (`forEachSlot` order, the
  numbering of `OpInfo.stores`), 0 for a terminator operand or edge argument; -/
  useSlots : Words
  /-- and the value used. -/
  useValues : Words
  /-- Per projected use (parallel to `useValues`, `m2-escape.ts`): when the use is argument
  `k = useSlot` of a direct `call`, the callee's summary for its parameter `k` — bit `ARG_NO_ESCAPE`
  is `argEscape[k] = false`, bit `ARG_NO_REF_WRITE` is `noRefWrite[k] = true`; 0 for every other
  use. Absent: no summary, so no stack object may be passed to a call (today's certificate). -/
  useSummary : Option Words
  /-- Per parameter (parallel to `params`): this function's own summary bits, the claims its
  callers' `useSummary` rows copy. The certificate checks them against the body (`paramUseOk`). -/
  paramSummary : Option Words
  /-- Target ABI from the same manifest as M5. Without it assume i32 may allocate. -/
  pointerWidth : Option Int

ts_interface CertBody

/-! ## Encodings shared with `mir/ir/ops.ts` (tsc checks every value through `LeanConstants`) -/

ts_const OP_CALL : Int := 29 from "mir/ir/ops.ts"
ts_const OP_CALL_CLOSURE : Int := 7 from "mir/ir/ops.ts"
ts_const OP_CONVERT_CHECK : Int := 8 from "mir/ir/ops.ts"
ts_const OP_CONST_STR : Int := 11 from "mir/ir/ops.ts"
ts_const OP_GLOBAL_GET : Int := 15 from "mir/ir/ops.ts"
ts_const OP_GLOBAL_SET : Int := 16 from "mir/ir/ops.ts"
ts_const OP_STR_CONCAT : Int := 20 from "mir/ir/ops.ts"
ts_const OP_STR_JOIN : Int := 21 from "mir/ir/ops.ts"
ts_const OP_CONVERT_WIDEN : Int := 25 from "mir/ir/ops.ts"
ts_const OP_CLASS_NEW : Int := 27 from "mir/ir/ops.ts"
ts_const OP_ARR_NEW : Int := 28 from "mir/ir/ops.ts"
ts_const OP_FIELD_GET : Int := 40 from "mir/ir/ops.ts"
ts_const OP_FIELD_SET : Int := 41 from "mir/ir/ops.ts"
ts_const OP_REP_BOX : Int := 45 from "mir/ir/ops.ts"
ts_const OP_REP_UNBOX : Int := 46 from "mir/ir/ops.ts"
ts_const OP_RC_INC : Int := 47 from "mir/ir/ops.ts"
ts_const OP_RC_DEC : Int := 48 from "mir/ir/ops.ts"
ts_const OP_CLOSURE_MAKE : Int := 49 from "mir/ir/ops.ts"
ts_const OP_CLOSURE_STATIC : Int := 50 from "mir/ir/ops.ts"
ts_const OP_BOX_NEW : Int := 52 from "mir/ir/ops.ts"
ts_const OP_BOX_GET : Int := 53 from "mir/ir/ops.ts"
ts_const OP_BOX_SET : Int := 54 from "mir/ir/ops.ts"
ts_const OP_OBJ_NEW : Int := 55 from "mir/ir/ops.ts"
ts_const OP_SET_TABLE : Int := 69 from "mir/ir/ops.ts"
ts_const OP_ARR_SET : Int := 70 from "mir/ir/ops.ts"
ts_const OP_ENV_SET : Int := 71 from "mir/ir/ops.ts"
ts_const OP_CORO_LOAD : Int := 74 from "mir/ir/ops.ts"
ts_const OP_CORO_SAVE : Int := 75 from "mir/ir/ops.ts"
ts_const OP_ALLOC_STACK : Int := 78 from "mir/ir/ops.ts"

ts_const OP_ARR_GET : Int := 42 from "mir/ir/ops.ts"
ts_const OP_BOOL_NOT : Int := 24 from "mir/ir/ops.ts"
ts_const OP_CONST_BOOL : Int := 12 from "mir/ir/ops.ts"
ts_const OP_CONST_I32 : Int := 61 from "mir/ir/ops.ts"
ts_const OP_CONST_NULL : Int := 13 from "mir/ir/ops.ts"
ts_const OP_CONST_UNDEF : Int := 14 from "mir/ir/ops.ts"
ts_const OP_CONVERT_COERCE : Int := 26 from "mir/ir/ops.ts"
ts_const OP_ENV_GET : Int := 51 from "mir/ir/ops.ts"
ts_const OP_GET_TABLE : Int := 68 from "mir/ir/ops.ts"
ts_const OP_HAS_TABLE : Int := 67 from "mir/ir/ops.ts"
ts_const OP_INSTANCEOF : Int := 57 from "mir/ir/ops.ts"
ts_const OP_INSTANCEOF_VALUE : Int := 76 from "mir/ir/ops.ts"
ts_const OP_NULLISH_TEST : Int := 31 from "mir/ir/ops.ts"
ts_const OP_NUM_CMP : Int := 19 from "mir/ir/ops.ts"
ts_const OP_NUM_IS_I32 : Int := 62 from "mir/ir/ops.ts"
ts_const OP_NUM_TO_I32 : Int := 63 from "mir/ir/ops.ts"
ts_const OP_SEND_TABLE : Int := 44 from "mir/ir/ops.ts"
ts_const OP_STRICT_EQ : Int := 22 from "mir/ir/ops.ts"
ts_const OP_STR_CMP : Int := 58 from "mir/ir/ops.ts"
ts_const OP_TRUTHY : Int := 23 from "mir/ir/ops.ts"
ts_const OP_TYPEOF : Int := 56 from "mir/ir/ops.ts"

ts_const VK_INST : Int := 1 from "mir/ir/ops.ts"
ts_const VK_PARAM : Int := 2 from "mir/ir/ops.ts"

ts_const REP_NONE : Int := 0 from "mir/ir/ops.ts"
ts_const REP_VOID : Int := 1 from "mir/ir/ops.ts"
ts_const REP_BOOL : Int := 2 from "mir/ir/ops.ts"
ts_const REP_I32 : Int := 3 from "mir/ir/ops.ts"
ts_const REP_F64 : Int := 4 from "mir/ir/ops.ts"
ts_const REP_I64 : Int := 5 from "mir/ir/ops.ts"
ts_const REP_F32 : Int := 6 from "mir/ir/ops.ts"
ts_const REP_REF : Int := 8 from "mir/ir/ops.ts"
ts_const REP_VALUE : Int := 9 from "mir/ir/ops.ts"
ts_const REP_U32 : Int := 11 from "mir/ir/ops.ts"

ts_const F_CHECKED : Int := 65536 from "mir/ir/ops.ts"
-- `F_PROVEN` on `rep.unbox`: the unbox is proven (its `PROOF_*` evidence is the sub-op).
-- `F_CALLEE_PROVEN` on `call.closure`: the callee is proven to be a closure object, so M5 loads
-- `OFF_CLOSURE_CODE` directly (`calleeProvenOk`); it says nothing about the return, which the
-- certificate re-derives through `retSub`. Both share bit 0x20000 in `mir/ir/ops.ts`.
ts_const F_PROVEN : Int := 131072 from "mir/ir/ops.ts"
ts_const F_CALLEE_PROVEN : Int := 131072 from "mir/ir/ops.ts"
ts_const F_RT_COUNTS : Int := 262144 from "mir/ir/ops.ts"

ts_const MTY_INT : Int := -9 from "mir/ir/ops.ts"
ts_const MTY_UNKNOWN : Int := -4 from "mir/ir/ops.ts"
ts_const MTY_VOID : Int := -5 from "mir/ir/ops.ts"

ts_const BIRTH_REGISTER_ZCT : Int := 0 from "emit/ir/m5-abi.gen.ts"
ts_const BIRTH_SKIP_ZCT : Int := 1 from "emit/ir/m5-abi.gen.ts"

/-! Proof sources of an `F_PROVEN` `rep.unbox`, in its sub-op. P4 (narrow
storage) is checked against a trusted oracle (`fieldEvidence`); P5 (closed world) has no checkable
encoding and is rejected; P6 (dispatch) is the emitter's method adapters, never a MIR unbox. -/
ts_const PROOF_ALLOC : Int := 1 from "mir/ir/ops.ts"
ts_const PROOF_PARAM : Int := 2 from "mir/ir/ops.ts"
ts_const PROOF_PATH : Int := 3 from "mir/ir/ops.ts"

/-! P4 (narrow storage) rests on a program-wide fact: every write of the field
is checked against its declared type and no read precedes the constructor's write. `mir/verification/verify.ts`
passes it in as the trusted oracle `narrow cls name rep target` (produced by `mir/ir/program-view.ts`,
like `top`): a `field.get` of field `name` of class `cls` holds a value whose unboxing to `rep`
(and, for `REP_REF`, to the class `target`, -1 for none) cannot fail. -/
ts_const PROOF_FIELD : Int := 4 from "mir/ir/ops.ts"

/-! ## Decoders (`mir/ir/body.ts`: INST_W = 4, VALUE_W = 4, BLOCK_W = 6) -/

/-- The operation code: bits 0–7 of word 0. -/
private ts_def opOf (w : Int) : Int := w % 256

/-- The sub-op: bits 8–15 of word 0. -/
private ts_def subopOf (w : Int) : Int := (w >>> 8) % 256

private ts_def instWord (b : CertBody) (i : Int) : Int := wordAt b.insts (4 * i) 0
private ts_def instResult (b : CertBody) (i : Int) : Int := wordAt b.insts (4 * i + 1) (-1)
private ts_def instA (b : CertBody) (i : Int) : Int := wordAt b.insts (4 * i + 2) (-1)
private ts_def instB (b : CertBody) (i : Int) : Int := wordAt b.insts (4 * i + 3) (-1)
private ts_def extraAt (b : CertBody) (p : Int) : Int := wordAt b.extra p (-1)

private ts_def valueKind (b : CertBody) (v : Int) : Int := wordAt b.values (4 * v) 0 % 256
private ts_def valueRep (b : CertBody) (v : Int) : Int := (wordAt b.values (4 * v) 0 >>> 8) % 256
private ts_def valueTypeOf (b : CertBody) (v : Int) : Int := wordAt b.values (4 * v + 1) 0
private ts_def valueDef (b : CertBody) (v : Int) : Int := wordAt b.values (4 * v + 2) (-1)

/-- The operation that defines `v`, or -1 for a parameter, block parameter or bad id. -/
private ts_def defOp (b : CertBody) (v : Int) : Int :=
  if valueKind b v == VK_INST then opOf (instWord b (valueDef b v)) else -1

private ts_def unwindOf (b : CertBody) (blk : Int) : Int := wordAt b.blocks (6 * blk + 2) (-1)

/-- Number of block parameters (`extra[start]`, none when the start is -1). -/
private ts_def blockParamCount (b : CertBody) (blk : Int) : Int :=
  let start := wordAt b.blocks (6 * blk + 1) (-1)
  if start < 0 then 0 else extraAt b start

private ts_def blockParam (b : CertBody) (blk j : Int) : Int :=
  extraAt b (wordAt b.blocks (6 * blk + 1) (-1) + 1 + j)

private ts_def orderAt (b : CertBody) (k : Int) : Int := wordAt b.order k (-1)

/-- Position `k + m` holds an instruction of the same block as position `k`. -/
private ts_def sameBlockAt (b : CertBody) (k m : Int) : Bool :=
  0 ≤ k + m && wordAt b.orderBlock (k + m) (-1) == wordAt b.orderBlock k (-1)

/-- Position `k + m` (same block) is `rc.inc` / `rc.dec` of `v`. -/
private ts_def incAt (b : CertBody) (k m v : Int) : Bool :=
  sameBlockAt b k m && opOf (instWord b (orderAt b (k + m))) == OP_RC_INC && instA b (orderAt b (k + m)) == v

private ts_def decAt (b : CertBody) (k m v : Int) : Bool :=
  sameBlockAt b k m && opOf (instWord b (orderAt b (k + m))) == OP_RC_DEC && instA b (orderAt b (k + m)) == v

/-- The value list of `closure.make` / `obj.new` / `arr.new` (`extra[b] = birth | shape`, then
the count and the values). -/
private ts_def listCount (b : CertBody) (i : Int) : Int := extraAt b (instB b i + 1)
private ts_def listOperand (b : CertBody) (i j : Int) : Int := extraAt b (instB b i + 2 + j)

-- Shape pins (values are pinned by evaluation, not by theorems restating a definition).
#guard opOf (OP_CALL_CLOSURE + 256 * 3 + F_CALLEE_PROVEN) == OP_CALL_CLOSURE
#guard subopOf (OP_REP_UNBOX + 256 * PROOF_PATH + F_PROVEN) == PROOF_PATH
#guard hasBits (OP_REP_UNBOX + F_PROVEN) F_PROVEN && !hasBits (OP_REP_UNBOX + F_CHECKED) F_PROVEN

/-! ## Rule kernels (each one is a `ts_def` the checker calls) -/

/-- A value has a machine representation (not `REP_NONE` / `REP_VOID`). -/
ts_def hasRep (b : CertBody) (v : Int) : Bool :=
  let r := valueRep b v
  r != REP_NONE && r != REP_VOID

/-- Fixed `REP_REF` producers (P1: the value is a fresh allocation or a literal string). -/
private ts_def allocOp (op : Int) : Bool :=
  op == OP_CLASS_NEW || op == OP_ARR_NEW || op == OP_CLOSURE_MAKE || op == OP_CLOSURE_STATIC ||
    op == OP_OBJ_NEW || op == OP_BOX_NEW || op == OP_CONST_STR || op == OP_STR_CONCAT || op == OP_STR_JOIN

/-- Fixed M5 result widths. REP_NONE leaves the choice to the signature, slot
or type. M4 and the structural verifier share this table with the certificate. -/
ts_def fixedResultRep (op : Int) : Int :=
  if allocOp op || op == OP_ALLOC_STACK || op == OP_CONVERT_COERCE || op == OP_TYPEOF then REP_REF
  else if op == OP_CONST_BOOL || op == OP_NUM_CMP || op == OP_STRICT_EQ || op == OP_TRUTHY ||
    op == OP_BOOL_NOT || op == OP_NULLISH_TEST || op == OP_INSTANCEOF || op == OP_INSTANCEOF_VALUE ||
    op == OP_STR_CMP || op == OP_NUM_IS_I32 || op == OP_HAS_TABLE then REP_BOOL
  else if op == OP_CONST_I32 || op == OP_NUM_TO_I32 then REP_I32
  else if op == OP_CONST_NULL || op == OP_CONST_UNDEF || op == OP_ARR_GET || op == OP_SEND_TABLE ||
    op == OP_GET_TABLE || op == OP_CALL_CLOSURE || op == OP_ENV_GET || op == OP_CORO_LOAD ||
    op == OP_REP_BOX then REP_VALUE
  else REP_NONE

/-- Proof sources must own the value they purport to define. Do not
change the raw decoder used in the independent stack and ledger rules. -/
private ts_def sourceOp (b : CertBody) (v : Int) : Int :=
  if instResult b (valueDef b v) == v then defOp b v else -1

/-- M5 checks the result type, so slot b alone cannot establish a check.
A boxed result retains the checked word for P3. -/
private ts_def checkedAt (b : CertBody) (v : Int) : Bool :=
  sourceOp b v == OP_CONVERT_CHECK && instB b (valueDef b v) == valueTypeOf b v

private ts_def refParam (b : CertBody) (v : Int) : Bool :=
  valueKind b v == VK_PARAM && valueRep b v == REP_REF && 0 ≤ valueDef b v &&
    wordAt b.params (valueDef b v) (-1) == v

/-- The evidence `kind` of an `F_PROVEN` unbox of `v` into the result `r`, including that the
result's representation and type are the ones the evidence proves. P1 / P2: `v` boxes a fresh
allocation / a `REP_REF` parameter `s`, and `r` has `s`'s representation and type. P3: `v` is a
`convert.check` of type `T` (slot b), `r` has type `T` and a representation `repFits` gives `T`.
P4 uses fieldEvidence separately. P5 and P6 have no local proof encoding. -/
private ts_def proofEvidence (b : CertBody) (repFits : Int → Int → Bool) (kind v r : Int) : Bool :=
  let d := valueDef b v
  let s := instA b d
  if kind == PROOF_ALLOC then
    sourceOp b v == OP_REP_BOX && valueRep b r == valueRep b s && valueTypeOf b r == valueTypeOf b s &&
      allocOp (sourceOp b s) && valueRep b s == REP_REF && repFits (valueTypeOf b s) REP_REF &&
      valueTypeOf b v == valueTypeOf b s
  else if kind == PROOF_PARAM then
    sourceOp b v == OP_REP_BOX && valueRep b r == valueRep b s && valueTypeOf b r == valueTypeOf b s &&
      refParam b s && repFits (valueTypeOf b s) REP_REF && valueTypeOf b v == valueTypeOf b s
  else if kind == PROOF_PATH then
    -- MTY_INT is a number when boxed. Its register width does not
    -- justify M5's unchecked REP_I64 load from a boxed integer object.
    checkedAt b v && instB b d != MTY_INT && valueTypeOf b r == instB b d && repFits (instB b d) (valueRep b r)
  else false

/-- P4: the unbox at row `i` is marked `PROOF_FIELD`, its operand is a `field.get`, and the oracle
vouches for that field at the unbox's representation and class (`field.get`'s `extra[b]` = class,
`extra[b + 1]` = name; `rep.unbox`'s slot b = target class). -/
private ts_def fieldEvidence (b : CertBody) (narrow : Int → Int → Int → Int → Bool) (i : Int) : Bool :=
  let src := instA b i
  let get := valueDef b src
  subopOf (instWord b i) == PROOF_FIELD && sourceOp b src == OP_FIELD_GET &&
    valueTypeOf b src == valueTypeOf b (instResult b i) &&
    narrow (extraAt b (instB b get)) (extraAt b (instB b get + 1)) (valueRep b (instResult b i)) (instB b i)

/-- The narrow representations an unbox may produce. -/
private ts_def unboxTarget (r : Int) : Bool :=
  r == REP_REF || r == REP_F64 || r == REP_BOOL || r == REP_I32 || r == REP_U32 || r == REP_I64 || r == REP_F32

/-- Representations whose values may be heap references (the operands `rc.*` may count). -/
private ts_def countedRep (r : Int) : Bool := r == REP_VALUE || r == REP_REF

/-- Result types with no return contract: internal raw (`0`, `MTY_UNKNOWN`) and `void`. -/
ts_def rawType (t : Int) : Bool := t == 0 || t == MTY_UNKNOWN || t == MTY_VOID

/-- One conversion step back (`convert.*`, `rep.*`), or -1. -/
private ts_def throughConversion (b : CertBody) (v : Int) : Int :=
  let op := sourceOp b v
  if op == OP_CONVERT_CHECK || op == OP_CONVERT_WIDEN || op == OP_REP_UNBOX || op == OP_REP_BOX then
    instA b (valueDef b v)
  else -1

private ts_def closureDef (b : CertBody) (v : Int) : Bool :=
  sourceOp b v == OP_CLOSURE_MAKE || sourceOp b v == OP_CLOSURE_STATIC

/-- The function slot (slot a) of the `closure.make` / `closure.static` the callee is within three
conversion steps, or -1. -/
private ts_def knownCalleeDef (b : CertBody) (v : Int) : Int :=
  let v1 := throughConversion b v
  let v2 := throughConversion b v1
  let v3 := throughConversion b v2
  if closureDef b v then instA b (valueDef b v)
  else if closureDef b v1 then instA b (valueDef b v1)
  else if closureDef b v2 then instA b (valueDef b v2)
  else if closureDef b v3 then instA b (valueDef b v3)
  else -1

/-- `v` is a closure object: an allocation of one, or a value the program type says is a function
that was checked at run time (`convert.check`) or arrives in a `REP_REF` parameter. -/
private ts_def callableAt (b : CertBody) (callableType : Int → Bool) (v : Int) : Bool :=
  valueRep b v == REP_REF && (closureDef b v || (checkedAt b v && callableType (valueTypeOf b v)) ||
    (refParam b v && callableType (valueTypeOf b v)))

/-- The allocations with a `Birth` operand (`mir/ir/ops.ts` `isAllocOp`). -/
ts_def birthAllocOp (op : Int) : Bool :=
  op == OP_CLASS_NEW || op == OP_ARR_NEW || op == OP_CLOSURE_MAKE || op == OP_BOX_NEW || op == OP_OBJ_NEW

ts_def birthOf (b : CertBody) (i : Int) : Int :=
  let op := opOf (instWord b i)
  if op == OP_CLASS_NEW || op == OP_BOX_NEW then instB b i
  else if op == OP_OBJ_NEW then instA b i
  else extraAt b (instB b i)

/-- Value operands among the first `j` list operands. -/
private ts_def valueOperandsBefore (b : CertBody) (i j : Int) : Int :=
  countBelow j (fun q => valueRep b (listOperand b i q) == REP_VALUE)

/-- What may sit between a `Birth = 1` allocation and its paired `rc.inc`: counts, pure boxing, fresh allocations with their initialising writes,
and slot reads. `mir/ir/ops.ts` gives none of them `EFF_CALL`, `EFF_THROWS` or `EFF_OBSERVE`
(`birthEffectsOk` checks the table), so control cannot leave the block before the object is
counted. An allocation is a GC checkpoint; a failed one is terminal (M5 `allocChecked`). -/
private ts_def birthQuietOp (op : Int) : Bool :=
  op == OP_RC_INC || op == OP_REP_BOX || op == OP_CLOSURE_MAKE || op == OP_OBJ_NEW || op == OP_BOX_NEW ||
    op == OP_CLASS_NEW || op == OP_ARR_NEW ||
    op == OP_GLOBAL_GET || op == OP_BOX_GET || op == OP_CORO_LOAD || op == OP_FIELD_GET

/-- Only the wide ABI guarantees that every i32 / u32 fits without a heap box. -/
private ts_def pureBox (b : CertBody) (i : Int) : Bool :=
  let rep := valueRep b (instA b i)
  rep == REP_REF || rep == REP_BOOL || rep == REP_F32 || rep == REP_F64 ||
    ((rep == REP_I32 || rep == REP_U32) && match b.pointerWidth with
      | some width => width == 64
      | none => false)

/-- The instruction at row `i` may sit in a Birth window. A `field.get` only in the proven
writable tier (sub-op 2): the checked tier runs guardObjectWrite, which can throw, and the
runtime tier calls. One predicate for the certificate and the upgrade rule (m4-peephole-drc). -/
ts_def birthQuietAt (b : CertBody) (i : Int) : Bool :=
  let op := opOf (instWord b i)
  birthQuietOp op && (op != OP_FIELD_GET || subopOf (instWord b i) == 2) &&
    (op != OP_REP_BOX || pureBox b i)

/-- How far past the allocation its paired `rc.inc` may be (the upgrade rule's window). -/
ts_def BIRTH_WINDOW : Int := 16

/-- `u` is `v` itself or the `rep.box` of `v`: one object in its two representations. -/
private ts_def sameObject (b : CertBody) (v u : Int) : Bool :=
  u == v || (defOp b u == OP_REP_BOX && instA b (valueDef b u) == v)

/-- Position `k + m` (same block) is an `rc.inc` of `v`, in either representation. -/
private ts_def countsAt (b : CertBody) (k m v : Int) : Bool :=
  sameBlockAt b k m && opOf (instWord b (orderAt b (k + m))) == OP_RC_INC &&
    sameObject b v (instA b (orderAt b (k + m)))

/-- Position `k + m` (same block) holds an instruction `birthQuietAt` admits. -/
private ts_def quietAt (b : CertBody) (k m : Int) : Bool :=
  sameBlockAt b k m && birthQuietAt b (orderAt b (k + m))

/-- Within `n` positions after `k`, an `rc.inc` counts `v` and every position before it is quiet. -/
private ts_def birthPairWithin (b : CertBody) (k n v : Int) : Bool :=
  anyBelow n (fun m => countsAt b k (m + 1) v && allBelow m (fun q => quietAt b k (q + 1)))

/-- The stored operand of `global.set` / `box.set` (slot b) and `coro.save` / `env.set` (extra[b + 1]). -/
private ts_def storedValue (b : CertBody) (i : Int) : Int :=
  let op := opOf (instWord b i)
  if op == OP_GLOBAL_SET || op == OP_BOX_SET then instB b i else extraAt b (instB b i + 1)

/-- The read of the slot a store overwrites. -/
private ts_def oldRead (op : Int) : Int :=
  if op == OP_GLOBAL_SET then OP_GLOBAL_GET else if op == OP_BOX_SET then OP_BOX_GET else OP_CORO_LOAD

private ts_def barrierStore (op : Int) : Bool :=
  op == OP_GLOBAL_SET || op == OP_BOX_SET || op == OP_CORO_SAVE || op == OP_ENV_SET

private ts_def countingStore (op : Int) : Bool :=
  op == OP_ARR_SET || op == OP_SET_TABLE || op == OP_FIELD_SET

/-! ### Stack objects (`alloc.stack`, instances-passes.md §2 item 9) -/

private ts_def wordAtOpt (t : Option Words) (k d : Int) : Int :=
  match t with
  | some a => wordAt a k d
  | none => d

private ts_def useInst (b : CertBody) (u : Int) : Int := wordAt b.useInsts u (-1)
private ts_def useSlot (b : CertBody) (u : Int) : Int := wordAt b.useSlots u (-1)
private ts_def useValue (b : CertBody) (u : Int) : Int := wordAt b.useValues u (-1)

/-- `v` is a stack object: the result of `alloc.stack`. -/
private ts_def stackRef (b : CertBody) (v : Int) : Bool := defOp b v == OP_ALLOC_STACK

/-- Slots of one stack object (the ext slot included): at most 32 × 8 B = 256 B of slots behind
its 8-byte header. -/
ts_def STACK_OBJECT_SLOTS : Int := 32

/-- Stack objects of one frame. -/
ts_def STACK_OBJECTS_MAX : Int := 16

/-- The frame's stack storage in 8-byte words, headers included (`stackFrameWords`): 128 words = 1 KiB
(one frame ≤ 1 KiB; `STACK_OBJECTS_MAX` objects of `STACK_OBJECT_SLOTS` slots alone would allow 4.1 KiB). -/
ts_def STACK_FRAME_WORDS : Int := 128

/-- Summary bit (`useSummary` / `paramSummary`): the parameter does not escape the call
(`argEscape[k] = false`). -/
ts_def ARG_NO_ESCAPE : Int := 1

/-- Summary bit: the call writes no slot of the object through the parameter and releases no value
read out of one (`noRefWrite[k] = true`). -/
ts_def ARG_NO_REF_WRITE : Int := 2

private ts_def useSummaryAt (b : CertBody) (u : Int) : Int := wordAtOpt b.useSummary u 0
private ts_def paramSummaryAt (b : CertBody) (j : Int) : Int := wordAtOpt b.paramSummary j 0

/-- Use `u` is the object operand (ordinal 0) of a `field.get` / `field.set`. -/
private ts_def objectOperandUse (b : CertBody) (u : Int) : Bool :=
  let i := useInst b u
  0 ≤ i && useSlot b u == 0 && (opOf (instWord b i) == OP_FIELD_GET || opOf (instWord b i) == OP_FIELD_SET)

/-- Use `u` is the object operand (ordinal 0) of a `field.get`. -/
private ts_def readOperandUse (b : CertBody) (u : Int) : Bool :=
  let i := useInst b u
  0 ≤ i && useSlot b u == 0 && opOf (instWord b i) == OP_FIELD_GET

/-- Use `u` is an argument of a direct `call`. -/
private ts_def callArgUse (b : CertBody) (u : Int) : Bool :=
  let i := useInst b u
  0 ≤ i && opOf (instWord b i) == OP_CALL && 0 ≤ useSlot b u

/-- The callee summary of use `u` says the argument does not escape. -/
private ts_def noEscapeAt (b : CertBody) (u : Int) : Bool := hasBits (useSummaryAt b u) ARG_NO_ESCAPE

/-- The callee summary of use `u` says nothing is written through the argument. -/
private ts_def noWriteAt (b : CertBody) (u : Int) : Bool := hasBits (useSummaryAt b u) ARG_NO_REF_WRITE

/-- A use of a stack object must be the object operand of a field access, or an argument of a direct
`call` whose callee neither lets it escape nor writes through it. -/
ts_def stackUseOk (b : CertBody) (u : Int) : Bool :=
  !stackRef b (useValue b u) || objectOperandUse b u ||
    (callArgUse b u && noEscapeAt b u && noWriteAt b u)

/-- `v` is a parameter of this function whose own summary claims `ARG_NO_ESCAPE`. -/
private ts_def claimsNoEscape (b : CertBody) (v : Int) : Bool :=
  anyBelow b.params.length (fun j => wordAt b.params j (-1) == v && hasBits (paramSummaryAt b j) ARG_NO_ESCAPE)

/-- `v` is a parameter of this function whose own summary claims `ARG_NO_REF_WRITE`. -/
private ts_def claimsNoWrite (b : CertBody) (v : Int) : Bool :=
  anyBelow b.params.length (fun j => wordAt b.params j (-1) == v && hasBits (paramSummaryAt b j) ARG_NO_REF_WRITE)

/-- Use `u` is an `rc.dec` of a value read out of a parameter that claims `ARG_NO_REF_WRITE`. -/
private ts_def releasesClaimedRead (b : CertBody) (u : Int) : Bool :=
  let i := useInst b u
  let v := useValue b u
  0 ≤ i && opOf (instWord b i) == OP_RC_DEC && defOp b v == OP_FIELD_GET &&
    claimsNoWrite b (instA b (valueDef b v))

/-- The callee side of a summary: a parameter claiming `ARG_NO_ESCAPE` is only a field
access's object or a non-escaping call argument; one claiming `ARG_NO_REF_WRITE` is only a `field.get`'s
object or a call argument whose callee writes nothing through it, and no value read out of it is released. -/
ts_def paramUseOk (b : CertBody) (u : Int) : Bool :=
  let v := useValue b u
  (!claimsNoEscape b v || objectOperandUse b u || (callArgUse b u && noEscapeAt b u)) &&
    (!claimsNoWrite b v || readOperandUse b u || (callArgUse b u && noWriteAt b u)) &&
    !releasesClaimedRead b u

/-- The `alloc.stack` instructions of the body. -/
ts_def stackObjects (b : CertBody) : Int :=
  countBelow b.order.length (fun k => opOf (instWord b (orderAt b k)) == OP_ALLOC_STACK)

/-- A fixed size within the per-object budget (`alloc.stack`'s slot b is its slot count). -/
private ts_def stackSizeOk (b : CertBody) (i : Int) : Bool := 1 ≤ instB b i && instB b i ≤ STACK_OBJECT_SLOTS

/-- Words of the row `i` in the frame: a header word and `slots` slot words for an `alloc.stack`. -/
private ts_def stackWordsOf (b : CertBody) (i : Int) : Int :=
  if opOf (instWord b i) == OP_ALLOC_STACK then 1 + instB b i else 0

/-- `acc` plus the words of the rows `rows`. -/
private ts_def stackWordsFrom (b : CertBody) (rows : Words) (acc : Int) : Int :=
  match rows with
  | [] => acc
  | i :: rest => stackWordsFrom b rest (acc + stackWordsOf b i)

/-- The frame's stack storage in words: every live `alloc.stack` has its own `%entry` alloca. -/
private ts_def stackFrameWords (b : CertBody) : Int := stackWordsFrom b b.order 0

/-- `field.set` into a stack object. -/
private ts_def stackStore (b : CertBody) (i : Int) : Bool :=
  opOf (instWord b i) == OP_FIELD_SET && stackRef b (instA b i)

/-- `v` was read out of a stack object's slot. -/
private ts_def stackRead (b : CertBody) (v : Int) : Bool :=
  defOp b v == OP_FIELD_GET && stackRef b (instA b (valueDef b v))

/-! ## The safety statements (what an accepted instruction guarantees) -/

/-- What evidence `kind` proves about the `Value` `v`: it holds a value whose representation is
`rep` and whose program type is `ty`.
* P1: `v` boxes a fresh allocation (or string producer) `s`; the proved fact is `s`'s own
  representation and type.
* P2: `v` boxes a `REP_REF` parameter `s`; the fact is `REP_REF` and `s`'s type.
* P3: `v` is a `convert.check` that tested type `T` (slot b) at run time; the fact is `T` and any
  representation the oracle `repFits` gives `T`. -/
inductive Proves (b : CertBody) (repFits : Int → Int → Bool) : Int → Int → Int → Int → Prop
  | alloc {v : Int} : sourceOp b v = OP_REP_BOX → allocOp (sourceOp b (instA b (valueDef b v))) = true →
      valueRep b (instA b (valueDef b v)) = REP_REF →
      repFits (valueTypeOf b (instA b (valueDef b v))) REP_REF = true →
      valueTypeOf b v = valueTypeOf b (instA b (valueDef b v)) →
      Proves b repFits PROOF_ALLOC v REP_REF (valueTypeOf b (instA b (valueDef b v)))
  | param {v : Int} : sourceOp b v = OP_REP_BOX → refParam b (instA b (valueDef b v)) = true →
      repFits (valueTypeOf b (instA b (valueDef b v))) REP_REF = true →
      valueTypeOf b v = valueTypeOf b (instA b (valueDef b v)) →
      Proves b repFits PROOF_PARAM v REP_REF (valueTypeOf b (instA b (valueDef b v)))
  | path {v rep : Int} : checkedAt b v = true → instB b (valueDef b v) ≠ MTY_INT →
      repFits (instB b (valueDef b v)) rep = true →
      Proves b repFits PROOF_PATH v rep (instB b (valueDef b v))

/-- P4 evidence for the unbox at row `i`, relative to the trusted oracle `narrow`: the source is a
`field.get` of a field the oracle calls narrow storage at the result's representation and class. -/
def FieldEvidence (b : CertBody) (narrow : Int → Int → Int → Int → Bool) (i : Int) : Prop :=
  subopOf (instWord b i) = PROOF_FIELD ∧ sourceOp b (instA b i) = OP_FIELD_GET ∧
    valueTypeOf b (instA b i) = valueTypeOf b (instResult b i) ∧
    narrow (extraAt b (instB b (valueDef b (instA b i)))) (extraAt b (instB b (valueDef b (instA b i)) + 1))
      (valueRep b (instResult b i)) (instB b i) = true

/-- R1 / R1′: an unbox reads a `Value` and produces a narrow representation, and either checks
the tag at run time, or its result representation and type are exactly the fact its evidence
proves about the source (`Proves`, P1–P3), or the field it reads is narrow storage (P4). -/
def UnboxSafe (b : CertBody) (repFits : Int → Int → Bool) (narrow : Int → Int → Int → Int → Bool) (i : Int) : Prop :=
  valueRep b (instA b i) = REP_VALUE ∧ unboxTarget (valueRep b (instResult b i)) = true ∧
    (hasBits (instWord b i) F_CHECKED = true ∨
      (hasBits (instWord b i) F_PROVEN = true ∧
        (Proves b repFits (subopOf (instWord b i)) (instA b i) (valueRep b (instResult b i))
          (valueTypeOf b (instResult b i)) ∨ FieldEvidence b narrow i)))

/-- `v` is `u` after zero or more identity-preserving conversion steps back (`convert.*`, `rep.*`). -/
inductive Flows (b : CertBody) : Int → Int → Prop
  | here (v : Int) : Flows b v v
  | back {v u : Int} : Flows b (throughConversion b v) u → Flows b v u

/-- The callee `v` is the closure allocated by a `closure.make` / `closure.static` of function `d`. -/
def ClosureCallee (b : CertBody) (v d : Int) : Prop :=
  ∃ u, Flows b v u ∧ (sourceOp b u = OP_CLOSURE_MAKE ∨ sourceOp b u = OP_CLOSURE_STATIC) ∧ instA b (valueDef b u) = d

/-- A closure call's result either has no return contract (raw / `void`, or a
type the oracle `top` calls unconstrained — `unknown`), or the callee is a known closure of
function `d` whose declared return the oracle `retSub` (Engine-Types's `isSubtypeOf`) proves a subtype
of the result type. No flag is trusted: the call's own bits do not occur here. -/
def ReturnGuarded (b : CertBody) (top : Int → Bool) (retSub : Int → Int → Bool) (i : Int) : Prop :=
  instResult b i < 0 ∨ rawType (valueTypeOf b (instResult b i)) = true ∨
    top (valueTypeOf b (instResult b i)) = true ∨
    ∃ d, ClosureCallee b (instA b i) d ∧ retSub d (valueTypeOf b (instResult b i)) = true

/-- `v` is a closure object: it flows from a closure allocation, or from a value whose program type
the oracle `callableType` calls a function type and that a `convert.check` tested at run time or
that arrives in a `REP_REF` parameter. -/
def CallableValue (b : CertBody) (callableType : Int → Bool) (v : Int) : Prop :=
  ∃ u, Flows b v u ∧ valueRep b u = REP_REF ∧ ((sourceOp b u = OP_CLOSURE_MAKE ∨ sourceOp b u = OP_CLOSURE_STATIC) ∨
    (checkedAt b u = true ∧ callableType (valueTypeOf b u) = true) ∨
    (refParam b u = true ∧ callableType (valueTypeOf b u) = true))

/-- F4: a `call.closure` whose callee is marked proven (M5 then loads the code pointer from the
closure object without a check) calls a closure object. -/
def CalleeProven (b : CertBody) (callableType : Int → Bool) (i : Int) : Prop :=
  hasBits (instWord b i) F_CALLEE_PROVEN = true → CallableValue b callableType (instA b i)

/-- `Birth = 0`, or `Birth = 1` paired with a later `rc.inc` of the result (or of its
`rep.box`) in the same block, every instruction in between quiet (no throwing point, so the
object is counted before control can leave; `birth_paired_counted`, `birthPaired_covers`). -/
def BirthPaired (b : CertBody) (k i : Int) : Prop :=
  birthOf b i = BIRTH_REGISTER_ZCT ∨
    ((birthOf b i = BIRTH_SKIP_ZCT) ∧
      ∃ m, 0 ≤ m ∧ m < BIRTH_WINDOW ∧ countsAt b k (m + 1) (instResult b i) = true ∧
        ∀ q, 0 ≤ q → q < m → quietAt b k (q + 1) = true)

/-- The values an allocation writes into the new object: `box.new` its operand, the others their list. -/
def initArity (b : CertBody) (i : Int) : Int :=
  if opOf (instWord b i) = OP_BOX_NEW then 1 else listCount b i

def initOperand (b : CertBody) (i j : Int) : Int :=
  if opOf (instWord b i) = OP_BOX_NEW then instA b i else listOperand b i j

/-- Where, counted from the allocation, the `rc.inc` of initial value `j` sits. -/
def initOffset (b : CertBody) (i j : Int) : Int :=
  if opOf (instWord b i) = OP_BOX_NEW then 1 else 1 + valueOperandsBefore b i j

/-- Initialising writes: each `Value` written into a fresh object is counted by the
`rc.inc` at its place in the run right after the allocation. -/
def InitCounted (b : CertBody) (k i : Int) : Prop :=
  ∀ j, 0 ≤ j → j < initArity b i →
    valueRep b (initOperand b i j) ≠ REP_VALUE ∨ incAt b k (initOffset b i j) (initOperand b i j) = true

/-- A bare store of a `Value` into a heap or global slot is a write barrier: the value is
counted immediately before, and (except `env.set` into a fresh closure) the old content,
read immediately before that, is released immediately after. Runtime entries that count
themselves carry `F_RT_COUNTS`. -/
def StoreBarriered (b : CertBody) (k i : Int) : Prop :=
  hasBits (instWord b i) F_RT_COUNTS = true ∨ valueRep b (storedValue b i) ≠ REP_VALUE ∨
    (incAt b k (-1) (storedValue b i) = true ∧
      (opOf (instWord b i) = OP_ENV_SET ∨
        (sameBlockAt b k (-2) = true ∧
          opOf (instWord b (orderAt b (k - 2))) = oldRead (opOf (instWord b i)) ∧
          instA b (orderAt b (k - 2)) = instA b i ∧
          (opOf (instWord b i) ≠ OP_CORO_SAVE ∨ instB b (orderAt b (k - 2)) = extraAt b (instB b i)) ∧
          decAt b k 1 (instResult b (orderAt b (k - 2))) = true)))

/-- A use passes its value as an argument of a direct `call` whose callee summary (`useSummary`)
has both bits: the callee lets it escape nowhere and writes nothing through it. -/
def StackArg (b : CertBody) (u : Int) : Prop :=
  opOf (instWord b (useInst b u)) = OP_CALL ∧ 0 ≤ useSlot b u ∧
    hasBits (useSummaryAt b u) ARG_NO_ESCAPE = true ∧ hasBits (useSummaryAt b u) ARG_NO_REF_WRITE = true

/-- `alloc.stack` ①–③ (not escaping the frame, not live across iterations, no callee writing it):
every use of a stack object is the object operand of a `field.get` / `field.set` of this body, or a
`StackArg` — never a stored value, other call argument, return or thrown value, or block argument. -/
def StackConfined (b : CertBody) (u : Int) : Prop :=
  stackRef b (useValue b u) = true → 0 ≤ useInst b u ∧
    ((useSlot b u = 0 ∧
      (opOf (instWord b (useInst b u)) = OP_FIELD_GET ∨ opOf (instWord b (useInst b u)) = OP_FIELD_SET)) ∨
     StackArg b u)

/-- The callee half of `StackArg` (`paramUseOk`): what each claimed summary bit of a parameter
permits for a use of it, and that no read out of a `ARG_NO_REF_WRITE` parameter is released. -/
def ParamKept (b : CertBody) (u : Int) : Prop :=
  (claimsNoEscape b (useValue b u) = true → 0 ≤ useInst b u ∧
    ((useSlot b u = 0 ∧
      (opOf (instWord b (useInst b u)) = OP_FIELD_GET ∨ opOf (instWord b (useInst b u)) = OP_FIELD_SET)) ∨
     (opOf (instWord b (useInst b u)) = OP_CALL ∧ 0 ≤ useSlot b u ∧
      hasBits (useSummaryAt b u) ARG_NO_ESCAPE = true))) ∧
  (claimsNoWrite b (useValue b u) = true → 0 ≤ useInst b u ∧
    ((useSlot b u = 0 ∧ opOf (instWord b (useInst b u)) = OP_FIELD_GET) ∨
     (opOf (instWord b (useInst b u)) = OP_CALL ∧ 0 ≤ useSlot b u ∧
      hasBits (useSummaryAt b u) ARG_NO_REF_WRITE = true))) ∧
  ¬ (0 ≤ useInst b u ∧ opOf (instWord b (useInst b u)) = OP_RC_DEC ∧
    defOp b (useValue b u) = OP_FIELD_GET ∧
    claimsNoWrite b (instA b (valueDef b (useValue b u))) = true)

/-- `alloc.stack` ④ (`Birth` isolation, rule A): a write into a stack object's slot is a bare,
uncounted store, and no value read out of such a slot is released (`uncounted_release_unsafe`). -/
def StackUncounted (b : CertBody) (i : Int) : Prop :=
  (stackStore b i = true → hasBits (instWord b i) F_RT_COUNTS = false) ∧
    (opOf (instWord b i) = OP_RC_DEC → stackRead b (instA b i) = false)

/-- `alloc.stack` ⑤ (fixed size; the count per frame is in `gcVerify_sound`). -/
def StackSized (b : CertBody) (i : Int) : Prop := 1 ≤ instB b i ∧ instB b i ≤ STACK_OBJECT_SLOTS

/-- `alloc.stack` ⑤ per frame: the headers and slots of every live `alloc.stack`, 8 bytes each, fit in
1 KiB. Stated in bytes, not through `STACK_FRAME_WORDS`, so a wrong budget constant cannot satisfy it. -/
def StackFramed (b : CertBody) : Prop :=
  8 * (b.order.map fun i => if opOf (instWord b i) = OP_ALLOC_STACK then 1 + instB b i else 0).sum ≤ 1024

/-- An exception edge lands on a block whose only parameter is the `Value` the
1-count exception slot hands over. -/
def ExceptionEdge (b : CertBody) (blk : Int) : Prop :=
  unwindOf b blk < 0 ∨
    (blockParamCount b (unwindOf b blk) = 1 ∧ valueRep b (blockParam b (unwindOf b blk) 0) = REP_VALUE)

/-! ## DRC ledger: the conservation the barrier patterns are checked for

Deferred reference counting counts only heap and global slots. Model each object `o`
by its count and the number of slots referring to it; a bare store of `v` over `old` is the
event run the checker accepts (`StoreBarriered`): `inc v`, `link v` (the store writes v),
`unlink old` (and overwrites old), `dec old`. -/

inductive Ev where
  | inc (o : Nat)
  | dec (o : Nat)
  | link (o : Nat)
  | unlink (o : Nat)

/-- Counts and slot references after one event. -/
def step (c r : Nat → Int) : Ev → (Nat → Int) × (Nat → Int)
  | .inc o => (fun x => if x = o then c x + 1 else c x, r)
  | .dec o => (fun x => if x = o then c x - 1 else c x, r)
  | .link o => (c, fun x => if x = o then r x + 1 else r x)
  | .unlink o => (c, fun x => if x = o then r x - 1 else r x)

/-- Every object's count covers the slots referring to it. -/
def Covers (c r : Nat → Int) : Prop := ∀ x, r x ≤ c x

/-- The invariant holds after every event of the run (every observable point). -/
def SafeRun : (Nat → Int) → (Nat → Int) → List Ev → Prop
  | _, _, [] => True
  | c, r, e :: es => Covers (step c r e).1 (step c r e).2 ∧ SafeRun (step c r e).1 (step c r e).2 es

/-- The state after a run of events. -/
def runFrom : (Nat → Int) → (Nat → Int) → List Ev → (Nat → Int) × (Nat → Int)
  | c, r, [] => (c, r)
  | c, r, e :: es => runFrom (step c r e).1 (step c r e).2 es

/-- The invariant holds at the end of a run that has no observable point inside. -/
def CoversAfter (c r : Nat → Int) (es : List Ev) : Prop := Covers (runFrom c r es).1 (runFrom c r es).2

/-- The barrier `inc v; store v over old; dec old` keeps every count covering its slots at
every point, whether or not `v = old`. -/
theorem barrier_conserves (c r : Nat → Int) (v old : Nat) (h : Covers c r) :
    SafeRun c r [.inc v, .link v, .unlink old, .dec old] := by
  simp only [SafeRun, step, Covers]
  refine ⟨?_, ?_, ?_, ?_, trivial⟩ <;> intro x <;> have := h x <;> (repeat split) <;> omega

theorem runFrom_append (c r : Nat → Int) (xs ys : List Ev) :
    runFrom c r (xs ++ ys) = runFrom (runFrom c r xs).1 (runFrom c r xs).2 ys := by
  induction xs generalizing c r with
  | nil => rfl
  | cons e es ih => exact ih _ _

theorem runFrom_links (c r : Nat → Int) (xs : List Nat) :
    runFrom c r (xs.map .link) = (c, fun x => r x + (xs.count x : Int)) := by
  induction xs generalizing r with
  | nil => simp [runFrom]
  | cons o os ih =>
    simp only [List.map_cons, runFrom, step]
    rw [ih]
    congr 1
    funext x
    simp only [List.count_cons, beq_iff_eq]
    by_cases hx : x = o
    · subst hx; simp; omega
    · have hx' : ¬o = x := fun e => hx e.symm
      simp [hx, hx']

theorem runFrom_incs (c r : Nat → Int) (xs : List Nat) :
    runFrom c r (xs.map .inc) = (fun x => c x + (xs.count x : Int), r) := by
  induction xs generalizing c with
  | nil => simp [runFrom]
  | cons o os ih =>
    simp only [List.map_cons, runFrom, step]
    rw [ih]
    congr 1
    funext x
    simp only [List.count_cons, beq_iff_eq]
    by_cases hx : x = o
    · subst hx; simp; omega
    · have hx' : ¬o = x := fun e => hx e.symm
      simp [hx, hx']

/-- Linking slots to `xs` and then counting `ys` (an allocation's initial writes or its `Birth`
reference, then the `rc.inc` run after it) covers every slot when `ys` counts each object at least
as often as `xs` links it. -/
theorem links_then_incs_cover (c r : Nat → Int) (xs ys : List Nat) (h : Covers c r)
    (hsub : ∀ x, xs.count x ≤ ys.count x) : CoversAfter c r (xs.map .link ++ ys.map .inc) := by
  unfold CoversAfter
  rw [runFrom_append, runFrom_links, runFrom_incs]
  intro x
  have := h x
  have := hsub x
  simp only
  omega

end LithFormal.EngineMirCert
