// The dynamic-`this` probes split out of buffer-view-coercion.ts (a method taken as a value and called with a non-DataView receiver);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
let seen = '';
class Offset { valueOf(): number { seen += 'offset '; return 2; } }
class Value { valueOf(): number { seen += 'value '; return 7; } }
const v = new DataView(new ArrayBuffer(1));
seen = '';
function offsetExpression(): unknown { seen += 'offset expression '; return new Offset(); }
function valueExpression(): unknown { seen += 'value expression '; return new Value(); }
const set = v.setUint16;
try { set.call({}, offsetExpression(), valueExpression()); } catch(e) { console.log((e as Error).name, seen); }
