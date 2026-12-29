// Width subtyping: passing objects with extra fields where an interface is expected.
interface Named {
  name: string;
}
interface Aged {
  age: number;
}
function greet(n: Named): string {
  return `hi ${n.name}`;
}
function older(a: Aged, years: number): number {
  return a.age + years;
}
const full = { name: "Ann", age: 30, email: "a@x", admin: false };
console.log(greet(full), older(full, 5));
const list: Named[] = [full, { name: "plain" }];
console.log(list.map(greet).join("; "));
class Employee {
  constructor(public name: string, public age: number, public salary: number) {}
}
const e = new Employee("Eve", 40, 1000);
console.log(greet(e), older(e, 1));
const both: (Named & Aged)[] = [full, e, { name: "Zed", age: 1 }];
for (const b of both) console.log(b.name, b.age);
function rename(n: Named): void {
  n.name = n.name.toUpperCase();
}
rename(full);
rename(e);
console.log(full.name, e.name);
