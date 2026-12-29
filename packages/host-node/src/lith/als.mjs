// AsyncLocalStorage is a global in Typelith (packages/std/src/async/asynccontext.ts) but comes from node:async_hooks on Node: for the V8JS baseline,
// a case whose source mentions AsyncLocalStorage imports this file at the start of the baseline. Node 26's ALS is built on AsyncContextFrame
// and behaves like our AsyncContext (then / await capture at registration). Node has no AsyncContext global, so cases using only AsyncContext write .expected.
import { AsyncLocalStorage } from 'node:async_hooks';

globalThis.AsyncLocalStorage = AsyncLocalStorage;
