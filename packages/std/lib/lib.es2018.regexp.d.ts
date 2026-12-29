// Typelith standard library: the part of ECMAScript lib 'es2018.regexp' that Typelith supports (adapted from TypeScript's lib.es2018.regexp.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

// Without named groups, groups is still an own property with value undefined.
interface RegExpExecArray {
  readonly groups?: Record<string, string | undefined>;
  readonly indices?: RegExpIndicesArray;
}

interface RegExpMatchArray {
  readonly groups?: Record<string, string | undefined>;
  readonly indices?: RegExpIndicesArray;
}

interface RegExpIndicesArray extends Array<[number, number] | undefined> {
  readonly groups?: Record<string, [number, number] | undefined>;
}
