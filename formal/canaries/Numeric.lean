import LithFormal.EngineValueOpt.NumericRefinement

open LithFormal.EngineValueOpt

def main (args : List String) : IO Unit := do
  for arg in args do
    let w := BitVec.ofNat 64 arg.toNat!
    let v := lower32 w
    let eq := foldStrictEq (strictEqSense BOP_EQ).get! w (0 : Word)
    let ne := foldStrictEq (strictEqSense BOP_NE).get! w (0 : Word)
    IO.println s!"{v.toInt} {v.toNat} {(v &&& 255).toInt} {(v ^^^ 7).toInt} {(~~~v).toInt} {(v <<< 3).toInt} {(v.sshiftRight 3).toInt} {(v >>> 3).toNat} {((1 : BitVec 32) <<< (v &&& 31)).toInt} {eq} {ne}"
  for z in [-INT_LIMIT, -SAFE_INT, -1, 0, 1, SAFE_INT, INT_LIMIT] do
    for d in [-1, 1] do
      let x : IntRange := ⟨z,z⟩
      let y : IntRange := ⟨d,d⟩
      for r in [saturatedRange BOP_ADD x y, saturatedRange BOP_ADD y x, saturatedRange BOP_SUB x y,
                binopRange BOP_ADD x y, binopRange BOP_SUB x y, binopRange BOP_MUL x x] do
        match r with
        | some t => IO.println s!"{t.lo} {t.hi}"
        | none => IO.println "none"
