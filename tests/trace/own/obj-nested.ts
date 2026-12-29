// Nested object literals and arrays of objects.
interface Address {
  city: string;
  zip: string;
}
interface Person {
  name: string;
  age: number;
  address: Address;
  tags: string[];
}
const people: Person[] = [
  { name: "Ann", age: 31, address: { city: "Oslo", zip: "0150" }, tags: ["admin"] },
  { name: "Bob", age: 27, address: { city: "Rome", zip: "00100" }, tags: [] },
  { name: "Cy", age: 45, address: { city: "Oslo", zip: "0151" }, tags: ["x", "y"] },
];
for (const p of people) console.log(p.name, p.age, p.address.city, p.address.zip, p.tags.length);
const oslo = people.filter((p) => p.address.city === "Oslo").map((p) => p.name);
console.log(oslo.join(","));
people[1]!.address.city = "Milan";
people[1]!.tags.push("moved");
console.log(people[1]!.address.city, people[1]!.tags.join(","));
const avg = people.reduce((a, p) => a + p.age, 0) / people.length;
console.log(avg.toFixed(2));
const deep = { a: { b: { c: { d: "bottom" } } } };
console.log(deep.a.b.c.d);
