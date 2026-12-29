import LithFormal.EngineTypes.GuardAdmission

open LithFormal LithFormal.EngineTypes

private def ctx : GuardCtx where
  getType t := match t with
    | 1 => some .number
    | 2 => some .string
    | 3 => some (.tuple [⟨TUP_REQ, 1⟩, ⟨TUP_OPT, 2⟩] false)
    | 4 => some (.tuple [⟨TUP_REQ, 1⟩, ⟨TUP_REST, 2⟩] false)
    | 5 => some (.class "m#Base" [])
    | 6 => some (.class "m#Child" [])
    | 7 => some (.intersection [3, 4])
    | 8 => some (.iface "lib#Number" [] ADMITS_NUMBER)
    | 9 => some (.machine MACH_I64)
    | 10 => some (.box 12)
    | 11 => some (.box 1)
    | 12 => some .unknown
    | 13 => some (.tuple [⟨TUP_REQ, 13⟩] false)
    | _ => none
  ifaceBody _ := none
  ifaceInProgram _ := false
  rtBinding _ := .plain

private def num := Abi.DOUBLE_OFFSET
private def str : Spec.Word := 4096

private def world : GuardWorld where
  tid w := match w.toNat with
    | 4096 => Abi.TYPE_ASCII_STRING.toNat
    | 4100 => 41
    | 4101 => 42
    | 4102 => 43
    | 4103 => 44
    | 4110 => Abi.TYPE_BOXED_I64.toNat
    | 4111 => Abi.TYPE_CAPTURED_VALUE.toNat
    | _ => Abi.TYPE_VALUE_ARRAY.toNat
  count := 44
  preorder k := if k == 44 then 41 else k
  classInfo d := if d == "m#Base" then ⟨none, 41, 43⟩ else ⟨some 42, 42, 43⟩
  callable _ := false
  literalEq _ _ := false
  elements w := match w.toNat with
    | 4121 => [num]
    | 4122 => [num, str]
    | 4123 => [num, Abi.VAL_UNDEFINED]
    | 4124 => [num, num]
    | 4125 => [num, str, str]
    | 4126 => [str]
    | _ => []

private def cases : List (Int × Nat × Bool × List Spec.Word) := [
  (1, REP_VALUE, false, [num, str, Abi.VAL_TRUE]),
  (2, REP_REF, false, [str, num]),
  (3, REP_REF, false, [4120, 4121, 4122, 4123, 4124, 4125, 4126, str]),
  (4, REP_REF, false, [4121, 4122, 4123, 4124, 4125]),
  (5, REP_REF, false, [4100, 4101, 4102, 4103]),
  (6, REP_REF, false, [4100, 4101, 4102]),
  (7, REP_REF, false, [4122, 4123, 4125]),
  (8, REP_VALUE, false, [num, Abi.VAL_TRUE, str]),
  (9, REP_I64, false, [4110, 4111, num, str]),
  (10, REP_REF, false, [4110, 4111, str]),
  (11, REP_REF, false, [4110, 4111, str]),
  (12, REP_I64, false, [4110, 4111, num]),
  (13, REP_REF, false, [4120, 4121, 4122]),
  (MTY_NUMBER, REP_I32, false, [num, str]),
  (MTY_UNKNOWN, REP_BOOL, false, [num, Abi.VAL_TRUE]),
  (MTY_UNKNOWN, REP_F32, false, [num, str]),
  (MTY_UNKNOWN, REP_REF, false, [num, str]),
  (2, REP_REF, true, [Abi.VAL_UNDEFINED, str]),
  (2, REP_VALUE, true, [Abi.VAL_UNDEFINED, str]),
  -- Reuse the same cached string guard after an optional call.
  (2, REP_VALUE, false, [Abi.VAL_UNDEFINED])]

def main : IO Unit := do
  for (t, rep, optional, xs) in cases do
    for x in xs do
      IO.println s!"{t} {rep} {optional} {x.toNat} {runChecked ctx world 8 t rep optional x}"
