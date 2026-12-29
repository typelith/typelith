// What Typelith publishes for editors and a user's own `tsc --noEmit`: the globals of
// every lib and the public platform modules. In a tsconfig: `"noLib": true, "types": ["typelith"]`. The compiler takes the
// same tsconfig (`-p`) and applies `target` as the lib choice (TSS0005); the editor always sees every lib.
/// <reference path="./lib.d.ts" />
/// <reference path="./lith-modules.d.ts" />
