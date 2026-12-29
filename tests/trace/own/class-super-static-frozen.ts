class Base {
  static count = 1;
}
class Child extends Base {
  static write(): void { super.count = 3; }
}
Object.freeze(Base);
try { Child.count = 2; } catch (e) { console.log(e instanceof TypeError); }
try { Child.write(); } catch (e) { console.log(e instanceof TypeError); }
console.log(Base.count, Child.count, Object.hasOwn(Child, "count"));
