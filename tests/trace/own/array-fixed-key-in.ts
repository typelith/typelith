function inspect(xs: number[] | { zero: number }): void {
  console.log("length" in xs, "0" in xs, "1" in xs, "01" in xs, "4294967295" in xs);
}
inspect([]);
inspect([7]);
inspect({ zero: 0 });
