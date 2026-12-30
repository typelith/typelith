# @lapisui/compiler

The compile step of Lapis UI: a macro for native builds and a Vite plugin for the Web.

## Install

```sh
npm install @lapisui/compiler@latest @lapisui/core@latest
```

A native project needs nothing else: `lith` runs the macro. [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it. For the Web, install `vite` too.

## Example

```js
// vite.config.mjs
import lapis from "@lapisui/compiler/vite";

export default { plugins: [lapis({ include: ["src"] })] };
```

## Platforms

The macro is run from npm on Linux and macOS, the plugin with Vite. Android and iOS apps are not tested from npm. Windows: not supported yet, planned.

## What it does

Classes and theme files are described in [styling](https://github.com/typelith/typelith/blob/main/docs/lapis/styling.md).

A native project that depends on `@lapisui/core` and this package gets the macro without further setup. It checks and compiles classes, icons, fonts and JSX for the whole program.

For the Web, configure Vite with `import lapis from '@lapisui/compiler/vite'` and `plugins: [lapis({ include: ['src'] })]`. `include` must cover the source directories of component packages in the workspace, such as `../widgets/src`; when one is missing the build stops and prints the line to write. The entry imports `virtual:lapisui/styles`; add the types `@lapisui/compiler/client`. The plugin does not check types. Spreads are evaluated once, in source order. The first parameter of a component can be destructured: each destructured property is read where it is used, as in native compilation. Computed keys, nested destructuring, reassigned bindings, and properties whose default is not a literal or a module-level function are still taken once at first render, as JavaScript does. The third argument of automatic JSX and JSXDEV can pass the key function of `For`.

```ts
import { createContext, transform } from '@lapisui/compiler';
const { code, map, collections, deps, warnings } = transform({ file: 'App.tsx', text, resolve, options: { theme } });
const context = createContext(theme);
context.add(collections);
const css = context.cssModule();
const moduleText = context.webModule('@lapisui/core/web');
```

The rewritten imports and JSX can change line numbers, so locate with the v3 source map, which includes the original text. Dynamic classes are registered from string candidates. The Vite plugin gathers themes, fonts and asset imports.
