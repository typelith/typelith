function calculate<T extends bigint, U extends T>(left: U, right: T): void {
  console.log(left + right, left * right, left & right, left >> right, left > right);
}
calculate<bigint, bigint>(18446744073709551617n, 2n);
