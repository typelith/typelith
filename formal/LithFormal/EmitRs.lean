import Lean

/-! Restricted, allocation-free Rust. Each command elaborates the Lean declaration first.
Only resolved kernel constants in the fragment below can become Rust operations.
Functions are scalar. Loops over workspaces live in the handwritten `solver.rs`. -/

namespace LithFormal.EmitRs

class Word (α : Type) where
  encode : α → Int
  decode : Int → α
  lo : Int
  hi : Int

instance : Word UInt32 := ⟨fun x => x.toNat, UInt32.ofInt, 0, 2^32 - 1⟩
instance : Word UInt64 := ⟨fun x => x.toNat, UInt64.ofInt, 0, 2^64 - 1⟩
instance : Word Int32 := ⟨Int32.toInt, Int32.ofInt, -(2^31), 2^31 - 1⟩
instance : Word USize := ⟨fun x => x.toNat, fun x => USize.ofNat x.toNat, 0, USize.size - 1⟩

variable {α : Type}

def checkedSub [w : Word α] (x y : α) : Option α :=
  let d := w.encode x - w.encode y
  if w.lo ≤ d ∧ d ≤ w.hi then some (w.decode d) else none

def saturatingSub [w : Word α] (x y : α) : α :=
  w.decode (max w.lo (min w.hi (w.encode x - w.encode y)))

open Lean Elab Command

structure Export where
  decl : Name
  source : String
  code : String
  isFunction : Bool
  fields : List Name := []
  deriving Inhabited

private initialize exports : SimplePersistentEnvExtension Export (Array Export) ←
  registerSimplePersistentEnvExtension {
    addEntryFn := Array.push
    addImportedFn := fun es => es.foldl (· ++ ·) #[] }

def registeredExports (env : Environment) : Array Export := exports.getState env

private def identRs (n : Name) : CommandElabM String := do
  let .str _ s := n | throwError "rs: expected identifier"
  unless s.toList.all (fun c => c.isAlphanum || c == '_') do
    throwError "rs: invalid identifier {n}"
  return s

private def lookup (n : Name) : CommandElabM (Option Export) := do
  return (exports.getState (← getEnv)).find? (·.decl == n)

private def register (n : Name) (code : String) (fn : Bool) (fields : List Name := []) :
    CommandElabM Unit := do
  let source := String.intercalate "/" (← (← getMainModule).components.mapM identRs) ++ ".lean"
  let e : Export := ⟨n, source, code, fn, fields⟩
  modifyEnv fun env => exports.addEntry env e

private def scalar (t : Expr) : CommandElabM String := do
  let .const n _ := t.consumeMData | throwError "rs: expected Copy type"
  if n == ``UInt32 then return "u32"
  if n == ``UInt64 then return "u64"
  if n == ``UInt8 then return "u8"
  if n == ``USize then return "usize"
  if n == ``Int32 then return "i32"
  if n == ``Bool then return "bool"
  if let some e ← lookup n then
    unless e.isFunction do return ← identRs n
  throwError "rs: unsupported type {n}"

private def rustType (t : Expr) : CommandElabM String := do
  if t.isAppOf ``Option then return "Option<" ++ (← scalar t.appArg!) ++ ">"
  scalar t

private def derives := "#[derive(Clone, Copy, Debug, PartialEq, Eq)]\n"

syntax "rs_struct " ident " (" (ident " : " ident),+ ")" : command
syntax "rs_enum " ident " (" ident,+ ")" : command
elab_rules : command
  | `(rs_struct $n:ident ($[$fs:ident : $ts:ident],*)) => do
    let ts : Array Ident := ts.map (⟨·⟩)
    let tys : Array Term := ts.map fun t => ⟨t.raw⟩
    elabCommand (← `(structure $n:ident where
      $[ ($fs:ident : $tys) ]*))
    let mut fields := #[]
    for (f, t) in fs.zip ts do
      let ty ← liftCoreM (realizeGlobalConstNoOverloadWithInfo t)
      fields := fields.push ("pub " ++ (← identRs f.getId) ++ ": " ++ (← scalar (mkConst ty)))
    register ((← getCurrNamespace) ++ n.getId)
      (derives ++ "pub struct " ++ (← identRs n.getId) ++ " { " ++
        String.intercalate ", " fields.toList ++ " }") false (fs.toList.map (·.getId))
  | `(rs_enum $n:ident ($vs:ident,*)) => do
    let vs := vs.getElems
    elabCommand (← `(inductive $n:ident where $[ | $vs:ident ]*))
    let tags ← vs.toList.mapM fun v => identRs v.getId
    register ((← getCurrNamespace) ++ n.getId)
      (derives ++ "pub enum " ++ (← identRs n.getId) ++ " { " ++
        String.intercalate ", " tags ++ " }") false

private partial def render (locals : List String) (term : Expr) : CommandElabM String := do
  let e := term.consumeMData
  if let .bvar i := e then return locals[i]!
  if let .letE n _ v b _ := e then
    let x ← identRs n
    if locals.contains x then throwError "rs: shadowed binder {x}"
    return "{ let " ++ x ++ " = " ++ (← render locals v) ++ "; " ++ (← render (x :: locals) b) ++ " }"
  let .const n _ := e.getAppFn | throwError "rs: unsupported expression {e}"
  let args := e.getAppArgs
  let go := render locals
  if n == ``Bool.true then return "true"
  if n == ``Bool.false then return "false"
  if n == ``OfNat.ofNat then
    let some value := args[1]!.rawNatLit? | throwError "rs: expected literal"
    unless [``UInt8.instOfNat, ``UInt32.instOfNat, ``UInt64.instOfNat, ``USize.instOfNat, ``Int32.instOfNat].any
        (args[2]!.isAppOf ·) do throwError "rs: nonstandard literal instance"
    let ty ← scalar args[0]!
    -- Explicit suffixes make rustc reject out-of-range values even without context.
    return toString value ++ ty
  if n == ``ite then
    let cond := args[1]!.consumeMData
    unless cond.isAppOfArity ``Eq 3 do throwError "rs: expected boolean or equality test"
    let lhs ← go cond.getAppArgs[1]!
    let rhs ← go cond.appArg!
    let test := if cond.appArg!.isConstOf ``Bool.true then lhs else lhs ++ " == " ++ rhs
    return "if " ++ test ++ " { " ++ (← go args[3]!) ++ " } else { " ++ (← go args[4]!) ++ " }"
  if n == ``Bool.and || n == ``Bool.or then
    let op := if n == ``Bool.and then " && " else " || "
    return "(" ++ (← go args[args.size - 2]!) ++ op ++ (← go args.back!) ++ ")"
  if n == ``checkedSub || n == ``saturatingSub then
    unless [``instWordUInt32, ``instWordUInt64, ``instWordInt32, ``instWordUSize].any
        (args[1]!.isConstOf ·) do throwError "rs: nonstandard arithmetic instance"
    let op := if n == ``checkedSub then "checked_sub" else "saturating_sub"
    return "(" ++ (← go args[2]!) ++ ")." ++ op ++ "(" ++ (← go args[3]!) ++ ")"
  if let some f ← lookup n then
    if f.isFunction then
      return (← identRs n) ++ "(" ++ String.intercalate ", " (← args.toList.mapM go) ++ ")"
  if let some owner ← lookup n.getPrefix then
    if owner.isFunction then throwError "rs: function used as type"
    if owner.fields.isEmpty && args.isEmpty && (← getEnv).isConstructor n then
      return (← identRs owner.decl) ++ "::" ++ (← identRs n)
    if n == owner.decl ++ `mk && args.size == owner.fields.length then
      let fields ← (owner.fields.zip args.toList).mapM fun (f, a) => do
        return (← identRs f) ++ ": " ++ (← go a)
      return (← identRs owner.decl) ++ " { " ++ String.intercalate ", " fields ++ " }"
    if owner.fields.any (fun f => owner.decl ++ f == n) then
      return "(" ++ (← go args[0]!) ++ ")." ++ (← identRs n)
  throwError "rs: unsupported operation {n}"

syntax "rs_def " ident Lean.Parser.Command.optDeclSig " := " term : command
elab_rules : command
  | `(rs_def $name:ident $sig:optDeclSig := $body) => do
    elabCommand (← `(def $name:ident $sig:optDeclSig := $body))
    let n := (← getCurrNamespace) ++ name.getId
    let some (.defnInfo info) := (← getEnv).find? n | throwError "rs: missing {n}"
    let mut ty := info.type
    let mut value := info.value
    let mut params := #[]
    let mut locals := []
    repeat
      let .forallE x t b _ := ty | break
      let .lam _ _ v _ := value | throwError "rs: expected lambda"
      let s ← identRs x
      if locals.contains s then throwError "rs: duplicate parameter {s}"
      params := params.push (s ++ ": " ++ (← rustType t))
      locals := s :: locals
      ty := b
      value := v
    register n ("#[inline(always)]\npub fn " ++ (← identRs n) ++ "(" ++ String.intercalate ", " params.toList ++ ") -> " ++
      (← rustType ty) ++ " {\n    " ++ (← render locals value) ++ "\n}") true

def renderFile (es : Array Export) : String :=
  "#![forbid(unsafe_code)]\n" ++ String.join (es.toList.map fun e =>
    "\n// Generated from " ++ e.source ++ "\n" ++ e.code ++ "\n")

syntax "rs_rendered" : term
elab_rules : term
  | `(rs_rendered) => do
    let es := exports.getState (← getEnv)
    return toExpr (if es.isEmpty then "" else renderFile es)

end LithFormal.EmitRs
