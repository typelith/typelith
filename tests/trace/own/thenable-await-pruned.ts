// The runtime resolves an awaited thenable by calling its `then` by name
// (lith-core kernel/function.rs). With no `.then` read anywhere in the program, reachability must still keep a live
// class's `then` (fe/assemble/implicit-lang.ts RUNTIME_CALLED_MEMBERS), in dev and in pruned --release builds.
class Thenable {
  then(onfulfilled: (value: number) => void): void {
    onfulfilled(42);
  }
}
const v = await new Thenable();
console.log(v);
