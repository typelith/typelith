// JSON.parse<T>: optional members (absent ones are not keys), unions with null, tuples.
interface User {
  name: string;
  age?: number;
  email?: string;
  tags?: string[];
}
const a: User = JSON.parse('{"name":"ann","age":31,"email":"a@x"}');
const b: User = JSON.parse('{"name":"bob","email":"b@x"}');
const c: User = JSON.parse('{"name":"cy","tags":["x","y"]}');
for (const u of [a, b, c]) {
  console.log(u.name, u.age === undefined ? "no age" : u.age, u.tags ? u.tags.length : 0, Object.keys(u));
  console.log(u);
}
interface Maybe {
  id: number;
  parent: Maybe | null;
}
const m: Maybe = JSON.parse('{"id":1,"parent":{"id":0,"parent":null}}');
console.log(m.parent ? m.parent.id : -1, m);
const n: number | null = JSON.parse("null");
const n2: number | null = JSON.parse("7");
console.log(n, n2);
const pair: [string, number] = JSON.parse('["k", 2]');
console.log(pair[0], pair[1] + 1);
const sn = JSON.parse<(string | number)[]>('[1,"a",2]');
console.log(sn);
