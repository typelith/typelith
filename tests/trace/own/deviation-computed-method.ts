// @deviation: #28 — A computed key that names a method of an array, a function or an object of the library throws; JavaScript gives the function.
const known = (s: string): string => s.split("").join("");
const xs: unknown = [1, 2], f: unknown = (x: number) => x, math: unknown = Math;
for (const [o, key] of [[xs, "push"], [xs, "toString"], [xs, "none"], [f, "call"], [f, "bind"], [f, "none"], [math, "max"], [math, "none"]] as const) {
  try { console.log(key, typeof (o as { [k: string]: unknown })[known(key)]); } catch (e) { console.log(key, e instanceof TypeError); }
}
