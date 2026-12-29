import LithFormal.EmitAbi
import LithFormal.EngineGc.Kernel
import LithFormal.EngineTypes.TypsCompare
import LithFormal.EngineTypes.GuardAdmission
import LithFormal.EngineTypes.TypeEntry
import LithFormal.EngineTypes.Subtype
import LithFormal.EngineTypes.SubtypeReplay
import LithFormal.EngineValueOpt.BitAndOptRules
import LithFormal.EngineMirCert.MirCertChecker
import LithFormal.EngineMirCert.Execution
import LithFormal.EngineMirCert.StackProjection
import LithFormal.EngineMirCert.ReturnType
import LithFormal.EngineHotReload.HotAdmit
import LithFormal.EngineHotReload.HotCommitPlan

/-! `lake exe lith-formal-gen [--check]`: writes (or checks) every generated file.
The TypeScript bodies come only from `ts_def` / `ts_interface` (EmitTs.lean). -/

namespace LithFormal.Gen

/-- Every `ts_def` output file (path under packages/compiler/src) with its body. -/
def tsFiles : List (String × String) := ts_rendered

def rustKernel : String := rs_rendered

def registered : List String := ts_registered

end LithFormal.Gen

/-- The stamp line for `body` written to `path`: the body goes to `stamp.mjs` on stdin (a long argv fails with E2BIG). -/
def stampOf (path body : String) : IO String := do
  let child ← IO.Process.spawn { cmd := "node", args := #["stamp.mjs", "--stamp", path], stdin := .piped, stdout := .piped }
  let (stdin, child) ← child.takeStdin
  stdin.putStr body
  stdin.flush
  let out ← child.stdout.readToEnd
  let code ← child.wait
  if code != 0 then throw (IO.userError "stamp.mjs failed")
  return out

def main (args : List String) : IO Unit := do
  if let ["--compare-typs", path] := args then return ← LithFormal.EngineTypes.compareFile path
  unless args == [] || args == ["--check"] do
    throw (IO.userError "usage: lith-formal-gen [--check]")
  let ts := LithFormal.Gen.tsFiles.map fun (f, body) => ("../packages/compiler/src/" ++ f, body)
  for (_, body) in ts do
    if let .error msg := LithFormal.EmitTs.validateExports LithFormal.Gen.registered body then
      throw (IO.userError msg)
  let kernel := LithFormal.Gen.rustKernel
  let rs := if kernel.isEmpty then [] else [("../crates/lith-runtime/src/gc/gc_kernel.gen.rs", kernel)]
  let outputs := [("../crates/lith-abi/src/abi.gen.rs", LithFormal.Abi.renderRust),
      ("../packages/compiler/src/emit/ir/m5-abi.gen.ts", LithFormal.Abi.renderTs)] ++ ts ++ rs
  for (path, body) in outputs do
    let stamp ← stampOf path body
    let output := stamp ++ body
    if args == [] then IO.FS.writeFile path output
    else unless (← IO.FS.readFile path) == output do throw (IO.userError ("stale " ++ path))
  discard <| IO.Process.run { cmd := "node", args := #["stamp.mjs", "--inventory"] ++ (outputs.map Prod.fst).toArray }
