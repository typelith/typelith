// For the projects under the DOM's types (tsconfig.hosts-web.json, packages/video/tsconfig.json): lapis's host uses
// AsyncLocalStorage, which lith's library declares and the DOM does not.
declare const AsyncLocalStorage: new <T>() => { run<R>(store: T, body: () => R): R; getStore(): T | undefined };
