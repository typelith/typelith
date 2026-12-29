import LithFormal.EngineTypes.SubtypeReplay
import LithFormal.EngineMirCert.Execution

/-! Hot slot admission. All IDs are in the joined, immutable universe. Recheck both retained and
replacement MIR against the bindings they will actually see. The adapter owes the
same layout and oracle fidelity as M4, plus complete dependency and live row coverage. -/
namespace LithFormal.EngineHotReload
open LithFormal.EmitTs LithFormal.EngineTypes LithFormal.EngineMirCert LithFormal.Subtype.Sem LithFormal.Spec

set_option lith.tsFile "driver/hot-reload/hot-admit.gen.ts"
ts_const DECL_STRIDE : Int := 10 from "hir/tree/segment.ts"
ts_const DECL_FLAG_ASYNC : Int := 512 from "hir/tree/segment.ts"
ts_const DECL_FLAG_GENERATOR : Int := 1024 from "hir/tree/segment.ts"
ts_const SLOT_KIND_VALUE : Int := 0 from "emit/ir/m5-abi.gen.ts"
ts_const SLOT_KIND_FLOAT64 : Int := 1 from "emit/ir/m5-abi.gen.ts"
ts_const SLOT_KIND_BOOLEAN : Int := 2 from "emit/ir/m5-abi.gen.ts"
ts_const SLOT_KIND_INT32 : Int := 3 from "emit/ir/m5-abi.gen.ts"

structure HotSignature where
  signature : TypeId
  decls : Words
  row : Int
  hasEnv : Bool
  params : Words
  result : Int
  captures : Words
ts_interface HotSignature

structure HotSlot where
  key : Int
  edges : List SubtypeEdge
  prior : HotSignature
  next : HotSignature
  generation : Int
  callers : Words
ts_interface HotSlot

structure HotField where
  prior : Words
  next : Words
  source : TypeId
  target : TypeId
  edges : List SubtypeEdge
ts_interface HotField

structure HotReturn where
  callee : Int
  expected : Int
  actualType : TypeId
  expectedType : TypeId
  edges : List SubtypeEdge
ts_interface HotReturn

structure HotBody where
  key : Int
  body : CertBody
  returns : List HotReturn
  top : Int → Bool
  callable : Int → Bool
  repFits : Int → Int → Bool
  narrow : Int → Int → Int → Int → Bool
  tier : Int → Int
  complete : Int → Int → Bool
ts_interface HotBody

structure HotSnapshot where
  ctx : Subtype.Ctx
  retained : List HotBody
  changed : List HotBody
  slots : List HotSlot
  fields : List HotField
ts_interface HotSnapshot

private ts_def sameWords (a b : Words) : Bool :=
  a.length == b.length && allBelow a.length (fun i => wordAt a i 0 == wordAt b i 0)

private ts_def flags (s : HotSignature) : Int := wordAt s.decls (DECL_STRIDE * s.row + 4) (-1)

private ts_def compatible (a b : HotSignature) : Bool :=
  !hasBits (flags a) DECL_FLAG_ASYNC && !hasBits (flags b) DECL_FLAG_ASYNC &&
  !hasBits (flags a) DECL_FLAG_GENERATOR && !hasBits (flags b) DECL_FLAG_GENERATOR &&
  a.hasEnv == b.hasEnv && a.result == b.result && sameWords a.params b.params &&
  sameWords a.captures b.captures

/-- A changed state machine always forks, even when its public ABI is stable. -/
ts_def hotGeneration (ctx : Subtype.Ctx) (s : HotSlot) : Int :=
  if compatible s.prior s.next && replaySubtype ctx s.edges s.next.signature s.prior.signature then s.generation else s.generation + 1

private ts_def slotOk (ctx : Subtype.Ctx) (s : HotSlot) (changed : List HotBody) : Bool :=
  0 ≤ s.generation && s.generation < 2147483647 && 0 ≤ flags s.prior && 0 ≤ flags s.next &&
  changed.any (fun f => f.key == s.key) &&
  (hotGeneration ctx s == s.generation ||
    allBelow s.callers.length (fun i => changed.any (fun f => f.key == wordAt s.callers i (-1))))

private ts_def fieldOk (ctx : Subtype.Ctx) (f : HotField) : Bool :=
  let kind := wordAt f.prior 1 (-1)
  f.prior.length == 3 && 0 ≤ wordAt f.prior 0 (-1) &&
    ((kind == SLOT_KIND_VALUE && wordAt f.prior 2 (-1) == REP_VALUE) ||
     (kind == SLOT_KIND_FLOAT64 && wordAt f.prior 2 (-1) == REP_F64) ||
     (kind == SLOT_KIND_BOOLEAN && wordAt f.prior 2 (-1) == REP_BOOL) ||
     (kind == SLOT_KIND_INT32 && wordAt f.prior 2 (-1) == REP_I32)) &&
    sameWords f.prior f.next && replaySubtype ctx f.edges f.source f.target &&
    replaySubtype ctx f.edges f.target f.source

private ts_def hotRetSub (ctx : Subtype.Ctx) (f : HotBody) (d t : Int) : Bool :=
  f.returns.any (fun r => r.callee == d && r.expected == t &&
    replaySubtype ctx r.edges r.actualType r.expectedType)

private ts_def certified (ctx : Subtype.Ctx) (f : HotBody) : Bool :=
  gcVerifyMirInstanceCertWith f.body f.top (fun d t => hotRetSub ctx f d t) f.callable f.repFits f.narrow f.tier f.complete

ts_def checkHotPatch (s : HotSnapshot) : Bool :=
  s.slots.all (fun slot => slotOk s.ctx slot s.changed) &&
  s.fields.all (fun f => fieldOk s.ctx f) &&
  s.retained.all (fun f => certified s.ctx f) && s.changed.all (fun f => certified s.ctx f)

private theorem words_eq {a b : Words} (h : sameWords a b = true) : a = b := by
  simp only [sameWords, Bool.and_eq_true, beq_iff_eq] at h
  apply List.ext_getElem h.1
  intro i ha hb
  have e := allBelow_spec h.2 i (by omega) (by omega)
  simpa [wordAt, List.getD, List.getElem?_eq_getElem ha, List.getElem?_eq_getElem hb] using e

/-- A bidirectional type replay alone cannot justify reusing the old physical slot. -/
theorem admitted_field_codec {s : HotSnapshot} (ok : checkHotPatch s = true)
    {f : HotField} (mem : f ∈ s.fields) :
    f.prior = f.next ∧ f.prior.length = 3 ∧ 0 ≤ wordAt f.prior 0 (-1) ∧
    let kind := wordAt f.prior 1 (-1)
    let rep := wordAt f.prior 2 (-1)
    (kind = SLOT_KIND_VALUE ∧ rep = REP_VALUE) ∨
    (kind = SLOT_KIND_FLOAT64 ∧ rep = REP_F64) ∨
    (kind = SLOT_KIND_BOOLEAN ∧ rep = REP_BOOL) ∨
    (kind = SLOT_KIND_INT32 ∧ rep = REP_I32) := by
  simp only [checkHotPatch, List.all_eq_true, Bool.and_eq_true] at ok
  have h := ok.1.1.2 f mem
  simp only [fieldOk, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨len, offset⟩, codec⟩, same⟩, _⟩, _⟩ := h
  exact ⟨words_eq same, len, offset, by simpa only [or_assoc] using codec⟩

/-- Fail closed on either side of a patch even before semantic host assumptions. -/
theorem admitted_strict_mir {s : HotSnapshot} (ok : checkHotPatch s = true)
    {f : HotBody} (mem : f ∈ s.retained ++ s.changed) :
    gcVerifyMirInstanceCertWith f.body f.top (hotRetSub s.ctx f) f.callable f.repFits f.narrow
      f.tier f.complete = true := by
  simp only [checkHotPatch, List.all_eq_true, Bool.and_eq_true] at ok
  exact (List.mem_append.mp mem).elim (ok.1.2 f) (ok.2 f)

def PreservesSlot (s : HotSlot) (gen : Int) : Prop :=
  (gen = s.generation ∧ s.prior.hasEnv = s.next.hasEnv ∧ s.prior.result = s.next.result ∧
    s.prior.params = s.next.params ∧ s.prior.captures = s.next.captures) ∨
  (gen = s.generation + 1 ∧ ∀ old ≤ s.generation, old ≠ gen)

theorem generations_isolate (ctx : Subtype.Ctx) (s : HotSlot) :
    PreservesSlot s (hotGeneration ctx s) ∧ (hotGeneration ctx s = s.generation →
      replaySubtype ctx s.edges s.next.signature s.prior.signature = true) := by
  unfold hotGeneration
  split
  · next h =>
    obtain ⟨h, sub⟩ := Bool.and_eq_true _ _ |>.mp h
    refine ⟨?_, fun _ => sub⟩
    simp only [compatible, Bool.and_eq_true, beq_iff_eq] at h
    exact .inl ⟨rfl, h.1.1.1.2, h.1.1.2, words_eq h.1.2, words_eq h.2⟩
  · exact ⟨.inr ⟨rfl, by omega⟩, by omega⟩

def BodySafe (c : Spec.Ctx) (ctx : Subtype.Ctx) (f : HotBody) : Prop :=
  let b := f.body
  let ret := hotRetSub ctx f
  gcVerifyMirInstanceCertWith b f.top ret f.callable f.repFits f.narrow f.tier f.complete = true ∧
  (∀ d t, ret d t = true → ∃ r ∈ f.returns, r.callee = d ∧ r.expected = t ∧
    ∀ w, Denotes c r.actualType w → Denotes c r.expectedType w) ∧
  ∀ k : Int, 0 ≤ k → k < b.order.length →
    let i := orderAt b k
    let op := opOf (instWord b i)
    (op = OP_REP_UNBOX → UnboxSafe b f.repFits f.narrow i) ∧
    (op = OP_CALL_CLOSURE → ReturnGuarded b f.top ret i ∧ CalleeProven b f.callable i) ∧
    (op = OP_CLOSURE_MAKE ∨ op = OP_OBJ_NEW ∨ op = OP_BOX_NEW →
      ∀ obj counts refs, Covers counts refs →
        SafeRun counts refs (initRun b obj k i ++ (initValues b obj i).map .link))

def CrossEpochSafe (c : Spec.Ctx) (s : HotSnapshot) : Prop :=
  (∀ slot ∈ s.slots, PreservesSlot slot (hotGeneration s.ctx slot) ∧
    (hotGeneration s.ctx slot = slot.generation →
      ∀ w, Denotes c slot.next.signature w → Denotes c slot.prior.signature w) ∧
    (hotGeneration s.ctx slot ≠ slot.generation → ∀ i : Int, 0 ≤ i → i < slot.callers.length →
      ∃ f ∈ s.changed, f.key = wordAt slot.callers i (-1) ∧ BodySafe c s.ctx f)) ∧
  (∀ f ∈ s.fields, f.prior = f.next ∧ ∀ w, Denotes c f.source w ↔ Denotes c f.target w) ∧
  ∀ f ∈ s.retained ++ s.changed, BodySafe c s.ctx f

/-- Both retained and changed code must pass the strict tier and shape checks. -/
theorem strictRows {s : HotSnapshot} (ok : checkHotPatch s = true)
    {f : HotBody} (mem : f ∈ s.retained ++ s.changed)
    (k : Int) (lo : 0 ≤ k) (hi : k < f.body.order.length) :
    gcCertFailureWith f.body f.top (hotRetSub s.ctx f) f.callable f.repFits f.narrow
      f.tier f.complete k = CERT_OK ∧ GcRowSafe f.body f.tier k (orderAt f.body k) := by
  simp only [checkHotPatch, List.all_eq_true, Bool.and_eq_true] at ok
  have pass : certified s.ctx f = true := (List.mem_append.mp mem).elim (ok.1.2 f) (ok.2 f)
  have row := (gcVerify_sound _ _ _ _ _ _ _ _ pass).1 k lo hi
  exact ⟨row.1, row.2.1⟩

theorem checkHotPatch_preserves_cert_and_heap {c : Spec.Ctx} {s : HotSnapshot}
    (A : Agree c s.ctx) (F : IEEE) (W : TableWF c s.ctx) (TS : TemplateSpans c s.ctx)
    {rank : TypeId → Nat} (rows : ∀ u, subtypeRowOk s.ctx (rankLt rank) u = true)
    (h : checkHotPatch s = true) : CrossEpochSafe c s := by
  simp only [checkHotPatch, List.all_eq_true, Bool.and_eq_true] at h
  have body : ∀ f ∈ s.retained ++ s.changed, BodySafe c s.ctx f := by
    intro f hf
    have ok : certified s.ctx f = true := (List.mem_append.mp hf).elim (h.1.2 f) (h.2 f)
    unfold certified at ok
    refine ⟨ok, ?_, ?_⟩
    · intro d t hr
      simp only [hotRetSub, List.any_eq_true, Bool.and_eq_true, beq_iff_eq] at hr
      obtain ⟨r, mem, ⟨hd, ht⟩, sub⟩ := hr
      exact ⟨r, mem, hd, ht, fun _ => replay_denotes_sound A F W TS rows sub⟩
    · intro k h0 hk
      have base := ((gcVerify_sound _ _ _ _ _ _ _ _ ok).1 k h0 hk).2.2.1
      refine ⟨fun e => ?_, fun e => ?_, fun e obj counts refs => ?_⟩
      · exact (certFailureWith_ok _ _ _ _ _ _ _ (base (by rw [e]; decide)).1).2.1 e
      · exact (certFailureWith_ok _ _ _ _ _ _ _ (base (by rw [e]; decide)).1).2.2.1 e
      · have nf : opOf (instWord f.body (orderAt f.body k)) ≠ OP_FIELD_SET := by
          rcases e with e | e | e <;> rw [e] <;> decide
        exact initCounted_safeRun _ obj _ _ counts refs
          ((certFailureWith_ok _ _ _ _ _ _ _ (base nf).1).2.2.2.2.1 e)
  refine ⟨?_, ?_, body⟩
  · intro slot mem
    obtain ⟨gen, sub⟩ := generations_isolate s.ctx slot
    refine ⟨gen, fun eq _ => replay_denotes_sound A F W TS rows (sub eq), ?_⟩
    intro diff i lo hi
    have ok := h.1.1.1 slot mem
    simp only [slotOk, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at ok
    have caller := allBelow_spec (ok.2.resolve_left diff) i lo hi
    simp only [List.any_eq_true, beq_iff_eq] at caller
    obtain ⟨f, hf, key⟩ := caller
    exact ⟨f, hf, key, body f (List.mem_append_right _ hf)⟩
  · intro f mem
    have ok := h.1.1.2 f mem
    simp only [fieldOk, Bool.and_eq_true] at ok
    exact ⟨words_eq ok.1.1.2, fun _ => ⟨replay_denotes_sound A F W TS rows ok.1.2,
      replay_denotes_sound A F W TS rows ok.2⟩⟩

end LithFormal.EngineHotReload

namespace LithFormal.EngineHotReload.typeTables

/-- The complete TypeInfo row may include opaque host data. A projection
selects one table entry, e.g. the pg/ps/ph or ds target for a fixed name.
The registry appends rows without renumbering any prior epoch. -/
structure Registry (Row : Type) where
  base : List Row
  added : List Row

variable {Row Result : Type}

def Registry.registered (r : Registry Row) := r.base.length + r.added.length

/-- Reference dispatch if all registered types had been present at link time. -/
def staticTable (r : Registry Row) (project : Row → Result) (tid : Nat) :=
  ((r.base ++ r.added).map project)[tid]?

inductive Route where
  | resident | dynamic | invalid
  deriving DecidableEq

/-- Keep the route observable even when two different rows have equal payloads. -/
def lookup (r : Registry Row) (project : Row → Result) (tid : Nat) : Route × Option Result :=
  if tid < r.base.length then (.resident, (r.base.map project)[tid]?)
  else if tid < r.registered then
    (.dynamic, r.added[tid - r.base.length]?.map project)
  else (.invalid, none)

/-- Quantification over all projections includes identity (the entire row),
flags, kind, preorder and every name-indexed property and method table. -/
theorem CrossEpochMetaComplete (r : Registry Row) (project : Row → Result) (tid : Nat)
    (lo : r.base.length ≤ tid) (hi : tid < r.registered) :
    (lookup r project tid).1 = .dynamic ∧
    (lookup r project tid).2 = staticTable r project tid ∧
    (lookup r project tid).2.isSome = true := by
  simp only [lookup, if_neg (Nat.not_lt.mpr lo), if_pos hi, staticTable,
    List.getElem?_map, List.getElem?_append_right lo]
  have bound : tid - r.base.length < r.added.length := by
    unfold Registry.registered at hi
    omega
  simp [List.getElem?_eq_getElem bound]

def isPlainObject (flags : BitVec 32) : Bool :=
  flags &&& Abi.TYPE_FLAG_ANONYMOUS != 0

/-- Dispatch targets after resolving inheritance and accessors. A missing
target represents a real miss, distinct from an unregistered receiver. -/
structure MetaRow where
  flags : BitVec 32
  kind : Nat
  preorder : Nat
  pg : String → Option Nat
  ps : String → Option Nat
  ph : String → Option Nat
  ds : String → Option Nat

inductive Table where
  | plainObject | kind | preorder
  | get (name : String) | set (name : String) | has (name : String) | call (name : String)

def Table.project : Table → MetaRow → Option Nat
  | .plainObject, row => some (isPlainObject row.flags).toNat
  | .kind, row => some row.kind
  | .preorder, row => some row.preorder
  | .get k, row => row.pg k
  | .set k, row => row.ps k
  | .has k, row => row.ph k
  | .call k, row => row.ds k

theorem dispatch_complete (r : Registry MetaRow) (t : Table) (tid : Nat)
    (lo : r.base.length ≤ tid) (hi : tid < r.registered) :
    lookup r t.project tid = (.dynamic, staticTable r t.project tid) := by
  obtain ⟨route, result, _⟩ := CrossEpochMetaComplete r t.project tid lo hi
  exact Prod.ext route result

end LithFormal.EngineHotReload.typeTables
