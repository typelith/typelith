// A JSX attribute value and a spread are sinks (the macros that rewrite JSX run after the subset pass).
export {};

declare global {
  namespace JSX {
    interface Element { id: number }
    interface IntrinsicElements { box: { cell?: Cell<string | number>; point?: Point } }
  }
}
class Cell<T> { constructor(public v: T) {} }
class Point { x = 1; }

export function view(s: Cell<string>, more: { cell: Cell<string> }): void {
  // @expect TSS1035
  console.log(<box cell={s} />);
  // @expect TSS1024
  console.log(<box point={{ x: 2 }} />);
  console.log(<box cell={new Cell<string | number>("a")} point={new Point()} />, more);
}
