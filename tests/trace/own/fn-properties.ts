// Expando functions and callable objects with fixed compile-time properties.

interface Tracked {
  (x: number): number;
  tag: string;
}

interface SelfFn {
  (x: number): number;
  self?: SelfFn;
}

type TaggedAdder = ((x: number) => number) & { label: string };

// 1. Top-level function declaration with generic factory methods as expando properties.
function tracked(x: number): number {
  return x + 1;
}
tracked.Array = function <T>(): T[] {
  return [];
};
tracked.Map = function <K, V>(): Map<K, V> {
  return new Map<K, V>();
};

const arr = tracked.Array<number>();
arr.push(10, 20);
const map = tracked.Map<string, number>();
map.set("k", 42);
const plainAlias: (x: number) => number = tracked;
console.log("tracked", tracked(41), arr.join(","), map.get("k"), typeof tracked, tracked === tracked, plainAlias === tracked, tracked.name, tracked.length);

// 2. Reflection metadata on expando closure.
console.log("reflect", Reflect.has(tracked, "Array"), Reflect.has(tracked, "Map"), Reflect.has(tracked, "missing"));
console.log("obj-keys", Object.keys(tracked).join(","), Object.keys(() => 1).length);

// 3. Arrow / function expression with expando properties (inferred + mutable counter + named FunctionExpression).
const inc = (x: number): number => x + 10;
inc.tag = "arrow";
inc.count = 0;
inc.count++;
inc.count += 4;
console.log("inc", inc(5), inc.tag, inc.count, typeof inc, inc === inc, inc.length);

const fact = function f(n: number): number {
  return n <= 1 ? 1 : n * f(n - 1);
};
fact.tag = "fact";
console.log("named-fe", fact(5), fact.tag);

// 4. Hoisted expando function (called & referenced before declaration in source order).
const hoistedBeforeCall = hoisted(3);
const readHoisted = (): number => hoisted(4) + hoisted.step;
hoisted.step = 5;
function hoisted(n: number): number {
  return n * 2;
}
hoisted.step += 2;
console.log("hoisted", hoistedBeforeCall, readHoisted(), hoisted.step);

// 5. Nested factory creating independent per-call expando instances (self-referencing, captured by sibling closure, and non-capturing).
function makeCounter(start: number) {
  function inner(delta: number): number {
    inner.k += delta;
    return inner.k;
  }
  inner.k = start;
  return inner;
}
const c1 = makeCounter(10);
const c2 = makeCounter(100);
console.log("nested", c1(5), c1.k, c2(1), c2.k, c1 !== c2, typeof c1);

function makeCaptured(base: number) {
  function add(x: number): number {
    return base + x;
  }
  add.tag = "init";
  const bump = (): string => {
    add.tag = "mut";
    return `${add(5)}:${add.tag}`;
  };
  return { add, bump };
}
const cap = makeCaptured(20);
console.log("nested-cap", cap.add(1), cap.add.tag, cap.bump(), cap.add.tag);

function makeTagged(label: string) {
  function fn(x: number): number {
    return x * 3;
  }
  fn.label = label;
  return fn;
}
const t1 = makeTagged("first");
const t2 = makeTagged("second");
t1.label = "changed";
console.log("nested-plain", t1(2), t1.label, t2(2), t2.label, t1 !== t2);

// 6. First-class callable interface, recursive expando interface, & intersection type.
const typed: Tracked = (x: number): number => x + 100;
typed.tag = "iface";
const callThroughInterface = (fn: Tracked, v: number): string => `${fn(v)}:${fn.tag}`;
console.log("iface", callThroughInterface(typed, 7), typeof typed);

const selfFn: SelfFn = (x: number): number => x + 1;
selfFn.self = selfFn;
console.log("recursive", selfFn(9), selfFn.self?.(10), selfFn.self === selfFn);

const intersected: TaggedAdder = ((x: number): number => x - 1) as TaggedAdder;
intersected.label = "sub";
console.log("inter", intersected(10), intersected.label);

// 7. Generic expando function & `this:` parameter expando function.
function id<T>(x: T): T {
  return x;
}
id.tag = "gen";
console.log("generic", id(7), id("ok"), id.tag);

// 8. Passing expando functions to plain function parameters, Array.prototype.map, call/apply/bind.
function applyPlain(fn: (x: number) => number, x: number): number {
  return fn(x);
}
const mapped = [1, 2, 3].map(tracked);
const mappedInc = [1, 2].map(inc);
const bound = inc.bind(undefined);
console.log("plain-param", applyPlain(tracked, 9), applyPlain(typed, 9), mapped.join(","), mappedInc.join(","), inc.call(undefined, 1), inc.apply(undefined, [2]), bound(3));

// 9. Async callback via setTimeout.
setTimeout(() => {
  console.log("timer", tracked(99), inc.count);
}, 0);
