interface Result { value: number }
function make(value: number): Result { return { value }; }
function run(): number {
  let result: Result;
  try { result = make(42); } catch (error) { throw error; }
  return result.value;
}
console.log(run());
