# Compiler

The design of the compiler, stage by stage. The sources are in `packages/compiler/src`.

## Front end

The type checker is linked into the compiler. It is the only reader of `tsconfig.json` and the only module resolver. The compiler never turns a checker option on in memory, because the editor and `lith` must see the same program; a project that lacks a required option is told so.

tsrs is an upstream checker at a pinned commit plus one patch (`tsrs/prepare.sh` makes the source tree). The patch keeps the upstream rules of the language with one exception: classes are nominal where the checker reduces and narrows unions ([deviation #65](../language/deviations.md#65-no-type-of-the-same-shape-becomes-a-class)). `crates/lith-checker` puts the subset rules and the writer of the typed tree on top of it.

Each module is lowered on its own, from TIR to HIR. What it may know about other modules is collected once, in a small program index. A cached result therefore holds nothing that depends on the rest of the program. A module's dependents are redone only when its *visible surface* changes, not when a function body changes. Code that starts to read a body across modules must add that fact to the surface hash, or stale results are reused.

User errors come only from configuration, the checker and the subset rules, macros and a few whole-program rules. Later stages have no user diagnostics. A new restriction on the language belongs in the subset rules, where the types and the source are both at hand.

## Middle end

MIR is the representation that optimization works on. Three decisions are made there and nowhere later: which generic instances exist, how each value is represented (a number, a reference or a tagged word), and where references are counted. A certificate check, generated from a Lean model, verifies the local evidence for these decisions. Verifiers run between stages; `LITH_VERIFY_MIR=1` adds more.

A development build compiles module by module, so that one module can be rebuilt alone. A release build optimizes the whole program at once: it can see every class, every caller and every closure.

## Code generation

The emitter is a plain translation to LLVM IR text and does no type or lifetime reasoning. Two ideas shape the code it writes:

- **An exception is a return value.** There is no unwinding for JavaScript exceptions.
- **Numbers that depend on the whole program** (type numbers, field slots) are referred to by symbol in development builds, so that cached objects stay valid when a class is added. Release builds write them as constants.

A call through a function value uses one canonical signature and checks its arguments, because TypeScript lets the static type of a function differ from the function itself.

libLLVM is called in process, and every unit is verified before it is optimized. When LLVM fails, the message prints a command that repeats that step alone.

## Driver

The driver finds the toolchain, runs the stages in parallel, keeps a content-addressed cache and links. It reaches files, processes, threads, the checker and LLVM only through a host interface; `packages/host-native` implements it for the compiled compiler. It reads everything it needs from the toolchain prefix and holds no path into a source checkout.

The cache is shared between checkouts, so keys and debug information use logical and relative paths, never host paths. The keys include the sources of the compiler, so there is no version number to bump. `LITH_CACHE_VERIFY=1` recomputes on every hit when a stale entry is suspected.

`lith dev` keeps the front end and the checker in memory, recompiles what changed and patches the running program. When a change cannot be applied safely, it restarts the program. See [getting started](../getting-started.md#the-development-session).
