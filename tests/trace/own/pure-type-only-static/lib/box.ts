function three(): number { return 3; }
export const K = three();

export class Box {
  static k = 4;
  get(): number { return K + Box.k; }
}
export function mk(): Box { return new Box(); }
