function overwrite(values: unknown[]): void {
  values[1] = "wide";
}

const numbers: number[] = [-0, 2, NaN];
const mixed: (number | string)[] = numbers;
overwrite(numbers);
console.log(mixed === numbers, mixed[1], Object.is(numbers[0], -0), Number.isNaN(numbers[2]));
numbers[0] = 7;
console.log(mixed[0], numbers.length);

const large: number[] = [];
for (let i = 0; i < 40; i++) large.push(i);
const wide: unknown[] = large;
wide.push("tail");
console.log(wide === large, wide[40], large[39], large.length);
