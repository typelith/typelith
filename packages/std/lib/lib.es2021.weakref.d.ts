// Typelith standard library: 'es2021.weakref'.
// WeakRef and FinalizationRegistry (packages/std/src/collections/weakref.ts).

/// <reference no-default-lib="true"/>

// A weak reference to an object (incl. arrays and functions; anything else throws TypeError). `deref()` is the object,
// or undefined once it has been released. An object seen through `new WeakRef` or `deref()` stays alive until the end
// of the current job (the running task and its microtasks). Objects are released when their last reference goes away
// (reference counting) or by the cycle collector — when exactly is not specified, as in JS.
declare class WeakRef<T extends WeakKey = WeakKey> {
  constructor(target: T);
  deref(): T | undefined;
}

// `cleanup(heldValue)` is called some time after a registered target has been released: as a task of its own, never
// inside the release. `heldValue` must not be the target; the registry holds it strongly and the target and the
// unregister token weakly. Callbacks for targets released before the event loop ends are delivered before the program
// exits; targets still alive at exit (globals) get none.
declare class FinalizationRegistry<T = unknown> {
  constructor(cleanup: (heldValue: T) => void);
  register(target: WeakKey, heldValue: T, unregisterToken?: WeakKey): void;
  unregister(unregisterToken: WeakKey): boolean;
}
