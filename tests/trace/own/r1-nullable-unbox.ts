class Dog { bark(): void {} }
class Evil { other(): void {} }
function run(x: Dog | null): void {
  if (x !== null) x.bark();
}
function overwrite(xs: { value: Dog | Evil | null }): void { xs.value = new Evil(); }
const xs: { value: Dog | null } = { value: new Dog() };
overwrite(xs);
try { run(xs.value); } catch (e) { console.log(e instanceof TypeError); }
