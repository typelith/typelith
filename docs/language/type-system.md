# Type system

This document describes the type model that the compiler carries from the checker to code generation: the constructors, how types are identified, what the model refuses, and how subtyping is decided. It is for contributors to the front end, HIR and MIR.

## Source of types

The TypeScript checker does type checking and inference. The TIR writer maps the resulting types into the typed IR (`packages/compiler/src/fe/checker/tir/types.ts` and `type-words.ts`). The same model is used by TIR, HIR and MIR. Its definition is `packages/compiler/src/hir/types/types.ts`, with the constants in `hir/types/type-tags.ts`.

Types are not erased after checking. They decide object layout, value representation and run-time checks. Every object has reference identity; there are no value types.

```
checker ──> fe/checker/tir ──> TypeTable (per module) ──> ProgramTypePool (per program) ──> MIR classes
```

A type that the model cannot express is a diagnostic (`TSS8001`). It never silently becomes `unknown`.

## Constructors

A type is an entry with a tag. Tag 0 is an unfilled slot. Tag 27 is not used.

| Tag | Constructor | Contents |
|---|---|---|
| 1 to 11 | void, undefined, null, boolean, number, bigint, string, never, unknown, `object`, well-known symbol | |
| 12 | literal | string, number, boolean or bigint value |
| 13 | template literal | head and spans |
| 14 | polymorphic `this` | owner |
| 15 | class | definition and type arguments |
| 16 | structural object | members, call and construct signatures, index signatures, flags |
| 17 | interface | definition, type arguments, admitted primitives |
| 18 | array | element, readonly, library interface |
| 19 | tuple | required, optional and rest elements; readonly |
| 20 | function | overload signatures |
| 21 | union | members, at least two |
| 22 | intersection | members, at least two |
| 23 | type parameter | owner, index, constraint, default |
| 24 | delayed operator | `T[K]` or `Awaited<T>`, with an optional resolved type |
| 25 | enum or enum member | definition and members |
| 26 | machine type | `i32`, `i64`, `f32` or `u32` |
| 28 | box | a mutable capture cell; introduced after TIR |

Notes on individual constructors:

- `boolean` is one type, not the union `true | false`. A union that contains both literals becomes `boolean`.
- Inferred literal types are kept (`const n = 3` has type `3`).
- `NoInfer<T>` is `T`.
- A signature carries its parameters, type parameters, return type and an optional `this` type. `this: void` is the same as no `this` type.
- An array with a library interface (`TemplateStringsArray`, `RegExpExecArray`, `RegExpMatchArray`, `RegExpIndicesArray`) is an array at run time. The interface only supplies the extra members.
- `{}` is the "non-nullish top" object, marked by a flag. It differs from the closed empty object and from the keyword `object`.
- `typeof C` is an object type with a class constructor flag and a construct signature. Static members are found through the class table, not copied into the type. It differs from a written `new (...) => C`.
- A structural object or interface records which primitives it admits (string, number, boolean, bigint). `{ toString(): string }` can hold a number at run time. Read the mask only through `primitiveAdmits`.

### Delayed operators

Only two type operators stay in the model, and only while they cannot be reduced:

- `T[K]`, when the object row is closed and the key type parameter is bounded by literal keys.
- `Awaited<T>`, when `T` is open.

`keyof`, mapped and conditional types are never written, because the formal model gives them no meaning. If the checker cannot reduce them, the program is rejected.

### Machine types

The TIR writer recognizes machine types by brand properties. The types `i32`, `u32` and `f32` of `lith:scalar` are open to programs. Its `i64` and `u64` are bigints with a name: only macros tell them from `bigint` (`TypeQueries.wideInteger`). The standard library has `i32`, `i64` and `f32` of its own, declared in its internal declaration files; user code that reaches one of these is rejected (`TSS1040`).

## Intersections

| Source form | Written as |
|---|---|
| Brand: a primitive with object types that add nothing its values could carry | the primitive |
| Intersection of closed object types | one merged object type |
| One type parameter with tag domains (`x === null` narrowing, `T & {}`) | intersection; `{}` is written as `string \| number \| boolean \| bigint \| object` |
| One type parameter with one object type | intersection |
| Anything else | rejected (`TSS8001`, `TSS1081`, `TSS1082`, `TSS1083`) |

A brand member is a property that the primitive does not have, keyed by a name or a `unique symbol`. Reading it is `TSS1080`. Brands cost nothing at run time, and they are checked there as their primitive.

## Identity

| Identity | Scope | Use |
|---|---|---|
| `LocalTypeId` | one module segment | all stored IR |
| `DefKey` = module key and declaration path | the program | references to named declarations |
| `ProgramTypeId` | one compilation, in memory | M3 instantiation and later |

`ProgramTypeId` is never written into a stored segment or a cache key. A stored generic body uses local ids and `DefKey`s, so it can be reused by another compilation and by both dev and release builds. The mapping is made by `ProgramTypePool` (`fe/assemble/types-canon.ts`).

A table is frozen once it is sealed into a segment. After that, lookups work and new entries throw.

## Canonical keys and recursive types

Types are interned by a canonical key. The order of canonical keys is:

1. built-in types, by number;
2. nominal types, by `DefKey`;
3. structural types, by a Merkle hash.

Union and intersection members are sorted by key and deduplicated. Object members keep their declaration order.

A recursive type is built with `reserveSlot` and `fillSlot`. A set inside a cycle cannot be settled until the cycle is closed, because two members may become equal only then. When the last slot is filled, `finalizeDeferredCycles` flattens, sorts and deduplicates these sets, and repeats to a fixed point. Keys are computed per strongly connected component. The TIR writer leaves its sets unsettled; `TypeTable.fromChecker` settles them the same way when the module is finished.

## Model check

`checkTypeInModel` (`hir/types/types.ts`) refuses entries that the model does not cover. The TIR and HIR verifiers and the macro API call it. Refused shapes include:

- a non-finite number literal;
- a bigint literal type written by a macro;
- an enum member that is not a safe integer or a string;
- a template literal with an unbounded domain;
- `{}` on its own;
- a number index on an object;
- a callable object with an index signature;
- a tuple with a rest element in the middle or with two variadic parts;
- a generic function type below the first order (rank-1 rule: a generic signature is only the type of a value or of a first-order result);
- a symbol value.

Template expansion and subtype search are bounded (`MAX_TEMPLATE_EXPANSION`, `SUBTYPE_FUEL`).

## Subtyping

The checker's assignability decides what the source may write. The compiler has its own subtype relation for the questions that arise later:

- macro type queries and the check of macro-made nodes (`TSS0017`);
- classifying a conversion as removable, widening or checked (`classifyConvert`, used by `t3-normalize`);
- MIR.

`isSubtypeOf` first searches for a proof (`subtypeEvidence`) and then replays it (`replaySubtype`). Only the replay accepts. The replay kernel, `hir/types/subtype.gen.ts`, is generated from the Lean model. See [formal verification](../architecture/testing.md#formal-verification). A positive answer is covered by the model's theorems; a negative answer is not proved complete.

Generic class and interface arguments use variance words that the checker writes on the declaration. An unknown variance is treated as invariant.

## Classification in MIR

`mir/ir/type-class.ts` maps a type to one of: number, boolean, string, bigint, void, nullish, object or other. It looks only at structural tags, never at names. The guard logic behind it is generated from the Lean model (`mir/analysis/type-guards.gen.ts`). See [the compiler](../architecture/compiler.md) for representations and [soundness](soundness.md) for the run-time checks.
