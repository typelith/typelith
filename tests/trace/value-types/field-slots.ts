class Point { constructor(readonly x: number, readonly y: number) {} }
class Ref { constructor(public n: number) {} }
class Nested { constructor(readonly p: Point, readonly ref: Ref, readonly text: string) {} }
class Base { constructor(public before: number, public point: Point) {} }
class Holder extends Base {
  constructor(point: Point, public nested: Nested, public after: number) { super(7, point); }
}
function swap(h: Base): Point { return new Point(h.point.y, h.point.x); }
function replace(h: Base): Point { h.point = new Point(40, 50); return new Point(h.point.y + 1, h.point.x + 2); }
function read(h: Base): number { return h.point.x * 100 + h.point.y; }
function run(): void {
  const ref = new Ref(3);
  const h = new Holder(new Point(1, 2), new Nested(new Point(4, 5), ref, 'leaf'), 9);
  h.point = swap(h); console.log(read(h), h.before, h.after, h.nested.p.y, h.nested.ref === ref);
  h.point = replace(h); console.log(read(h));
  const assigned = (h.point = new Point(8, 6)); console.log(assigned.x, read(h));
  const o = { first: 1, point: new Point(10, 20), last: 3 };
  o.point = new Point(o.point.y, o.point.x);
  console.log(o.point.x, o.point.y, o.first, o.last);
  console.log(h, o); console.log(JSON.stringify(h), JSON.stringify(o));
  console.log(Object.keys(h).join(','), Object.keys(o).join(','));
  const unknownH: unknown = h; const unknownO: unknown = o;
  console.log(JSON.stringify(unknownH), JSON.stringify(unknownO));
  interface Optional { point: Point; maybe?: Point; tail?: number; }
  const partial: Optional = { point: new Point(2, 3) };
  console.log(Object.keys(partial).join(','), JSON.stringify(partial));
  partial.maybe = new Point(4, 5); partial.tail = 6;
  console.log(Object.keys(partial).join(','), JSON.stringify(partial));
  class Boxed { constructor(public nullable: Point | null, public optional?: Point) {} }
  const boxed = new Boxed(null); console.log(JSON.stringify(boxed));
  boxed.nullable = new Point(7, 8); boxed.optional = new Point(9, 10); console.log(JSON.stringify(boxed));
}
run();

// Structural views may hold a getter instead of a physical field.
let getterCalls = 0;
class Getter { get point(): Point { getterCalls++; return new Point(getterCalls, getterCalls + 10); } }
interface View { point: Point; }
function readView(o: View): number { const p = o.point; return p.x * 100 + p.y; }
console.log(readView(new Getter()), getterCalls);
console.log(readView({ point: new Point(3, 4) }), getterCalls);

// Call a function stored beside an object field.
class Callable { constructor(public value: Point, public call: (n:number)=>number) {} }
const callable = new Callable(new Point(7, 8), (n:number):number => n + 9);
const callableObject = { value: new Point(5, 6), call: (n:number):number => n * 3 };
interface CallableView { call: (n:number)=>number; }
function invoke(o:CallableView,n:number):number { return o.call(n); }
console.log(callable.call(2), callableObject.call(4), invoke(callable,5), invoke(callableObject,6));
