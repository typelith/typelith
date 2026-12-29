# Architecture overview

Typelith compiles a strict subset of TypeScript ahead of time to native code. This page shows the whole system. [Compiler](compiler.md), [runtime](runtime.md) and [testing](testing.md) say a little more about each part.

## The path of a program

```text
.ts / .tsx
   |  tsrs parses and type checks; subset rules; the checker writes a typed tree
   v
TIR          typed tree, one segment per module
   |  macros, desugaring, binding, closures
   v
HIR          a small core tree with every target explicit
   |  control flow, SSA, coroutines
   v
MIR          optimization (release builds see the whole program), representations, reference counting
   |
   v
LLVM IR      one unit per module, and one for the program as a whole
   |  libLLVM, in process
   v
object files
   |  linked with the runtime archives and the allocator
   v
native executable, library or Android package
```

The stages are in `packages/compiler/src`: `fe`, `hir`, `mir`, `emit` and `driver`. The checker is in `tsrs/` and `crates/lith-checker`.

## Ideas that shape the design

- **One checker.** tsrs, a port of TypeScript to Rust, is the only authority on types, configuration and module resolution. The editor and `lith` check the same program.
- **Reject early.** What the language does not support is refused in the source, with a location. After the front end a program must compile; a failure there is a compiler bug. See the [language subset](../language/subset.md).
- **Types are trusted only where checked.** Where TypeScript is unsound, the generated code checks at run time. See [soundness](../language/soundness.md) and [deviations](../language/deviations.md).
- **Closed world.** A build sees the whole program, the standard library included.
- **Deterministic output.** The same input gives the same bytes whatever the number of workers, so results can be cached and compared.

## The parts around the compiler

The **runtime** is written in Rust and linked statically; a program takes only the parts it needs. The compiler learns about native functions and classes from a manifest inside the runtime archives, not from their names.

The **standard library** (`packages/std`) is TypeScript and is compiled with the program. Rust gives it narrow primitives; everything a user sees is TypeScript. See the [standard library](../standard-library/overview.md).

**The compiler compiles itself.** It is a TypeScript program within the subset. A previous `lith` compiles it to `bin/lith`, with the type checker linked in and LLVM as a shared library beside it. See [self-hosting](../toolchain/self-hosting.md) and the [native toolchain](../toolchain/native-toolchain.md).

**Lapis UI** is an ordinary package on top of the compiler. The same source runs in a browser through the DOM and natively through a Rust renderer. Its JSX and style calls are expanded by macros, so the compiler knows nothing about the UI library. See [Lapis UI](../lapis/overview.md) and its [architecture](../lapis/architecture.md).

**Assurance** comes from two sides: Lean models of selected parts, and a corpus of programs whose behavior is compared with Node. See [testing](testing.md).
