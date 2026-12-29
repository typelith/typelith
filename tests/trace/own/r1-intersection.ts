class Dog { bark(): void {} }
class Cat { meow(): void {} }
class Evil { other(): void {} }
type Tagged = Dog & { readonly tag?: string };
function use(x: Tagged | Cat): void {
  if (x instanceof Cat) console.log("cat");
  else x.bark();
}
function overwrite(xs: { value: Tagged | Cat | Evil }): void { xs.value = new Evil(); }
const xs: { value: Tagged | Cat } = { value: new Dog() };
use(new Cat());
overwrite(xs);
try { use(xs.value); } catch (e) { console.log(e instanceof TypeError); }
