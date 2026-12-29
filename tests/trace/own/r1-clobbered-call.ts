class Dog { bark(): void {} }
class Evil { other(): void {} }
function takeDog(d: Dog): void { d.bark(); }
function run(): void {
  let x: Dog | Evil = new Dog();
  const clobber = () => { x = new Evil(); };
  if (x instanceof Dog) {
    clobber();
    try { takeDog(x); } catch (e) { console.log(e instanceof TypeError); }
  }
}
run();
