// A dictionary type lie must be checked even when the binding is only widened for logging.
function main(): void {
  const bad = JSON.parse<unknown>('{"x":true}') as Record<string, number | string>;
  const { x } = bad;
  console.log(x);
}
main();
