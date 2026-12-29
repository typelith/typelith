function applyNumber(f: (value?: unknown) => number): void {
  console.log(f(), f(undefined), f("42"));
}

applyNumber(Number);

function applyString(f: (value: number) => string): void {
  console.log(f(42));
}

function applyBoolean(f: (value: unknown) => boolean): void {
  console.log(f(0), f("x"));
}

applyString(String);
applyBoolean(Boolean);

function applyArray(f: (...values: number[]) => number[]): void {
  const numbers = f(7, 9);
  console.log(numbers.length, numbers[0], numbers[1]);
}

applyArray(Array);
