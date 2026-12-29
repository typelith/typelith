// Object spread in object literals: fixed-shape sources, optional members, nullable sources, dictionaries.
interface P {
  x: number;
  y?: number;
}
const base: P = { x: 1 };
const moved = { ...base, x: 2, z: 3 };
function withMaybe(maybe: P | undefined) {
  return { w: 0, ...maybe };
}
const fromMaybe = withMaybe(undefined);
const dict: Record<string, number> = { a: 1 };
const merged: Record<string, number> = { ...dict, b: 2 };
console.log(moved.x, moved.z, fromMaybe.w, Object.keys(merged).join(","));
