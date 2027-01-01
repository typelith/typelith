# JavaScript: `lith:quickjs`

This document describes `lith:quickjs`, which runs JavaScript in an engine of its own inside a program. It is for people who want plug-ins, rules or formulas that are not known when the program is compiled.

```ts
import { QuickJS } from "lith:quickjs";

interface Plugin {
  price(id: string): number;
  report(progress: (text: string) => void): Promise<string>;
}

using js = new QuickJS({ memoryLimit: 32 << 20, timeout: 50 });
js.set("stock", { count: (id: string): number => stock.get(id) ?? 0, load: async (id: string): Promise<Item> => db.load(id) });
const plugin = js.evaluate<Plugin>(source);
plugin.price("a");
await plugin.report(text => { console.log(text); });
```

The engine is [QuickJS](https://github.com/quickjs-ng/quickjs). It interprets, so it is far slower than compiled code. The compiler never gives it TypeScript, and a program that does not import the module does not contain it.

## The engine

`new QuickJS(options)` makes an engine with a global object of its own. It has the ECMAScript library and nothing else: no `console`, timers, files or network. `js.set(name, value)` gives it what it may use.

| Option | Meaning |
| --- | --- |
| `memoryLimit` | The most bytes the engine may use. What one evaluation or call copies to the program may take as much again |
| `timeout` | The most milliseconds of one evaluation or call: from its start until the result is taken, with the functions of the program that it calls. Waiting for a promise does not count |
| `onUnhandledRejection` | Gets the reason of a rejected promise that no JavaScript handles. Without it the program ends, as for a promise of its own |

At a limit the running call throws a `QuickJSLimitError` with `limit` `"time"` or `"memory"`. The engine can be used further. A function of the program that is running is not interrupted: the limit takes effect when it returns. Without `timeout` a script can run for ever, and without `memoryLimit` it can take all memory, so set both for a script that you do not trust to end.

`close()`, or the end of a `using` block, frees everything in the engine. Called while the engine is at work, `close()` takes effect when that is done. Functions that came from it throw then, and promises that wait for it are rejected. An engine belongs to the thread that made it.

## Values

`js.evaluate<T>(code)` gives the value of a script and `js.set(name, value)` makes a global variable. Both have to be called directly, because the compiler generates the conversion for the type; taking them out of the object is refused when compiling, and a call through another type throws a `TypeError`. Keep a function that `evaluate` gives in a variable before you call it: `js.evaluate<F>(code)(argument)` can be refused with `TSS0017` when a field of the argument is read-only or a getter and that of `F` is not. A value from JavaScript that does not have the declared type is a `TypeError`.

| Type | How it crosses |
| --- | --- |
| `number`, `string`, `boolean`, `null`, `undefined`, literals | As they are |
| Arrays, objects, `Record<string, T>` | Copied, with the declared fields |
| `Uint8Array` | Copied |
| Functions | As a wrapper that calls the other side |
| `Promise<T>` | As a promise that settles with the other one |
| `Error` | As an error of the same class with the same message |
| Unions | When each kind of value belongs to one member |
| `unknown` | Plain data: the types above without functions and promises |

Because objects are copied, a change on one side does not show on the other. An object with functions keeps its identity for them: a method is called on the object that it came from. The same function crosses as the same function, also on its way back.

Other types are refused when compiling (`LITH-QJS-001`): instances of classes, generic and overloaded functions, rest parameters and `bigint`. Pass an object with the data, or functions that use the instance.

## Errors and promises

What JavaScript throws is thrown in the program, with the stack of the script in `stack`. What a function of the program throws can be caught in JavaScript, and if nothing there does, the same error arrives at the caller.

There is one event loop, that of the program. The microtasks of JavaScript run as a microtask of the program, never in the middle of its synchronous code. Within each side the order is that of the standard; between microtasks of the two sides it is not specified.

## Limits of the isolation

Code in the engine reaches only what `set` gave it, so for the plug-ins of a user the limits above are enough. The engine is C code in the process of the program: a defect in it can break the whole program. Run code of strangers in a process of its own.

Either side keeps a function alive while the other one has it. A cycle through both sides is freed when the engine is closed.
