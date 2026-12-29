// Typelith standard library: the aggregate 'es2020' (adapted from TypeScript's lib.es2020.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>
/// <reference path="./lib.es2019.d.ts" />
/// <reference path="./lib.es2020.bigint.d.ts" />
/// <reference path="./lib.es2020.promise.d.ts" />
/// <reference path="./lib.es2020.string.d.ts" />
/// <reference path="./lib.es2020.symbol.wellknown.d.ts" />
