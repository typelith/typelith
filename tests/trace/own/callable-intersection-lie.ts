// A callable intersected with a structural row keeps its guard: the row member is checked by kind only, so the cast
// passes and the missing member reads as `undefined` exactly like Node; the memory-unsafe case (a class member) is callable-class-intersection-lie.
type Tagged = (() => number) & { x: number };
function lie(): void {
  const plain: () => number = () => 1;
  try { console.log((plain as unknown as Tagged).x); }
  catch (e) { console.log(e instanceof TypeError ? "TypeError" : "unexpected"); }
}
lie();
