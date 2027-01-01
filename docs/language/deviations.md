# Deviations from JavaScript

A Typelith program gives the same output as the same program on V8, or it throws a catchable `TypeError` at the first place where a value does not have its declared type. Everything else that differs is listed here. A difference that is not listed is a bug.

The reference is Node 26.12.1. "Node" below means that version.

**Rules of this list.** `node tools/corpus/reference.mjs --check` compares it with the test programs in both directions.

- An entry is a heading `### #N Title`, or `### RN Title` for the cases where Typelith follows the specification and Node does not. A line `Programs:` names the programs under `tests/trace/` that fix the behaviour. An entry without one has a line `No program:` with the reason.
- Such a program starts with `// @deviation: #N — what differs` (several numbers are separated by commas), has `"deviation": true` in the manifest, and has its own `.expected`.
- Numbers are not used again, so some are missing.
- A new difference is either fixed or added here with a program.

## Types and conversions

### #1 Conversions are checked at run time

`as`, `!`, a parameter boundary, the result of a call through a function type and similar places check the value against the target type, unless the compiler proves it. A failed check throws a `TypeError` there. Node checks nothing: it goes on, and fails later, elsewhere, or not at all.

- The check comes before the value is used. For `(f as (x: number) => void)(arg())` it comes before `arg()` is evaluated, and `x as Disposable` fails before the resource is registered.
- A target of literal types is checked for its literals. An invalid `Intl` option or digest name that is hidden behind `as` fails at the cast, not as a `RangeError` in the library.
- `as`, a type predicate and `await` check a tuple for its length and its elements. Everywhere else a tuple may have grown or shrunk, as TypeScript allows, and each element is checked where it is used. The same conversion checks a class for the class of the instance, `bigint` for a bigint.
- A method checks its receiver: calling it on `null` or on an object of another class throws at its entry.
- An array of a class can hold an object of a sister class, put there through an array of the base class. A method call on such an element runs the object's own method, as in Node, or throws: a release build may have made the call direct to the class of the array.
- A variable without an annotation holds every type that is written to it. Using it as the type that narrowing promises is checked, because a closure may have written another type.
- The result of `await` is checked where it is awaited, before anything uses it.
- A generic interface whose members accept a primitive in one instance and not in another is checked as well.
- Arithmetic is checked with the type of the checker. After `x !== null` it takes a value of `T extends number | null | undefined` for a number, so `y + 1` throws for `undefined`, where JavaScript gives `NaN`.

Programs: `tests/trace/own/actual-argv-registers.ts`, `tests/trace/own/bigint-union-casts.ts`, `tests/trace/own/dev-as-cast.ts`, `tests/trace/own/deviation-boundary-records.ts`, `tests/trace/own/deviation-error-member-type.ts`, `tests/trace/own/deviation-intl-collator.ts`, `tests/trace/own/deviation-intl-datetime-format.ts`, `tests/trace/own/deviation-intl-display-segmenter.ts`, `tests/trace/own/deviation-intl-number-format.ts`, `tests/trace/own/deviation-intl-plural-rules.ts`, `tests/trace/own/deviation-intl-relative-time-format.ts`, `tests/trace/own/deviation-lith-crypto-digest.ts`, `tests/trace/own/deviation-typedarray-nonnull.ts`, `tests/trace/own/devirt-unproven-receiver.ts`, `tests/trace/own/enum-checks-kept.ts`, `tests/trace/own/flow-let-closure-write.ts`, `tests/trace/own/formal-exact-literals.ts`, `tests/trace/own/formal-function-return.ts`, `tests/trace/own/formal-tuple-membership.ts`, `tests/trace/own/generic-nullish-operand.ts`, `tests/trace/own/getter-call-order-casts.ts`, `tests/trace/own/guard-hot-paths-casts.ts`, `tests/trace/own/iface-as-primitive.ts`, `tests/trace/own/object-keyword.ts`, `tests/trace/own/r1-bigint.ts`, `tests/trace/own/reachable-tuple-class.ts`, `tests/trace/own/sccp-failed-cast.ts`, `tests/trace/own/structural-array-method-void-union.ts`, `tests/trace/own/unit-migrations/nullish-call.ts`, `tests/trace/own/unit-migrations/nullish-get-casts.ts`, `tests/trace/own/unit-migrations/nullish-get-this-probe.ts`, `tests/trace/own/unit-migrations/this-nullish-facts.ts`, `tests/trace/own/unit-migrations/this-read-facts.ts`, `tests/trace/own/using-basic.ts`, `tests/trace/own/using-stacks.ts`, `tests/trace/own/visible-rewrites/checks-kept.ts`, `tests/trace/own/visible-rewrites/void-union-checked.ts`, `tests/trace/own/weakmap-errors-iter-casts.ts`.

### #71 `await` checks the length of a tuple

The result of `await` is checked as a whole. A tuple that has grown or shrunk before (`push`, `pop`) throws a `TypeError` there. A promise of an array type (`Promise<number[]>`) accepts every length.

Programs: `tests/trace/own/dev-await-tuple-length.ts`.

### #2 There is no prototype chain

`Object.getPrototypeOf` does not exist. `key in obj` sees own data members, the methods, accessors and `constructor` of the class, inherited ones included, the methods of an array, and `call`, `apply` and `bind` of a function. It does not see the members of `Object.prototype`: `"toString" in { a: 1 }` is `false`, and so is `"toLocaleString"` for an array. No object has `__proto__`, `__defineGetter__`, `__defineSetter__`, `__lookupGetter__` or `__lookupSetter__`: a read gives `undefined`, and a call throws a `TypeError`. Static accessors of a class are fixed and cannot be deleted.

Programs: `tests/trace/own/dev-in-no-prototype.ts`, `tests/trace/own/okread-presence.ts`.

### #17 Array methods taken as values need a real array

`const f = [1].includes; f.call(receiver)` accepts only an array as its receiver. For an array-like object or a string it throws a `TypeError`; JavaScript treats them as arrays.

Programs: `tests/trace/own/dev-array-method-value-receiver.ts`.

### #18 Dictionaries have no prototype

A `Record<string, T>` or an object with an index signature has no `toString` or other member of `Object.prototype`. A value that is read from a dictionary of unknown origin is checked against `T`. `__proto__` is a key like any other: `d["__proto__"] = v` adds an entry, where JavaScript changes the prototype or does nothing. An object literal with `__proto__: v` is refused (diagnostic TSS1091).

Programs: `tests/trace/own/dev-record-dictionary.ts`, `tests/trace/own/dictionary-proto-key.ts`.

### #22 The polymorphic `this` type is checked

A value typed `this` can be an object of another class when it is reached through a base class or an interface, for example `(v3 as Vec2).copy(new Vec2())`. It is checked where it first becomes the receiver's type: at the entry of the overriding method, at the read of the field, or at the result of the call. JavaScript continues and reads `undefined`.

Programs: `tests/trace/own/dev-this-type-lie.ts`.

### #23 `new` through a value that is not a class

A class used as a value is a function value that constructs an instance. When a cast declares an ordinary function to be a constructor, `new v(…)` calls it with `this` undefined and checks the result. JavaScript throws for an arrow function and constructs an object for a `function` declaration.

Programs: `tests/trace/own/dev-class-value-type-lie.ts`.

### #45 Casts to ambient interfaces are checked in development builds

`as` to an interface of the standard library, such as `Number` or `Iterable<T>`, is checked in a development build. A release build lets it pass, as Node does.

Programs: `tests/trace/own/ambient-interface-guard.ts`.

### #46 Writes to object members are guarded in development builds

In a development build, replacing a method and writing a value of the wrong type into a typed `Record` throw a `TypeError`.

Programs: `tests/trace/own/object-member-write-guards.ts`.

### #47 A guard can answer before a built-in does

In a development build the type guard of `WeakRef` and `FinalizationRegistry` rejects a primitive argument first. The error is a `TypeError` in both cases; only the message differs.

Programs: `tests/trace/own/weakref-basic.ts`.

## Objects and classes

### #11 A class expression is one class

A class expression or a class declared in a function is one class, however often it is evaluated. JavaScript makes a new class each time. This shows in its static members, which are shared. A method value of such a class is allocated at each read, so two reads of the same method are not equal.

Programs: `tests/trace/own/dev-class-expr-identity.ts`, `tests/trace/own/dev-local-class-method-identity.ts`.

### #29 Reading a variable before its first assignment

`let x!: T` at the top level of a module, and `let x: T` without an initial value, throw a `ReferenceError` when they are read before the first assignment and `T` does not accept `undefined`. JavaScript reads `undefined`.

Programs: `tests/trace/own/dev-definite-unassigned.ts`, `tests/trace/own/deviation-let-before-write.ts`, `tests/trace/own/unit-migrations/nullish-call.ts`, `tests/trace/soundness/p06_static_uninit.ts`.

### #44 Early access to private instance fields

JavaScript throws a `TypeError` when a private instance field is used before its definition. Here the read usually gives the initial value of the storage and a write takes effect. A field for which the class contains `#x in o` keeps track of its definition and throws, and so do static private fields.

Programs: `tests/trace/own/deviation-private-early.ts`.

### #78 The fields of a derived class are there from the start

While the constructor of a base class runs, `Object.keys(this)`, `Object.hasOwn` and `in` already see the fields that the class below declares. JavaScript adds each of them when its initializer runs. An object whose constructor threw keeps this state. Such a field reads as `undefined`, as in JavaScript, also when its type does not accept that: to print it, to compare it or to pass it on as `unknown` gives the same as Node, and a use that needs the declared type throws a `TypeError`.

Programs: `tests/trace/own/deviation-early-fields.ts`.

### #79 A constructor that returns an object of another class

A constructor may return an object in place of the one it was called for: an object of its class or of one below it. For any other object the `return` throws a `TypeError`, because an object that lacks the fields and methods of the class would come out of `new` with its type. JavaScript gives that object to the caller, and a class below goes on with it as `this` and adds its own fields to it.

Programs: `tests/trace/own/deviation-super-returns-other.ts`.

### #49 Methods of an object literal are shared

Two objects made by the same object literal share their method values: `o1.m === o2.m` is `true`.

No program: a compiler fixture, `packages/compiler/test/fixtures/dev/literal-method-identity.ts`.

### #50 A method value belongs to the class that implements it

`const m = viaBase.area` gives the implementation of the object's own class. `m.call(receiver)` throws a `TypeError` when the receiver is an instance of the base class only. JavaScript runs the method, and the fields of the subclass read as `undefined`.

No program: a compiler fixture, `packages/compiler/test/fixtures/dev/deviation-super-method-call.ts`.

### #54 `Object.getOwnPropertyNames` of a function or a class

It throws a `TypeError`. `prototype` and static methods are not properties here, so a list would be incomplete.

No program: `tests/trace/own/object-own-names.ts` compares all other values with Node.

### #56 Only optional class fields can be deleted

A class field whose declared type excludes `undefined` is not configurable. `Reflect.deleteProperty` returns `false` and `delete` throws a `TypeError`, as strict mode does for such a property. A read therefore keeps its declared type.

After a property is deleted, a read finds the method that a base class or `Object.prototype` has under that name, as in JavaScript. Where the declared type of the property does not admit it, as for `valueOf?: number`, its use throws a `TypeError`.

Programs: `tests/trace/own/field-delete-nullable.ts`, `tests/trace/own/deviation-plain-constructor.ts`.

### #57 Methods cannot be replaced

Assigning to the name of a method of a class, or of an object literal's method that reads `this`, throws a `TypeError`.

Programs: `tests/trace/own/method-assign-rejected.ts`.

### #58 A member that is added again keeps its place

An object of a static type lists its keys in the order of its declared slots. After `delete o.x; o.x = v`, JavaScript lists `x` last and Typelith lists it at its declared place. The order of keys is otherwise the order of creation, but Typelith gives no general guarantee for it.

Programs: `tests/trace/own/object-delete-readd.ts`.

### #80 `message` and `cause` as fields of an error class

A class below `Error` can declare `message` or `cause` as a field with a value. The keys of its objects then have the property at the place of that declaration. This is the order of JavaScript when `super()` was not given a message or a cause. When it was, the constructor of `Error` made the property, and JavaScript lists it before the fields of the class. The value is the one of the field in both cases.

Programs: `tests/trace/own/deviation-error-message-field.ts`.

### #62 `new` on a class taken from `constructor`

`new (a.constructor as typeof Uint8Array)(3)` throws a `TypeError` unless the program also uses the class as a value elsewhere, as in `const C = Uint8Array`. The factory of a class is generated only where its name is used as a value.

No program: no test program covers it.

### #63 `length` of some built-in classes and functions

`Error.length`, `Map.length` and the `length` of some other built-in classes and functions follow the parameters of their implementation, not the specification. For example `Error.length` is 2 instead of 1, and `Math.min.length` is 0 instead of 2. The `length` of the classes and functions of a program is right.

No program: no test program covers it.

### #64 A computed key that turns out to be `constructor`

`x[key]` and `Reflect.get(x, key)` on a class instance, an array or a class throw a `TypeError` when `key` is `constructor` and the compiler cannot know it. `x.constructor` and a key of a finite literal type give the class.

On a plain object, where `x.constructor` gives `Object`, such a key finds only what the object itself holds, else `undefined`. The same holds for the methods of `Object.prototype`, such as `valueOf` and `toString`. So a table of words does not contain `constructor` before somebody writes it, which JavaScript gets wrong for `counts[word]`.

Programs: `tests/trace/own/deviation-plain-constructor.ts` for the plain object. No program covers the `TypeError`.

### #65 No type of the same shape becomes a class

TypeScript reduces a union whose members are alike to one of them, also to a class: `c ? new A() : p` can have the type `A` when `p` is an interface with the members of `A`, and `c ? RangeError : SyntaxError` has the type of one of the two. Here only an instance of `A` or of a subclass has the type `A`. The first expression has the type of the interface, the second is the union of both constructors, and the same holds for the types of members, elements and results. A predicate `x is A` narrows a value of the interface to `A`, where TypeScript leaves the interface. Unions of other types are inferred as in TypeScript.

The output is that of JavaScript. A program can see the difference in the type of an expression without an annotation, and a use of the value as an `A` is refused (`TSS1024`).

No program: the output does not differ; `tests/trace/own/union-keeps-classes-apart.ts`, `tests/trace/own/union-keeps-constructors-apart.ts` and `tests/trace/own/union-reduction-ordinary.ts` fix the types.

### #74 A method cannot be replaced

A call that names the class or sees the type of its receiver is bound at compile time, so a function written over the method would be used by some calls only. The write throws a `TypeError`, whether it goes through an alias of another type, a parameter, a computed key, `Reflect.set` or `Object.assign`. This holds for

- a method of a class, on an instance;
- a static method, on the class that declares it. A write to a subclass replaces the inherited method there, as in JavaScript;
- the methods of arrays and functions;
- the functions and classes in `Math`, `JSON`, `Intl` and the other objects of the library, and the static methods of its classes. Where the target is written out, as in `Date.now = f`, the compiler refuses it (diagnostic TSS1092).

A field that holds a function can be written.

Programs: `tests/trace/own/library-member-write.ts`, `tests/trace/own/method-write-throws.ts`.

### #28 `Reflect` is limited

There is no `Proxy`, and `Reflect` has no `defineProperty`, `getPrototypeOf`, `setPrototypeOf` or `construct`.

- `Reflect.get` and `Reflect.apply` need the type of their result, as `Reflect.get<T>(o, k)` or `Reflect.get(o, k) as T` (diagnostic TSS1063). The result is checked against it.
- With a constant key, `Reflect.set` acts like the typed write `(o as { k?: unknown }).k = v`. A key that a class instance or an object literal does not have, and an accessor without a setter, throw a `TypeError`.
- With a computed key, `o[key]` reads and writes data fields, those of an error too. Calling an accessor, taking a method value and writing a field with `Reflect.set(o, key, v)` need a member marked `@reflect` (from `lith:reflect`), for instances of built-in classes too. Otherwise a `TypeError` is thrown, as for a method of an array, a function or an object such as `Math` (`xs[key]` where `key` is `"push"`). Written values are checked against the declared type. An object literal cannot be written through a computed key; arrays, typed arrays and dictionaries can.
- `Reflect.ownKeys` of a class leaves out its static methods and accessors.

Programs: `tests/trace/own/dev-reflect-annot.ts`, `tests/trace/own/dev-reflect-as.ts`, `tests/trace/own/dev-reflect.ts`, `tests/trace/own/deviation-class-new-key.ts`, `tests/trace/own/deviation-computed-method.ts`, `tests/trace/own/jsongap-computed.ts`, `tests/trace/own/okread-denied.ts`, `tests/trace/own/reflect-get-unannotated.ts`, `tests/trace/own/reflect-pair-unannotated.ts`, `tests/trace/own/reflect-trampoline.ts`, `tests/trace/own/unit-migrations/native-only/reflection-abi.ts`.

### #69 The text of a function

`String(f)` and a function in a template or a concatenation give `function () { [native code] }`. The executable does not hold the source of the program.

Programs: `tests/trace/own/deviation-string-of-function.ts`.

### #75 Property names that begin with `@` and U+0001 or U+0002

The compiler gives the keys that are symbols, and the internal members of the library, names of this form. A program that writes such a name as a literal is refused (`TSS8001`): in `o["…"]`, a pattern, an object literal or a class. A computed name never reaches an internal member. But a computed name that is `@`, U+0001 and the name of a well-known symbol, such as `iterator`, counts as that symbol, also when it comes from `JSON.parse`: `Object.keys`, `for…in` and JSON leave the property out. Node takes all of them as ordinary names.

Programs: `tests/trace/own/deviation-reserved-keys.ts`, `tests/trace/own/reserved-literal-keys.ts`.

## Arrays and generators

### #3 Arrays are dense

- A write at `a.length` appends. A write beyond it, at a negative index or at a fraction throws a `RangeError`; JavaScript makes a hole or a property.
- `a.length = n` with a larger `n` adds real `undefined` elements, which `map` and `forEach` visit. When the element type excludes `undefined`, giving such an element to a callback fails its check.
- A `number[]` or `boolean[]` cannot be made longer this way: it throws a `TypeError` and the length stays the same.

Programs: `tests/trace/own/dev-arr-oob-write.ts`, `tests/trace/own/dev-array-keep-storage-grow.ts`, `tests/trace/own/dev-array-length-grow.ts`.

### #35 `next()` without an argument

When a generator uses the result of `yield` and its `TNext` excludes `undefined`, `.next()` without an argument throws a `TypeError` where the generator resumes. Declare `TNext` as `T | undefined` to allow it.

Programs: `tests/trace/own/dev-generator-missing-next.ts`.

### #36 Template objects are not frozen

The template object of a tagged template and its `raw` array are typed as read-only, but they are not frozen. A write through a cast to a mutable array takes effect; JavaScript throws. The same call site still gives the same object each time.

Programs: `tests/trace/own/dev-template-object-frozen.ts`.

### #73 The order after a sort with a contradictory comparator

`sort` and `toSorted` use another algorithm than V8. A comparator that never answers with a negative number, as in `(x, y) => x > y ? 1 : 0`, or that contradicts itself gives another arrangement; the specification leaves it to the implementation. The number and the order of the calls of the comparator differ too. With a consistent comparator the result is the same.

Programs: `tests/trace/own/deviation-sort-inconsistent-comparator.ts`.

### #68 The methods of a subclass of a typed array

`slice`, `map`, `filter` and `subarray` of a class that extends a typed array give an array of the built-in class, because there is no `Symbol.species`. In JavaScript they make an instance of the subclass.

Programs: `tests/trace/own/deviation-typedarray-species.ts`.

## Errors and control flow

### #6 Stack overflow ends the program

Recursion that is too deep ends the process with the message `call stack exhausted`. It is not a `RangeError` that can be caught, and `catch` and `finally` do not run. This is the only intended trap.

Programs: `tests/trace/own/dev-deep-recursion-trap.ts`, `tests/trace/own/dev-stack-async-trap.ts`, `tests/trace/own/dev-stack-callback-trap.ts`, `tests/trace/own/dev-stack-chain-trap.ts`, `tests/trace/own/dev-stack-closure-trap.ts`, `tests/trace/own/dev-stack-getter-trap.ts`, `tests/trace/own/dev-stack-method-trap.ts`, `tests/trace/own/dev-stack-mutual-trap.ts`.

### #48 The report of an uncaught error

It is formatted differently. A rejection with a value that is not an `Error` is printed as `Uncaught (in promise) v`, and an uncaught I/O error lacks the outer brackets of Node.

Programs: `tests/trace/own/async-unhandled-value.ts`, `tests/trace/own/io-unhandled.ts`, `tests/trace/own/unhandled-rejection-value.ts`.

### #51 The `stack` of an error

`stack` begins with the error as text and then names the functions that led to `new`, ten at most, as in Node. What differs:

- `delete e.stack` throws a `TypeError`.
- After an `await` the callers that wait for an async function follow as `at async f`, as in Node, where one of them waits for each result: through `await`, `then` and `Promise.all`. Node also goes on through `Promise.allSettled`, `Promise.any` and `Promise.race`; here the list ends there. Of a `for await` the column is that of the statement.
- Behind the last function of the program nothing is listed: Node names its own timers and task queues there.
- A program that is built with `--no-line-tables` has only the first line.
- On Windows `stack` has only the first line: the runtime reads the line tables of ELF and Mach-O executables only.
- `Error.captureStackTrace` and `Error.stackTraceLimit` do not exist, so using them is a compile error.

Programs: `tests/trace/own/error-stack-differences.ts`.

### #52 `message` and `cause` of an error are never enumerable

`new Error()` followed by `e.message = "x"` makes an enumerable property in JavaScript. Here it stays non-enumerable.

Programs: `tests/trace/own/dev-error-write-nonenumerable.ts`.

### #72 The order of overdue timers

Timers whose time has passed run in the order of their times, and among equal times in the order in which they were set. Node keeps a list for each duration and runs all overdue timers of one list before the next list. The difference shows only when the program was busy longer than the timers wait.

Programs: `tests/trace/own/deviation-timer-order-durations.ts`.

## Modules

### #27 `import()` is resolved at compile time

The argument must be a string literal (diagnostic TSS1026). The imported module is initialised at the start of the program with the static imports, before the importing module. The namespace is a plain object with the values at the time of the call, not a set of live bindings.

Programs: `tests/trace/own/dev-dynamic-import/main.ts`.

### #66 `"sideEffects": false` is taken at its word

A module of a package with `"sideEffects": false` in its `package.json`, or one that the list there leaves out, is not evaluated when nothing that it exports is used, as in bundlers: `import "./register.js"` has no effect there. Node ignores the field.

Programs: `tests/trace/own/side-effects-false/main.ts`.

### #61 Modules that exist only in Typelith

`lith:http` file responses, and struct types and `fromPointer` of `lith:ffi`, have no counterpart in Node, so their programs are checked against their own expected output.

Programs: `tests/trace/own/http-file-response.ts`, `tests/trace/own/lith-ffi-struct-abi/roundtrip.ts`.

## JSON, regular expressions and numbers

### #13 Key order of a typed `JSON.parse`

`JSON.parse<T>` with a concrete object type gives the keys in the order in which `T` declares them, not in the order of the text.

Programs: `tests/trace/own/dev-json-parse-order.ts`.

### #20 A typed `JSON.parse` checks its result

`JSON.parse<T>` throws a `TypeError` when the kinds in the text do not match `T`.

Programs: `tests/trace/own/dev-record-dictionary.ts`, `tests/trace/own/json-parse-mismatch-typed.ts`.

### #19 Results of a regular expression match

`index`, `input` and `groups` are read-only. `console.log` prints `groups` as a plain object, without `[Object: null prototype]`. There is no `indices` (flag `d`). The element type is `string | undefined`. `RegExp` cannot be subclassed (diagnostic TSS1036).

Programs: `tests/trace/own/dev-regexp-unsupported.ts`.

### #60 The regular expression engine

These differences come from the engine, `regress` 0.12.0:

- With the flag `i` and without `u` or `v`, `ſ` and `K` count as word characters and fold in literals, ranges and backreferences as in Unicode mode; so does `ı` in literals and ranges.
- `\k<name>` after two groups with the same name in different alternatives matches the empty string when neither group took part in the match.
- `[^\W\d]` with the flag `i` does not contain `s`, `S`, `k` and `K`.
- With the flag `v`, a negated class with `\q{…}` of one character matches the excluded characters, and one with `\q{…}` strings that must be a `SyntaxError` is accepted. `[\q{}]` does not match the empty string. `[^\p{RGI_Emoji}&&\p{L}]` is refused with a `SyntaxError`.
- With the flag `u` or `v`, a backreference can match the first half of a surrogate pair: `/(.)\1/u` matches in `"\ud83d\ud83d\ude00"`.
- With the flag `u` or `v`, a pair written as `\ud83d\u{de00}` is refused with a `SyntaxError`, or in a class matches other characters.

Programs: `tests/trace/own/regex-dfz-fold-word.ts`, `tests/trace/own/regex-dfz-references.ts`, `tests/trace/own/regex-diff-3-fold.ts`, `tests/trace/own/regex-surrogate-backreference.ts`, `tests/trace/own/regex-surrogate-escape.ts`, `tests/trace/own/regex-vsets-negated-strings.ts`.

### #34 Last digit of transcendental functions

The functions of the Rust `libm` differ from V8 by one unit in the last place for some arguments, for example `Math.sinh(710)`, `Math.cosh(-1)` and `Math.log10(3.993208408355713)`. The shortest decimal output differs accordingly.

Programs: `tests/trace/own/math-transcendental-ulp.ts`, `tests/trace/own/num-format-math.ts`.

### #70 The message for an invalid regular expression

The `SyntaxError` for a pattern that is not valid says `Invalid regular expression` without the pattern and the reason.

Programs: `tests/trace/own/deviation-regexp-syntax-error-text.ts`.

## Internationalization

Typelith uses ICU4X 2.4 with CLDR 49. Node uses ICU 78 with CLDR 48. The texts agree closely, but not everywhere.

### #24 Only the configured languages exist

The `Intl` constructors and the `toLocale…` methods know the languages listed under `"lith": { "locales" }` in `package.json`, or in `--locales`. Any other language gives one warning on stderr and the default language is used. `supportedLocalesOf` does not list it. The default is the language of the operating system if it is configured, and the first configured language otherwise.

Unicode extensions in a language tag are ignored, except `-u-co`, `-u-kn` and `-u-kf` for `Collator`, `-u-hc` and `-u-ca` for `DateTimeFormat`, and `-u-nu`.

Programs: `tests/trace/own/dev-intl-locale-fallback.ts`.

### #59 Dates are formatted in the Gregorian calendar only

`resolvedOptions().calendar` reports the calendar that the options, the language tag or the region ask for. A `Date` or a number is still formatted in the Gregorian calendar, without an error. A Temporal value with a date throws a `RangeError` when the calendar of the formatter is not `gregory`; Node formats it in that calendar.

Programs: `tests/trace/own/deviation-temporal-gregorian-only/main.ts`, `tests/trace/own/deviation-temporal-restored-calendar/main.ts`.

### #37 Number format and plural data

- Units have names for length, area, mass, volume and duration. Others show their identifier: `50 kilometer-per-hour` for `50 km/h`.
- Small differences in currency names, symbols, grouping and spaces, for example `JP¥` for `JPY` in French, or a no-break space between a currency code and `NaN`.
- `PluralRules` has the ordinal category `one` for Spanish, uses `many` for very large integers in French and Spanish, and `selectRange` takes the category of the end of a range that CLDR does not list.

Programs: `tests/trace/own/dev-intl-number-data.ts`, `tests/trace/own/dev-intl-plural-data.ts`.

### #38 Date and time formats

`DateTimeFormat` maps the requested fields to the nearest field set of ICU4X.

- A month, or a year and a month, together with a time shows the whole date.
- `month: "narrow"` alone gives the abbreviated month, and the width of the weekday follows the length of the whole format.
- Some languages use other patterns: numeric months for `{ year, month: "short" }` in German, Japanese, Korean and Arabic, other padding of hours and days, and other separators between a date and a time zone name.
- Canonical time zone names are the current ones: `Asia/Kolkata` for `Asia/Calcutta`. A few long names differ.
- `dateStyle: "short"` writes years before Christ and years of five digits in full.

Programs: `tests/trace/own/dev-intl-datetime-data.ts`, `tests/trace/own/intl-datetime-matrix.ts`.

### #39 Segmentation and display names

- `Segmenter` splits words by the Unicode rules (UAX #29), without a dictionary. A Chinese, Japanese or Thai text without spaces is one word.
- `DisplayNames` has data for `language`, `region` and `script`. For `currency`, `calendar` and `dateTimeField` it answers as `fallback` says.
- `supportedValuesOf` lists fewer calendars, numbering systems and collations.

Programs: `tests/trace/own/dev-intl-text-data.ts`.

### #41 `dayPeriod` has no effect

The option is checked and counts as a time field, but nothing is printed for it, and `resolvedOptions()` does not list it.

Programs: `tests/trace/own/deviation-day-period.ts`.

### #42 Collations

The option `collation` does not add `-u-co-…` to `resolvedOptions().locale`, as ECMA-402 requires; V8 adds it. There is no data for `searchjl`, `dict` and `phonetic`, nor for `trad` in Bengali, Kannada and Vietnamese. These are ignored, and `resolvedOptions().collation` is `default`.

Programs: `tests/trace/own/deviation-collation-locale.ts`.

### #43 Numbering systems

`numberingSystem` knows the 23 systems that ICU4X has digits for: `adlm arab arabext beng cakm deva gujr guru hanidec khmr knda laoo latn mlym mymr nkoo olck orya tamldec telu thai tibt vaii`. V8 has 55 more. An unknown one is ignored, and `resolvedOptions().numberingSystem` gives the one in use.

Programs: `tests/trace/own/deviation-numbering-system.ts`.

## HTTP

### #40 `statusText` is not transmitted

A server sends the standard phrase of the status code, and a client derives `response.statusText` from the code. HTTP/2 has no such field.

Programs: `tests/trace/own/deviation-status-text.ts`.

### #55 `formData()` has limits

A body has at most 128 MiB, 10,000 fields, and 16 KiB of headers per part. Beyond that a `RangeError` is thrown, and the stream is read no further.

Programs: `tests/trace/own/deviation-form-data-limits.ts`.

### #76 `console.log` of some objects of the Web

Of these only the class is printed, as in `Response {}`, where Node shows their state: `Request`, `Response`, the streams with their readers, writers and queuing strategies, `Event` and its subclasses, `WebSocket`, `EventSource`, `TextEncoder`, `TextDecoder`, `ArrayBuffer` and `DataView`. `for…in` visits the own properties of an object of the Web, and not the accessors and methods of its class, which are enumerable in Node.

Programs: `tests/trace/own/deviation-console-web.ts`.

### #77 Errors of the web interfaces have no `code` of Node

Node adds a `code` such as `ERR_INVALID_URL` or `ERR_ENCODING_INVALID_ENCODED_DATA` to the errors that `URL`, `URLSearchParams`, `TextDecoder`, the streams, `EventTarget` and other interfaces of the Web throw, and `input` and `base` to those of `URL`. No specification has them and browsers do not set them. Here they are `undefined`.

The number that a `DOMException` has as its `code` is there, and errors of the system keep their codes, such as `ENOENT`.

Programs: `tests/trace/own/deviation-web-error-codes.ts`.

### #81 `constructor` of a function and of `Object.create(null)`

`constructor` of a function or a class, read from a value of an open type such as `unknown`, is `undefined`, where JavaScript gives `Function`. `Function` is not a value here.

An object of `Object.create(null)` is the same as `{}`, so its `constructor` is `Object` and not `undefined`, it has the methods of `Object.prototype`, which it lacks in JavaScript, and `Object.prototype.isPrototypeOf` is `true` for it. `isPrototypeOf` with any other receiver than `Object.prototype` throws a `TypeError`, since there is no prototype chain to follow.

`Object.prototype` is read-only: a write to it throws a `TypeError`, where JavaScript stores the property and every object inherits it. `valueOf` and `toLocaleString` of it throw a `TypeError` for a primitive value.

Programs: `tests/trace/own/deviation-plain-constructor.ts`.

## Where Node differs from the specification

### R1 `TextDecoder` options

Each member of the options is read once, after the input has been checked, as WebIDL says. Node reads the constructor's options twice, and `stream` before it checks the input.

Programs: `tests/trace/own/textdecoder-webidl.ts`.

### R2 `Promise.try`

A normal completion goes through PromiseResolve. Node wraps a native promise once more.

Programs: `tests/trace/own/promise-try-argv.ts`.

### R3 Errors that travel back through a pipe

Node prints the same output and then ends with `ERR_INTERNAL_ASSERTION` in its own pipe loop.

Programs: `tests/trace/own/wpt-streams-pipe-spec.ts`.

### R4 `EventTarget`

A listener that is added during a dispatch is not called by that dispatch. Dispatching an event that is being dispatched throws an `InvalidStateError`. The phase constants also exist on instances of `Event`.

Programs: `tests/trace/own/dev-event-target-spec.ts`.

### R5 `using` in the head of a `for` loop

`for (using x = e; …; …)` disposes `x` once, when the loop ends. Node disposes a copy for each iteration.

Programs: `tests/trace/own/dev-using-for-head.ts`.

### R6 `AsyncContext`

The TC39 proposal is available as a global. Node has only `AsyncLocalStorage`.

Programs: `tests/trace/own/dev-asynccontext-alias.ts`, `tests/trace/own/dev-asynccontext.ts`.

### R7 When weak references are cleared

The specification leaves the time open. Typelith releases an object when its last reference goes away, at the latest at the end of the job, and a cycle when the cycle collector runs. `deref()` then gives `undefined`, and the cleanup callback runs as a task of its own; those that are due are delivered before the program ends. V8 usually collects nothing in a short program.

Programs: `tests/trace/own/dev-field-delete-release.ts`, `tests/trace/own/dev-finalization-exit.ts`, `tests/trace/own/dev-finalization-registry.ts`, `tests/trace/own/dev-weakref-cycle.ts`, `tests/trace/own/dev-weakref-release.ts`, `tests/trace/own/deviation-abort-timeout-release.ts`.

### R9 Handlers of a `WebSocket`

A handler such as `onmessage` that is replaced keeps its place in the order of listeners, and `currentTarget` of the event is the socket. In Node both differ.

No program: the standard library test `packages/std/test/cases/websocket.mjs` checks it directly.

### R10 Nanoseconds in `Temporal.Duration#toLocaleString`

The style `digital` computes fractions of a second in whole nanoseconds. Node converts to a double first and loses them for long durations.

Programs: `tests/trace/own/deviation-duration-nanosecond.ts`.

### R11 Events of one chunk in an `EventSource`

Each event is a task of its own. Node dispatches all events of a chunk synchronously.

Programs: `tests/trace/own/eventsource-chunk-tasks.ts`.

### R12 `Uint8Array.fromBase64` with a full target

Decoding stops as soon as the target is full and does not look at the rest of the input. Node checks the whole chunk first, so it can throw a `SyntaxError` or read trailing white space.

Programs: `tests/trace/own/uint8-base64-early-stop.ts`.

### R13 `tee()` closes its branches in a microtask

Node defers that with `process.nextTick` ([nodejs/node#39758](https://github.com/nodejs/node/issues/39758)).

Programs: `tests/trace/own/wpt-streams-ordering-tee.ts`.

### R14 A write that fails its precondition in `pipeTo`

The pipe stops and rejects with the stored error. Node ends with `ERR_INTERNAL_ASSERTION`.

Programs: `tests/trace/own/wpt-streams-pipe-write-fail.ts`.

### R15 A write that is held back twice in one synchronous stack

It continues once. Node queues one continuation per release and ends with `ERR_INTERNAL_ASSERTION`.

Programs: `tests/trace/own/wpt-streams-transform-reflip.ts`.

### R16 `bufferedAmount` after `close()`

`send()` after `close()` increases `bufferedAmount`. Node leaves it at 0.

No program: `tests/wpt/sse-ws/loopback.ts` checks it with the Web Platform Tests.

### R17 `structuredClone` of platform objects

An object that HTML does not declare serializable throws a `DataCloneError`, in `structuredClone` and in a message to a worker. Node does so only for some of them. An `EventTarget`, an `Event`, an `AbortSignal`, a `TextEncoder`, a `CompressionStream` and a few others become an empty object there.

Programs: `tests/trace/own/structured-clone-platform-objects.ts`.

### R18 The order of `abort` events of signals that follow each other

An aborted signal first runs its own listeners and then aborts the signals that depend on it, such as the signal of a `Request` or of `AbortSignal.any`, as the DOM standard says. In Node the signal of a `Request` follows as a listener of the source, in the order of registration.

Programs: `tests/trace/own/abort-dependent-signal-order.ts`.

### R19 A file with an empty name in a multipart body

A part whose header has `filename=""` is a `File` with an empty name, as the Fetch standard says for every part with a file name. Node gives its content as a string.

Programs: `tests/trace/own/form-data-empty-filename.ts`.
