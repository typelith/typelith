// A namespace that has only types is nothing at run time, with or without `declare`.
namespace Shapes {
  export type Size = number;
  export interface Box { width: Size; height: Size }
  export namespace Named { export interface Label { text: string } }
}
declare namespace Ambient { interface Point { x: number } }
export namespace Empty {}
const box: Shapes.Box & Shapes.Named.Label = { width: 2, height: 3, text: "box" };
const point: Ambient.Point = { x: 1 };
console.log(box.width * box.height, box.text, point.x);
