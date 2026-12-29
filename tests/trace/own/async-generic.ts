// Generic async helpers, destructuring of awaited values, awaiting unions.
async function first<T>(xs: T[]): Promise<T | undefined> {
  await null;
  return xs[0];
}
async function pair<A, B>(a: A, b: B): Promise<[A, B]> {
  return [await Promise.resolve(a), await Promise.resolve(b)];
}
interface User {
  name: string;
  age: number;
}
async function loadUser(id: number): Promise<User> {
  await null;
  return { name: `user${id}`, age: 20 + id };
}
async function maybe(x: number): Promise<number | string> {
  return x > 0 ? x : "none";
}
async function main(): Promise<void> {
  console.log(await first([3, 4]), await first<string>([]));
  const [n, s] = await pair(1, "one");
  console.log(n + 1, s.length);
  const { name, age } = await loadUser(2);
  console.log(name, age);
  const users = await Promise.all([loadUser(1), loadUser(3)]);
  console.log(users.map((u) => u.name).join(","));
  const m = await maybe(0);
  console.log(typeof m, m);
}
main();
