// Generic methods of object types named by a declaration: the type parameters' owners are
// <declaration>.<member>.
type Box = { map<U>(f: (x: number) => U): U[]; value: number };
const box: Box = {
  value: 2,
  map<U>(f: (x: number) => U): U[] {
    return [f(this.value)];
  },
};
const ids: { of<T>(x: T): T; pair<T>(x: T, y: T): T[] } = {
  of<T>(x: T): T {
    return x;
  },
  pair<T>(x: T, y: T): T[] {
    return [x, y];
  },
};
console.log(box.map((x) => x * 10)[0], box.map((x) => "v" + x)[0], ids.of(3), ids.of("s"), ids.pair(1, 2).length);
