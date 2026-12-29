let hits = 0;
class GetterBase { get valueOf(): unknown { hits++; return 12; } }
class InheritedGetter extends GetterBase {}
class SetterShadowsGetter extends GetterBase { override set valueOf(v: unknown) { hits += 100; } }
class MethodBase { valueOf(): unknown { return 44; } }
class FieldShadowsMethod extends MethodBase { override valueOf: () => unknown = () => 66; }
class SetterOnly { set valueOf(v: unknown) { hits += 1000; } }
function read(o: unknown): unknown { return (o as { valueOf: unknown }).valueOf; }
function readBase(o: GetterBase): unknown { return o.valueOf; }
const inherited = new InheritedGetter();
console.log(read(inherited), hits);
const setter = new SetterShadowsGetter();
console.log(read(setter), readBase(setter), setter.valueOf, hits);
const field = new FieldShadowsMethod(); const fv = read(field);
console.log(typeof fv, (fv as (this: unknown) => unknown).call(field));
console.log(read(new SetterOnly()), hits);
