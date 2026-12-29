interface Node2 {
  value: number;
  next?: Node2;
  label?: () => string;
}
const list: Node2 = { value: 1, next: { value: 2 } };
const items: number[] | undefined = [1, 2];
console.log(list.next?.value, list.next?.next?.value, list.label?.(), items?.[1], items?.length);
const maybe: Node2 | null = null as Node2 | null;
console.log(maybe?.next!.value);
