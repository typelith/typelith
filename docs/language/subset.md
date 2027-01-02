# The TypeScript subset

This document lists what Typelith accepts, what it rejects, and the diagnostic code for each rule. It is for people who write Typelith programs and for contributors who change the checker.

A program must first pass the TypeScript checker. The subset rules run after it. A rejected construct is a compile error with a `TSS` code. It is never compiled with a different meaning. Differences in run-time behaviour from JavaScript are listed in [deviations](deviations.md).

## Three fixed boundaries

Most rules follow from three boundaries. The compiler relies on all of them.

| Boundary | What it gives | What it forbids |
|---|---|---|
| Class instances have a fixed layout | Fields are read at fixed offsets | Using an object literal as a class instance; adding or deleting class fields |
| There is no `any` | Every value has a type that can be checked at run time | `any`, `arguments`, `eval` |
| There is no prototype chain and no dynamic `this` | Methods are direct or table calls with a non-null `self` | `prototype` access, borrowing a method for another receiver, patching methods |

## Where the rules live

| Stage | Location | Codes |
|---|---|---|
| Subset check over the source | `packages/compiler/src/fe/checker/subset`; the messages are in `rules.ts` | most `TSS1xxx` |
| Typed IR emission | `packages/compiler/src/fe/checker/tir` | `TSS8001`, `TSS1032`, `TSS1040` |
| Project and module assembly | `packages/compiler/src/fe` | `TSS0xxx`, `TSS1037`, `TSS1038`, `TSS1085`, `TSS1088`, `TSS1089` |

A code is stable. A retired code is not reused.

## Project requirements

- The source is ESM TypeScript. JavaScript files are not compiled.
- These compiler options must be `true`: `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `noImplicitOverride`, `useDefineForClassFields`, `isolatedModules`, `verbatimModuleSyntax`. No member of the `strict` family may be `false`. A file compiled without a `tsconfig.json` gets these values. `@typelith/tsconfig` provides them. The table is `fe/spec/required-options.ts`.
- `compilerOptions.lib` selects the visible platform: `esnext`, `lith`, `lith.web` (or `web`), `lith.ffi`. A dependency package can declare `"lith": { "ffi": true }` in its `package.json` to use FFI.

## Accepted, with conditions

These constructs are accepted, under the condition named.

| Construct | Condition |
|---|---|
| `delete o.k` | Object properties and dictionaries only. Arrays stay dense. |
| Index signatures and `Record<string, T>` | The key type must not be a type parameter in a `Record` or mapped type (`TSS1041`). |
| `for...in` | None. Keys deleted during the loop are skipped. |
| Accessors in object literals | Not in a literal that becomes a dictionary (`TSS1011`). |
| Classes as values (`typeof C`, `new (...) => T`, `x.constructor`) | `instanceof` needs a class on the right. |
| Class static blocks | None. |
| `new.target` | None. In a constructor it is the class that was called with `new`; in anything that is called it is `undefined`. |
| Top-level `await` | Only in the program root or a Worker entry that no module imports (`TSS1013`). |
| `function` with `this` | Declare `this: T` (`TSS1019`). |
| `.call`, `.apply`, `.bind` | Only in call position. The receiver must be `T` or a subtype. |
| Properties on a function | Only static ones (`TSS1066`). |
| `import()` | The specifier is a string literal (`TSS1026`). |
| JSON files | Imported `with { type: "json" }`, by the default export. One object for each file, parsed when the module is evaluated; its type is the one that TypeScript gives the file. `lith` takes `module` as `esnext` here; set it in the tsconfig when the editor or `tsc` refuses the attribute. |
| Macro files | Imported and re-exported `with { type: "macro" }`: the functions run while the program is compiled. See [macros](macros.md). |
| Type-only namespaces | Namespaces with runtime content are rejected (`TSS1025`). |
| `x == null` | `==` and `!=` are allowed with a `null` literal, or with the same primitive kind on both sides (`TSS1007`). |

## Rules by area

### Types

- `any` is rejected. This includes `any` that comes from a library declaration and cannot be removed by instantiation.
- `unknown` is allowed. A value leaves `unknown` through narrowing or a checked conversion. See [soundness](soundness.md).
- A mutable generic container cannot be used as a wider mutable container (`TSS1035`). Arrays and tuples are exempt, and so are fresh literals, `as` expressions and readonly views.
- A value whose type is a type parameter cannot be spread (`TSS1033`).
- The polymorphic `this` type is allowed only as the whole type, or a union member, of a field, parameter, method or accessor result, local, or `as` target (`TSS1028`).
- Intersections are limited to brands, merges of closed object types, and a narrowing of one type parameter. See [type system](type-system.md#intersections).
- Brand members can be declared but not read (`TSS1080`).
- Conditional, mapped, `keyof` and template literal types are accepted when the checker reduces them. One that still depends on a type parameter at emission is rejected (`TSS8001`).

### Classes and objects

- Classes are nominal. An object literal or an interface value is not a class instance (`TSS1024`).
- A class expression or a local class cannot capture enclosing locals or extend a dynamic base (`TSS1010`).
- A class cannot extend `Promise`, `Array` (`TSS1065`) or `RegExp` (`TSS1036`).
- Methods cannot be assigned, and `prototype` is not available (`TSS8001`).
- A static member receiver must be a plain class, enum or built-in name, and a computed key must be constant (`TSS1055`).
- `Object.assign` needs statically typed arguments, must be called directly, and copies own properties only (`TSS1067`, `TSS1068`). An error also takes members that its type lacks, as in `Object.assign(new Error(text), { code })`. The result keeps the type of the error.
- A definite assignment assertion `!` is rejected on fields and locals whose type lacks `undefined` (`TSS1034`). A module-level `let x!: T` is allowed for `number` and for non-nullish reference types.

### Functions and `this`

`this` has one static type, so no call can change what a method sees.

- A function that reads `this` declares `this: T`. Methods, accessors and constructors do not declare a `this` parameter.
- A function that needs a receiver cannot be called bare or flow into a function type without `this` (`TSS1057`). The same rule rejects copying a literal method that uses `this` with spread, `Object.assign` or object rest.
- `Reflect.get` and `Reflect.set` do not take a receiver argument. `Reflect.get` and `Reflect.apply` need an explicit result type (`TSS1063`).
- `arguments` does not exist (`TSS1006`). Use a rest parameter.

### Modules

- `export let` is rejected (`TSS1043`). Export a `const`, a function or an object with methods.
- A default export of a function or class without a name is rejected (`TSS8001`). Give it a name.
- `declare global` and declaration merging are rejected (`TSS1025`, `TSS1018`).
- Internal standard library modules cannot be imported. Use the public `lith:*` specifiers (`TSS1038`).

## Diagnostic codes

### Project and modules

| Code | Meaning |
|---|---|
| `TSS0001` | Project or file error: unreadable source, unresolved module, missing entry, asset or JSX runtime problem. |
| `TSS0002` | The `lib` entry is not one that Typelith provides. |
| `TSS0003` | A required compiler option is missing or weakened. |
| `TSS0005` | A platform module is not visible under `compilerOptions.lib`. |
| `TSS1038` | Import of an internal, private or toolchain module, or a bypass of a public specifier. |
| `TSS1085` | A class extends a class of a native application module (`lith:native:*`). |
| `TSS1088` | A Worker target is not an entry of the program. |
| `TSS1089` | An imported package has JavaScript only. |
| `TSS0021` | Internal error: the checker failed on this module. The message has the panic and its place in the compiler. |

### Macros

See [macros](macros.md).

| Code | Meaning |
|---|---|
| `TSS0011` | A macro reported an error, threw, or exceeded the expansion depth. |
| `TSS0013` | A macro produced an invalid tree. |
| `TSS0014` | A macro created a class or other forbidden node. |
| `TSS0015` | A macro used an invalid or unimported reference. |
| `TSS0016` | A type is outside the type model. |
| `TSS0017` | A macro-made node fails a subtype or call signature check. |
| `TSS0018` | Warning from a macro. |
| `TSS0019` | Warning: a structural JSX branch written as a child expression. |
| `TSS0020` | Warning: `currentTarget` read after event dispatch. |

### Language rules

| Code | Meaning |
|---|---|
| `TSS1001` | `any`. |
| `TSS1002` | `var`. |
| `TSS1004` | `with`. |
| `TSS1005` | `delete` on something that is not an object property. |
| `TSS1006` | `arguments`. |
| `TSS1007` | `==` or `!=` that can coerce. |
| `TSS1008` | `eval` or `new Function`. |
| `TSS1010` | A local class or class expression that captures locals or has a dynamic base. |
| `TSS1011` | An accessor in an object literal that becomes a dictionary. |
| `TSS1013` | Top-level `await`, `await using` or `for await` outside a root or Worker entry. |
| `TSS1015` | `Symbol` other than the well-known `iterator`, `asyncIterator`, `dispose`, `asyncDispose`, `toPrimitive`, `toStringTag` used as member keys. |
| `TSS1016` | `globalThis`. |
| `TSS1018` | Declaration merging, including merged enums. |
| `TSS1019` | A wrong or missing `this` receiver type. |
| `TSS1020` | A decorator other than `@reflect` from `lith:reflect` or a macro. |
| `TSS1024` | An object or interface value used as a class instance. |
| `TSS1025` | A namespace with runtime content, or `declare global`. |
| `TSS1026` | `import()` without a literal specifier. |
| `TSS1027` | A computed property name that is not a well-known symbol or a literal type. |
| `TSS1028` | The `this` type in an unsupported position. |
| `TSS1032` | A standard library internal primitive used in user code. |
| `TSS1033` | Spreading a value typed by a type parameter. |
| `TSS1034` | A definite assignment assertion that is not allowed. |
| `TSS1035` | A mutable generic container widened to a wider mutable one. |
| `TSS1036` | Subclassing `RegExp`. |
| `TSS1037` | Invalid syntax in a constant regular expression. |
| `TSS1040` | A standard library machine type used in user code. |
| `TSS1041` | A `Record` or mapped type keyed by a type parameter. |
| `TSS1043` | `export let`. |
| `TSS1044` | An array hole. |
| `TSS1054` | A literal-typed computed property name that is not a constant expression. |
| `TSS1055` | A static member access through something other than a plain name and constant key. |
| `TSS1057` | A function that needs a receiver is used without one. |
| `TSS1063` | `Reflect.get` or `Reflect.apply` without an explicit result type. |
| `TSS1064` | A `super` assignment without a resolvable setter or writable property. |
| `TSS1065` | A subclass of `Promise` or `Array`. |
| `TSS1066` | A non-static function property. Declare it at module top level after the function, in the same statement list for a local function, or with `const F = Object.assign(fn, {...})`. |
| `TSS1067` | An `Object.assign` that is not strongly typed or not called directly. |
| `TSS1068` | An `Object.assign` that would need prototype members. |
| `TSS1069` | An identifier that starts with `__lib_` or `__rt_`. |
| `TSS1070` | Binding or assigning `eval` or `arguments`. |
| `TSS1071` | `delete` of an unqualified identifier. |
| `TSS1072` | A function declaration in statement position. |
| `TSS1080` | A read of a brand member. |
| `TSS1081` | An intersection of a primitive and an object that is not a brand. |
| `TSS1082` | A class instance intersected with an object type. |
| `TSS1083` | An intersection that reduces to `never`. |
| `TSS1084` | `import.meta.url` outside `new Worker(new URL(...))`. |
| `TSS1087` | A Worker not written as `new Worker(new URL("./module.ts", import.meta.url))`. |
| `TSS1090` | Nesting beyond 1300 levels of expressions, statements and types (`a + b + c + …` of 1300 terms is 1300 levels, and so is a chain of 1300 member accesses), or beyond 128 array and object literals inside each other. JavaScript engines accept more: split the expression with variables or functions. |
| `TSS1091` | `__proto__: v` in an object literal. It would set the prototype. |
| `TSS1092` | An assignment to a function of the standard library, such as `Date.now = …`. |
| `TSS1093` | A JSON file imported without `with { type: "json" }`, or that attribute on another module. |
| `TSS1095` | A named or namespace import of a JSON file. It has one export, its default. TypeScript types the namespace as the data, which Node does not give it; `await import` answers `{ default }` as Node does. |
| `TSS1096` | A JSON file that `JSON.parse` does not read: comments, trailing commas. |
| `TSS1097` | A function that is only a macro, such as `dlopen` of `lith:ffi`, used as a value. The compiler expands it where it is called: call it directly. |
| `TSS1098` | A member of an error that its type does not declare. Read it through an interface that extends `Error`. |
| `TSS1099` | In a program for Android, a call of `extend` of `jni` (`lith:ffi`) whose definition is not written out at the call. The build makes the class. |
| `TSS8001` | A construct or type that the compiler does not support. The message names it. |

Examples of `TSS8001`: `instanceof` with a non-class right side, access to `prototype`, a computed member access that needs a literal key, an enum object used as a value, an enum member that is not constant or is a number but no safe integer, `using` directly in a `switch` case, and a type that expands without bound.

### FFI

| Code | Meaning |
|---|---|
| `LITH-FFI-001` | `dlopen`, `fromPointer` or `FfiCallback` is called without a constant definition. |
| `LITH-FFI-002` | A Node-API addon `dlopen` lacks an explicit concrete interface type argument. |
| `LITH-QJS-001` | A type of `lith:quickjs` that cannot cross between the program and JavaScript; see [values](../standard-library/quickjs.md#values). |

See [FFI and bindgen](../toolchain/ffi-and-bindgen.md). The checker also reports ordinary TypeScript `TS2xxx` diagnostics.

## Tests

- `tests/trace` holds programs that compile and must behave like Node.
- `tests/expect-reject.txt` lists programs that must be rejected, with the expected code. The corpus runner checks the list in both directions.

A new rule needs a rejected program and, when it narrows an accepted construct, an accepted neighbour. See [testing](../architecture/testing.md).
