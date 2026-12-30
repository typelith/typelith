# Macros

This document describes typed macros: how a package declares one, what it can do, and how the compiler runs it. It is for macro authors and for contributors to the macro pass and the driver.

## What a macro is

A macro is Typelith code that rewrites the typed IR (TIR) of a module after type checking. It does not see source text and does not produce source text. It reads nodes and types, and builds new nodes through an editor. The result is verified like compiler output.

```
type check ──> TIR ──> t2-macro (expand) ──> verifyTirSeg ──> later passes
                          │
                          └─ collections ──> finalize ──> one synthetic prelude module
```

A macro is called through an ordinary TypeScript declaration, so the checker types each call site before expansion.

## Declaring a macro package

```json
{
  "lith": {
    "macro": {
      "entry": "./src/lith-macro.ts",
      "triggers": ["@typelith/i18n:src/macro.d.ts#t"],
      "imports": [],
      "decorators": [],
      "finalize": true,
      "paths": ["catalogs"]
    }
  }
}
```

| Key | Meaning |
|---|---|
| `entry` | The module that exports `macro`. It must be inside the package. |
| `triggers` | Declarations whose use expands. Each is a `DefKey` string, `package:path#name`. |
| `imports` | Declarations whose import expands, once per import record. |
| `decorators` | Decorators that expand. |
| `finalize` | `true` if the entry also exports `finalize`. |
| `paths` | Option keys whose values are file paths. They are rooted at the virtual project directory `/@app`. |

If `triggers` is absent and there are no `imports` or `decorators`, the only trigger is the entry's own `macro` export.

Unknown keys under `lith.macro` are errors.

A project passes options to a macro package in its own `package.json`:

```json
{ "lith": { "macros": { "@typelith/i18n": { } } } }
```

The compiler finds macro packages by walking the project's dependencies. A dependency that declares `lith.macro` is active without registration. Two macro packages with the same name are an error.

## The entry module

```ts
export function macro(ctx: TirMacroContext): void
export function finalize(ctx: TirFinalizeContext): void   // only with "finalize": true
```

The entry is Typelith static-subset code. It can import `@typelith/compiler/macro-sdk`, `@typelith/compiler/logical-path` and `@typelith/compiler/fe/spec/resources` from the compiler. The types are in `packages/compiler/src/hir/macro/macro-api.ts`.

### The expansion context

| Field | Use |
|---|---|
| `site` | the node to expand: a call, tagged template, JSX element, JSX fragment or decorator |
| `importIndex` | set for an import trigger; `site` is then empty and cannot be replaced |
| `declaration` | identity of the declaration around the site |
| `reader` | read nodes and their types |
| `editor` | build and replace nodes |
| `types` | type queries: the type of a node, properties, subtype test, parameter instantiation, declaration lookup |
| `project` | target OS, `/@app`, dev and inspect flags, locales, `readText`, `readAsset` |
| `options` | the project's options for this package |
| `packageDir` | the directory of the macro's own package on the machine that compiles, for its data files. Its files are part of the package's content hash. It must not reach emitted code |
| `reportError`, `reportWarning` | diagnostics at a node |
| `emitCollection` | record data for `finalize` |

### What the editor forbids

A macro cannot create classes, HIR-only nodes, boxes, or types outside the [type model](type-system.md). It cannot change the module's exports. It can reference a declaration of another module only if the module already imports it, or through `importValue`, which requires that the source module is already evaluated before this one. This keeps module initialization order under the front end's control. A helper function added by a macro is private.

A decorator macro must consume the decorator, for example by replacing the site with an empty block.

## Expansion order

`t2-macro` (`fe/passes/t2/t2-macro.ts`) works per module.

1. A module without any trigger is skipped.
2. Triggers are resolved by binding to their declaration, including namespace members. Names are never matched as text.
3. Import triggers run first.
4. Then rounds run over the pending sites, up to a depth of 16. Exceeding it is `TSS0011`.
5. A site that the macro leaves unchanged is not offered again.

The built-in specializations of `JSON` serialization and FFI run in the same pass.

A thrown exception is `TSS0011`. A contract violation reports its own `TSS0013` to `TSS0017` code. `reportWarning` gives `TSS0018`, or `TSS0019` and `TSS0020` for the JSX checks, and does not fail the build. See [subset](subset.md#macros).

## Collections and finalize

An expansion is local to its module and is cached with it. Data that concerns the whole program goes through collections:

```ts
ctx.emitCollection(namespace, key, payload)
```

Entries are stored in the module's segment. At assembly they are gathered in module initialization order, and the first entry of a namespace and key wins. `finalize` receives them and builds one synthetic module, which may import any program module. It has no site. No virtual source files are involved.

Assets are registered for the build only when `readAsset` is called from `finalize`. An expansion that needs a file linked must make its module import it.

## How macros run

A macro package is loaded only when the program can use it: when its module graph holds a module of a package that one of the package's triggers, import triggers or decorators is declared in. A program with no such module has no site for the macro and nothing for `finalize`, so the build neither compiles nor loads it, and none of its cache keys depends on it. The same holds package by package: the macro program of a build links only the packages that can be used. Errors in the manifests (`lith.macro`, `lith.macros`) are reported by every build; an error in a macro's code is reported by the builds that load it. Under `lith watch`, the edit that brings in the first such module loads the macro.

A macro never runs inside the compiler's own isolate. The project's macro packages are compiled with a generated main module, `macro_worker_main.ts`, into one closed-world program, run in a pool of Workers. It is linked into a shared library that needs no other, which is cached and loaded into the compiler's process. It takes the runtime's functions from the running compiler by name (`driver/toolchain/program-library.ts`). A cached library is loaded only from a directory that belongs to the user and that nobody else can write, and only if its SHA-256 is that of what was linked.

The Workers receive `init`, `expand` and `finalize` messages through `postMessage`. The pool is at most as large as the job count. The macro program links only the HIR containers, the program index, the TIR verifier and `t2-macro`. A dependency on later passes would pull the compiler into every macro build.

The relevant files are `driver/frontend.ts`, `driver/workers/macro-worker-pool.ts`, `driver/workers/macro-worker-program.ts` and `fe/macro-worker.ts`.

## Caching

Two things invalidate an expansion:

- **The macro environment**: the implementation of the macro packages, the profile (dev, dev with inspect, release), the target OS and the locales.
- **The files the macro read** for that module. Each read is recorded with a hash, and a missing file is recorded too.

So read project files only through `ctx.project`. A macro that reads anything else produces stale builds.

## Examples

| Package | Shows |
|---|---|
| `packages/i18n` (`@typelith/i18n`) | tagged templates, calls and a JSX element; collections; `finalize` builds the message tables; file options |
| `packages/lapis-compiler` (`@lapisui/compiler`) | JSX elements and fragments, decorators, import triggers, diagnostics, `finalize` that registers styles and assets |

Both packages also ship a Vite plugin (`./vite`) for web builds. It is a separate source-text transform that does not use the typed macro path, so a change to what a macro accepts usually has to be made twice.

## Writing and debugging

- Give each rejected form a clear message with `reportError` at the offending node.
- A node has one owner. To use a value twice, bind it to a local or build the read again.
- Use `moveNode` to wrap an existing expression.
- Test both the accepted and the rejected forms. See [testing](../architecture/testing.md).
