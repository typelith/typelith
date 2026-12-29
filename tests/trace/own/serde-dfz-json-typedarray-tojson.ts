// JSON.stringify and Object.keys/values/entries on TypedArrays, plus Array.toJSON.
console.log("u8:", JSON.stringify(new Uint8Array([1, 2, 3])));
console.log("u8-keys:", Object.keys(new Uint8Array([1, 2, 3])).join(","));
console.log("u8-values:", Object.values(new Uint8Array([1, 2, 3])).join(","));
console.log("u8-entries:", JSON.stringify(Object.entries(new Uint8Array([10, 20]))));
console.log("u8-empty:", JSON.stringify(new Uint8Array(0)));
console.log("u8-sub:", JSON.stringify(new Uint8Array([10, 20, 30, 40]).subarray(1, 3)));
console.log("i32:", JSON.stringify(new Int32Array([-1, 0, 2147483647])));
console.log("f64:", JSON.stringify(new Float64Array([1.5, NaN, -0, Infinity])));
console.log("u8-rep-arr:", JSON.stringify(new Uint8Array([10, 20, 30]), ["2", "0"]));
console.log("u8-rep-getter:", JSON.stringify(new Uint8Array([10, 20]), ["byteLength", "0"]));
console.log("u8-rep-fn:", JSON.stringify(new Uint8Array([1, 2, 3]), (_k, v) => (typeof v === "number" ? v * 10 : v)));
console.log("u8-indent:", JSON.stringify(new Uint8Array([1, 2]), null, 2));

const arrWithToJson: number[] = [1, 2];
(arrWithToJson as unknown as Record<string, unknown>)["toJSON"] = function (key: string): string {
  return "arr:" + key;
};
console.log("arr-tojson-root:", JSON.stringify(arrWithToJson));
console.log("arr-tojson-nested:", JSON.stringify({ x: arrWithToJson }));
