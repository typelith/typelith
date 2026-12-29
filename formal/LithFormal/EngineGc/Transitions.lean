import LithFormal.EmitRs

namespace LithFormal.EngineGc
open LithFormal.EmitRs

rs_def held_enabled (registry _target _pending : Bool) : Bool := registry
rs_def weak_enabled (table key : Bool) : Bool := if table then key else false
theorem weak_enabled_eq (a b : Bool) : weak_enabled a b = (a && b) := by cases a <;> rfl
rs_def subtract_weak (count : UInt64) : Option UInt64 := checkedSub count 1
rs_def weak_drop (table key : Bool) : UInt32 := if weak_enabled table key then 0 else 1
rs_def requeue (live counted : Bool) (_saved updated : UInt64) : Bool :=
  if updated = 0 then (if live then counted else false) else false

rs_enum Decision (Keep, Fire, Cancel)
rs_def classify_finalizer (registry target pending : Bool) : Decision :=
  if registry then
    if pending then Decision.Keep else if target then Decision.Keep else Decision.Fire
  else Decision.Cancel

def Classification (r t p : Bool) (d : Decision) : Prop :=
  (d = .Cancel ↔ r = false) ∧ (d = .Fire ↔ r ∧ t = false ∧ p = false)

theorem classify_exact (r t p : Bool) :
    Classification r t p (classify_finalizer r t p) := by
  cases r <;> cases t <;> cases p <;> simp [Classification, classify_finalizer]

end LithFormal.EngineGc
