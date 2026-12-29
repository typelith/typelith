class Parent { static slice = 1; }
class Child extends Parent {}
Child.slice = 2;
const values = [4, 6, 8];
const tail = values.slice.bind(values, 1);
console.log(tail().join(","), tail(2)[0]);
