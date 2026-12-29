// @deviation: #61 — Node 26 node:ffi has no struct definitions or fromPointer.
import { dlopen, fromPointer } from "lith:ffi";
import type { FfiFunction } from "lith:ffi";

const mixed = { struct: ["double", "int32"] } as const;
const triple = { struct: ["float", "float", "float"] } as const;
const pair = { struct: ["double", "double"] } as const;
const quad = { struct: [pair, pair] } as const;
const tiny = { struct: ["uint8", "uint8", "uint8"] } as const;
const large = { struct: ["uint8", mixed, "int64"] } as const;
const merge = { struct: ["int32", "float"] } as const;
const addr = { struct: ["pointer", "uint16"] } as const;
const vec = { vector: ["float", "float", "float", "float"] } as const;
const vectors = { struct: [vec, vec] } as const;
const mix = { arguments: [mixed, "int32"], return: mixed } as const;
const lib = dlopen("./fixture.so", {
  mix,
  vectors: { arguments: [vectors], return: vectors },
  get_mix: { arguments: [], return: "pointer" },
  triple: { arguments: [triple], return: triple },
  quad: { arguments: [quad], return: quad },
  tiny: { arguments: [tiny], return: tiny },
  large: { arguments: [large, mixed], return: large },
  merge: { arguments: [merge], return: merge },
  addr: { arguments: [addr], return: addr },
  spill: { arguments: ["int32", "int32", "int32", "int32", "int32", "int32", mixed, "double"], return: "double" },
  varied: { arguments: [mixed, mixed, "float"], fixedArgs: 1, return: "double" },
});
const f = lib.functions;
const a = f.mix([1.25, -6], 3);
const b = fromPointer(f.get_mix(), mix)(a, 1);
console.log(a[0], a[1], b[0], b[1]);
const t = f.triple([1.5, -2.5, 7]);
console.log(t[0], t[1], t[2]);
const q = f.quad([[1, 2], [3, 4]]);
console.log(q[0][0], q[0][1], q[1][0], q[1][1]);
const v = f.vectors([[1, 2, 3, 4], [5, 7, 9, 11]]);
console.log(v[0][0], v[0][1], v[0][2], v[0][3], v[1][0], v[1][1], v[1][2], v[1][3]);
const u = f.tiny([255, 3, 9]);
console.log(u[0], u[1], u[2]);
const l = f.large([12, [2.5, 3], -9007199254740993n], a);
console.log(l[0], l[1][0], l[1][1], l[2]);
const m = f.merge([-42, 1.25]);
console.log(m[0], m[1]);
const p = f.addr([0n, 65534]);
console.log(p[0], p[1]);
console.log(f.spill(1, 2, 3, 4, 5, 6, a, 0.5), f.varied(a, b, 1.5));
function reject(fn: unknown, input: unknown): void {
  try { (fn as FfiFunction)(input); console.log("accepted"); }
  catch (e) { console.log(e instanceof TypeError); }
}
reject(f.tiny, [0, 256, 0]);
reject(f.tiny, [1, 2]);
reject(f.quad, [[1, 2], null]);
lib.lib.close();
