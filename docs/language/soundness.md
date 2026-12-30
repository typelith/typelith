# Soundness

TypeScript's type system is unsound: a checked program can hold a value that does not have its declared type. This document says how the compiler contains that. It is for contributors who change the subset rules, lowering, representation passes or runtime entries.

## The guarantee

A program gives the same output as on V8, or it throws a catchable `TypeError` at the first place where a value does not have its declared type. The other differences are listed in [deviations](deviations.md).

A type lie never becomes memory unsafety. The generated code never uses a non-pointer as a pointer, never reads or writes slots with the wrong class layout, and never goes past the storage of an array.

## Where a wrong type could matter

A wrong static type changes a result only if the generated code does one of these:

| Risk | Example | Rule |
|---|---|---|
| Narrows a representation | treats a `Value` as a pointer or a raw `f64` | check the tag at the unbox |
| Decides by the static type | picks a method or a layout | prove the type or check it |
| Reads default storage | a field read before its first write | prove initialization or keep a check |

Test every new optimization against these three risks.

## Unboxing

All representation narrowing happens in one of two places: a `rep.unbox` (MIR op, inserted by `m4-legalize-rep`), or the argument unboxing at an adapter entry. Nothing else turns a wide representation into a narrow one.

- A reference unbox checks that the value is a heap pointer (at least `HEAP_REF_MIN`, below the double offset). If the consumer depends on a class layout, it also checks that the object's type lies in the preorder range of the class. Interfaces, structural types and `T` in shared instances need only the first check, because their member access dispatches by type at run time.
- A tuple can grow and shrink: `push` and `pop` belong to its type, and an alias of another array type can write its elements. The whole tuple, with its length, is checked only where the source asserts it (`as`, a type predicate), where it comes from outside (JSON, native values) and as the result of `await`, by `convert.check`. Everywhere else, that is at the entry of a closure or a method, for the argument or the result of an inlined call, after narrowing, for `!`, an element and a stored field, a checked `rep.unbox` asks only for an array. No access relies on more: it compares the index with the length of the array and checks the element where it is used. Which storage the array has is read from its header at each access ([arrays](#arrays)), so the unbox does not check it.
- A number, integer or boolean unbox checks the tag. It does not coerce. JavaScript coercion happens only through explicit `ToNumber`, `ToString` and `ToBoolean`.

An unbox without a check carries `F_PROVEN` and a proof source:

| Proof | Meaning |
|---|---|
| `PROOF_ALLOC` | the box of a reference allocation result |
| `PROOF_PARAM` | the box of a reference parameter, checked by the caller or the adapter |
| `PROOF_PATH` | the result of a `convert.check` |
| `PROOF_FIELD` | a read of a narrowly stored field: every write is checked, and no read precedes initialization |

The M4 certificate (`mir/verification/mir-cert-verify.gen.ts`, generated from the Lean model) checks the evidence that is visible in the function body. For `PROOF_FIELD` it trusts the oracle built from `FieldView.narrowStorage` (`mir/ir/program-view.ts`). See [formal verification](../architecture/testing.md#formal-verification).

## Where each unsoundness is closed

| Source | Closed by |
|---|---|
| `as`, `<T>x`, downcasts, `as unknown as C` | `convert.check`; only a statically proven widening is `convert.widen` |
| `x!` | `convert.check` |
| A user-written `x is T` predicate | the narrowing is checked; narrowing from built-in tests (`typeof`, `instanceof`, discriminants) is not rechecked |
| `unknown` to a concrete type | always checked |
| Method parameter bivariance | the adapter entry checks arguments; a devirtualized direct call checks arguments that are not subtypes of the parameter |
| A call through a function type | the normal result is checked against the static return type of the call site |
| The result of `await` | checked once against its static type, at the await |
| Arithmetic on a numeric enum (`F.A \| F.B` has the type `F`) | the check for the whole enum accepts any number; one for a single member, or for an enum with strings, accepts its values only. The type itself still means its members and is a subtype of their union, so a value such as `F.A \| F.B` can enter `F.A \| F.B` as a type without a check |
| Array covariance | checked where a value is consumed as a narrower type |
| `arr[i]` out of bounds | yields `undefined`, which fails a later check if used as a number |
| Missing optional argument through a closure | filled with `undefined`, checked like any argument |
| A narrowing kept across a call | the storage stays wide; the read is unboxed with a check |
| An unannotated `let` written by a closure | storage is the union of all writes; a narrowed use is checked |
| A field read before assignment in a constructor | the check stays unless initialization is proven |
| Read before initialization (TDZ) | `tdz.check` throws `ReferenceError` unless proven |
| Generic interface conversion that accepts fewer primitives than the source | checked at the conversion |
| Values from callbacks, timers, reflection and FFI callbacks | adapter entries check every argument |

A conversion that fails throws before the value is used. A function converted with `as` keeps its identity; the check applies to each result.

## Plain `void`

A function whose return type is exactly `void` returns whatever it returns, and a parameter typed `void` receives whatever it gets. Neither is checked or changed, as in Node. Plain `void` means that nobody asks for the value.

`void` inside a union is `undefined`. `number | void` is checked, so `(x: number | void) => R` is not a subtype of `(x: void) => R`.

## Method receivers

A compiled method body assumes that `self` is a non-null instance of its class and does not test it. All of these together give that:

1. The subset rules do not let a method become an unbound function value (`TSS1057`, see [subset](subset.md#functions-and-this)).
2. Dispatch tables reach a method adapter only for the right type.
3. A devirtualized direct call has a proof for its receiver, or checks the class at the call site.
4. The reflective invocation path checks the receiver at its entry.

A change to any of the four has to preserve the others.

## Arrays

An array carries its storage kind in its header. Access dispatches on the current header. A non-number written into a number array boxes the storage in place, and every alias sees it. A compiler change that reads raw element storage must prove the storage kind first, or test the header.

## NaN bit patterns

A `Value` encodes doubles by adding an offset to their bits. When a NaN is stored in a `Value`, it is first replaced with the canonical quiet NaN `0x7ff8000000000000`, so that no NaN payload collides with pointer or special encodings. `Value::number` in `crates/lith-abi` does this, and the emitter does the same in generated code. 32-bit targets canonicalize to the canonical `f32` NaN.

A NaN payload written back through a `Float64Array` can therefore differ from V8 when viewed as integers. ECMAScript lets an implementation choose the NaN encoding. Negative zero is preserved.

## Shadowing by own properties

In JavaScript an own data property hides a prototype method of the same name. A member that was resolved to a method or an inherited static is read through a probe (`shadowRead`, or `shadowed` for calls). The probe is removed only when the compiler proves that no own data property of that name can shadow it:

- no reachable write in the whole program creates such a property on a possible class object (`fe/assemble/shadow-writes.ts`), or
- the receiver is allocated locally and nothing on any path to the probe can add one (`foldUnshadowedProbes` in `mir/optimization/m3-instantiate.ts`).

With hot reload, modules of different generations coexist, so the whole-program proof is not used. A probe that remains tests a runtime flag (`lithrt_object_shadows_any`) before it looks anything up.

## What is outside the guarantee

`lith:ffi` requires the `lith.ffi` library, or a package that declares `"lith": { "ffi": true }`. The caller is responsible for addresses and for the foreign ABI. See [FFI and bindgen](../toolchain/ffi-and-bindgen.md) and [unsafe boundary](../architecture/runtime.md#the-unsafe-boundary).

Internal standard library modules are closed to user code (`TSS1038`), except that the toolchain's own LLVM package can import `lith:internal:jit`.
