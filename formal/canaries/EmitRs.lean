import LithFormal.EmitRs

open LithFormal.EmitRs

rs_enum Status (Ready, Done)
rs_struct Cell (count : UInt32, flag : Status)
rs_def choose (ok : Bool) (x : Cell) : Status :=
  if ok then x.flag else Status.Done
rs_def lower (x : UInt32) : UInt32 := saturatingSub x 1
rs_def cell (n : UInt32) : Cell := Cell.mk n Status.Ready
rs_def debit (x : UInt64) (y : UInt64) : Option UInt64 := checkedSub x y
rs_def shift (x : Int32) (y : Int32) : Int32 := saturatingSub x y

#guard debit 1 2 == none
#guard lower 0 == 0
#guard shift 2147483647 (-1) == 2147483647

def main : IO Unit := IO.print rs_rendered
