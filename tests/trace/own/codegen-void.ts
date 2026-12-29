function addOne(cb: () => void, flag: boolean): number {
  const x: number | void = flag ? cb() : 10;
  return (x as number) + 1;
}
console.log(addOne(() => 42, true));
