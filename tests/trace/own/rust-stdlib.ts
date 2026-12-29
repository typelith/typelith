// Rust stdlib integration: mutable ordered tables, byte windows and scalar ABI.
const map = new Map<string, number>();
map.set("a", 1); map.set("b", 2); map.set("c", 3);
const it = map.entries();
console.log(it.next().value);
map.delete("b"); map.set("b", 4);
console.log(it.next().value, it.next().value, it.next().done);
map.clear(); map.set("d", 5);
console.log(map.size, [...map]);
const record: Record<string, number | undefined> = {};
record.z = 1; record["10"] = 10; record["2"] = 2; record.a = undefined;
delete record.z; record.z = 3;
console.log(Object.keys(record), Object.values(record), "a" in record, "missing" in record);
console.log(JSON.stringify(JSON.parse('{"z":1,"10":10,"2":2,"z":3}')));
const bytes = new Uint8Array([1, 2, 3, 4]);
bytes.set(bytes.subarray(0, 3), 1);
console.log([...bytes], bytes[100] = 7, bytes[100]);
const signed = new Int16Array(2);
console.log(signed[1] = 7, signed[1], signed[9] = 8, signed[9]);
const clamp = new Uint8ClampedArray([0.5, 1.5, 2.5, 254.5, 255.5, NaN]);
console.log([...clamp]);
const view = new DataView(bytes.buffer);
view.setUint16(1, 0x1234, true);
console.log(view.getUint16(1, true), view.getUint16(1), [...bytes]);
try { view.getFloat64(0); } catch (e) { console.log(e instanceof RangeError); }
console.log(Math.imul(2147483647, 2), Math.clz32(4294967297), Math.pow(NaN, 0));
console.log((1.25).toFixed(1), (42).toString(16), parseFloat("1.25x"), "ßé".toUpperCase());
setTimeout(() => { Promise.resolve(1).then(x => console.log("timer", x)); }, 0);
