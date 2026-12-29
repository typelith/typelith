// OrdinarySet creates an own property on the receiving constructor.
class Base {
  static count = 0;
}
class Sub extends Base {}
Sub.count = 5;
console.log(Base.count, Sub.count);
const k: typeof Sub = Sub;
k.count = 7;
console.log(Base.count, k.count);
