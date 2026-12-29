// console.log of JSON.parse results (generic and typed).
console.log(JSON.parse('{"a":1,"b":[1,{"c":"x"}],"d":null}'));
console.log(JSON.parse("[1,\"two\",{\"three\":3}]"));
console.log(JSON.parse('{"deep":{"er":{"est":{"x":1}}}}'));
console.log(JSON.parse('{"1":1,"0":0,"key":"v","with space":true}'));
interface Item {
  sku: string;
  qty: number;
}
const items: Item[] = JSON.parse('[{"sku":"a1","qty":2},{"sku":"b2","qty":0}]');
console.log(items);
console.log(items.map((i) => i.qty));
