import LithFormal.EmitTs

/-! Regression tests of the `ts_def` translator (EmitTs.lean): what it must reject and what it must emit.
Everything lives in the throw-away output file `selftest.gen.ts`, which no generator writes and `Audit.lean` skips. -/

set_option lith.tsFile "selftest.gen.ts"

namespace LithFormal.EmitTsTests
open Lean Elab Command LithFormal.EmitTs

/-- The command must log an error containing the text; the error is swallowed, anything else is a test failure. -/
elab "expect_error " needle:str " in " cmd:command : command => do
  let saved := (← get).messages
  modify fun s => { s with messages := {} }
  try elabCommand cmd catch _ => pure ()
  let logged := (← get).messages
  modify fun s => { s with messages := saved }
  let texts ← logged.toList.mapM (·.toString)
  unless texts.any (fun t => (t.splitOn needle.getString).length > 1) do
    throwError "expected an error containing \"{needle.getString}\", got {texts}"

expect_error "Nat subtraction truncates" in
ts_def badSub (a b : Nat) : Nat := a - b

expect_error "== on" in
ts_def badEq (a b : List Nat) : Bool := a == b

expect_error "nested pattern" in
ts_def badNested (o : Option (Option Nat)) : Nat :=
  match o with
  | some (some x) => x
  | _ => 0

expect_error "power of two" in
ts_def badBits (w : Int) : Bool := hasBits w 3

expect_error "outside int32" in
ts_def badMask (w : Nat) : Nat := w &&& 4294967295

private ts_def hidden (n : Nat) : Nat := n + 1
ts_def usesHidden (n : Nat) : Nat := hidden n

ts_def allPositive (xs : List Nat) : Bool :=
  match xs with
  | [] => true
  | x :: rest => x > 0 && allPositive rest

ts_def findFrom (target : Nat) (xs : List Nat) : Bool :=
  match xs with
  | [] => false
  | x :: rest => x == target || findFrom target rest

ts_def emptyList (n : Nat) : List Nat := if n == 0 then [] else [n]

def renderedAll : List (String × String) := ts_rendered
def rendered : String := ((renderedAll.find? (·.1 == "selftest.gen.ts")).map (·.2)).getD ""
def has (needle : String) : Bool := (rendered.splitOn needle).length > 1

-- the translator rejected the five bad definitions (they are absent), and emitted the good ones as loops
#guard !has "badSub" && !has "badEq" && !has "badNested" && !has "badBits" && !has "badMask"
#guard has "export function allPositive" && has "for (;;)" && has "xs_off += 1;" && has "if (!(x > 0)) return false;"
#guard has "if (x === target) return true;"
#guard !has "slice(1)"
-- private: emitted without `export`, and not exported through the audit
#guard has "\nfunction hidden(" && !has "export function hidden"
#guard has "EMPTY_LIST" && has "const EMPTY_LIST"

end LithFormal.EmitTsTests

namespace LithFormal.EmitTsTests
open LithFormal.EmitTs

-- Execute the printer's test-only output against these very definitions.
ts_def signedProbe (w : Int) (k : Nat) : Int := w >>> k
ts_def byteProbe (w : Int) : Int := (w >>> 8) % 256
ts_def flagProbe (w : Int) : Bool := hasBits w 1073741824
ts_def defaultProbe (xs : List Int) (i : Int) : Int := wordAt xs i (-17)
ts_def countProbe (xs : List Int) (n : Int) : Int :=
  countBelow n (fun i => wordAt xs i (-17) < 0)
ts_def anyProbe (xs : List Int) (n : Int) : Bool :=
  anyBelow n (fun i => wordAt xs i (-17) == 0)
ts_def allProbe (xs : List Int) (n : Int) : Bool :=
  allBelow n (fun i => wordAt xs i (-17) >= 0)

def probes : List (String × String) := ts_rendered

end LithFormal.EmitTsTests
