function hasLength(value: unknown): void {
  try { console.log("length" in (value as object)); }
  catch (e) { console.log(e instanceof TypeError); }
}
hasLength("abc");
hasLength("中");
hasLength(1n);
hasLength({});
