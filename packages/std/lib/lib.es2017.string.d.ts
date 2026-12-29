// Typelith standard library: the part of ECMAScript lib 'es2017.string' that Typelith supports (adapted from TypeScript's lib.es2017.string.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

interface String {
  padStart(n: number, fill?: string): string;
  padEnd(n: number, fill?: string): string;
}
