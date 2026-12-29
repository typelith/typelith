const convert = BigInt;
function apply(fn: (x: string) => bigint, input: string): bigint {
  return fn(input);
}
console.log(Number(BigInt(23)), Number(BigInt("0x2a")), Number(apply(convert, "-19")));
console.log(Number(BigInt.asIntN(8, convert("255"))), Number(BigInt.asUintN(8, convert(-1))));
console.log(convert("123456789012345678901234567890").toString(16));
