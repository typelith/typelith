import LithFormal.EngineHotReload.HotAdmit
import LithFormal.EngineTypes.GuardAdmission
import LithFormal.EngineValueOpt.BitAndOptRules

/-! The guard is emitted by the compiler. While no patch has been applied no tid is sampled; after the first one
    the two tids are, and descriptor lookup belongs to the miss block. -/
namespace LithFormal.EngineHotReload.slowPath
open LithFormal.EmitTs LithFormal.EngineTypes LithFormal.Spec LithFormal.Abi

set_option lith.tsFile "mir/pipeline/hot-layout.gen.ts"

inductive FieldAction where
  | direct | boxSlot | unboxSlot | readExt | writeExt | undefinedValue | seedExt | staleError
  deriving DecidableEq
ts_strings FieldAction

ts_def missingFieldSeed (optional literal : Bool) : FieldAction :=
  if optional then FieldAction.undefinedValue
  else if literal then FieldAction.seedExt
  else FieldAction.staleError

def hotFieldAccess (actual expected : Int) (write member present optional literal : Bool) :
    FieldAction :=
  if actual == expected then FieldAction.direct
  else if member then (if write then FieldAction.unboxSlot else FieldAction.boxSlot)
  else if write then FieldAction.writeExt
  else if present then FieldAction.readExt
  else missingFieldSeed optional literal

/-- The specification of a dev `instanceof`: predecessors is the transitive list of older tids of the tested class;
    owners holds the receiver's tid and each of its nominal ancestors. The runtime implements it as one interval test
    on the live table (`hot_instanceof_refines` below), so it is not exported to TypeScript. -/
def hotInstanceOf (dev interval : Bool) (owners predecessors : List Int) : Bool :=
  interval || (dev && predecessors.any (fun t => owners.any (fun u => u == t)))

def Related (owners chain : List Int) : Prop := ∃ t ∈ chain, t ∈ owners

theorem lineage_instanceof_mono (hit : Bool) (owners chain : List Int) :
    hotInstanceOf true hit owners chain = true ↔ hit = true ∨ Related owners chain := by
  simp [hotInstanceOf, Related, List.any_eq_true]

theorem lineage_extend {owners chain : List Int} {t : Int}
    (old : hotInstanceOf true false owners chain = true ∨ t ∈ owners) :
    hotInstanceOf true false owners (t :: chain) = true := by
  simp [lineage_instanceof_mono, Related] at *
  grind

/-- Physical slots 1..n. The separate slot zero holds the per-instance dictionary.
    A successful encoder must round-trip through this same descriptor's decoder. -/
structure Descriptor (n : Nat) where
  index : Fin n
  box : Word → Word
  unbox : Word → Option Word
  accepts : Word → Bool
  roundTrip : ∀ w bits, unbox w = some bits → box bits = w

def floatBits (w : Word) : Option Word :=
  let bits := w - DOUBLE_OFFSET
  if EngineValueOpt.box bits = w then some bits else none

def floatSlot {n : Nat} (i : Fin n) (check : Word → Bool) : Descriptor n :=
  ⟨i, EngineValueOpt.box, floatBits, check, by
    intro w bits ok
    simp only [floatBits] at ok
    split at ok <;> simp_all⟩

structure Instance (n : Nat) where
  tid : Int
  members : String → Option (Descriptor n)
  slots : Fin n → Word
  ext : String → Option Word

def Instance.put {n} (o : Instance n) (k : String) (w : Word) : Instance n :=
  { o with ext := fun key => if key = k then some w else o.ext key }

structure Target where
  tid : Int
  name : String
  ty : TypeId
  rep : Nat
  optional : Bool
  literal : Option Word
  check : Word → Bool

/-- R1 and declared type evidence are separate. A representation test alone
    does not prove membership of an arbitrary recursive type. -/
structure Faithful (c : Spec.Ctx) (h : GuardWorld) (t : Target) : Prop where
  denotes : ∀ w, t.check w = true → Denotes c t.ty w
  physical : ∀ w, t.check w = true → ∃ ctx depth,
    runChecked ctx h depth t.ty t.rep false w = true
  optional : t.optional = true → t.check VAL_UNDEFINED = true
  literal : ∀ w, t.literal = some w → t.check w = true

inductive Outcome (n : Nat) where
  | ok (value : Word) (after : Instance n)
  | staleError

def checked {n} (t : Target) (w : Word) (after : Instance n) : Outcome n :=
  if t.check w then .ok w after else .staleError

def execute {n} (a : FieldAction) (o : Instance n) (t : Target) (write : Option Word) : Outcome n :=
  match a with
  | .boxSlot =>
    match o.members t.name with
    | some d => checked t (d.box (o.slots d.index)) o
    | none => .staleError
  | .unboxSlot =>
    match o.members t.name, write with
    | some d, some w =>
      match d.unbox w with
      | some bits =>
        if d.accepts w then checked t w { o with slots := fun i => if i = d.index then bits else o.slots i }
        else .staleError
      | none => .staleError
    | _, _ => .staleError
  | .readExt => (o.ext t.name).elim .staleError (fun w => checked t w o)
  | .writeExt => write.elim .staleError (fun w => checked t w (o.put t.name w))
  | .undefinedValue => checked t VAL_UNDEFINED o
  | .seedExt => t.literal.elim .staleError (fun w => checked t w (o.put t.name w))
  | .direct | .staleError => .staleError -- no direct operation in the slow interpreter

def Safe (c : Spec.Ctx) (h : GuardWorld) (t : Target) {n} (a : FieldAction) (r : Outcome n) : Prop :=
  a ≠ .direct ∧ ∀ w after, r = .ok w after → Denotes c t.ty w ∧ UnboxInput h t.rep w

variable {n : Nat} (o : Instance n) (t : Target)

def access (write : Option Word) : FieldAction :=
  hotFieldAccess o.tid t.tid write.isSome (o.members t.name).isSome (o.ext t.name).isSome
    t.optional t.literal.isSome

theorem hotFieldAccess_denotes_safe {c h} (valid : Faithful c h t) (miss : o.tid ≠ t.tid)
    (write : Option Word) :
    let a := hotFieldAccess o.tid t.tid write.isSome (o.members t.name).isSome
      (o.ext t.name).isSome t.optional t.literal.isSome
    Safe c h t a (execute a o t write) := by
  change Safe c h t (access o t write) _
  constructor
  · simp [access, hotFieldAccess, missingFieldSeed, miss]
    grind
  · intro w after ok
    have pass : t.check w = true := by
      generalize hotFieldAccess _ _ _ _ _ _ _ = a at ok
      cases a <;> simp only [execute, Option.elim, checked] at ok <;>
        (repeat' split at ok) <;> grind
    obtain ⟨_, _, accepted⟩ := valid.physical w pass
    exact ⟨valid.denotes w pass, (checkedAdmission accepted).1⟩

def run (write : Option Word) : Outcome n := execute (access o t write) o t write

theorem missingFieldSeed_safe {c h} (valid : Faithful c h t) (miss : o.tid ≠ t.tid)
    (missing : o.members t.name = none) (absent : o.ext t.name = none) :
    let a := missingFieldSeed t.optional t.literal.isSome
    Safe c h t a (execute a o t none) := by
  simpa [hotFieldAccess, miss, missing, absent] using hotFieldAccess_denotes_safe o t valid miss none

/-- The guard the program runs. `patched` is the program's flag: until the first patch is applied, no type number is asked. -/
def guarded (patched : Bool) (write : Option Word) : FieldAction :=
  if patched then access o t write else .direct

theorem direct_iff (patched : Bool) (write : Option Word) :
    guarded o t patched write = .direct ↔ patched = false ∨ o.tid = t.tid := by
  cases patched <;> simp [guarded, access, hotFieldAccess, missingFieldSeed] <;> grind

/-- Prefix layout while no patch is applied: the receiver is of the class of the access or of a subclass, so it has the
    class's field in the class's slot, holding a value of the declared type. The type system and the unboxes to a class
    promise this, in a build without hot reload as here; it is a premise. -/
structure Prefix (d : Descriptor n) : Prop where
  member : o.members t.name = some d
  held : t.check (d.box (o.slots d.index)) = true

/-- The direct read of an unpatched program is safe whatever the receiver's tid, and reads what the miss path would. -/
theorem unpatched_prefix_safe {c h} (valid : Faithful c h t) (d : Descriptor n) (same : Prefix o t d) :
    Denotes c t.ty (d.box (o.slots d.index)) ∧ UnboxInput h t.rep (d.box (o.slots d.index)) ∧
    execute .boxSlot o t none = .ok (d.box (o.slots d.index)) o := by
  obtain ⟨_, _, accepted⟩ := valid.physical _ same.held
  exact ⟨valid.denotes _ same.held, (checkedAdmission accepted).1, by simp [execute, same.member, checked, same.held]⟩

/-- Applying a patch sets the flag before it publishes anything. An abort restores slots and leaves the flag. -/
inductive PatchEnd where
  | applied
  | aborted

def patchedAfter (ends : List PatchEnd) (patched : Bool) : Bool :=
  ends.foldl (fun _ _ => true) patched

/-- The flag never goes back, and the first patch sets it however it ends. -/
theorem patched_stays (ends : List PatchEnd) : patchedAfter ends true = true := by
  induction ends with
  | nil => rfl
  | cons _ rest ih => exact ih

theorem patched_first (first : PatchEnd) (rest : List PatchEnd) : patchedAfter (first :: rest) false = true :=
  patched_stays rest

theorem read_old (miss : o.tid ≠ t.tid) (d : Descriptor n) (member : o.members t.name = some d) :
    run o t none = checked t (d.box (o.slots d.index)) o := by
  simp [run, access, hotFieldAccess, miss, member, execute]

theorem float_widen (miss : o.tid ≠ t.tid) (i : Fin n) (check : Word → Bool)
    (member : o.members t.name = some (floatSlot i check))
    (pass : t.check (EngineValueOpt.box (o.slots i)) = true) :
    run o t none = .ok (EngineValueOpt.box (o.slots i)) o ∧
    EngineValueOpt.box (o.slots i) - DOUBLE_OFFSET = EngineValueOpt.canon (o.slots i) := by
  rw [read_old o t miss _ member]
  exact ⟨by simp [floatSlot, checked, pass], EngineValueOpt.boxDecode _⟩

theorem slot_lens (miss : o.tid ≠ t.tid) (d : Descriptor n)
    (member : o.members t.name = some d) (w bits : Word) (pass : t.check w = true)
    (old : d.accepts w = true) (fits : d.unbox w = some bits) :
    ∃ after, run o t (some w) = .ok w after ∧ run after t none = .ok w after ∧
      after.ext = o.ext ∧ ∀ i, i ≠ d.index → after.slots i = o.slots i := by
  refine ⟨{ o with slots := fun i => if i = d.index then bits else o.slots i }, ?_, ?_, rfl, ?_⟩
  · simp [run, access, hotFieldAccess, miss, member, execute, fits, old, checked, pass]
  · simp [run, access, hotFieldAccess, miss, member, execute, checked, d.roundTrip _ _ fits, pass]
  · intro i ne
    simp [ne]

/-- The physical slot belongs to the receiver, even across skipped generations.
    Its acceptance predicate must justify the old type independently of the target. -/
theorem shared_write {c h} (valid : Faithful c h t) (miss : o.tid ≠ t.tid)
    (d : Descriptor n) (member : o.members t.name = some d) (prior : TypeId)
    (old : ∀ w, d.accepts w = true → Denotes c prior w) (w v : Word) (after : Instance n)
    (ok : run o t (some w) = .ok v after) :
    v = w ∧ Denotes c prior w ∧ Denotes c t.ty w ∧ d.box (after.slots d.index) = w := by
  simp only [run, access, hotFieldAccess, beq_eq_false_iff_ne.mpr miss, Bool.false_eq_true,
    Option.isSome_some, ↓reduceIte, execute, member, checked] at ok
  cases bits : d.unbox w with
  | none => simp [bits] at ok
  | some b =>
    cases accept : d.accepts w <;> cases pass : t.check w <;> simp [bits, accept, pass] at ok
    obtain ⟨rfl, rfl⟩ := ok
    exact ⟨rfl, old _ accept, valid.denotes _ pass, by simp [d.roundTrip _ _ bits]⟩

theorem ext_lens (miss : o.tid ≠ t.tid) (missing : o.members t.name = none)
    (w : Word) (pass : t.check w = true) :
    run o t (some w) = .ok w (o.put t.name w) ∧
    run (o.put t.name w) t none = .ok w (o.put t.name w) ∧
    (o.put t.name w).slots = o.slots ∧
    ∀ k, k ≠ t.name → (o.put t.name w).ext k = o.ext k := by
  simp [run, access, Instance.put, hotFieldAccess, miss, missing, execute, Option.elim, checked, pass]
  grind

theorem required_missing (miss : o.tid ≠ t.tid) (missing : o.members t.name = none)
    (absent : o.ext t.name = none) (required : t.optional = false) (empty : t.literal = none) :
    run o t none = .staleError := by
  simp [run, access, hotFieldAccess, missingFieldSeed, miss, missing, absent, required, empty, execute]

theorem defaults {c h} (valid : Faithful c h t) (miss : o.tid ≠ t.tid)
    (missing : o.members t.name = none) (absent : o.ext t.name = none) :
    run o t none = if t.optional then .ok VAL_UNDEFINED o else
      match t.literal with
      | some w => .ok w (o.put t.name w)
      | none => .staleError := by
  cases opt : t.optional
  · cases lit : t.literal with
    | none => simp [run, access, hotFieldAccess, missingFieldSeed, miss, missing, absent, opt, lit, execute]
    | some w =>
      simp [run, access, hotFieldAccess, missingFieldSeed, miss, missing, absent, opt, lit, execute,
        Option.elim, checked, valid.literal w lit]
  · simp [run, access, hotFieldAccess, missingFieldSeed, miss, missing, absent, opt, execute, checked, valid.optional opt]

/-! The production implementation of `hotInstanceOf`.

Admission freezes the class forest: driver/watch/watch.ts `classChange` restarts on an added, removed or changed superclass.
So a successor row needs no new place in the forest: crates/lith-runtime/src/isolate/units.rs `register_rows` gives it
its (strictly older) predecessor's preorder interval, and the dev miss path of emit/hot-reload/m5-hot-layout.ts `instanceTest` is
the ordinary interval test on the live table (`lith_hot_instanceof`). No owner or predecessor list exists at run time;
the theorem shows that this one test is the predicate. The owners are the live rows whose interval holds the receiver:
the preorder property of the forest numbering (mir `classNumbering`), which registration preserves by construction. -/

/-- A live TypeInfo row as the miss path reads it: its preorder interval and, for a successor row, the predecessor tid
    `lith_hot_register` named for it. -/
structure LiveRow where
  pre : Nat
  preEnd : Nat
  prior : Option Nat

/-- `register_rows` for a successor: the predecessor is a registered row whose interval it takes. -/
def Inherits (rows : List LiveRow) : Prop :=
  ∀ (t : Nat) (row : LiveRow) (p : Nat), rows[t]? = some row → row.prior = some p →
    ∃ old, rows[p]? = some old ∧ old.pre = row.pre ∧ old.preEnd = row.preEnd

/-- `lith_hot_instanceof`: the receiver row's preorder lies in the tested row's interval. -/
def intervalHit (rows : List LiveRow) (receiver tested : Nat) : Bool :=
  match rows[receiver]?, rows[tested]? with
  | some r, some c => decide (c.pre ≤ r.pre ∧ r.pre < c.preEnd)
  | _, _ => false

/-- The tested class's predecessor list, newest first (fuel bounds the walk). -/
def predecessorsOf (rows : List LiveRow) : Nat → Nat → List Nat
  | 0, _ => []
  | fuel + 1, t =>
    match rows[t]? with
    | some row =>
      match row.prior with
      | some p => p :: predecessorsOf rows fuel p
      | none => []
    | none => []

theorem predecessors_interval {rows : List LiveRow} (h : Inherits rows) :
    ∀ (fuel t : Nat) (c : LiveRow), rows[t]? = some c → ∀ p ∈ predecessorsOf rows fuel t,
      ∃ q, rows[p]? = some q ∧ q.pre = c.pre ∧ q.preEnd = c.preEnd := by
  intro fuel
  induction fuel with
  | zero => intro t c _ p hp; simp [predecessorsOf] at hp
  | succ n ih =>
    intro t c hc p hp
    simp only [predecessorsOf, hc] at hp
    cases hprior : c.prior with
    | none => simp [hprior] at hp
    | some q =>
      simp only [hprior, List.mem_cons] at hp
      obtain ⟨old, hold, hpre, hend⟩ := h t c q hc hprior
      rcases hp with rfl | hp
      · exact ⟨old, hold, hpre, hend⟩
      · obtain ⟨r, hr, rpre, rend⟩ := ih q old hold p hp
        exact ⟨r, hr, rpre.trans hpre, rend.trans hend⟩

theorem predecessors_absent (rows : List LiveRow) (fuel t : Nat) (h : rows[t]? = none) :
    predecessorsOf rows fuel t = [] := by
  cases fuel <;> simp [predecessorsOf, h]

/-- The runtime's single interval test on the registered table is `hotInstanceOf` with the full lineage. -/
theorem hot_instanceof_refines {rows : List LiveRow} (h : Inherits rows) (owners : List Int) (r c fuel : Nat)
    (forest : ∀ u : Nat, (u : Int) ∈ owners ↔ intervalHit rows r u = true) :
    hotInstanceOf true (intervalHit rows r c) owners ((predecessorsOf rows fuel c).map (fun p : Nat => (p : Int))) =
      intervalHit rows r c := by
  cases hit : intervalHit rows r c
  · simp only [hotInstanceOf, Bool.false_or, Bool.true_and]
    rw [List.any_eq_false]
    intro t ht hany
    obtain ⟨p, hp, rfl⟩ := List.mem_map.mp ht
    obtain ⟨u, hu, he⟩ := List.any_eq_true.mp hany
    have hup : u = (p : Int) := by simpa using he
    subst hup
    have phit := (forest p).mp hu
    cases hc : rows[c]? with
    | none => rw [predecessors_absent rows fuel c hc] at hp; exact absurd hp (List.not_mem_nil)
    | some crow =>
      obtain ⟨q, hq, qpre, qend⟩ := predecessors_interval h fuel c crow hc p hp
      have same : intervalHit rows r p = intervalHit rows r c := by
        unfold intervalHit
        rw [hq, hc]
        cases rows[r]? with
        | none => rfl
        | some rr => simp [qpre, qend]
      rw [same, hit] at phit
      exact Bool.false_ne_true phit
  · simp [hotInstanceOf]

-- Hit, miss and release controls (formerly in canaries/hot-canaries.mjs on the TS export), and the live table:
-- a successor row (1, prior 0) of class 0 and an unrelated new class 2.
#guard hotInstanceOf true false [42, 41] [52, 41] = true
#guard hotInstanceOf true false [42] [52, 41] = false
#guard hotInstanceOf false false [41] [41] = false
#guard hotInstanceOf false true [] [] = true
#guard intervalHit [⟨1, 2, none⟩, ⟨1, 2, some 0⟩, ⟨2, 3, none⟩] 1 0 = true
#guard intervalHit [⟨1, 2, none⟩, ⟨1, 2, some 0⟩, ⟨2, 3, none⟩] 0 1 = true
#guard intervalHit [⟨1, 2, none⟩, ⟨1, 2, some 0⟩, ⟨2, 3, none⟩] 2 0 = false
#guard predecessorsOf [⟨1, 2, none⟩, ⟨1, 2, some 0⟩, ⟨2, 3, none⟩] 4 1 = [0]

/-- Release keeps the ordinary interval test. -/
theorem release_instanceof (interval : Bool) (owners predecessors : List Int) :
    hotInstanceOf false interval owners predecessors = interval := by
  simp [hotInstanceOf]

end LithFormal.EngineHotReload.slowPath
