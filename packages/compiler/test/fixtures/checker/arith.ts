function area(w: number, h: number): number {
  return w * h + (w - h) / 2 - (w % 3);
}
console.log(area(3, 4));
