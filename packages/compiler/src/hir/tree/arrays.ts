// Appending to arrays, shared by all compiler layers (a leaf module without dependencies).
// `dst.push(...src)` passes every element of src as a call argument. For an array of unbounded length (the lines of a basic block, the
// diagnostics of a module, the parts of a concatenation) that exceeds the host's limit and throws `RangeError: Maximum call stack size
// exceeded` (V8: about 65,000 to 120,000, depending on the stack). Appends of unknown length go through here; only small tuples of
// fixed length are spread directly.

/** Appends the elements of `src` to `dst`, one push each. */
export function pushAll<T>(dst: T[], src: readonly T[]): void {
  for (let i = 0; i < src.length; i++) dst.push(src[i]!);
}

/** Appends `value` to the list that `map` has for `key`. */
export function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}
