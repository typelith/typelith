// Numeric OrdinaryToPrimitive: each getter is read once, only callable methods run,
// and every primitive result (including undefined) ends the search.
class NumericValue {
  get valueOf(): () => unknown {
    console.log("get valueOf");
    return function(): unknown { console.log("call valueOf"); return 7; };
  }
  get toString(): () => string {
    console.log("unexpected toString");
    return function(): string { return "9"; };
  }
}
class UndefinedValue {
  valueOf(): unknown { console.log("undefined valueOf"); return undefined; }
  toString(): string { console.log("unexpected string"); return "8"; }
}
class StringFallback {
  valueOf(): unknown { console.log("object valueOf"); return {}; }
  get toString(): () => unknown {
    console.log("get toString");
    return function(): unknown { console.log("call toString"); return "11"; };
  }
}
class NonCallableString {
  valueOf(): unknown { console.log("object valueOf"); return {}; }
  get toString(): undefined { console.log("undefined toString"); return undefined; }
}
console.log(Number(new NumericValue()));
console.log(Number(new UndefinedValue()));
console.log(Number(new StringFallback()));
try { console.log(Number(new NonCallableString())); }
catch (e) { console.log((e as Error).name); }
console.log(Number({}), Number([]), Number([3]), Number([1, 2]));
console.log(Number(JSON.parse('{"valueOf":null}')));
try { console.log(Number(JSON.parse('{"toString":null}'))); }
catch (e) { console.log((e as Error).name); }
class PrimitiveResult {
  result: unknown;
  constructor(result: unknown) { this.result = result; }
  valueOf(): unknown { console.log(this instanceof PrimitiveResult); return this.result; }
}
for (const result of [null, true, false, ' 12 ', 0, undefined]) console.log(Number(new PrimitiveResult(result)));
class MissingValueOf {
  get valueOf(): undefined { console.log('noncallable valueOf'); return undefined; }
  toString(): string { console.log('fallback string'); return '13'; }
}
console.log(Number(new MissingValueOf()));
class ThrowingGetter {
  get valueOf(): undefined { console.log('throw getter'); throw new Error('getter'); }
  toString(): string { console.log('unexpected after throw'); return '1'; }
}
try { console.log(Number(new ThrowingGetter())); }
catch (e) { console.log((e as Error).message); }
