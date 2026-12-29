// Typelith standard library: the part of ECMAScript lib 'es2022.object' that Typelith supports (adapted from TypeScript's lib.es2022.object.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

interface ObjectConstructor {
  // own properties (src/reflect.ts Object$hasOwn): the keys of Object.keys, an array's "length", a function's
  // "length" / "name", an Error's "message"; not the accessors and methods of a class (prototype members in JS)
  hasOwn(o: object, v: string | number): boolean;
}
