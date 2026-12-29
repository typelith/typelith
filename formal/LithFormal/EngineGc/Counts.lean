import LithFormal.EngineGc.Transitions

namespace LithFormal.EngineGc
open LithFormal.EmitRs

/-! One incoming record per slot (including repeats and self-edges). The four
weak observations and the stack snapshot are intentionally distinct from
the external counted roots. A static key has no managed node ID. -/
inductive ExternalRoot where
  | job | pin | scheduler

inductive Owner where
  | slot (source : Nat)
  | weakValue (table : Nat) (key : Option Nat)
  | active (registry : Nat)
  | pending (registry : Nat)
  | cleanup (registry : Nat)
  | weakKey | weakRefTarget | finTarget | token
  | external (kind : ExternalRoot)
  | stack

inductive Charge where
  | strong | weak | active | pending | outside | ignored
  deriving DecidableEq

def charge : Owner → Charge
  | .slot _ | .cleanup _ => .strong
  | .weakValue .. => .weak
  | .active _ => .active
  | .pending _ => .pending
  | .external _ => .outside
  | .weakKey | .weakRefTarget | .finTarget | .token | .stack => .ignored

def physical : Owner → Bool
  | .slot _ | .cleanup _ | .weakValue .. | .active _ | .pending _ | .external _ => true
  | _ => false

def internal : Owner → Bool
  | .slot _ | .cleanup _ | .weakValue .. | .active _ | .pending _ => true
  | _ => false

def multiplicity (xs : List Owner) (c : Charge) := xs.countP (fun x => decide (charge x = c))

theorem ownership_partition (xs : List Owner) :
    xs.countP physical = xs.countP internal + multiplicity xs .outside ∧
    xs.countP internal = multiplicity xs .strong + multiplicity xs .weak +
      (multiplicity xs .active + multiplicity xs .pending) ∧
    xs.length = xs.countP physical + multiplicity xs .ignored := by
  unfold multiplicity
  induction xs with
  | nil => decide
  | cons x xs ih =>
    simp only [charge] at ih
    cases x <;> simp only [List.countP_cons, List.length_cons, physical, internal, charge] <;>
      simp <;> omega

theorem subtract_weak_exact (x : UInt64) :
    (subtract_weak x).map UInt64.toNat =
      if x.toNat = 0 then none else some (x.toNat - 1) := by
  have h := x.toNat_lt_size
  change x.toNat < 2 ^ 64 at h
  simp [subtract_weak, checkedSub, instWordUInt64]
  split
  · rename_i hpos
    rw [if_neg (by omega)]
    simp [UInt64.ofInt]
    omega
  · rw [if_pos (by omega)]

theorem weak_drop_exact (table key : Bool) :
    (weak_drop table key).toNat = (if !table || !key then 1 else 0) ∧
    weak_enabled table key = (table && key) := by
  cases table <;> cases key <;> decide

/-- CSR endpoint checks and the incoming ownership projection of the
snapshot. The physical count includes the externally held occurrences. -/
structure CountSnapshot where
  n : Nat
  offsets : List Nat
  edges : List Nat
  incoming : Fin n → List Owner
  saved : Fin n → UInt64

def validOwner (n : Nat) : Owner → Bool
  | .slot x | .cleanup x | .active x | .pending x => decide (x < n)
  | .weakValue table key => decide (table < n) && (key.map (fun k => decide (k < n))).getD true
  | _ => true

/-- Match incoming strong slots against the actual CSR row, by multiplicity. -/
def row (g : CountSnapshot) (src : Fin g.n) : List Nat :=
  let a := g.offsets[src.val]?.getD 0
  let b := g.offsets[src.val + 1]?.getD 0
  (g.edges.drop a).take (b - a)

def strongFrom (src : Nat) : Owner → Bool
  | .slot x | .cleanup x => x == src
  | _ => false

def GraphWellFormed (g : CountSnapshot) : Prop :=
  (∀ i, (g.saved i).toNat = (g.incoming i).countP physical) ∧
  g.offsets.length = g.n + 1 ∧ g.offsets.head? = some 0 ∧
  g.offsets.getLast? = some g.edges.length ∧ g.offsets.Pairwise (· ≤ ·) ∧
  (∀ x ∈ g.edges, x < g.n) ∧
  (∀ i, (g.incoming i).all (validOwner g.n) = true) ∧
  ∀ src dst : Fin g.n,
    (g.incoming dst).countP (strongFrom src.val) = (row g src).count dst.val

instance (g : CountSnapshot) : Decidable (GraphWellFormed g) := by
  unfold GraphWellFormed
  infer_instance

def subtractInternal (step : UInt64 → Option UInt64) : Nat → UInt64 → Option UInt64
  | 0, x => some x
  | n + 1, x => (step x).bind (subtractInternal step n)

theorem subtract_all_exact (n : Nat) (x : UInt64) :
    (subtractInternal subtract_weak n x).map UInt64.toNat =
      if n ≤ x.toNat then some (x.toNat - n) else none := by
  induction n generalizing x with
  | zero => simp [subtractInternal]
  | succ n ih =>
    have h := subtract_weak_exact x
    rw [subtractInternal]
    cases e : subtract_weak x with
    | none =>
      simp [e] at h
      simp [h]
    | some y =>
      simp [e] at h
      change (subtractInternal subtract_weak n y).map UInt64.toNat = _
      rw [ih]
      split <;> split <;> first | rfl | omega | congr 1; omega

/-! The collector reads each object once. While it walks the heap, an edge may debit a slot before that slot's own
    header is read, so the running residual wraps. The top bit of the finished residual tells an underflow. -/
inductive Touch where
  | header (count : UInt32)
  | edge

def Touch.step (residual : UInt32) : Touch → UInt32
  | .header count => residual + count
  | .edge => residual - 1

private theorem edges_step (k : Nat) (x : UInt32) :
    (List.replicate k Touch.edge).foldl Touch.step x = x - UInt32.ofNat k := by
  induction k generalizing x with
  | zero => simp
  | succ k ih =>
    rw [List.replicate_succ, List.foldl_cons, ih, Touch.step]
    apply UInt32.toNat_inj.mp
    simp only [UInt32.toNat_sub, UInt32.toNat_ofNat', UInt32.reduceToNat]
    omega

/-- The single pass gives what `validate_input` specifies, wherever the header falls among the edges. The bounds are
    per object: a count below the immortal one covers every edge. The host treats a pinned object as a root where more
    edges could reach it. -/
theorem one_pass_residual_exact (before after : Nat) (saved : UInt32)
    (counted : saved.toNat ≤ 2 ^ 30) (edges : before + after < 2 ^ 30) :
    let residual := (List.replicate before Touch.edge ++ Touch.header saved :: List.replicate after Touch.edge).foldl
      Touch.step 0
    (if residual.toNat < 2 ^ 31 then some residual.toNat else none) =
      (subtractInternal subtract_weak (before + after) saved.toUInt64).map UInt64.toNat := by
  intro residual
  have value : residual.toNat = (2 ^ 32 + saved.toNat - (before + after)) % 2 ^ 32 := by
    simp only [residual, List.foldl_append, List.foldl_cons, edges_step, Touch.step,
      UInt32.toNat_sub, UInt32.toNat_add, UInt32.toNat_ofNat', UInt32.reduceToNat]
    omega
  rw [subtract_all_exact, value, UInt32.toNat_toUInt64]
  split <;> split <;> simp only [Option.some.injEq, reduceCtorEq] <;> omega

theorem subtract_internal_exact (g : CountSnapshot) (wf : GraphWellFormed g) (i : Fin g.n) :
    (subtractInternal subtract_weak ((g.incoming i).countP internal) (g.saved i)).map
      UInt64.toNat = some (multiplicity (g.incoming i) .outside) := by
  rw [subtract_all_exact, wf.1 i, (ownership_partition (g.incoming i)).1]
  simp

def keptInternal (enabled : Bool → Bool → Bool) (live : Nat → Bool) : Owner → Bool
  | .slot x | .cleanup x | .active x | .pending x => live x
  | .weakValue table key => enabled (live table) ((key.map live).getD true)
  | _ => false

def debit (drop : Bool → Bool → UInt32) (live : Nat → Bool) : Owner → Nat
  | .slot x | .cleanup x | .active x | .pending x => if live x then 0 else 1
  | .weakValue table key => (drop (live table) ((key.map live).getD true)).toNat
  | _ => 0

theorem drop_partition (live : Nat → Bool) (xs : List Owner) :
    xs.countP internal = xs.countP (keptInternal weak_enabled live) + (xs.map (debit weak_drop live)).sum := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    cases x <;> simp only [List.countP_cons, List.map_cons, List.sum_cons,
      debit, keptInternal, weak_enabled, internal, (weak_drop_exact _ _).1] <;>
      simp [ih]
    all_goals split <;> simp_all <;> first | omega | grind

def SurvivorCountsExact (enabled : Bool → Bool → Bool) (live : Nat → Bool) (xs : List Owner) (updated : Nat) : Prop :=
  (∀ table key, enabled table key = (table && key)) ∧
  updated = xs.countP (keptInternal enabled live) + multiplicity xs .outside

theorem survivor_counts_exact (g : CountSnapshot) (wf : GraphWellFormed g) (i : Fin g.n)
    (live : Nat → Bool) :
    let drop := ((g.incoming i).map (debit weak_drop live)).sum
    drop ≤ (g.saved i).toNat ∧
    SurvivorCountsExact weak_enabled live (g.incoming i) ((g.saved i).toNat - drop) := by
  dsimp [SurvivorCountsExact]
  rw [wf.1 i, (ownership_partition (g.incoming i)).1,
    drop_partition live]
  exact ⟨by omega, fun a b => (weak_drop_exact a b).2, by omega⟩

/-- Trial deletion (`solver.rs` `validate_input`): one checked step per internal occurrence never underflows,
    and its residual is the exact survivor count when no internal owner survives. -/
theorem trial_deletion_exact (g : CountSnapshot) (wf : GraphWellFormed g) (i : Fin g.n) :
    ∃ residual, subtractInternal subtract_weak ((g.incoming i).countP internal) (g.saved i) = some residual ∧
      SurvivorCountsExact weak_enabled (fun _ => false) (g.incoming i) residual.toNat := by
  obtain ⟨residual, run, value⟩ := Option.map_eq_some_iff.mp (subtract_internal_exact g wf i)
  refine ⟨residual, run, fun a b => (weak_drop_exact a b).2, ?_⟩
  have none_kept : (g.incoming i).countP (keptInternal weak_enabled fun _ => false) = 0 := by
    rw [List.countP_eq_zero]
    intro x _
    cases x <;> simp [keptInternal, weak_enabled]
  omega

/-- A leaf cannot supply a strong slot to any node (even itself). Releasing one
    count per dead incoming occurrence after solving the other rows gives the
    same residual as trial deletion, including duplicated slots and outside pins. -/
theorem leaf_excluded_exact (g : CountSnapshot) (wf : GraphWellFormed g) (i : Fin g.n)
    (leaf : row g i = []) (live : Nat → Bool) :
    let releases := ((g.incoming i).map (debit weak_drop live)).sum
    (∀ dst, (g.incoming dst).countP (strongFrom i.val) = 0) ∧
    (subtractInternal subtract_weak releases (g.saved i)).map UInt64.toNat =
      some ((g.incoming i).countP (keptInternal weak_enabled live) +
        multiplicity (g.incoming i) .outside) := by
  intro releases
  obtain ⟨bound, exactCount⟩ := survivor_counts_exact g wf i live
  constructor
  · intro dst
    rw [wf.2.2.2.2.2.2.2 i dst, leaf]
    simp
  · rw [subtract_all_exact, if_pos bound, exactCount.2]

def ZctConsistent (live counted : Bool) (updated : UInt64) (member : Bool) : Prop :=
  member = true ↔ live = true ∧ counted = true ∧ updated.toNat = 0

theorem survivor_zero_rc_in_zout (live counted : Bool) (saved updated : UInt64) :
    ZctConsistent live counted updated (requeue live counted saved updated) := by
  simp [ZctConsistent, requeue, and_assoc, and_comm, ← UInt64.toNat_inj]


/-- Final checked subtraction and registration use exactly the same survivor
count, including when the last owner was lost this round. -/
theorem reconcile_and_requeue (g : CountSnapshot) (wf : GraphWellFormed g) (i : Fin g.n)
    (live : Nat → Bool) (h : live i.val = true) :
    let drop := ((g.incoming i).map (debit weak_drop live)).sum
    ∃ updated, checkedSub (g.saved i) (UInt64.ofNat drop) = some updated ∧
      SurvivorCountsExact weak_enabled live (g.incoming i) updated.toNat ∧
      (requeue (live i.val) true (g.saved i) updated = true ↔
        (g.incoming i).countP (keptInternal weak_enabled live) +
          multiplicity (g.incoming i) .outside = 0) := by
  intro drop
  obtain ⟨le, exactCount⟩ := survivor_counts_exact g wf i live
  have bound := (g.saved i).toNat_lt_size
  change (g.saved i).toNat < 2 ^ 64 at bound
  change drop ≤ (g.saved i).toNat at le
  have small : (UInt64.ofNat drop).toNat = drop := by
    simp [Nat.mod_eq_of_lt (show drop < 2 ^ 64 by omega)]
  let updated := UInt64.ofInt ((g.saved i).toNat - (drop : Int))
  have value : updated.toNat = (g.saved i).toNat - drop := by
    simp [updated, UInt64.ofInt]
    omega
  refine ⟨updated, ?_, ?_, ?_⟩
  · simp [checkedSub, instWordUInt64, small, updated]
    omega
  · rw [value]
    exact exactCount
  · have z := survivor_zero_rc_in_zout (live i.val) true (g.saved i) updated
    rw [← exactCount.2, ← value]
    simpa [ZctConsistent, h] using z

end LithFormal.EngineGc
