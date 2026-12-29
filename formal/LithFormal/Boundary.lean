import Std

namespace LithFormal.Abi

def alignUp (n a : Nat) : Nat := (n + a - 1) / a * a

namespace Boundary

-- V1 uses strings, never enum ordinals. The producer always writes both
-- optional modes (a missing mode on input means capture / borrow).
def vocab : List (String × List String) := [
  ("ParamRole", ["arg", "isolate", "heap", "birth", "out"]),
  ("EscapeMode", ["capture", "nocapture", "returns"]),
  ("OwnershipMode", ["borrow", "consume_linear", "shared_retain"]),
  ("AbiReturn.convention", ["direct", "status_out", "value_exc_sentinel", "nullable_ptr"]),
  ("records.projection", ["object", "class"])]

def convention (kind : String) (outs : Nat) : Option String :=
  match outs with
  | 0 => some (if kind == "Value" then "value_exc_sentinel" else
      if kind == "ObjectPtr" then "nullable_ptr" else "direct")
  | 1 => if kind == "Status" then some "status_out" else none
  | _ => none

theorem statusOut (k : String) (n : Nat) :
    convention k n = some "status_out" ↔ k = "Status" ∧ n = 1 := by
  match n with
  | 0 => simp [convention]; split <;> first | decide | (split <;> decide)
  | 1 => simp [convention]
  | n + 2 => simp [convention]

structure Param where
  name : String
  kind : String
  role : String := "arg"
  escape : String := "capture"
  ownership : String := "borrow"

structure Entry where
  symbol : String
  params : List Param
  result : String
  pointee : String := ""

def heap : Param := { name := "heap", kind := "HeapPtr", role := "heap" }
def localArg (name kind : String) : Param := { name, kind, escape := "nocapture" }
def block (ownership : String) : Param := { name := "block", kind := "SharedBlockHandle", ownership }

def shared : List Entry := [
  { symbol := "lithrt_shared_new", params := [{ name := "length", kind := "usize" },
      localArg "data" "RawPtr"], result := "SharedBlockHandle" },
  { symbol := "lithrt_shared_acquire", params := [heap, localArg "value" "Value",
      localArg "data" "RawPtr", localArg "length" "RawPtr"], result := "SharedBlockHandle" },
  { symbol := "lithrt_shared_retain", params := [block "shared_retain"], result := "SharedBlockHandle" },
  { symbol := "lithrt_shared_release", params := [block "consume_linear"], result := "void" },
  { symbol := "lithrt_bytes_from_shared", params := [heap, block "shared_retain",
      { name := "birth", kind := "u32", role := "birth" }], result := "ObjectPtr", pointee := "BytesObject" }]

def admits (field value : String) : Bool :=
  vocab.any fun (key, values) => key == field && values.contains value

def validParam (p : Param) : Bool :=
  admits "ParamRole" p.role && admits "EscapeMode" p.escape && admits "OwnershipMode" p.ownership &&
  (match p.role with
   | "heap" => p.kind == "HeapPtr"
   | "isolate" => p.kind == "IsolatePtr"
   | "birth" => p.kind == "u32"
   | _ => true) &&
  (p.kind != "RecordOutPtr" || p.role == "out") &&
  (p.kind == "SharedBlockHandle" ||
    p.ownership == (if p.role == "arg" && ["DetachedHandle", "OwnedIsolateRef"].contains p.kind
                   then "consume_linear" else "borrow"))

theorem sharedModes : shared.all (fun e => e.params.all validParam) = true := by decide

theorem recordOutOnly (p : Param) (ok : validParam p = true) (h : p.kind = "RecordOutPtr") :
    p.role = "out" := by
  simp [validParam, h] at ok
  grind

theorem sharedOwnership :
    shared.length = 5 ∧ (shared.map (·.symbol)).Nodup ∧
    ((shared.flatMap (·.params)).filter (·.kind == "SharedBlockHandle")).map (·.ownership) =
      ["shared_retain", "consume_linear", "shared_retain"] := by decide

inductive Carrier where
  | boolean | u32 | i64 | f64 | string | bytes
  deriving DecidableEq

def carriers : List (String × Carrier) := [("bool", .boolean), ("u32", .u32), ("i64", .i64),
  ("f64", .f64), ("LithString", .string), ("OwnedBytes", .bytes)]
def width : Carrier → Nat
  | .boolean => 1
  | .u32 => 4
  | _ => 8
def owner : Carrier → String
  | .string | .bytes => "consume_linear"
  | _ => "borrow"

theorem rootedWords :
    carriers.filter (fun (_, c) => owner c == "consume_linear") =
      [("LithString", .string), ("OwnedBytes", .bytes)] ∧
    width .string = 8 ∧ width .bytes = 8 := by decide

-- RecordOut stores presence at the previous end and managed Value words
-- (never a Rust container) at the aligned payload offset.
def payload (stop : Nat) (opt : Bool) (c : Carrier) :=
  alignUp (stop + opt.toNat) (width c)

theorem payloadSafe (stop : Nat) (opt : Bool) (c : Carrier) :
    stop + opt.toNat ≤ payload stop opt c ∧ payload stop opt c % width c = 0 := by
  cases c <;> simp [payload, alignUp, width] <;> omega

end Boundary
end LithFormal.Abi
