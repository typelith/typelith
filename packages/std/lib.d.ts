// Standard library surface of the Typelith subset (replaces TypeScript's own lib): the entry of all libs.
// The declarations are split by TypeScript lib into packages/std/lib/lib.<name>.d.ts and packages/std/lib/lith.web.d.ts.
// The compiler's Program loads every file under packages/std/lib/ directly (not through this file); the user's 'lib' only decides which of them user code can see.
// This file is for tsc runs that check runtime, core, tests/trace and so on by tsconfig: it references all libs.

/// <reference no-default-lib="true"/>
/// <reference path="./lib/lib.esnext.d.ts" />
/// <reference path="./lib/lith.web.d.ts" />
