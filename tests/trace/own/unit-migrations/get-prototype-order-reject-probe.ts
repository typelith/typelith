// Checker diagnostics remain visible on these operations.
let hits = 0;
class GetterBase { get valueOf(): unknown { hits++; return 12; } }
class MethodShadowsGetter extends GetterBase {
  // @ts-ignore: runtime property kind replacement is deliberate
  valueOf(): unknown { return 33; }
}
class MethodBase { valueOf(): unknown { return 44; } }
class GetterShadowsMethod extends MethodBase {
  // @ts-ignore: runtime property kind replacement is deliberate
  get valueOf(): unknown { hits++; return 55; }
}
function read(o: unknown): unknown { return (o as { valueOf: unknown }).valueOf; }
const method = new MethodShadowsGetter();
const f = read(method); console.log(typeof f, hits);
console.log((f as (this: unknown) => unknown).call(method));
console.log(read(new GetterShadowsMethod()), hits);
