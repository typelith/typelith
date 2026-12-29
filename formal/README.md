# Lith formal verification

The Lean sources of the proved parts of the compiler and the runtime. A decision procedure is written once in Lean, theorems are checked about it, and the same definition is printed as TypeScript or Rust (`*.gen.ts`, `*.gen.rs`) that the product runs. [Formal verification](../docs/architecture/testing.md#formal-verification) explains the method.

## What is modelled

- Values and types: the NaN-boxed word and when a word has a type (`ValueSemantics`). A positive subtype answer that is replayed is an inclusion of values.
- The certificate of MIR: unboxing, closures, returns, reference counting, objects on the stack.
- Selected rewrite and range rules of the optimizer.
- Hot reload: whether a patch is admitted, the order of its steps, access to fields of older objects.
- The transitions of the cycle collector.
- Layouts and encodings of the ABI.

## What is not

- The printers, the LLVM emitter, LLVM and native instructions are trusted.
- So are the handwritten runtime and the loops around the generated transitions; tests compare them with the model.
- The theorems have premises about the type table, numbers and template types. Tables that contain classes with methods do not meet them.
- A negative subtype answer has no completeness theorem.

## How to run

It needs Node, the installed workspace, a Rust toolchain and the Lean version of [lean-toolchain](lean-toolchain). Use a checkout of its own: the gate deletes the Lean build directory.

```sh
cd formal
lake build --wfail
lake exe lith-formal-gen       # after a change of the Lean sources: write the generated files
lake env lean -DwarningAsError=true Audit.lean
node stamp.mjs --seal-audit    # after reading every changed fingerprint in audit.required
bash check.sh                  # the gate
```

Never edit a generated file or a stamp. `audit.required` records the reviewed theorems with their axioms and a hash of each statement; the audit fails when one changes or is missing.

`check.sh` exits with 2 when the CPU budget of the build could not be judged. That is not a pass.
