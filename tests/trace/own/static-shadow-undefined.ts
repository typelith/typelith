// OrdinarySet creates an own property on the receiving constructor.
class Parent { static value: number | undefined = 1; }
class Child extends Parent {}
class Grandchild extends Child {}
console.log(Object.hasOwn(Child, "value"), Grandchild.value);
Child.value = undefined;
Parent.value = 2;
console.log(Object.hasOwn(Child, "value"), Object.hasOwn(Grandchild, "value"));
console.log(Parent.value, Child.value, Grandchild.value);
Grandchild.value = 3;
console.log(Parent.value, Child.value, Grandchild.value);
