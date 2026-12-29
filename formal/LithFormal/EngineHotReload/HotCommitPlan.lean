import LithFormal.EngineHotReload.HotLayoutLens
import LithFormal.EmitTs
import LithFormal.AbiSpec

namespace LithFormal.EngineHotReload
open LithFormal.EmitTs LithFormal.Abi
set_option lith.tsFile "emit/hot-reload/hot-commit-plan.gen.ts"

inductive PatchOp where
  | regTypes | regImage | saveSlots | publish | callModuleInit | refresh | applied
  | abortInit | restoreSavedSlots | releaseException | abortedInit
  | abortTypes | abortedTypes | abortImage | abortedImage
  deriving DecidableEq
ts_strings PatchOp

structure PatchStep where
  tag : PatchOp
  index : Int
ts_interface PatchStep

private ts_def patchOp (tag : PatchOp) (index : Int) : PatchStep := PatchStep.mk tag index

/-- Fallthrough is success. Registration and init branches target the corresponding abort labels.
    Save, publish and restore iterate the same immutable vector of replacement symbols. -/
ts_def planPatchSteps (types image : Bool) (inits : List Int) : List PatchStep :=
  (if types then [patchOp PatchOp.regTypes 0] else []) ++
  (if image then [patchOp PatchOp.regImage 0] else []) ++
  [patchOp PatchOp.saveSlots 0, patchOp PatchOp.publish 0] ++
  inits.map (fun i => patchOp PatchOp.callModuleInit i) ++
  [patchOp PatchOp.refresh 0, patchOp PatchOp.applied 0] ++
  (if inits.isEmpty then [] else [patchOp PatchOp.abortInit 0,
    patchOp PatchOp.restoreSavedSlots 0, patchOp PatchOp.releaseException 0,
    patchOp PatchOp.abortedInit 0]) ++
  (if types then [patchOp PatchOp.abortTypes 0, patchOp PatchOp.abortedTypes 0] else []) ++
  (if image then [patchOp PatchOp.abortImage 0, patchOp PatchOp.abortedImage 0] else [])

abbrev Slots := Nat → BitVec 64
structure Batch where
  writes : Nat → Option (BitVec 64)
  typesFail : Bool
  imageFail : Bool
  throws : Int → Bool

def Batch.publish (b : Batch) (s : Slots) : Slots := fun i => (b.writes i).getD (s i)
def Batch.save (b : Batch) (s : Slots) : Slots := fun i => if (b.writes i).isSome then s i else 0
def Batch.restore (b : Batch) (s saved : Slots) : Slots :=
  fun i => if (b.writes i).isSome then saved i else s i

structure Machine where
  slots : Slots
  saved : Slots := fun _ => 0
  jump : Option PatchOp := none
  status : Option (BitVec 64) := none
  pending : Bool := false
  restored : Bool := false
  refreshed : Bool := false
  seen : List (Int × Slots) := []

/-- A taken branch skips instructions through its label. A return halts execution. -/
def tick (b : Batch) (m : Machine) (p : PatchStep) : Machine :=
  if m.status.isSome then m else
  match m.jump with
  | some l => if p.tag = l then { m with jump := none } else m
  | none =>
    match p.tag with
    | .regTypes => if b.typesFail then { m with jump := some .abortTypes } else m
    | .regImage => if b.imageFail then { m with jump := some .abortImage } else m
    | .saveSlots => { m with saved := b.save m.slots }
    | .publish => { m with slots := b.publish m.slots }
    | .callModuleInit =>
      let n := { m with seen := (p.index, m.slots) :: m.seen }
      if b.throws p.index then { n with jump := some .abortInit, pending := true } else n
    | .refresh => { m with refreshed := true }
    | .applied => { m with status := some HOT_APPLIED }
    | .restoreSavedSlots => { m with slots := b.restore m.slots m.saved, restored := true }
    | .releaseException => { m with pending := false }
    | .abortedInit => { m with status := some HOT_ABORTED_INIT }
    | .abortedTypes => { m with status := some HOT_ABORTED_TYPES }
    | .abortedImage => { m with status := some HOT_ABORTED_IMAGE }
    | _ => m

private def calls (xs : List Int) := xs.map fun i => PatchStep.mk .callModuleInit i

private theorem skip (b : Batch) (m : Machine) (l : PatchOp) (h : l ≠ .callModuleInit)
    (xs : List Int) :
    (calls xs).foldl (tick b) {m with jump := some l} = {m with jump := some l} := by
  induction xs with
  | nil => rfl
  | cons i xs ih =>
    simp only [calls, List.map_cons, List.foldl_cons] at *
    rw [show tick b {m with jump := some l} ⟨.callModuleInit, i⟩ = {m with jump := some l} by
      simp [tick, Ne.symm h]]
    exact ih

private def visits (b : Batch) (s : Slots) : List Int → List (Int × Slots)
  | [] => []
  | i :: xs => (i,s) :: (if b.throws i then [] else visits b s xs)

private theorem executeCalls (b : Batch) (s saved : Slots) (xs : List Int) (log : List (Int × Slots)) :
    (calls xs).foldl (tick b) {slots := s, saved, seen := log} =
    {slots := s, saved, seen := (visits b s xs).reverse ++ log,
     jump := if xs.any b.throws then some .abortInit else none, pending := xs.any b.throws} := by
  induction xs generalizing log with
  | nil => rfl
  | cons i xs ih =>
    have cons : calls (i :: xs) = ⟨.callModuleInit,i⟩ :: calls xs := rfl
    rw [cons, List.foldl_cons]
    cases e : b.throws i with
    | false => simpa [tick, visits, e] using ih ((i,s) :: log)
    | true =>
      simpa [tick, visits, e] using skip b
        {slots := s, saved, seen := (i,s) :: log, pending := true} .abortInit (by decide) xs

/-- Observable postconditions include the exact prefix of initializers and the table they saw. -/
def AtomicRollback (types image : Bool) (xs : List Int) (steps : List PatchStep) : Prop :=
  ∀ (b : Batch) (old : Slots),
    let m := steps.foldl (tick b) {slots := old}
    let t := types && b.typesFail
    let i := image && b.imageFail
    let thrown := !t && !i && xs.any b.throws
    let ok := !t && !i && !thrown
    m.status = some (if t then HOT_ABORTED_TYPES else if i then HOT_ABORTED_IMAGE else
      if thrown then HOT_ABORTED_INIT else HOT_APPLIED) ∧
    m.slots = (if ok then b.publish old else old) ∧ m.restored = thrown ∧
    m.pending = false ∧ m.refreshed = ok ∧
    m.seen.reverse = (if t || i then [] else visits b (b.publish old) xs)

private theorem undo (b : Batch) (old : Slots) : b.restore (b.publish old) (b.save old) = old := by
  funext i
  cases e : b.writes i <;> simp [Batch.restore, Batch.publish, Batch.save, e]

private def start (b : Batch) (old : Slots) (types image : Bool) : Machine :=
  if types && b.typesFail then {slots := old, jump := some .abortTypes}
  else if image && b.imageFail then {slots := old, jump := some .abortImage}
  else {slots := b.publish old, saved := b.save old}

private theorem beforeInit (b : Batch) (old : Slots) (types image : Bool) :
    ((if types then [PatchStep.mk .regTypes 0] else []) ++
     (if image then [PatchStep.mk .regImage 0] else []) ++
     [PatchStep.mk .saveSlots 0, PatchStep.mk .publish 0]).foldl (tick b) {slots := old} =
    start b old types image := by
  cases types <;> cases image <;> cases ht : b.typesFail <;> cases hi : b.imageFail <;>
    simp [tick, ht, hi, start]

set_option maxHeartbeats 500000 in
theorem planPatchSteps_atomic_rollback (types image : Bool) (xs : List Int) :
    AtomicRollback types image xs (planPatchSteps types image xs) := by
  intro b old
  have st := skip b {slots := old} .abortTypes (by decide) xs
  have si := skip b {slots := old} .abortImage (by decide) xs
  have run := executeCalls b (b.publish old) (b.save old) xs []
  have empty : xs.isEmpty = true → xs.any b.throws = false := by cases xs <;> simp
  unfold calls at st si run
  have pre := beforeInit b old types image
  simp only [List.foldl_append] at pre
  simp only [planPatchSteps, patchOp, List.foldl_append, pre]
  by_cases t : (types && b.typesFail) = true
  · have ty := (Bool.and_eq_true _ _).mp t |>.1
    simp only [start, t, if_true, st]
    cases he : xs.isEmpty <;> cases image <;> simp [tick, ty]
  by_cases i : (image && b.imageFail) = true
  · have im := (Bool.and_eq_true _ _).mp i |>.1
    rw [Bool.not_eq_true] at t
    simp only [start, t, Bool.false_eq_true, if_false, i, if_true, si]
    cases he : xs.isEmpty <;> cases types <;> simp [tick, im]
  rw [Bool.not_eq_true] at t i
  simp only [start, t, i, Bool.false_eq_true, if_false, run]
  cases he : xs.isEmpty <;> cases ha : xs.any b.throws <;> try (have bad := empty he; rw [ha] at bad; contradiction)
  all_goals cases types <;> cases image <;> simp [tick, undo]

/-- Restoring slots cannot retract initializer effects. The throwing call is
    observable, and no call from the suffix runs. -/
theorem init_abort_prefix (b : Batch) (old : Slots) (before tail : List Int) (i : Int)
    (ready : before.any b.throws = false) (fail : b.throws i = true) :
    let m := (planPatchSteps false false (before ++ i :: tail)).foldl (tick b) {slots := old}
    m.status = some HOT_ABORTED_INIT ∧ m.slots = old ∧ m.refreshed = false ∧
      m.seen.reverse = (before ++ [i]).map (fun j => (j, b.publish old)) := by
  have seenPrefix : visits b (b.publish old) (before ++ i :: tail) =
      (before ++ [i]).map (fun j => (j, b.publish old)) := by
    induction before with
    | nil => simp [visits, fail]
    | cons j js ih =>
      simp only [List.any_cons, Bool.or_eq_false_iff] at ready
      simp [visits, ready.1, ih ready.2]
  have h := planPatchSteps_atomic_rollback false false (before ++ i :: tail) b old
  simp only [Bool.false_and, Bool.not_false, Bool.true_and, List.any_append, List.any_cons,
    ready, fail, Bool.true_or, Bool.false_or, Bool.not_true, Bool.false_eq_true, ↓reduceIte, seenPrefix] at h
  exact ⟨h.1, h.2.1, h.2.2.2.2.1, h.2.2.2.2.2⟩

end LithFormal.EngineHotReload
