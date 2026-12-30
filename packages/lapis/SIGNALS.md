# @lapisui/core/signals

The reactivity library of Lapis UI, in TypeScript. It has no run-time dependencies, works without the UI, uses standard decorators and no Proxy.

## Build and test


```sh
pnpm --dir packages/lapis build
node node_modules/typescript7/bin/tsc -p packages/lapis/test/signals/tsconfig.json
node --test --test-concurrency=4 packages/lapis/test/signals/*.test.mjs
node --test --test-concurrency=4 --experimental-test-coverage --test-coverage-include='packages/lapis/dist/signals/**/*.js' --test-coverage-lines=95 --test-coverage-branches=90 packages/lapis/test/signals/*.test.mjs
```

`dist/` holds JavaScript and declarations and is not committed.

## Quick start

```ts
import { signal, computed, effect, scope, defer, batch } from '@lapisui/core/signals';

using owner = scope();
owner.run(() => {
  const count = signal(0);
  const doubled = computed(() => count.value * 2);
  effect(() => {
    console.log(doubled.value); // prints 0 at once, then 4 after the batch
    defer(() => console.log('clean up the previous run'));
  });
  batch(() => {
    count.value = 1;
    count.value = 2;
  });
});
// When owner leaves the using block, its child effects and cleanups are destroyed.
```

**A read inside an effect, a computed, or dynamic JSX wrapped by the UI compiler creates a dependency; a read anywhere else is only a snapshot.** Dependencies are collected from the synchronous part only; nothing is tracked after `await`. `peek()` and `untracked()` read a snapshot explicitly.

Do not destructure props or tracked fields that must stay reactive: `const { title } = todo` stores the value of that moment. Keep the object and read `todo.title` in an effect or computed. Collections are shallowly reactive; fields inside elements need their own signal or `@tracked accessor`.

## Core entry

The core has eight functions (`signal`, `computed`, `action`, `effect`, `scope`, `defer`, `batch`, `untracked`) plus `computed.async`. The entry exports the classes `Scope` and `Action` and the types `Signal<T>`, `ReadonlySignal<T>`, `Effect`, `Subscription`, `AsyncComputed<T>` and `Concurrency`.

| API | Behavior |
| --- | --- |
| `signal(value, { equals }?)` | A writable signal read and written through `value`. Change is judged with `!==` by default: every write of NaN is a change, `-0` equals `0`. A compare function can be given. |
| `computed((prev) => value, { equals }?)` | Lazy and cached. `prev` is `undefined` the first time, then the last cached value; an equal value does not notify downstream. Dependencies follow each run. |
| `effect(fn)` | Runs synchronously at once, then when a dependency changes. Returns an `Effect`; stop it with `dispose()` or `[Symbol.dispose]()`. A returned cleanup function has no meaning; use `defer`. |
| `scope({ onError }?)` | Creates a scope registered with the current owner; `run(fn)` activates it and returns fn's result; `dispose()` destroys it; a destroyed scope cannot run again. |
| `defer(x)` | x is a function, a `Disposable` or an `AsyncDisposable`. Registers with the running effect or scope.run; an effect allows only synchronous cleanup. Throws without an owner. |
| `batch(fn)` | Flushes when the outermost batch ends and returns fn's result. Reads are still tracked. Nested batches merge. |
| `untracked(fn)` | Stops dependency collection for the call and returns fn's result; the owner is kept. |
| `Scope.parent` | Read-only nearest parent Scope; effect owners are skipped, `undefined` for a root scope. |
| `Scope.current()` | The nearest current scope, `undefined` outside any. An effect can get its owning scope too. |

Every readable signal has `readonly value`, `peek()` and `subscribe(fn)`. Only `Signal.value` is writable; there is no `get/set/update`.

subscribe calls `fn(current)` synchronously and then delivers new values on each flush. The returned `Subscription` has `unsubscribe()` and `[Symbol.dispose]()`; extra subscribe arguments are ignored. Reads in the callback are not tracked. A subscription created inside an owner is cleaned up with it.

Flushes are glitch-free; parent effects run before child effects, and effects of one level in creation order. All registrations of one owner (defer, effect and scope interleaved) are destroyed in **reverse registration order**. Errors go to the `onError` of the nearest scope; an error thrown by the handler propagates outward. Without a handler an effect error is thrown after the remaining work of the round finishes, and later writes still flush normally. Errors of scope cleanup are reported through the disposal Promise (below). One effect reruns at most 100 times in a flush; past that it is stopped with `Reactive effect exceeded 100 reruns per flush`.

`Effect`, `Scope` and `Subscription` support TS `using`. A browser build must polyfill `Symbol.dispose` where the runtime lacks it; the package has no side effects on module load.

## Async cleanup

`defer` takes `() => void | PromiseLike<void>`, a `Disposable` or an `AsyncDisposable`. A Scope's `dispose()` and `[Symbol.asyncDispose]()` both invalidate the scope at once and **start all cleanups** in reverse registration order; the async form then waits for all of them in parallel, including child Scopes and child Scopes under effects. One failure does not stop the others from starting or being waited for.

```ts
await using owner = scope();
owner.run(() => {
  defer(() => fadeOut());
  defer({ async [Symbol.asyncDispose]() { await closeConnection(); } });
});
// Leaving the block starts both cleanups together and continues when both are done.
```

Errors go to the nearest `onError`; if the handler throws, routing continues outward. A single unhandled error rejects the disposal Promise, several form an `AggregateError`, including synchronous throws of cleanups. A synchronous `dispose()` starts the same process without waiting, and an uncaught error becomes an unhandled rejection. Calling `[Symbol.asyncDispose]()` again returns the same Promise, and a later `dispose()` does not clean up again.

`defer(AsyncDisposable)` directly in an effect throws at once; a cleanup function returning a Promise reports `Async cleanup is not allowed in an effect` at cleanup time, through `onError` or thrown after the flush. Effects have no async disposal; a Scope created inside one can be disposed asynchronously on its own. An object with both disposal methods uses the async one, so it cannot be registered to an effect either.

## `computed.async`

```ts
const user = computed.async(async abort => {
  const id = userId.value; // only reads before the first await are tracked
  if (!id) return undefined;
  return await loadUser(id, abort);
});
const view = effect(() => console.log(user.state, user.value, user.pending));
await user.refresh();
view.dispose();
user.dispose();
```

| Member | Behavior |
| --- | --- |
| `state` | `idle`, `pending`, `ready` or `error`; a synchronous undefined return or a Promise resolving to undefined both give idle. |
| `value` | Last successful value; kept through refresh, idle and failure. |
| `error` | Failure reason of the current request; only stored, not passed to `onError`, reading does not throw. Cleared by a new request. |
| `pending` | Whether the current request is still running. |
| `promise` | `Promise<T>` of the current request; rejects with `AbortError` when cancelled or idle, and is already marked handled. |
| `refresh()` | Forces a new request and returns its Promise. |
| `dispose()` / `[Symbol.dispose]()` | Stops permanently and cancels the request in flight; no requests start afterwards. |

No request starts at creation; it starts on the first read of a state property or on refresh. A dependency change cancels the old request, and its late result or error is dropped. The request is cancelled when the last reactive subscriber leaves (including indirect subscription through a synchronous computed); a normal effect rerun that still reads it does not cancel it. With snapshot reads only, the request is allowed to finish and the owner or caller should dispose it. Destroying the owner cancels too. State changes are committed in one batch; the Promise returned by refresh creates no dependency for the caller.

There is no `set()` and no async getter decorator. For chained dependencies read the upstream `value` and return undefined while it is not ready.

## `action`

```ts
const rename = action(async (name: string, abort) => {
  await saveName(name, abort);
  await user.refresh();
}, { concurrency: 'latest' });
await rename.run('new name');
```

`action()` returns an `Action<I,R>` instance. `run(input): Promise<R>` takes one input; pass an object for several arguments. `pending`, `input`, `value` and `error` are tracked read-only getters, updated in one batch.

| Member / option | Behavior |
| --- | --- |
| `pending` / `input` | Whether calls are unfinished; input of the newest unfinished call (queued ones included), cleared when all finish. |
| `value` / `error` | Result of the last success / reason of the last failure; success clears error, failure keeps value. A new run clears error. |
| `clear()` | Clears value and error without cancelling requests. |
| `abort()` | Cancels all running and queued calls, clears pending / input; keeps value / error. |
| `dispose()` / `[Symbol.dispose]()` | Stops permanently and aborts; a later run returns an already handled AbortError rejection. |
| `parallel` (default) | All calls run and results are recorded in completion order; when a newer call finishes, input returns to the newest remaining one. |
| `latest` | Cancels the previous call and starts the new one. |
| `drop` | While a call is unfinished a new call is rejected, not run, and changes no state. |
| `queue` | Runs in call order; continues after a failure. pending stays true until the queue is empty. |

Cancellation propagates through the AbortSignal; even if the task ignores it, run's Promise rejects with AbortError at once and the late result is ignored. Cancellation and drop do not write error. A failed run can be caught with try/catch; not catching it raises no unhandled rejection. An action created in an owner is destroyed with it; otherwise use `using` or dispose by hand. The body of run collects no dependencies for an outer effect.

## Tracked fields and collections

`@lapisui/core/signals` also exports `tracked`, `cached` and `batched`. `tracked` is both a field decorator and a function with three factory properties. The object literal form `tracked({...})` and the old experimentalDecorators are not supported.

```ts
import { tracked, cached, batched } from '@lapisui/core/signals';

class TodoList {
  readonly titles = tracked.Array<string>();
  @tracked accessor query = '';

  @cached get visible(): string[] {
    return this.titles.filter(title => title.includes(this.query));
  }

  @batched add(title: string): void {
    this.titles.push(title);
    this.query = '';
  }
}
```

- `@tracked accessor`: each instance's field is backed by its own signal; assignment in the constructor initializes it; the factory form `@tracked({ equals })` works (for example `@tracked({ equals: tracked.shallowEqual })`).
- `@cached get`: each instance's getter is backed by its own lazy computed; the factory form `@cached({ equals })` works.
- `@batched`: the method body is wrapped in `batch(() => untracked(...))`, keeping this, arguments and return value. An async method is batched only up to its first await.
- Compile-time checks (`@lapisui/compiler`): `warning TSS0018` for a `@tracked` field holding a mutable native array / Map / Set or a non-readonly value object, a pure non-`void` `@batched` method, destructuring `@tracked/@cached` properties, and using a non-null `Signal` directly as a boolean condition.

### Collection API

`tracked.Array<T>(items?)`, `tracked.Map<K,V>(entries?)` and `tracked.Set<T>(values?)` copy the initial iterable. The types come from the same entry: `TrackedArray`, `TrackedMap`, `TrackedSet` and three `ReadonlyTracked*` types. A read-only view does not copy the object; it only removes the write methods from the type.

| Collection | Read | Write |
| --- | --- | --- |
| Array | `length`, `at(i)`, iterator, `values/keys/entries`, `indexOf`, `includes`, `find`, `findIndex`, `findLast`, `some`, `every`, `forEach`, `map`, `filter`, `reduce`, `slice`, `join`, `toSorted`, `toReversed`, `toArray`, `toJSON` | `set(i,v)`, `push`, `pop`, `shift`, `unshift`, `splice`, `sort`, `reverse`, `fill`, `clear`, `replace(items)`, `reconcile(items, key, equals?)`, `reconcileBy(sources, opts)` |
| Map | standard Map API: `get`, `has`, `size`, `keys/values/entries`, iterator, `forEach` | `set`, `delete`, `clear` |
| Set | standard Set API: `has`, `size`, `keys/values/entries`, iterator, `forEach` | `add`, `delete`, `clear` |

Array has no index signature: read with `at(i)`, write with `set(i,v)`. `set` takes an integer in `[0,length]` only, appending at length, so writes are never sparse. `at` supports negative indexes. The third argument of array callbacks is the TrackedArray itself; modify it with `set` and friends; `thisArg` works as for Array. `toArray()` returns an independent shallow copy; calling it in a reactive context tracks the whole structure.

Map / Set implement the ES2022 standard interfaces with SameValueZero keys; NaN is a stable key and `-0` and `0` are the same key. Map.set / Set.add and Array.sort / reverse / fill return the collection; other return values match the standard methods.

Tracking granularity:

- `array.at(i)` depends on that position only and `length` is separate; a negative index also depends on length. Scanning methods and iteration depend on the whole structure.
- Map `get(k)` tracks the value, `has(k)` tracks presence; Set `has(k)` tracks presence. A missed key creates a dependency too. Overwriting an existing key in a Map does not notify size or has.
- size and iteration are tracked separately; each mutating method is one batch. No change, no notification.

### Change records

All three collections have `subscribe((self, change?) => ...)`; the synchronous first call has `change` undefined; it returns a `Subscription`. Several changes in a batch are delivered one by one in order after the batch, without merging; the self seen by the callback is the collection at delivery time.

```ts
// Array: { index, removed: readonly T[], added: readonly T[] }
// Replay: copy.splice(change.index, change.removed.length, ...change.added)
// sort/reverse/fill/replace records replace the whole range.

// Set: { removed: readonly T[], added: readonly T[] }
// Replay: delete removed, then add added.

// Map: { removed: readonly [K,V][], added: readonly [K,V][] }
// Overwriting a value records the old entry in removed and the new one in added.
```

When replaying a Map, `set` an overwritten key without deleting it first, or its insertion position moves. Delete only keys in removed that are not in added.

## Recipes

To run something only when a chosen value changes, write `computed(track).subscribe(run)`. To wait for the first time a condition holds:

```ts
import { computed } from '@lapisui/core/signals';
import type { Subscription } from '@lapisui/core/signals';

let sub: Subscription | undefined;
let done = false;
sub = computed(() => ready.value).subscribe(value => {
  if (value && !done) {
    done = true;
    sub?.unsubscribe();
    startWork();
  }
});
// The first call of subscribe is synchronous, before sub is assigned.
if (done) sub.unsubscribe();
```

A signal meets the store contract of Svelte. RxJS `from()` does not recognize it; bridge with an Observable:

```ts
import { Observable } from 'rxjs';
import { signal } from '@lapisui/core/signals';

const count = signal(0);
const count$ = new Observable<number>(observer => {
  const sub = count.subscribe(value => observer.next(value));
  return () => sub.unsubscribe();
});
```

A synchronous computed keeps the owner it was created in, so a computed created in a component reads that component's Theme and Window context wherever it is evaluated.
