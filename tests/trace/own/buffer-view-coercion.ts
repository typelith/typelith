// Exact differential coverage for object conversions, argument evaluation, and brand order.
let seen = '';
class Length {
  valueOf(): number { seen += 'length '; return 4; }
  toString(): string { seen += 'wrong '; return '1'; }
}
console.log(new ArrayBuffer(new Length()).byteLength, seen);
seen = '';
class Offset { valueOf(): number { seen += 'offset '; return 2; } }
class Value { valueOf(): number { seen += 'value '; return 7; } }
const v = new DataView(new ArrayBuffer(1));
try { v.setUint16(new Offset(), new Value()); } catch(e) { console.log((e as Error).name, seen); }
seen = '';
function offsetExpression(): unknown { seen += 'offset expression '; return new Offset(); }
function valueExpression(): unknown { seen += 'value expression '; return new Value(); }
seen = '';
try { new DataView({}, offsetExpression()); } catch(e) { console.log((e as Error).name, seen); }
seen = '';
class Start { valueOf(): number { seen += 'start '; return 1; } }
class Count { valueOf(): number { seen += 'count '; return 2; } }
const buffer = new ArrayBuffer(new Length());
const view = new DataView(buffer, new Start(), new Count());
console.log(view.byteOffset, view.byteLength, seen);
seen = '';
console.log(buffer.slice(new Start(), new Count()).byteLength, seen);
