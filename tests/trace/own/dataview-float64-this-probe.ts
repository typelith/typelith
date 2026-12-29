// The dynamic-`this` probes split out of dataview-float64.ts (a method taken as a value and called with a non-DataView receiver);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const buffer = new ArrayBuffer(19);
const view = new DataView(buffer, 1, 17);
let seen = '';
class Offset { valueOf(): number { seen += 'offset '; return 12; } }
class Value { valueOf(): number { seen += 'value '; return 1.5; } }
seen = '';
function offsetExpr(): unknown { seen += 'offset expr '; return new Offset(); }
function valueExpr(): unknown { seen += 'value expr '; return new Value(); }
const set = view.setFloat64;
try { set.call({}, offsetExpr(), valueExpr()); } catch(e) { console.log((e as Error).name, seen); }
