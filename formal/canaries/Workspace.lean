import LithFormal.EngineGc.Kernel

/-! Oracle for the emitted CSR workspace. Enumerate all external, ZCT and
stack masks and both finalizer states on a four-node multigraph. -/
open LithFormal.EngineGc

private def snap (ext : Nat) (pending : Bool) : CountSnapshot :=
  let incoming : Fin 4 → List Owner := fun i : Fin 4 =>
    (if ext.testBit i.val then [.external .pin] else []) ++
    match i.val with
    | 0 => [.slot 0]
    | 1 => [.slot 0, .slot 0]
    | 2 => [.weakValue 1 (some 0)]
    | _ => [if pending then .pending 2 else .active 2]
  ⟨4, [0,3,3,3,3], [0,1,1], incoming, fun i => UInt64.ofNat ((incoming i).countP physical)⟩

-- Iterate the relation on traceRows, independently of queue and wait-list order.
private def close {n} (g : TraceGraph n) (seed : Fin n → Bool) : Fin n → Bool :=
  let rows := (List.range n).foldl (fun (live : List Bool) _ =>
    let hit := fun i : Fin n => live[i.val]?.getD false
    (List.finRange n).map fun v =>
      hit v || g.strong.any (fun (s,d) => d == v && hit s) ||
      g.fin.any (fun f => f.held == v && hit f.reg) ||
      g.weak.any (fun w => w.value == v && hit w.table && hit w.key))
    ((List.finRange n).map seed)
  fun v => rows[v.val]?.getD false

def main : IO Unit := do
  for ext in [:16] do
    for pending in [false,true] do
      let g := snap ext pending
      let ids := List.finRange g.n
      let rows := traceRows g
      let counts := ids.map (validate_input g)
      if counts.any Option.isNone then throw (IO.userError "invalid oracle graph")
      for mask in [:256] do
        let stack := fun i : Fin g.n => mask.testBit i.val
        let first := close rows fun i => initial_root (counts[i.val]?.join.getD 0)
          (g.saved i) (stack i) (mask.testBit (4+i.val))
        let live := close rows fun i => first i || stack i
        let hit := fun i => if h : i < g.n then live ⟨i,h⟩ else false
        let bit := fun b : Bool => if b then 1 else 0
        let action := match classify_finalizer (hit 2) (hit 0) pending with
          | .Cancel => 1 | .Fire => 2 | .Keep => 0
        let header := [ext, bit pending, mask, bit (ids.any fun i => stack i && !first i),
          action, (weak_drop (hit 1) (hit 0)).toNat]
        let nodes := ids.flatMap fun i =>
          let drop := ((g.incoming i).map (debit weak_drop hit)).sum
          let rc := (g.saved i).toNat - drop
          [bit (live i), rc, bit (requeue (live i) true (g.saved i) (UInt64.ofNat rc))]
        IO.println (String.intercalate " " ((header ++ nodes).map toString))
