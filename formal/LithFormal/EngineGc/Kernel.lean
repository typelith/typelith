import LithFormal.EngineGc.Workspace
import LithFormal.EngineGc.Counts
import LithFormal.EngineGc.Closure
import LithFormal.EngineGc.Page

namespace LithFormal.EngineGc

-- Lower the two borrows separately. The first produces the residual count
-- vector and builds the indices. Failure never publishes an Output prefix.
def validate_input (g : CountSnapshot) (i : Fin g.n) : Option UInt64 :=
  if GraphWellFormed g then
    subtractInternal subtract_weak ((g.incoming i).countP internal) (g.saved i)
  else none

theorem validated_count (g : CountSnapshot) (wf : GraphWellFormed g) (i : Fin g.n) :
    (validate_input g i).map UInt64.toNat = some (multiplicity (g.incoming i) .outside) := by
  rw [validate_input, if_pos wf]
  exact subtract_internal_exact g wf i

-- Construct the propagation rows from the same occurrences used for
-- subtraction. A permanent key needs only the table watch. Target identity
-- affects classification but not tracing, so its projection is erased here.
private def index? (n i : Nat) : Option (Fin n) := if h : i < n then some ⟨i, h⟩ else none

def traceRows (snap : CountSnapshot) : TraceGraph snap.n :=
  let rows := (List.finRange snap.n).flatMap fun dst =>
    (snap.incoming dst).map fun owner => (dst, owner)
  let strong := rows.filterMap fun (dst, owner) => match owner with
    | .slot src | .cleanup src => (index? snap.n src).map (·, dst)
    | _ => none
  let fin := rows.filterMap fun (dst, owner) => match owner with
    | .active src => (index? snap.n src).map fun r => FinEntry.mk r r dst false
    | .pending src => (index? snap.n src).map fun r => FinEntry.mk r r dst true
    | _ => none
  let weak := rows.filterMap fun (dst, owner) => match owner with
    | .weakValue src k => do
      let table ← index? snap.n src
      let key ← index? snap.n (k.getD src)
      return Watch.mk table key dst
    | _ => none
  ⟨strong, fin, weak⟩

-- Interpret the two worklist drains on the same graph. The counts in
-- the second component are evaluated on the final marks, never the
-- intermediate roots. The shell projects node IDs to owner slots.
open Classical in
theorem solve_exact (snap : CountSnapshot) (wf : GraphWellFormed snap)
    (stack zct : Marks snap.n) :
    let ext := fun i => ((validate_input snap i).map UInt64.toNat).getD 0
    let r := initialRoots ext (fun i => (snap.saved i).toNat) stack zct
    ∃ live, ReachableClosure (traceRows snap) (fun v => r v ∨ stack v) live ∧
      ∀ i : Fin snap.n,
        let mark := fun v => if h : v < snap.n then decide (live ⟨v, h⟩) else false
        let drop := ((snap.incoming i).map (debit weak_drop mark)).sum
        SurvivorCountsExact weak_enabled mark (snap.incoming i) ((snap.saved i).toNat - drop) := by
  intro ext r
  obtain ⟨_, live, _, _, _, _, closed⟩ :=
    two_phase_exact (traceRows snap) ext (fun i => (snap.saved i).toNat) stack zct
  exact ⟨live, closed, fun i => (survivor_counts_exact snap wf i _).2⟩

end LithFormal.EngineGc
