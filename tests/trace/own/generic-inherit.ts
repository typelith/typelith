// Generic base classes with concrete subclasses.
abstract class Repo<T> {
  protected items: T[] = [];
  add(x: T): number {
    this.items.push(x);
    return this.items.length;
  }
  all(): T[] {
    return this.items.slice();
  }
  abstract describe(x: T): string;
  dump(): string {
    return this.items.map((x) => this.describe(x)).join("; ");
  }
}
class NumRepo extends Repo<number> {
  describe(x: number): string {
    return x.toFixed(2);
  }
  total(): number {
    return this.items.reduce((a, b) => a + b, 0);
  }
}
class User {
  constructor(public name: string, public admin: boolean) {}
}
class UserRepo extends Repo<User> {
  describe(u: User): string {
    return u.admin ? `${u.name}*` : u.name;
  }
}
const nr = new NumRepo();
nr.add(1.5);
nr.add(2.25);
console.log(nr.dump(), nr.total());
const ur = new UserRepo();
ur.add(new User("root", true));
ur.add(new User("guest", false));
console.log(ur.dump(), ur.all().length);
const repos: Repo<number>[] = [nr];
console.log(repos[0]!.all().join("|"));
