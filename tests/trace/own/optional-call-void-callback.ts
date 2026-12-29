// A `() => void` callback may return a value; an optional call of it (`cb?.()`, `o.cb?.()`, `o?.m()`) drops the result.
const log: string[] = [];
interface Obj { cb?: () => void; m(): void }
function viaIdent(cb?: () => void): void { cb?.(); }
function viaProp(o: Obj): void { o.cb?.(); }
function viaMethod(o: Obj | undefined): void { o?.m(); }
function main(): void {
  viaIdent(() => log.push("a"));
  viaIdent(undefined);
  viaProp({ cb: () => log.push("b"), m() { log.push("m0"); } });
  viaProp({ m() { log.push("m1"); } });
  viaMethod({ m: () => log.push("c") });
  viaMethod(undefined);
  const r = (undefined as (() => void) | undefined)?.();
  console.log(log.join(","), r === undefined);
}
main();
