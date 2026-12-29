import LithFormal.EngineGc.Kernel

/-! One table and one key own a weak value. The key also holds the value through
a finalizer. The value owns a leaf. Only the value may require the second drain. -/
open LithFormal.EngineGc

def main : IO Unit := do
  for table in [false, true] do
    for key in [false, true] do
      for stack in [false, true] do
        for pending in [false, true] do
          let owners := [Owner.weakValue 0 (some 1), if pending then .pending 1 else .active 1]
          let mark := fun (i : Nat) => if i = 0 then table else key
          let rc := 2 - (owners.map (debit weak_drop mark)).sum
          let early := initial_root 0 2 stack false || owners.any (keptInternal weak_enabled mark)
          let live := early || stack
          let action := classify_finalizer key table pending
          let fire := match action with | .Fire => true | _ => false
          let cancel := match action with | .Cancel => true | _ => false
          let zero := requeue live true 2 rc.toUInt64
          IO.println s!"{live} {stack && !early} {!weak_enabled table key} {fire} {cancel} {if live then rc else 0} {zero}"
