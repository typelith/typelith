# Macros

This document describes typed macros: how one is written, what it can do, and how the compiler runs it. It is for macro authors and for contributors to the macro pass and the driver.

## What a macro is

A macro is Typelith code that rewrites the typed IR (TIR) of a module after type checking. It does not see source text and does not produce source text. It reads nodes and types, and builds new nodes through an editor. The result is verified like compiler output.

```
type check ──> TIR ──> t2-macro (expand) ──> verifyTirSeg ──> later passes
                          │
                          └─ collections ──> finalize ──> one synthetic prelude module
```

A macro has an ordinary TypeScript signature, so the checker types each call before the expansion.

## Writing a macro

A macro is an exported constant of a *macro file*, a TypeScript file whose exports are all macros:

```ts
// answer.ts
import { defineMacro, TK_CALL } from "@typelith/compiler/macro-sdk";

/** The number of arguments, known when compiling. */
export const count = defineMacro<(...values: readonly unknown[]) => number>(({ reader, editor, site }) => {
  const args = reader.readCallArgs(reader.at(site, TK_CALL));
  editor.replaceNode(site, editor.litNum(reader.typeOf(site), args.length));
});
```

The type argument of `defineMacro` is the signature that callers see. The function runs in the compiler, once for each use.

A program imports it with an attribute, or exports it again with one:

```ts
import { count } from "./answer.ts" with { type: "macro" };
export { count } from "./answer.ts" with { type: "macro" };

console.log(count(1, "a", true)); // 3
```

- Who imports `count` from the module that exports it again writes an ordinary import. So a package decides alone which of its names are macros, and a program that uses it does not see the difference.
- A macro file imported without the attribute is `TSS0011`. So is a macro used as a value: it has no code.
- The checker reads only the signatures of a macro file for the program. What the file imports, the SDK included, is not a part of the program.
- Nothing is declared in `package.json`. A package that also has a build for the browser chooses with [conditional exports or imports](https://nodejs.org/api/packages.html#conditional-exports): the condition `lith` leads to the module with the macros, `default` to the other.

### Functions that stand for a macro

A function can hand its call to a macro. There are three forms:

```ts
import { atCaller } from "lith:macro";
import { decode as decodeMacro, parse as parseMacro, slot } from "./macros.ts" with { type: "macro" };

// 1. The function is only the macro: overloads and documentation around it
export function decode(format: Format, input: unknown): unknown { return decodeMacro(format, input); }

// 2. The function has an implementation too
export function parse<T>(text: string): T {
  if (atCaller) return parseMacro<T>(text);
  return slowParse(text) as T;
}

// 3. A default value that is computed at the call
export class Callback { constructor(fn: () => void, id: number = slot(fn)) { } }
```

The first two make the function another name of the macro. For that it is a function at the top of a module that hands on all its parameters in their order (a rest parameter as `...rest`), and has no default values. The macro then gets the call as it is written, which can also be a tagged template, a JSX element or a decorator.

A method can be of the first form, with `this` before its parameters: `evaluate<T>(code: string): T { return evaluateMacro<T>(this, code); }`. The macro gets the object as its first argument. Such a method is no value either, is not called with `?.` or through `super`, and a subclass cannot redefine it (`TSS1097`). Called through an interface it throws a `TypeError`, because the compiler does not see there which method it is.

1. `decode` used as a value is `TSS1097`. A function that hands on less than it gets, or in another order, is an ordinary function that contains a call of the macro.
2. `atCaller` is false at run time, and the `if` is taken out of the function. The macro may leave a call alone. Such a call, and every use of the function as a value, runs the implementation. An `if (atCaller)` in any other form is `TSS0011`.
3. The macro is expanded in each call that leaves the argument out. A call that passes `undefined` throws a `TypeError`: there the compiler does not see the macro.

The standard library uses the same forms: `JSON.parse` and `JSON.stringify` are of the second, `lith:serde`, `dlopen` and the methods of `QuickJS` of the first, `FfiCallback` of the third. Their macros are in `packages/std/macros`, and are compiled when a program first needs them. A [toolchain](../toolchain/native-toolchain.md#the-prefix) can bring them compiled.

### Finalize

A macro file can export one more name, `finalize`, which is no macro:

```ts
export const finalize = defineFinalize(ctx => { /* ctx.collections */ });
```

It runs once for a program that uses the file, after all expansions. See [collections](#collections-and-finalize).

### Options

A project gives options to the macros of a package in its own `package.json`:

```json
{ "lith": { "macros": { "@typelith/i18n": { "missing": "error" } } } }
```

They are `ctx.options`, of type `unknown`: the macro checks them. A path in them is taken from the project with `ctx.project.rooted(path)`. Options for a package that is not installed are an error.

A macro file can import `@typelith/compiler/macro-sdk`, `@typelith/compiler/unions`, `@typelith/compiler/ffi-sig`, `@typelith/compiler/logical-path` and `@typelith/compiler/fe/spec/resources` from the compiler. Of `@typelith/compiler/unions` only `checkUnionDisjoint`, `unionKind` and `unionLiteral` are for macros; the rest of that file can change at any time. The types are in `packages/compiler/src/hir/macro/macro-api.ts`.

### The expansion context

| Field | Use |
|---|---|
| `site` | the node to expand: a call, tagged template, JSX element, JSX fragment or decorator |
| `declaration` | identity of the declaration around the site |
| `shared` | a value that all expansions of a module share: made once, by a key |
| `reader` | read nodes and their types |
| `editor` | build and replace nodes |
| `types` | type queries: the type of a node, properties, subtype test, parameter instantiation, declaration lookup |
| `project` | target OS, `/@app`, dev and inspect flags, locales, `readText`, `readAsset` |
| `options` | the project's options for this package |
| `packageDir` | the directory of the macro's own package on the machine that compiles, for its data files. Its files are part of the package's content hash. It must not reach emitted code |
| `reportError`, `reportWarning` | diagnostics at a node |
| `emitCollection` | record data for `finalize` |

### What the editor forbids

A macro cannot create classes, HIR-only nodes, boxes, or types outside the [type model](type-system.md). It cannot change the module's exports. It can reference a declaration of another module only if the module already imports it, or through `importValue`, which requires that the source module is already evaluated before this one. The macros of the standard library can reference all of its modules. This keeps module initialization order under the front end's control. A helper function added by a macro is private.

A decorator macro must consume the decorator, for example by replacing the site with an empty block.

## Expansion order

`t2-macro` (`fe/passes/t2/t2-macro.ts`) works per module.

1. A module that names no macro, and no function that stands for one, is skipped.
2. Names are resolved by binding to their declaration, including namespace members. They are never matched as text.
3. Calls that leave out an argument with a macro as its default value get that argument.
4. Then rounds run over the pending sites, up to a depth of 16. Exceeding it is `TSS0011`.
5. A macro in an argument runs before the one around it. A site that the macro leaves unchanged is not offered again.
6. What still names a macro then is an error.

The modules of the standard library are compiled without macros. So a program without macros loads none.

A thrown exception is `TSS0011`. A contract violation reports its own `TSS0013` to `TSS0017` code. `reportWarning` gives `TSS0018`, or `TSS0019` and `TSS0020` for the JSX checks, and does not fail the build. See [subset](subset.md#macros).

## Collections and finalize

An expansion is local to its module and is cached with it. Data that concerns the whole program goes through collections:

```ts
ctx.emitCollection(namespace, key, payload)
```

Entries are stored in the module's segment. At assembly they are gathered in module initialization order, and the first entry of a namespace and key wins. `finalize` receives them and builds one synthetic module, which may import any program module. It has no site. No virtual source files are involved.

Assets are registered for the build only when `readAsset` is called from `finalize`. An expansion that needs a file linked must make its module import it.

## How macros run

A macro file is loaded only when a module of the program uses one of its macros, directly or through a function. The macro program of a build holds those files and all macro files of the standard library (`LIBRARY_MACROS` in `driver/project-macros.ts`), so every mix of library macros is the same program. No cache key of a module without macros depends on it. An error in a macro is reported by the builds that load it. Under `lith watch`, the edit that brings in the first use loads the macro.

A macro never runs inside the compiler's own isolate. The macro files are compiled with a generated main module, `macro_worker_main.ts`, into one closed-world program, run in a pool of Workers. It is linked into a shared library that needs no other, which is cached and loaded into the compiler's process. It takes the runtime's functions from the running compiler by name (`driver/toolchain/program-library.ts`). A cached library is loaded only from a directory that belongs to the user and that nobody else can write, and only if its SHA-256 is that of what was linked. It is built like any development program. Builds that need the same one at the same time wait for the first to make it.

The Workers receive `init`, `expand` and `finalize` messages through `postMessage`. The pool is at most as large as the job count. The macro program links only the HIR containers, the program index, the TIR verifier and `t2-macro`. A dependency on later passes would pull the compiler into every macro build.

The relevant files are `driver/frontend.ts`, `driver/workers/macro-worker-pool.ts`, `driver/workers/macro-worker-program.ts` and `fe/macro-worker.ts`.

## Caching

Two things invalidate an expansion:

- **The macro environment**: the implementation of the macro files, the profile (dev, dev with inspect, release), the target OS and the locales.
- **The files the macro read** for that module. Each read is recorded with a hash, and a missing file is recorded too.

So read project files only through `ctx.project`. A macro that reads anything else produces stale builds.

## Examples

| Package | Shows |
|---|---|
| `packages/std/macros` | generated functions that the calls of a module share, for `JSON`, `lith:serde`, `lith:ffi` and `lith:quickjs` |
| `packages/i18n` (`@typelith/i18n`) | tagged templates, calls and a JSX element; collections; `finalize` builds the message tables; file options |
| `packages/lapis-compiler` (`@lapisui/compiler`) | JSX elements and fragments, decorators, diagnostics, `finalize` that registers styles and assets |

The last two also ship a Vite plugin (`./vite`) for web builds. It is a separate source-text transform that does not use the typed macro path, so a change to what a macro accepts usually has to be made twice.

## Writing and debugging

- Give each rejected form a clear message with `reportError` at the offending node.
- A node has one owner. To use a value twice, bind it to a local or build the read again.
- Use `moveNode` to wrap an existing expression.
- Test both the accepted and the rejected forms. See [testing](../architecture/testing.md).
