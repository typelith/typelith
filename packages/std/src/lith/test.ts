// Registration is synchronous. Run the tree in declaration order once the
// module finishes evaluating, including hooks registered after a test.
import { Variable } from "../async/asynccontext.js";
import { Error } from "../values/errors.js";
import { inspect, isDeepStrictEqual } from "./cli.js";
import { Console$error, Console$log } from "../text/console.js";
import { Performance$now } from "../crypto/crypto.js";
import { queueMicrotask } from "../async/timers.js";
import { ObjectCtor$is } from "../values/object.js";
import { exceptionTrace, objectGetOwn } from "lith:internal:runtime";
import { onIdle } from "../async/module-start.js";
import { gcAllocatedBytes } from "lith:internal:system";
import { env, exit } from "./process.js";
import { parentPort, workerData } from "./worker.js";

export type TestFunction = () => void | Promise<void>;

class Suite {
  name: string;
  children: Suite[] = [];
  setup: TestFunction[] = [];
  teardown: TestFunction[] = [];
  start: TestFunction[] = [];
  finish: TestFunction[] = [];
  body: TestFunction | undefined;
  closed = false;
  constructor(name: string, body?: TestFunction) {
    this.name = name;
    this.body = body;
  }
  count(): number {
    if (this.body !== undefined) return 1;
    let total = 0;
    for (const child of this.children) total += child.count();
    return total;
  }
}

// One pass over the tree of a file. A promise nobody settles does not keep the program running, so the runtime's idle
// callback is what notices that the pass never came to its end; `#step` says what it was waiting for.
class Run {
  #step = "";
  readonly #file = typeof workerData === "object" && workerData !== null ? objectGetOwn(workerData, "lithTestFile") : undefined;
  readonly #prefix = typeof this.#file === "string" && objectGetOwn(workerData, "lithTestMulti") === true ? this.#file + ": " : "";
  #passed = 0;
  #failed = 0;
  // Tests that ended. A failed after hook counts as a failure, but is no test.
  #ran = 0;
  #active = false;
  #running(name: string | null): void {
    this.#active = name !== null;
    if (parentPort !== null && typeof this.#file === "string") parentPort.postMessage({ lithTestFile: this.#file, running: name });
  }
  #report(unfinished?: Suite): void {
    if (parentPort === null || typeof this.#file !== "string") return;
    const active = this.#active ? 1 : 0, failed = this.#failed + active;
    const skipped = unfinished === undefined ? 0 : unfinished.count() - this.#ran - active;
    parentPort.postMessage({ lithTestFile: this.#file, passed: this.#passed, failed, skipped });
  }
  start(root: Suite): void {
    onIdle(() => {
      this.#report(root);
      throw new Error(this.#step + " did not finish: its promise is still pending and nothing is left that could settle it");
    });
    this.#suite(root, [], []).then(() => {
      onIdle(null);
      if (parentPort !== null && typeof this.#file === "string") {
        this.#report();
      } else if (this.#failed > 0) {
        Console$error(this.#passed + " passed, " + this.#failed + " failed");
      }
      if (this.#failed > 0) exit(1);
    }, (error: unknown) => {
      onIdle(null);
      this.#report(root);
      queueMicrotask(() => { throw error; });
    });
  }
  #diagnostic(error: unknown): string {
    const frames = exceptionTrace(error);
    const location = frames !== "" ? "\n" + frames.trimEnd() : typeof this.#file === "string" ? "\n    in " + this.#file : "";
    // A throwing property getter must not abort cleanup or the remaining tests.
    try { return "\n" + inspect(error) + (frames !== "" && error instanceof Error ? "" : location); } // inspect prints the frames of an error
    catch { return "\nUnable to inspect thrown value" + location; }
  }
  async #hooks(kind: string, suite: Suite, hooks: TestFunction[]): Promise<string> {
    let failures = "";
    for (const hook of hooks) {
      this.#step = kind + " hook of " + (suite.name === "" ? "the file" : "\"" + suite.name + "\"");
      try {
        await hook();
      } catch (error) {
        if (kind !== "afterEach" && kind !== "after") throw error;
        failures += this.#diagnostic(error);
      }
    }
    return failures;
  }
  async #suite(suite: Suite, beforeHooks: TestFunction[], afterHooks: TestFunction[]): Promise<void> {
    if (suite.body !== undefined) {
      this.#running(suite.name);
      let failure = "";
      try {
        await this.#hooks("beforeEach", suite, beforeHooks);
        this.#step = "test \"" + suite.name + "\"";
        await suite.body();
      } catch (error) {
        failure = this.#diagnostic(error);
      }
      failure += await this.#hooks("afterEach", suite, afterHooks);
      this.#running(null);
      this.#ran++;
      const label = this.#prefix + suite.name;
      if (failure !== "") {
        this.#failed++;
        Console$error("not ok " + label + failure);
      } else {
        this.#passed++;
        Console$log("ok " + label);
      }
      return;
    }
    try {
      await this.#hooks("before", suite, suite.setup);
      const start = beforeHooks.concat(suite.start);
      const finish = suite.finish.concat(afterHooks);
      for (const child of suite.children) await this.#suite(child, start, finish);
      suite.closed = true;
    } finally {
      const failure = await this.#hooks("after", suite, suite.teardown);
      if (failure !== "") {
        this.#failed++;
        Console$error("not ok " + this.#prefix + this.#step + failure);
      }
    }
  }
}

// Root hooks cover all top-level tests in this isolate. Delay execution until
// synchronous registration finishes, just as for nested describe blocks.
class Runner {
  static readonly scope = new Variable<Suite>();
  static readonly root = new Suite("");
  static suite(): Suite { return Runner.scope.get() ?? Runner.root; }
  static register(suite: Suite): void {
    const parent = Runner.suite();
    if (parent.closed) throw new Error("\"" + suite.name + "\" is registered after the tests around it finished, so it would never run");
    parent.children.push(suite);
    if (parent === Runner.root && parent.children.length === 1) {
      queueMicrotask(() => { new Run().start(parent); });
    }
  }
}

export function describe(name: string, fn: () => void): void {
  const suite = new Suite(name);
  Runner.scope.run(suite, fn);
  Runner.register(suite);
}
export function test(name: string, fn: TestFunction): void {
  Runner.register(new Suite(name, fn));
}
export function it(name: string, fn: TestFunction): void { test(name, fn); }
export function before(fn: TestFunction): void { Runner.suite().setup.push(fn); }
export function after(fn: TestFunction): void { Runner.suite().teardown.push(fn); }
export function beforeEach(fn: TestFunction): void { Runner.suite().start.push(fn); }
export function afterEach(fn: TestFunction): void { Runner.suite().finish.push(fn); }

export function assert(value: unknown, message = "Assertion failed"): void {
  if (!value) throw new Error(message);
}
export function strictEqual(actual: unknown, expected: unknown, message?: string): void {
  if (!ObjectCtor$is(actual, expected)) throw new Error(message ?? "Expected " + inspect(expected) + ", got " + inspect(actual));
}
export function deepStrictEqual(actual: unknown, expected: unknown, message?: string): void {
  if (!isDeepStrictEqual(actual, expected)) throw new Error(message ?? "Expected " + inspect(expected) + ", got " + inspect(actual));
}
export function throws(fn: () => unknown): void {
  try { fn(); } catch { return; }
  throw new Error("Expected an exception");
}

export interface MockFunction<A extends unknown[], R> {
  (...args: A): R;
  calls: A[];
}
export function mock<A extends unknown[], R>(fn: (...args: A) => R): MockFunction<A, R> {
  const calls: A[] = [];
  const wrapped = ((...args: A): R => {
    calls.push(args);
    return fn(...args);
  }) as MockFunction<A, R>;
  wrapped.calls = calls;
  return wrapped;
}

export function bench(name: string, fn: () => void): void {
  test(name, () => {
    let iterations = 1;
    let elapsed = 0;
    const measure = env["LITH_BENCH_METRICS"] === "1";
    let allocated = 0;
    do {
      const before = measure ? gcAllocatedBytes() : 0;
      const start = Performance$now();
      for (let i = 0; i < iterations; i++) fn();
      elapsed = Performance$now() - start;
      if (measure) allocated = gcAllocatedBytes() - before;
      if (elapsed >= 10 || iterations >= 1048576) break;
      iterations *= 2;
    } while (true);
    const ns = elapsed * 1000000 / iterations;
    if (measure) Console$log(name, ns, "ns/op", allocated / iterations, "B/op");
    else Console$log(name, ns, "ns/op");
  });
}
